// Switch-cost model. Pure functions, no Pi imports, so it can be unit-tested alone.
//
// Prices are USD per 1,000,000 tokens, in the same shape Pi's catalogue uses
// (model.cost = { input, output, cacheRead, cacheWrite }).
// Cache lifetimes are seconds. Sources (checked 7 Dec 2026):
//   Anthropic: platform.claude.com/docs/en/build-with-claude/prompt-caching — default 5 min, refreshed on every hit.
//   OpenAI:    developers.openai.com/api/docs/guides/prompt-caching — GPT-5.6+: 30 min minimum.
// Pi's catalogue has promptCache for Anthropic models but NOT for OpenAI models,
// so DEFAULT_TTL_SEC fills the gap per provider.

export interface Prices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelInfo {
  provider: string;
  id: string;
  cost: Prices;
  /** Cache lifetime in seconds; undefined = use provider default. */
  cacheTtlSec?: number;
}

export const DEFAULT_TTL_SEC: Record<string, number> = {
  anthropic: 300,
  openai: 1800,
};

export function cacheTtlSec(m: ModelInfo): number {
  return m.cacheTtlSec ?? DEFAULT_TTL_SEC[m.provider] ?? 300;
}

/** What one model's cache looks like right now. */
export interface CacheState {
  /** Unix ms of this model's last request; undefined = never used in this session. */
  lastCallAtMs?: number;
  /** Prompt tokens that request sent (input + cacheRead + cacheWrite). Its prefix is what can be cached. */
  cachedPrefixTokens: number;
  /** True after a compaction or anything else that rewrote the prefix since that call. */
  invalidated: boolean;
}

export interface CallShape {
  /** Total prompt tokens the next request will send. */
  promptTokens: number;
  /** Expected output tokens of the next call (e.g. median of recent calls). */
  expectedOutputTokens: number;
  nowMs: number;
}

export interface CallEstimate {
  model: string;
  warm: boolean;
  cachedTokens: number;
  writtenTokens: number;
  outputTokens: number;
  usd: number;
}

const PER_M = 1_000_000;

export function isWarm(m: ModelInfo, s: CacheState | undefined, nowMs: number): boolean {
  if (!s || s.lastCallAtMs === undefined || s.invalidated) return false;
  return nowMs - s.lastCallAtMs < cacheTtlSec(m) * 1000;
}

/**
 * Estimated price of the next call on model m.
 * Warm: the old prefix is read from cache, only the new tail is written.
 * Cold: the whole prompt is written to a new cache entry.
 * Assumption (logged, checked against reported usage): providers cache the whole prompt
 * on every call (Pi places the breakpoint at the end), so every uncached prompt token is a cache write.
 */
/**
 * Price per uncached prompt token. Anthropic charges a cache WRITE (1.25x input); Google's implicit
 * caching has no write fee (Pi's catalogue: cacheWrite 0 for Gemini) and bills uncached tokens at the
 * normal input price. Using cacheWrite = 0 there would make a cold switch look free (bug found 11 Dec 2026).
 */
export function uncachedPrice(m: ModelInfo): number {
  return m.cost.cacheWrite > 0 ? m.cost.cacheWrite : m.cost.input;
}

export function estimateCall(m: ModelInfo, s: CacheState | undefined, c: CallShape): CallEstimate {
  const warm = isWarm(m, s, c.nowMs);
  const cachedTokens = warm ? Math.min(s!.cachedPrefixTokens, c.promptTokens) : 0;
  const writtenTokens = c.promptTokens - cachedTokens;
  const usd =
    (cachedTokens * m.cost.cacheRead +
      writtenTokens * uncachedPrice(m) +
      c.expectedOutputTokens * m.cost.output) /
    PER_M;
  return {
    model: `${m.provider}/${m.id}`,
    warm,
    cachedTokens,
    writtenTokens,
    outputTokens: c.expectedOutputTokens,
    usd,
  };
}

export interface SwitchEstimate {
  stay: CallEstimate;
  switch: CallEstimate;
  /** switch.usd - stay.usd for the next call (positive = switching costs more now). */
  extraNowUsd: number;
  /** Saving per later call once the new model is warm too (positive = new model cheaper). */
  savingPerLaterCallUsd: number;
  /** Later calls needed before the switch pays back; Infinity if it never does. */
  breakEvenCalls: number;
}

/**
 * Compare staying on `cur` with switching to `next` for the next call,
 * and work out after how many more calls the switch pays back.
 */
export function estimateSwitch(
  cur: ModelInfo,
  curState: CacheState | undefined,
  next: ModelInfo,
  nextState: CacheState | undefined,
  c: CallShape,
): SwitchEstimate {
  const stay = estimateCall(cur, curState, c);
  const sw = estimateCall(next, nextState, c);
  // A later call, both warm: prefix read from cache, output at each model's price.
  const later = (m: ModelInfo) =>
    (c.promptTokens * m.cost.cacheRead + c.expectedOutputTokens * m.cost.output) / PER_M;
  const saving = later(cur) - later(next);
  const extra = sw.usd - stay.usd;
  let breakEven: number;
  if (extra <= 0) breakEven = 0;
  else if (saving <= 0) breakEven = Infinity;
  else breakEven = Math.ceil(extra / saving);
  return { stay, switch: sw, extraNowUsd: extra, savingPerLaterCallUsd: saving, breakEvenCalls: breakEven };
}

/** Price of a finished call from the usage Pi reports, for checking an estimate. */
export function actualUsd(
  m: ModelInfo,
  u: { input: number; output: number; cacheRead: number; cacheWrite: number },
): number {
  return (
    (u.input * m.cost.input +
      u.output * m.cost.output +
      u.cacheRead * m.cost.cacheRead +
      u.cacheWrite * m.cost.cacheWrite) /
    PER_M
  );
}
