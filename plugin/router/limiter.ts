// One rate limiter per model or per provider (as policy.yaml rate_limits says), SHARED by every caller in this Pi process (main loop, a hosted
// decision engine, retries). Incident 2 ("four processes, one quota"): separate callers that each
// respect "the" limit go over the shared free-tier quota together. Here they all queue on one gate.
//
// How it plugs into Pi 1.8.0:
//   - before_provider_request is awaited by Pi (runner.emitBeforeProviderRequest), so the plugin
//     awaits acquire() there: the request is held until the provider's budget allows it.
//   - after_provider_response gives the HTTP status and headers: report() starts a cool-down on
//     429 (Retry-After if the provider sends it) and 503.
//   - Pi then retries by itself (settings.retry: 3 tries, 2 s base delay); the retried request
//     passes through acquire() again and waits out the rest of the cool-down.
// Limit: one process only. Separate Harbor trials (separate containers) do not share this gate;
// the daily budget across trials is counted on the host (see notes/final-plan.md).

export interface Clock { now(): number; sleep(ms: number): Promise<void> }
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export interface LimitConfig {
  requestsPerMinute: number;
  requestsPerDay: number;
  /** Prompt tokens per minute, CACHED TOKENS INCLUDED. Google counts cache reads against this quota
   *  (429 "generate_content_free_tier_input_token_count" in our first Harbor run, 11 Dec 2026). */
  inputTokensPerMinute: number;
  cooldownAfter429Sec: number;
  cooldownAfter503Sec: number;
}

export interface Acquired {
  provider: string;
  waitedMs: number;
  /** What made us wait: nothing, the per-minute budget, or a cool-down after an error. */
  reason: "none" | "rpm" | "tpm" | "cooldown";
  /** Prompt tokens counted for this request (the caller's estimate until settle() gives the real number). */
  tokens: number;
  /** Requests this process has sent under this limit, this one included. */
  count: number;
  /** True when count is above requests_per_day. Never blocks (a day is too long to wait): it is
   *  logged so the run is marked as quota-limited. The real daily budget across trials is counted on the host. */
  overDailyBudget: boolean;
}

const WINDOW_MS = 60_000;

export class ProviderLimiter {
  readonly provider: string;
  private cfg: LimitConfig;
  private clock: Clock;
  private starts: { t: number; tokens: number }[] = []; // requests started in the last minute
  private cooldownUntil = 0;
  private queue: Promise<unknown> = Promise.resolve();
  stats = { requests: 0, waitedMs: 0, waits: 0, http429: 0, http503: 0, otherErrors: 0 };

  constructor(provider: string, cfg: LimitConfig, clock: Clock = realClock) {
    this.provider = provider;
    this.cfg = cfg;
    this.clock = clock;
  }

  /**
   * Wait for a slot. Callers are served one at a time, in arrival order.
   * @param tokens estimated prompt tokens of this request (cached included); 0 = count requests only.
   */
  acquire(tokens = 0): Promise<Acquired> {
    const askedAt = this.clock.now(); // waiting time includes time queued behind other callers
    const run = this.queue.then(() => this.take(askedAt, Math.max(0, Math.round(tokens))));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async take(t0: number, tokens: number): Promise<Acquired> {
    let reason: Acquired["reason"] = "none";
    for (;;) {
      const now = this.clock.now();
      this.starts = this.starts.filter((s) => now - s.t < WINDOW_MS);
      const usedTokens = this.starts.reduce((a, s) => a + s.tokens, 0);
      let waitMs = 0;
      if (now < this.cooldownUntil) { waitMs = this.cooldownUntil - now; reason = "cooldown"; }
      else if (this.starts.length >= this.cfg.requestsPerMinute) {
        waitMs = this.starts[0].t + WINDOW_MS - now;
        if (reason === "none") reason = "rpm";
      } else if (this.starts.length > 0 && usedTokens + tokens > this.cfg.inputTokensPerMinute) {
        // Wait until enough old requests leave the window. (A single request larger than the whole
        // budget still goes once the window is empty: waiting longer would not help.)
        let free = this.cfg.inputTokensPerMinute - tokens;
        let i = 0, sum = usedTokens;
        while (i < this.starts.length && sum > free) { sum -= this.starts[i].tokens; i++; }
        waitMs = this.starts[i - 1].t + WINDOW_MS - now;
        if (reason === "none") reason = "tpm";
      }
      if (waitMs <= 0) break;
      await this.clock.sleep(waitMs);
    }
    this.starts.push({ t: this.clock.now(), tokens });
    const waitedMs = this.clock.now() - t0;
    this.stats.requests++;
    if (waitedMs > 0) { this.stats.waits++; this.stats.waitedMs += waitedMs; }
    const count = this.stats.requests;
    return { provider: this.provider, waitedMs, reason, tokens, count, overDailyBudget: count > this.cfg.requestsPerDay };
  }

  /** Replace the estimate of the most recent request with the prompt tokens the provider reported. */
  settle(actualTokens: number): void {
    const last = this.starts[this.starts.length - 1];
    if (last) last.tokens = Math.max(0, Math.round(actualTokens));
  }

  /** Start the daily count at the requests earlier trials already used today (host ledger). */
  seedDailyCount(usedToday: number): void { this.stats.requests = Math.max(this.stats.requests, Math.max(0, Math.floor(usedToday))); }

  /** Requests left today under requests_per_day (earlier trials included, if seeded). */
  remainingToday(): number { return Math.max(0, this.cfg.requestsPerDay - this.stats.requests); }

  /** Prompt tokens counted in the last minute (for traces and tests). */
  tokensInWindow(): number {
    const now = this.clock.now();
    return this.starts.filter((s) => now - s.t < WINDOW_MS).reduce((a, s) => a + s.tokens, 0);
  }

  /** Tell the limiter how the request ended. Returns the cool-down started, in ms (0 = none). */
  report(status: number, retryAfterHeader?: string | null): number {
    let sec = 0;
    if (status === 429) { this.stats.http429++; sec = parseRetryAfter(retryAfterHeader, this.clock.now()) ?? this.cfg.cooldownAfter429Sec; }
    else if (status === 503) { this.stats.http503++; sec = parseRetryAfter(retryAfterHeader, this.clock.now()) ?? this.cfg.cooldownAfter503Sec; }
    else if (status >= 400) { this.stats.otherErrors++; }
    if (sec <= 0) return 0;
    const until = this.clock.now() + sec * 1000;
    if (until > this.cooldownUntil) this.cooldownUntil = until;
    return sec * 1000;
  }
}

/** Retry-After is either seconds or an HTTP date. Returns seconds, or null if absent/unreadable. */
export function parseRetryAfter(h: string | null | undefined, nowMs: number): number | null {
  if (!h) return null;
  const s = h.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (t - nowMs) / 1000);
}

/**
 * All limiters. Keys are "provider/model" (Google free tier limits each model separately) or
 * "provider" (OpenRouter limits the whole account). A model uses its own entry if there is one,
 * else its provider's. A model with neither is an error, not "unlimited".
 */
export class SharedLimiter {
  private byKey = new Map<string, ProviderLimiter>();
  constructor(limits: Record<string, LimitConfig>, clock: Clock = realClock) {
    for (const [k, cfg] of Object.entries(limits)) this.byKey.set(k, new ProviderLimiter(k, cfg, clock));
  }
  /** @param model "provider/model-id" (or a bare provider name) */
  get(model: string): ProviderLimiter {
    const l = this.byKey.get(model) ?? this.byKey.get(model.split("/")[0]);
    if (!l) throw new Error(`no rate limit configured for "${model}" (add it or its provider to policy.yaml rate_limits)`);
    return l;
  }
  has(model: string): boolean { return this.byKey.has(model) || this.byKey.has(model.split("/")[0]); }
  acquire(model: string, tokens = 0): Promise<Acquired> { return this.get(model).acquire(tokens); }
  settle(model: string, actualTokens: number): void { this.get(model).settle(actualTokens); }
  report(model: string, status: number, retryAfter?: string | null): number { return this.get(model).report(status, retryAfter); }
  stats(): Record<string, ProviderLimiter["stats"]> {
    return Object.fromEntries([...this.byKey].map(([p, l]) => [p, { ...l.stats }]));
  }
}
