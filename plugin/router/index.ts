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
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateSwitch, actualUsd, cacheTtlSec, type CacheState, type ModelInfo } from "./pricing.ts";
import { parsePolicy, PolicyError, tierIndex, type Policy, type Signal, type TaskKind } from "./policy.ts";
import { SharedLimiter } from "./limiter.ts";
import { addMissingSignatures } from "./sigfix.ts";
import { rulesEngine, type Proposal } from "./engine.ts";
import { decide, initialState, recordTurn, applyDecision, toolSignals, toolPaths, type RouterState, type Decision, type SwitchCost } from "./decide.ts";

const PLUGIN_VERSION = "0.3.0";

interface RouterConfig {
  mode: "observe" | "route" | "off";
  /** Models to price a switch to, as "provider/id": the policy tiers, strongest first (= configuration A). */
  pool: string[];
  traceDir: string;
  policyPath: string;
  /** Requests per model already used today by earlier trials (host ledger, written by the Harbor agent). */
  usedToday: Record<string, number>;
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
    traceDir: join(process.cwd(), ".pi-router"),
    policyPath: process.env.PI_ROUTER_POLICY ?? (here ? join(here, "policy.yaml") : "policy.yaml"),
  };
  const path = process.env.PI_ROUTER_CONFIG ?? (here ? join(here, "router.config.json") : "");
  if (path && existsSync(path)) {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (j.mode !== undefined) cfg.mode = j.mode;
    if (j.traceDir !== undefined) cfg.traceDir = j.traceDir;
    if (j.usedToday && typeof j.usedToday === "object") cfg.usedToday = j.usedToday;
  }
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
  const { policy, error: policyError } = loadPolicy(cfg.policyPath);
  if (!policy) cfg.mode = "off"; // fail closed: an invalid policy never routes
  cfg.pool = policy ? [...policy.tiers].reverse().map((t) => t.model) : [];
  const limiter = policy ? new SharedLimiter(policy.rateLimits) : null;
  if (limiter) for (const [model, n] of Object.entries(cfg.usedToday)) if (limiter.has(model)) limiter.get(model).seedDailyCount(Number(n));
  /** A tier is available while its model has daily requests left (earlier trials included). */
  const available = (tier: number): boolean => {
    const m = policy?.tiers[tier]?.model;
    return !m || !limiter || !limiter.has(m) || limiter.get(m).remainingToday() > 0;
  };
  mkdirSync(cfg.traceDir, { recursive: true });
  let traceFile = join(cfg.traceDir, `trace-${Date.now()}.jsonl`);
  const write = (rec: Record<string, unknown>) =>
    appendFileSync(traceFile, JSON.stringify({ t: new Date().toISOString(), policy: policy?.hash ?? null, ...rec }) + "\n");
  const loadedRecord = () => ({ kind: "plugin_loaded", plugin: PLUGIN_VERSION, mode: cfg.mode, pool: cfg.pool, usedToday: cfg.usedToday, policyPath: cfg.policyPath, policyError, node: process.version, cwd: process.cwd() });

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

  const say = (line: string) => { recent.push(line); if (recent.length > 20) recent.shift(); };

  const info = (ctx: any, key: string): ModelInfo | undefined => {
    const [provider, ...rest] = key.split("/");
    const m = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!m) return undefined;
    return { provider: m.provider, id: m.id, cost: m.cost, cacheTtlSec: m.promptCache?.short };
  };

  const spentUsd = () => [...totals.values()].reduce((a, t) => a + t.usd, 0);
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
    if (!policy || state) return; // one task per Pi run in Harbor; later prompts keep the state
    const prompt = e.messageType === "user" ? String(e.prompt ?? "") : "";
    proposal = rulesEngine.propose(policy, { prompt });
    facts.taskKind = proposal.taskKind;
    state = initialState(proposal);
    const cur = tierOfModel(ctx);
    if (cur >= 0) state.tier = cur; // the model Pi was started with
    if (cfg.mode === "off") state.pinned = true;
    write({ kind: "engine", engine: proposal.engine, proposedTier: policy.tiers[proposal.tierIndex].name, taskKind: proposal.taskKind, reason: proposal.reason, startedOn: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null });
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
    traceFile = join(cfg.traceDir, `trace-${sid}.jsonl`);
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
    const d = decide(policy, state, { turn: turnIndex, facts, spentUsd: spentUsd(), switchCost: switchCostFor(ctx), available });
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
    const receipt = { kind: "receipt", mode: cfg.mode, policyError, switches, decisionsByRule: rulesUsed, editsMade: editsSoFar, modelMix: mix, costUsd: cost, cacheHitRate: prompt ? read / prompt : null, estPinnedToA: { model: aKey ?? null, usd: a ? pinnedA : null, label: "ESTIMATE: same tokens re-priced at A's prices" }, toolErrors, limiter: limiter?.stats() ?? null };
    write(receipt);
    if (ctx.hasUI) ctx.ui.notify(`Router receipt: $${cost.toFixed(4)}, cache hit ${(100 * (receipt.cacheHitRate ?? 0)).toFixed(0)}%, est. pinned to ${aKey}: $${pinnedA.toFixed(4)} (estimate)`, "info");
  });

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
