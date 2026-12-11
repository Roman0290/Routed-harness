// Copperline router — Pi extension.
// Modes (router.config.json "mode", from ROUTER_MODE in the Harbor agent):
//   observe: decide and log every decision, never switch (configs A and B: what the router WOULD do)
//   route:   decide and switch models between calls (configs D/E)
//   off:     pin the policy's off_switch tier for the whole run (also `/route off` during a run)
// Decision = engine 1 proposal (engine.ts) + policy rules (decide.ts, policy.yaml): one "decision" record per turn.
// For every LLM call it also writes JSONL records with:
//   - before the call: prompt size, cache state, and stay-vs-switch estimates for every pool model
//   - the model actually sent to the provider (evidence for "does setModel apply at the next call?")
//   - after the call: usage the provider reported, actual cost, latency, estimate error
// Plus compaction (= cache reset), tool errors (step-up signal), model/effort changes,
// a /route command, and a receipt when the agent settles.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateSwitch, actualUsd, cacheTtlSec, type CacheState, type ModelInfo } from "./pricing.ts";
import { parsePolicy, PolicyError, tierIndex, type Policy, type Signal, type TaskKind } from "./policy.ts";
import { SharedLimiter } from "./limiter.ts";
import { addMissingSignatures } from "./sigfix.ts";
import { getEngine, type Engine, type Proposal } from "./engine.ts";
import { buildSpec, chooseSubtaskTier, refusal, runChild, type SubtaskParams } from "./subtask.ts";
import { applyFloor } from "./policy.ts";
import { decide, initialState, recordTurn, applyDecision, toolSignals, toolPaths, type RouterState, type Decision, type SwitchCost } from "./decide.ts";

const PLUGIN_VERSION = "0.4.0";

interface RouterConfig {
  mode: "observe" | "route" | "off";
  /** Models to price a switch to, as "provider/id": the policy tiers, strongest first (= configuration A). */
  pool: string[];
  traceDir: string;
  policyPath: string;
  /** Requests per model already used today by earlier trials (host ledger, written by the Harbor agent). */
  usedToday: Record<string, number>;
  /** Decision engine by name (engine.ts ENGINES). Not a policy setting: swapping it changes no policy line. */
  engine: string;
}

function pluginDir(): string {
  try { return dirname(fileURLToPath(import.meta.url)); } catch { return ""; } // loader without import.meta
}

/** router.config.json carries only run settings (mode, trace dir). The rules live in policy.yaml. */
function loadConfig(): RouterConfig {
  const here = pluginDir();
  const cfg: RouterConfig = {
    mode: "observe",
    pool: [],
    usedToday: {},
    engine: "rules-v1",
    traceDir: join(process.cwd(), ".pi-router"),
    policyPath: process.env.PI_ROUTER_POLICY ?? (here ? join(here, "policy.yaml") : "policy.yaml"),
  };
  const path = process.env.PI_ROUTER_CONFIG ?? (here ? join(here, "router.config.json") : "");
  if (path && existsSync(path)) {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (j.mode !== undefined) cfg.mode = j.mode;
    if (j.traceDir !== undefined) cfg.traceDir = j.traceDir;
    if (j.usedToday && typeof j.usedToday === "object") cfg.usedToday = j.usedToday;
    if (typeof j.engine === "string") cfg.engine = j.engine;
  }
  if (process.env.PI_ROUTER_ENGINE) cfg.engine = process.env.PI_ROUTER_ENGINE;
  if (process.env.PI_ROUTER_TRACE_DIR) cfg.traceDir = process.env.PI_ROUTER_TRACE_DIR;
  if (process.env.PI_ROUTER_MODE) cfg.mode = process.env.PI_ROUTER_MODE as RouterConfig["mode"];
  if (process.env.PI_ROUTER_OFF === "1") cfg.mode = "off";
  return cfg;
}

/** Strict load. On ANY problem: no policy, and the caller switches the router off (it never guesses a default). */
function loadPolicy(path: string): { policy: Policy | null; error: string | null } {
  try {
    return { policy: parsePolicy(readFileSync(path, "utf8")), error: null };
  } catch (e) {
    const msg = e instanceof PolicyError ? e.message : `cannot read policy at ${path}: ${(e as Error).message}`;
    return { policy: null, error: msg };
  }
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export default function (pi: ExtensionAPI) {
  const cfg = loadConfig();
  const loaded = loadPolicy(cfg.policyPath);
  const policy = loaded.policy;
  let policyError = loaded.error;
  let engine: Engine | null = null;
  try { engine = getEngine(cfg.engine); } catch (e) { policyError = `${policyError ? policyError + "; " : ""}${(e as Error).message}`; }
  if (!policy || !engine) cfg.mode = "off"; // fail closed: an invalid policy or an unknown engine never routes
  // Sub-task depth (task = 0) and the parent's session, set by the parent when it starts a child Pi.
  const depth = Number(process.env.PI_ROUTER_DEPTH ?? 0) || 0;
  const parentSession = process.env.PI_ROUTER_PARENT ?? null;
  // A floor inherited from the parent task (tier name). The child never sees the parent's paths, so the
  // parent passes the floor itself: the child's engine tier is raised to it, and step-down stops there.
  const inheritedFloor = process.env.PI_ROUTER_MIN_TIER ?? null;
  cfg.pool = policy ? [...policy.tiers].reverse().map((t) => t.model) : [];
  const limiter = policy ? new SharedLimiter(policy.rateLimits) : null;
  if (limiter) for (const [model, n] of Object.entries(cfg.usedToday)) if (limiter.has(model)) limiter.get(model).seedDailyCount(Number(n));
  /** A tier is available while its model has daily requests left (earlier trials included). */
  const available = (tier: number): boolean => {
    const m = policy?.tiers[tier]?.model;
    return !m || !limiter || !limiter.has(m) || limiter.get(m).remainingToday() > 0;
  };
  mkdirSync(cfg.traceDir, { recursive: true });
  // Sub-task children write "subtrace-d<depth>-...": their own file, and not counted twice by tools that
  // read a task's trace-*.jsonl. Their cost reaches the parent's receipt through the "subtask" record.
  const tracePrefix = depth > 0 ? `subtrace-d${depth}-` : "trace-";
  let traceFile = join(cfg.traceDir, `${tracePrefix}${Date.now()}.jsonl`);
  const write = (rec: Record<string, unknown>) =>
    appendFileSync(traceFile, JSON.stringify({ t: new Date().toISOString(), policy: policy?.hash ?? null, ...rec }) + "\n");
  const loadedRecord = () => ({ kind: "plugin_loaded", plugin: PLUGIN_VERSION, mode: cfg.mode, engine: cfg.engine, depth, parentSession, inheritedFloor, pool: cfg.pool, usedToday: cfg.usedToday, policyPath: cfg.policyPath, policyError, node: process.version, cwd: process.cwd() });

  // ---- per-session state ----
  const cache = new Map<string, CacheState>(); // key "provider/id"
  const outputs: number[] = [];
  const recent: string[] = []; // plain-words lines for /route
  let requestStartMs = 0;
  // Our own turn counter. Pi's e.turnIndex restarts at 0 with every low-level agent run (each automatic
  // retry after a 503 starts one), so it went 0,1,2,0,1,0... inside one task (config D, 11 Dec) and broke
  // "within_turns" and "min_turns_between_switches". This one only ever goes up. Pi's value is kept as piTurn.
  let turnIndex = -1;
  let piTurn = -1;
  let lastThinking: string | undefined;
  let lastModelKey: string | undefined;
  let toolErrors = 0;
  // routing state (set when the task starts)
  let state: RouterState | null = null;
  let proposal: Proposal | null = null;
  const facts: { taskKind?: TaskKind; paths: string[] } = { paths: [] };
  let editsSoFar = 0;
  let turnSignals: Signal[] = [];
  let switches = 0;
  let lastPromptTokens = 0; // prompt tokens (cached included) the provider reported for the previous call
  let lastEstimate: number | null = null;
  const rulesUsed: Record<string, number> = {};
  const totals = new Map<string, { calls: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number }>();
  const latencies = new Map<string, number[]>(); // per model, successful calls only (for the latency rule)
  const sub = { count: 0, refused: 0, calls: 0, usd: 0, models: {} as Record<string, number> };
  let sessionId = "unknown";

  const say = (line: string) => { recent.push(line); if (recent.length > 20) recent.shift(); };

  const info = (ctx: any, key: string): ModelInfo | undefined => {
    const [provider, ...rest] = key.split("/");
    const m = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!m) return undefined;
    return { provider: m.provider, id: m.id, cost: m.cost, cacheTtlSec: m.promptCache?.short };
  };

  // Sub-task spend counts against the same per-task ceiling: nesting cannot multiply the budget.
  const spentUsd = () => [...totals.values()].reduce((a, t) => a + t.usd, 0) + sub.usd;
  const recentLatencyMs = (ctx: any): number | null => {
    const xs = ctx.model ? latencies.get(`${ctx.model.provider}/${ctx.model.id}`) ?? [] : [];
    return xs.length >= 3 ? median(xs.slice(-3)) : null;
  };
  const tierOfModel = (ctx: any): number => {
    if (!policy || !ctx.model) return -1;
    return policy.tiers.findIndex((t) => t.model === `${ctx.model.provider}/${ctx.model.id}`);
  };
  /** Price of moving from tier `from` to tier `to` for the next call (pricing.ts), with the live cache state. */
  const switchCostFor = (ctx: any) => (from: number, to: number): SwitchCost | null => {
    if (!policy) return null;
    const a = info(ctx, policy.tiers[from].model), b = info(ctx, policy.tiers[to].model);
    if (!a || !b) return null;
    const shape = { promptTokens: lastPromptTokens || 1, expectedOutputTokens: median(outputs.slice(-5)) || 1000, nowMs: Date.now() };
    const e = estimateSwitch(a, cache.get(policy.tiers[from].model), b, cache.get(policy.tiers[to].model), shape);
    return { breakEvenCalls: Number.isFinite(e.breakEvenCalls) ? e.breakEvenCalls : null, extraNowUsd: e.extraNowUsd, savingPerLaterCallUsd: e.savingPerLaterCallUsd };
  };
  /** Switch Pi's model to a tier. Takes effect at the next LLM call (tested: tests/switch-timing). */
  const switchTo = async (ctx: any, tier: number): Promise<boolean> => {
    const [prov, ...rest] = policy!.tiers[tier].model.split("/");
    const m = ctx.modelRegistry.find(prov, rest.join("/"));
    return m ? await pi.setModel(m) : false;
  };
  /** Log a decision, apply it if the mode allows, explain it in plain words. */
  const act = async (ctx: any, d: Decision, turn: number, stage: string) => {
    const names = policy!.tiers;
    const apply = d.switch && (cfg.mode === "route" || d.rule === "off-switch");
    let applied = false;
    if (apply) {
      applied = await switchTo(ctx, d.toTier);
      if (applied) { applyDecision(state!, d, turn); switches++; }
    }
    rulesUsed[d.rule] = (rulesUsed[d.rule] ?? 0) + 1;
    write({
      kind: "decision", stage, turn, mode: cfg.mode, engine: proposal?.engine ?? null, engineTier: proposal ? names[proposal.tierIndex].name : null,
      inputs: { taskKind: facts.taskKind ?? null, pathsSeen: facts.paths.length, recentSignals: state!.signals.filter((x) => x.turn > turn - policy!.stepUp.withinTurns).map((x) => x.signal), calmTurns: state!.calmTurns, promptTokens: lastPromptTokens, spentUsd: spentUsd() },
      from: names[d.fromTier]?.model ?? null, to: names[d.toTier]?.model ?? null, switch: d.switch, applied, rule: d.rule, why: d.why, estimate: d.cost,
    });
    const nextModel = names[applied || !d.switch ? d.toTier : d.fromTier].model;
    if (d.switch) {
      say(applied
        ? `Turn ${turn}: switched ${names[d.fromTier].model} -> ${names[d.toTier].model} (${d.rule}: ${d.why})${d.cost ? `; extra now $${d.cost.extraNowUsd.toFixed(4)}, pays back after ${d.cost.breakEvenCalls ?? "never"} calls` : ""}.`
        : `Turn ${turn}: would switch to ${names[d.toTier].model} (${d.rule}: ${d.why}), but mode is ${cfg.mode}; next call stays on ${nextModel}.`);
    } else if (d.rule !== "stay") {
      say(`Turn ${turn}: stayed on ${nextModel} (${d.rule}: ${d.why}).`);
    }
  };

  write(loadedRecord());
  if (policyError) write({ kind: "policy_error", error: policyError, action: "router off: no routing, no limiter" });

  // Task start: engine 1 proposes a tier; floors (task kind) and the off switch apply before the FIRST call.
  pi.on("before_agent_start", async (e: any, ctx) => {
    if (!policy || !engine || state) return; // one task per Pi run in Harbor; later prompts keep the state
    const prompt = e.messageType === "user" ? String(e.prompt ?? "") : "";
    proposal = engine!.propose(policy, { prompt });
    if (inheritedFloor && policy.tiers.some((t) => t.name === inheritedFloor)) {
      const min = tierIndex(policy, inheritedFloor);
      if (proposal.tierIndex < min) proposal = { ...proposal, tierIndex: min, reason: `${proposal.reason}; raised to "${inheritedFloor}": floor inherited from the parent task` };
    }
    facts.taskKind = proposal.taskKind;
    state = initialState(proposal);
    const cur = tierOfModel(ctx);
    if (cur >= 0) state.tier = cur; // the model Pi was started with
    if (cfg.mode === "off") state.pinned = true;
    write({ kind: "engine", engine: proposal.engine, proposedTier: policy.tiers[proposal.tierIndex].name, taskKind: proposal.taskKind, confidence: proposal.confidence, reason: proposal.reason, startedOn: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null });
    // start decision: from the current model to the engine's tier, then the policy rules
    const d0 = decide(policy, state, { turn: -1, facts, spentUsd: 0, switchCost: switchCostFor(ctx), available });
    const d = (!d0.switch && proposal.tierIndex !== state.tier && !state.pinned && d0.rule === "stay")
      ? (available(proposal.tierIndex)
        ? { ...d0, toTier: proposal.tierIndex, switch: true, rule: "engine", why: proposal.reason, cost: switchCostFor(ctx)(state.tier, proposal.tierIndex) }
        : { ...d0, rule: "no-switch:daily-quota", why: `engine wanted "${policy.tiers[proposal.tierIndex].name}", no daily requests left` })
      : d0;
    await act(ctx, d, -1, "start");
  });

  // Paths the agent touches (for path floors) and edits made (failing tests after an edit = a signal).
  pi.on("tool_execution_start", async (e) => {
    for (const p of toolPaths(e.toolName, e.args)) if (!facts.paths.includes(p)) facts.paths.push(p);
  });

  pi.on("session_start", async (e, ctx) => {
    const sid = ctx.sessionManager.getSessionId?.() ?? "unknown";
    sessionId = sid;
    if (sid !== "unknown") traceFile = join(cfg.traceDir, `${tracePrefix}${sid}.jsonl`);
    write(loadedRecord());
    if (policyError) {
      write({ kind: "policy_error", error: policyError, action: "router off: no routing, no limiter" });
      if (ctx.hasUI) ctx.ui.notify(`Router OFF: ${policyError}`, "error");
    }
    write({ kind: "session_start", reason: e.reason, session: sid, model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null, thinking: pi.getThinkingLevel() });
  });

  // Before each LLM call: price staying vs switching to every pool model.
  pi.on("turn_start", async (e, ctx) => {
    turnIndex++;
    piTurn = e.turnIndex;
    if (!ctx.model) return;
    const curKey = `${ctx.model.provider}/${ctx.model.id}`;
    const cur = info(ctx, curKey);
    // Pi reports no token count before the first response (and right after compaction):
    // then fall back to a rough chars/4 estimate of system prompt + session entries (tools not counted).
    let promptTokens = ctx.getContextUsage()?.tokens ?? 0;
    let promptTokensSource = "pi_context_usage";
    if (!promptTokens) {
      const chars = (ctx.getSystemPrompt()?.length ?? 0) + JSON.stringify(ctx.sessionManager.getEntries?.() ?? []).length;
      promptTokens = Math.ceil(chars / 4);
      promptTokensSource = "rough_chars_div_4";
    }
    const shape = { promptTokens, expectedOutputTokens: median(outputs.slice(-5)) || 1000, nowMs: Date.now() };
    const options = cfg.pool.filter((k) => k !== curKey).map((k) => {
      const nxt = info(ctx, k);
      if (!cur || !nxt) return { model: k, error: "unknown model or no price" };
      const s = estimateSwitch(cur, cache.get(curKey), nxt, cache.get(k), shape);
      return { model: k, stayUsd: s.stay.usd, switchUsd: s.switch.usd, extraNowUsd: s.extraNowUsd, savingPerLaterCallUsd: s.savingPerLaterCallUsd, breakEvenCalls: Number.isFinite(s.breakEvenCalls) ? s.breakEvenCalls : null };
    });
    const st = cache.get(curKey);
    write({
      kind: "pre_call", turn: turnIndex, piTurn, model: curKey, thinking: pi.getThinkingLevel(), promptTokens, promptTokensSource,
      cache: st ? { warm: cur ? Date.now() - (st.lastCallAtMs ?? 0) < cacheTtlSec(cur) * 1000 && !st.invalidated : null, ageSec: st.lastCallAtMs ? (Date.now() - st.lastCallAtMs) / 1000 : null, invalidated: st.invalidated, cachedPrefixTokens: st.cachedPrefixTokens } : null,
      expectedOutputTokens: shape.expectedOutputTokens, options, routerTier: state && policy ? policy.tiers[state.tier]?.name ?? null : null,
    });
  });

  // What actually goes to the provider (payload model may differ from ctx.model if a switch is late).
  // The shared limiter holds the request here (Pi awaits this hook) until the provider's budget allows it.
  let lastProvider: string | null = null;
  pi.on("before_provider_request", async (e, ctx) => {
    const provider = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null; // limiter key: model first, then its provider
    lastProvider = provider;
    // Prompt-size estimate for the token-per-minute limit: the larger of payload chars / 4 and the previous
    // call's reported prompt (a conversation only grows between compactions). Corrected by settle() afterwards.
    const payloadChars = (() => { try { return JSON.stringify(e.payload ?? {}).length; } catch { return 0; } })();
    const estTokens = Math.max(Math.ceil(payloadChars / 4), lastPromptTokens);
    lastEstimate = estTokens;
    let gate: Record<string, unknown> | null = null;
    if (limiter && provider) {
      if (limiter.has(provider)) {
        const a = await limiter.acquire(provider, estTokens);
        gate = { limit: a.provider, waitedMs: a.waitedMs, reason: a.reason, estTokens, count: a.count, overDailyBudget: a.overDailyBudget };
        const why = { rpm: "requests-per-minute limit", tpm: "input-tokens-per-minute limit (cached tokens count)", cooldown: "cool-down after an error", none: "" }[a.reason];
        if (a.waitedMs > 0) say(`Waited ${(a.waitedMs / 1000).toFixed(1)}s for ${provider} (${why}).`);
        if (a.overDailyBudget) say(`${provider}: request ${a.count} is over the policy's daily budget; expect 429s.`);
      } else {
        gate = { waitedMs: 0, reason: "NO LIMIT CONFIGURED for this provider" };
      }
    }
    requestStartMs = Date.now();
    const p: any = e.payload ?? {};
    // Gemini needs a thought signature on every earlier tool call; after a switch Pi drops the old model's
    // ones (HTTP 400). Add Google's placeholder where one is missing. Only that field is ever changed.
    // PI_ROUTER_NO_SIGFIX=1 turns it off: only for the "before the fix" case in tests/google-mock/run.sh.
    const fixed = ctx.model?.provider === "google" && process.env.PI_ROUTER_NO_SIGFIX !== "1" ? addMissingSignatures(e.payload) : { payload: e.payload, added: 0 };
    write({ kind: "request", turn: turnIndex, payloadModel: p.model ?? null, ctxModel: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null, thinking: pi.getThinkingLevel(), limiter: gate, signaturesAdded: fixed.added });
    return fixed.added ? fixed.payload : undefined; // otherwise the request is sent unchanged
  });

  // HTTP status of every provider response: 429/503 start a cool-down that later requests wait out.
  pi.on("after_provider_response", async (e) => {
    const status = e.status;
    if (status < 400) return;
    const retryAfter = Object.entries(e.headers ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1] ?? null;
    const cooldownMs = limiter && lastProvider && limiter.has(lastProvider) ? limiter.report(lastProvider, status, retryAfter) : 0;
    write({ kind: "provider_error", turn: turnIndex, provider: lastProvider, status, retryAfter, cooldownMs, note: "infrastructure error, not a model failure" });
    say(`${lastProvider} answered HTTP ${status}${cooldownMs ? `; pausing ${(cooldownMs / 1000).toFixed(0)}s before the next ${lastProvider} request` : ""}.`);
  });

  // After the call: reported usage, actual cost, latency.
  pi.on("message_end", async (e, ctx) => {
    const m: any = e.message;
    if (m?.role !== "assistant" || !m.usage) return;
    const key = `${m.provider}/${m.model}`;
    const u = m.usage;
    const mi = info(ctx, key);
    const usd = mi ? actualUsd(mi, u) : null;
    const effortChanged = lastModelKey === key && lastThinking !== undefined && m.thinkingLevel !== lastThinking;
    const latencyMs = requestStartMs ? Date.now() - requestStartMs : null;
    write({
      kind: "usage", turn: turnIndex, model: key, thinking: m.thinkingLevel ?? null, providerThinking: m.providerThinkingLevel ?? null,
      input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite,
      piCostUsd: u.cost?.total ?? null, costFromProvider: u.cost?.totalFromProvider ?? false, ourCostUsd: usd,
      latencyMs, stopReason: m.stopReason, effortChangedSincePrevCall: effortChanged,
    });
    // TTL counts from the START of the request (Anthropic docs), so use requestStartMs.
    cache.set(key, { lastCallAtMs: requestStartMs || Date.now(), cachedPrefixTokens: u.input + u.cacheRead + u.cacheWrite, invalidated: false });
    outputs.push(u.output);
    if (m.stopReason !== "error" && latencyMs !== null) { const xs = latencies.get(key) ?? []; xs.push(latencyMs); latencies.set(key, xs.slice(-10)); }
    lastThinking = m.thinkingLevel; lastModelKey = key;
    const tot = totals.get(key) ?? { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
    tot.calls++; tot.input += u.input; tot.output += u.output; tot.cacheRead += u.cacheRead; tot.cacheWrite += u.cacheWrite; tot.usd += usd ?? 0;
    totals.set(key, tot);
    const prompt = u.input + u.cacheRead + u.cacheWrite;
    if (prompt > 0) {
      if (limiter && limiter.has(key)) limiter.settle(key, prompt);
      write({ kind: "token_estimate", turn: turnIndex, model: key, estimated: lastEstimate, reported: prompt, errorPct: lastEstimate ? Math.round((100 * (lastEstimate - prompt)) / prompt) : null });
      lastPromptTokens = prompt;
    }
    say(`Turn ${turnIndex}: ran ${key} (${m.thinkingLevel ?? "default"} effort), ${prompt} prompt tokens, ${prompt ? Math.round((100 * u.cacheRead) / prompt) : 0}% from cache, $${(usd ?? 0).toFixed(4)}.`);
  });

  pi.on("tool_execution_end", async (e) => {
    if (!e.isError && (e.toolName === "edit" || e.toolName === "write")) editsSoFar++;
    if (e.isError) toolErrors++;
    const r: any = e.result;
    const text = Array.isArray(r?.content) ? r.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n") : typeof r === "string" ? r : JSON.stringify(r ?? "");
    const sigs = toolSignals(e.toolName, e.isError, text, editsSoFar);
    for (const sig of sigs) {
      turnSignals.push(sig);
      write({ kind: "signal", signal: sig, tool: e.toolName, turn: turnIndex, editsSoFar, toolErrorsSoFar: toolErrors });
    }
    if (e.isError && !sigs.length) write({ kind: "signal_ignored", tool: e.toolName, turn: turnIndex, note: editsSoFar ? "tool failed because tests failed (counted as failing_tests)" : "failing tests before any edit: reproducing the bug, not a signal" });
  });

  // After each turn: record its signals, decide the model for the NEXT call, switch if allowed.
  pi.on("turn_end", async (e: any, ctx) => {
    if (!policy || !state) return;
    // A failed call (503 etc.) is not a calm turn: it must not count towards a step-down. Pi retries it.
    if (e.message?.stopReason === "error") {
      write({ kind: "turn_error", turn: turnIndex, piTurn, note: "failed call: not counted as a calm turn, no decision" });
      return;
    }
    recordTurn(state, turnIndex, [...new Set(turnSignals)]);
    turnSignals = [];
    const d = decide(policy, state, { turn: turnIndex, facts, spentUsd: spentUsd(), switchCost: switchCostFor(ctx), available, recentLatencyMs: recentLatencyMs(ctx) });
    await act(ctx, d, turnIndex, "turn_end");
  });

  // Compaction rewrites the prefix: every cache is gone.
  pi.on("session_compact", async (e) => {
    for (const s of cache.values()) s.invalidated = true;
    lastPromptTokens = 0; // the prompt shrank: fall back to the payload-size estimate
    write({ kind: "compaction", reason: e.reason, tokensBefore: (e.compactionEntry as any)?.tokensBefore ?? null, note: "treated as cache reset for all models" });
    say(`Compaction (${e.reason}): all prompt caches treated as cold; next call pays a full cache write.`);
  });

  pi.on("model_select", async (e) => {
    write({ kind: "model_select", from: e.previousModel ? `${e.previousModel.provider}/${e.previousModel.id}` : null, to: `${e.model.provider}/${e.model.id}`, source: e.source, turn: turnIndex });
  });
  pi.on("thinking_level_select", async (e) => {
    write({ kind: "thinking_select", from: e.previousLevel, to: e.level, turn: turnIndex });
  });

  // Receipt: model mix, cost, cache hit rate, and an ESTIMATE of staying pinned to config A.
  pi.on("agent_settled", async (_e, ctx) => {
    const aKey = cfg.pool[0];
    const a = aKey ? info(ctx, aKey) : undefined;
    let cost = 0, read = 0, prompt = 0, pinnedA = 0;
    const mix: Record<string, number> = {};
    for (const [k, t] of totals) {
      mix[k] = t.calls; cost += t.usd; read += t.cacheRead; prompt += t.input + t.cacheRead + t.cacheWrite;
      if (a) pinnedA += actualUsd(a, t); // same tokens re-priced at A: an estimate, A would behave differently
    }
    const receipt = { kind: "receipt", mode: cfg.mode, engine: cfg.engine, depth, policyError, switches,
      subtasks: { started: sub.count, refused: sub.refused, calls: sub.calls, costUsd: sub.usd, models: sub.models, note: "child costs are NOT inside costUsd/modelMix below; task total = costUsd + subtasks.costUsd" }, decisionsByRule: rulesUsed, editsMade: editsSoFar, modelMix: mix, costUsd: cost, cacheHitRate: prompt ? read / prompt : null, estPinnedToA: { model: aKey ?? null, usd: a ? pinnedA : null, label: "ESTIMATE: same tokens re-priced at A's prices" }, toolErrors, limiter: limiter?.stats() ?? null };
    write(receipt);
    if (ctx.hasUI) ctx.ui.notify(`Router receipt: $${cost.toFixed(4)}, cache hit ${(100 * (receipt.cacheHitRate ?? 0)).toFixed(0)}%, est. pinned to ${aKey}: $${pinnedA.toFixed(4)} (estimate)`, "info");
  });

  // ---- sub-task tool: a fresh Pi process with a written spec (subtask.ts) ----
  pi.registerTool({
    name: "subtask",
    label: "Sub-task",
    description: [
      "Hand a self-contained piece of work (e.g. find where something is defined, run and summarise a test suite,",
      "check one hypothesis) to a fresh agent that does NOT see this conversation. It gets only the spec you write:",
      "goal, files, what is already known, and when it is done. It may run on a different model. Returns its final answer.",
    ].join(" "),
    parameters: Type.Object({
      goal: Type.String({ description: "What the sub-task must achieve, in one or two sentences" }),
      files: Type.Optional(Type.Array(Type.String(), { description: "Paths that matter (relative to the repo)" })),
      known: Type.Optional(Type.String({ description: "What you already know, so it is not rediscovered" })),
      done_when: Type.Optional(Type.String({ description: "How the sub-task knows it is finished" })),
    }),
    async execute(_id: string, params: SubtaskParams, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) {
      const spec = buildSpec(params);
      const files = params.files ?? [];
      const no = refusal(policy, depth, spec, params);
      const base = { kind: "subtask", depth, childDepth: depth + 1, parentSession: sessionId, turn: turnIndex, specChars: spec.length, specTokensEst: Math.ceil(spec.length / 4), files };
      if (no || !policy || !engine) {
        sub.refused++;
        write({ ...base, refused: no ?? "router off" });
        say(`Sub-task refused: ${no}`);
        return { content: [{ type: "text", text: `Sub-task not started: ${no}` }], details: { refused: true } };
      }
      // floors: the spec's own (kind, files) and the parent's (task kind + every path the parent touched)
      const inheritedMin = inheritedFloor && policy.tiers.some((t) => t.name === inheritedFloor) ? tierIndex(policy, inheritedFloor) : 0;
      const parentFloor = Math.max(applyFloor(policy, 0, facts).tierIndex, inheritedMin);
      const ch = chooseSubtaskTier(policy, engine, spec, files, parentFloor);
      const curKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : policy.tiers[ch.tier].model;
      // route: run on the chosen tier. observe/off: run where the parent runs, log what routing would have done.
      const pinned = state?.pinned || cfg.mode === "off";
      const model = cfg.mode === "route" && !pinned ? policy.tiers[ch.tier].model : pinned ? policy.tiers[tierIndex(policy, policy.offSwitch.pinnedTier)].model : curKey;
      const left = policy.ceilings.maxUsdPerTask - spentUsd();
      write({ ...base, stage: "start", chosenTier: policy.tiers[ch.tier].name, rule: ch.rule, why: ch.why, engine: engine.name, engineConfidence: ch.confidence, taskKind: ch.taskKind, model, mode: cfg.mode, applied: model === policy.tiers[ch.tier].model, budgetLeftUsd: left,
        context: "fresh process: spec only, no parent history; cold cache on every model", spec });
      say(`Sub-task (depth ${depth + 1}) on ${model}: ${ch.rule} (${ch.why}). Spec ${spec.length} chars.`);
      sub.count++;
      const r = await runChild(spec, model, {
        PI_ROUTER_DEPTH: String(depth + 1), PI_ROUTER_PARENT: sessionId, PI_ROUTER_MODE: pinned ? "off" : cfg.mode,
        PI_ROUTER_ENGINE: engine.name, PI_ROUTER_TRACE_DIR: cfg.traceDir,
        // pass a FLOOR down (never an engine preference): the child cannot route below it
        ...(ch.rule.startsWith("floor:") ? { PI_ROUTER_MIN_TIER: policy.tiers[ch.tier].name } : {}),
      }, ctx.cwd ?? process.cwd(), policy.subtasks!.timeoutSec, signal);
      sub.calls += r.calls; sub.usd += r.usage.costUsd;
      for (const [k, n] of Object.entries(r.models)) sub.models[k] = (sub.models[k] ?? 0) + n;
      write({ ...base, stage: "end", model, exitCode: r.exitCode, timedOut: r.timedOut, calls: r.calls, models: r.models, usage: r.usage, costUsd: r.usage.costUsd, durationMs: r.durationMs, answerChars: r.finalText.length, stderrTail: r.exitCode === 0 ? undefined : r.stderrTail });
      say(`Sub-task done: ${r.calls} calls, $${r.usage.costUsd.toFixed(4)}, ${(r.durationMs / 1000).toFixed(0)}s${r.timedOut ? " (TIMED OUT)" : ""}.`);
      const answer = r.finalText ? r.finalText.slice(0, 8000) : `(no answer; exit ${r.exitCode}${r.timedOut ? ", timed out" : ""})`;
      return { content: [{ type: "text", text: answer }], details: { model, calls: r.calls, costUsd: r.usage.costUsd } };
    },
  } as any);

  pi.registerCommand("route", {
    description: "Explain the router's latest decisions in plain words. `/route off` pins one model; `/route on` resumes routing.",
    handler: async (args, ctx) => {
      const arg = String(args ?? "").trim().toLowerCase();
      if (policy && state && (arg === "off" || arg === "on")) {
        if (arg === "off") {
          state.pinned = true;
          const prev = cfg.mode; cfg.mode = "off";
          const pin = tierIndex(policy, policy.offSwitch.pinnedTier);
          const ok = state.tier === pin || (await switchTo(ctx, pin));
          if (ok && state.tier !== pin) { state.tier = pin; switches++; }
          write({ kind: "off_switch", by: "/route off", previousMode: prev, pinned: policy.tiers[pin].model, ok });
          say(`Router OFF (/route off): every next call runs on ${policy.tiers[pin].model} until /route on.`);
        } else {
          state.pinned = false; cfg.mode = "route";
          write({ kind: "off_switch", by: "/route on", mode: "route" });
          say("Router ON (/route on): routing resumes at the next turn end.");
        }
      }
      const text = recent.length ? recent.slice(-8).join("\n") : "No LLM calls yet.";
      const head = policy ? `policy ${policy.hash}` : `POLICY INVALID, router off:\n${policyError}`;
      ctx.ui.notify(`Router ${PLUGIN_VERSION} (mode: ${cfg.mode}, ${head})\n${text}\nTrace: ${traceFile}`, "info");
    },
  });
}
