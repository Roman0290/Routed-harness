// Copperline router — Pi extension. Stage 1: OBSERVE ONLY (never switches).
// For every LLM call it writes JSONL records with:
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

const PLUGIN_VERSION = "0.1.0-observe";

interface RouterConfig {
  mode: "observe" | "off";
  /** Models to price a switch to, as "provider/id". The first is configuration A (strongest). */
  pool: string[];
  traceDir: string;
}

function loadConfig(): RouterConfig {
  const defaults: RouterConfig = {
    mode: "observe",
    pool: ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol", "openai/gpt-6-luna"],
    traceDir: join(process.cwd(), ".pi-router"),
  };
  let here = "";
  try { here = dirname(fileURLToPath(import.meta.url)); } catch { /* loader without import.meta */ }
  const path = process.env.PI_ROUTER_CONFIG ?? (here ? join(here, "router.config.json") : "");
  if (path && existsSync(path)) Object.assign(defaults, JSON.parse(readFileSync(path, "utf8")));
  if (process.env.PI_ROUTER_TRACE_DIR) defaults.traceDir = process.env.PI_ROUTER_TRACE_DIR;
  if (process.env.PI_ROUTER_OFF === "1") defaults.mode = "off";
  return defaults;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export default function (pi: ExtensionAPI) {
  const cfg = loadConfig();
  mkdirSync(cfg.traceDir, { recursive: true });
  let traceFile = join(cfg.traceDir, `trace-${Date.now()}.jsonl`);
  const write = (rec: Record<string, unknown>) =>
    appendFileSync(traceFile, JSON.stringify({ t: new Date().toISOString(), ...rec }) + "\n");

  // ---- per-session state ----
  const cache = new Map<string, CacheState>(); // key "provider/id"
  const outputs: number[] = [];
  const recent: string[] = []; // plain-words lines for /route
  let requestStartMs = 0;
  let turnIndex = -1;
  let lastThinking: string | undefined;
  let lastModelKey: string | undefined;
  let toolErrors = 0;
  const totals = new Map<string, { calls: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number }>();

  const say = (line: string) => { recent.push(line); if (recent.length > 20) recent.shift(); };

  const info = (ctx: any, key: string): ModelInfo | undefined => {
    const [provider, ...rest] = key.split("/");
    const m = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!m) return undefined;
    return { provider: m.provider, id: m.id, cost: m.cost, cacheTtlSec: m.promptCache?.short };
  };

  write({ kind: "plugin_loaded", plugin: PLUGIN_VERSION, mode: cfg.mode, pool: cfg.pool, node: process.version, cwd: process.cwd() });

  pi.on("session_start", async (e, ctx) => {
    const sid = ctx.sessionManager.getSessionId?.() ?? "unknown";
    traceFile = join(cfg.traceDir, `trace-${sid}.jsonl`);
    write({ kind: "plugin_loaded", plugin: PLUGIN_VERSION, mode: cfg.mode, pool: cfg.pool, node: process.version, cwd: process.cwd() });
    write({ kind: "session_start", reason: e.reason, session: sid, model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null, thinking: pi.getThinkingLevel() });
  });

  // Before each LLM call: price staying vs switching to every pool model.
  pi.on("turn_start", async (e, ctx) => {
    turnIndex = e.turnIndex;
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
      kind: "pre_call", turn: e.turnIndex, model: curKey, thinking: pi.getThinkingLevel(), promptTokens, promptTokensSource,
      cache: st ? { warm: cur ? Date.now() - (st.lastCallAtMs ?? 0) < cacheTtlSec(cur) * 1000 && !st.invalidated : null, ageSec: st.lastCallAtMs ? (Date.now() - st.lastCallAtMs) / 1000 : null, invalidated: st.invalidated, cachedPrefixTokens: st.cachedPrefixTokens } : null,
      expectedOutputTokens: shape.expectedOutputTokens, options, decision: "stay (observe mode)", rule: "observe-only",
    });
  });

  // What actually goes to the provider (payload model may differ from ctx.model if a switch is late).
  pi.on("before_provider_request", (e, ctx) => {
    requestStartMs = Date.now();
    const p: any = e.payload ?? {};
    write({ kind: "request", turn: turnIndex, payloadModel: p.model ?? null, ctxModel: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null, thinking: pi.getThinkingLevel() });
    return undefined; // never rewrite the request outside sub-tasks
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
    say(`Turn ${turnIndex}: ran ${key} (${m.thinkingLevel ?? "default"} effort), ${prompt} prompt tokens, ${prompt ? Math.round((100 * u.cacheRead) / prompt) : 0}% from cache, $${(usd ?? 0).toFixed(4)}. Stayed: observe mode never switches.`);
  });

  pi.on("tool_execution_end", async (e) => {
    if (!e.isError) return;
    toolErrors++;
    write({ kind: "signal", signal: "tool_error", tool: e.toolName, turn: turnIndex, toolErrorsSoFar: toolErrors });
  });

  // Compaction rewrites the prefix: every cache is gone.
  pi.on("session_compact", async (e) => {
    for (const s of cache.values()) s.invalidated = true;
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
    const a = info(ctx, aKey);
    let cost = 0, read = 0, prompt = 0, pinnedA = 0;
    const mix: Record<string, number> = {};
    for (const [k, t] of totals) {
      mix[k] = t.calls; cost += t.usd; read += t.cacheRead; prompt += t.input + t.cacheRead + t.cacheWrite;
      if (a) pinnedA += actualUsd(a, t); // same tokens re-priced at A: an estimate, A would behave differently
    }
    const receipt = { kind: "receipt", modelMix: mix, costUsd: cost, cacheHitRate: prompt ? read / prompt : null, estPinnedToA: { model: aKey, usd: a ? pinnedA : null, label: "ESTIMATE: same tokens re-priced at A's prices" }, toolErrors };
    write(receipt);
    if (ctx.hasUI) ctx.ui.notify(`Router receipt: $${cost.toFixed(4)}, cache hit ${(100 * (receipt.cacheHitRate ?? 0)).toFixed(0)}%, est. pinned to ${aKey}: $${pinnedA.toFixed(4)} (estimate)`, "info");
  });

  pi.registerCommand("route", {
    description: "Explain the router's latest decisions in plain words",
    handler: async (_args, ctx) => {
      const text = recent.length ? recent.slice(-8).join("\n") : "No LLM calls yet.";
      ctx.ui.notify(`Router ${PLUGIN_VERSION} (mode: ${cfg.mode})\n${text}\nTrace: ${traceFile}`, "info");
    },
  });
}
