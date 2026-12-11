// Run: plugin/router/test.sh
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderLimiter, SharedLimiter, parseRetryAfter, type Clock } from "./limiter.ts";

/** Fake clock: sleep() moves time forward at once, so tests take no real time. */
function fakeClock(start = 1_000_000): Clock & { t: number } {
  const c = { t: start, now: () => c.t, sleep: async (ms: number) => { c.t += ms; } };
  return c;
}
const cfg = { requestsPerMinute: 3, requestsPerDay: 5, inputTokensPerMinute: 1_000_000, cooldownAfter429Sec: 30, cooldownAfter503Sec: 10 };

test("limiter: the first N requests in a minute pass, the next one waits for the window", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google", cfg, clk);
  for (let i = 0; i < 3; i++) assert.equal((await l.acquire()).waitedMs, 0);
  const a = await l.acquire();
  assert.equal(a.reason, "rpm");
  assert.equal(a.waitedMs, 60_000);
});

test("limiter: concurrent callers share ONE budget (incident 2)", async () => {
  const clk = fakeClock();
  const shared = new SharedLimiter({ google: cfg }, clk);
  // Main loop, engine and a retry all ask at once: only 3 may start in the first minute.
  const got = await Promise.all(Array.from({ length: 7 }, () => shared.acquire("google/gemini-x")));
  const startedInFirstMinute = got.filter((g) => g.waitedMs < 60_000).length;
  assert.equal(startedInFirstMinute, 3);
  assert.equal(shared.stats().google.requests, 7);
  assert.equal(shared.stats().google.waits, 4);
});

test("limiter: a 429 starts a cool-down that the next request waits out", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google", cfg, clk);
  await l.acquire();
  assert.equal(l.report(429), 30_000);
  const a = await l.acquire();
  assert.equal(a.reason, "cooldown");
  assert.equal(a.waitedMs, 30_000);
  assert.equal(l.stats.http429, 1);
});

test("limiter: Retry-After overrides the default cool-down; 503 uses its own; 200 starts none", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google", cfg, clk);
  assert.equal(l.report(429, "7"), 7_000);
  assert.equal(l.report(503), 10_000);
  assert.equal(l.report(200), 0);
  assert.equal(l.report(400), 0);
  assert.equal(l.stats.otherErrors, 1);
  // the longest cool-down wins (10 s from now beats 7 s from now)
  assert.equal((await l.acquire()).waitedMs, 10_000);
});

test("limiter: providers are independent", async () => {
  const clk = fakeClock();
  const shared = new SharedLimiter({ google: cfg, openrouter: cfg }, clk);
  shared.report("google", 429);
  assert.equal((await shared.acquire("openrouter")).waitedMs, 0);
});

test("limiter: an unconfigured provider is an error, not unlimited", () => {
  const shared = new SharedLimiter({ google: cfg }, fakeClock());
  assert.throws(() => shared.get("anthropic/claude-x"), /no rate limit configured/);
});

test("limiter: a model's own limit wins over its provider's; models with their own limit are independent", async () => {
  const clk = fakeClock();
  const shared = new SharedLimiter({ "google/strong": { ...cfg, requestsPerMinute: 1 }, google: cfg }, clk);
  assert.equal((await shared.acquire("google/strong")).waitedMs, 0);
  assert.equal((await shared.acquire("google/cheap")).waitedMs, 0); // provider entry, separate budget
  assert.equal((await shared.acquire("google/strong")).reason, "rpm"); // 1 per minute
  assert.ok(shared.get("google/other") === shared.get("google/cheap")); // models without their own entry share the provider's
});

test("limiter: going over requests_per_day is flagged, never blocked", async () => {
  const l = new ProviderLimiter("google/strong", { ...cfg, requestsPerMinute: 100 }, fakeClock());
  const flags = [];
  for (let i = 0; i < 6; i++) flags.push((await l.acquire()).overDailyBudget);
  assert.deepEqual(flags, [false, false, false, false, false, true]);
});

test("limiter: input tokens per minute (cached included) make a request wait (the 11 Dec Harbor 429)", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google/flash-lite", { ...cfg, requestsPerMinute: 15, inputTokensPerMinute: 225_000 }, clk);
  // Like the real run: prompts grow as the conversation grows.
  const sizes = [20_000, 25_000, 30_000, 35_000, 36_000, 36_000, 36_000]; // = 218,000 in one minute
  for (const n of sizes) { assert.equal((await l.acquire(n)).waitedMs, 0); await clk.sleep(1_000); }
  assert.equal(l.tokensInWindow(), 218_000);
  const t = clk.now();
  const a = await l.acquire(36_000); // 254,000 > 225,000: wait until the first (20K) and second (25K) leave
  assert.equal(a.reason, "tpm");
  assert.equal(clk.now() - t, 60_000 - 7_000 + 1_000); // second request started at +1 s; 7 s have passed
  assert.ok(l.tokensInWindow() <= 225_000);
});

test("limiter: settle() replaces the estimate with the reported number", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google/x", { ...cfg, inputTokensPerMinute: 100_000 }, clk);
  await l.acquire(90_000);
  l.settle(40_000); // the estimate was too high
  assert.equal((await l.acquire(50_000)).waitedMs, 0); // 90K would have forced a wait
});

test("limiter: one request bigger than the whole token budget waits only for an empty window", async () => {
  const clk = fakeClock();
  const l = new ProviderLimiter("google/x", { ...cfg, inputTokensPerMinute: 10_000 }, clk);
  assert.equal((await l.acquire(50_000)).waitedMs, 0);
  assert.equal((await l.acquire(50_000)).waitedMs, 60_000);
});

test("retry-after: seconds, HTTP date, junk", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  assert.equal(parseRetryAfter("12", now), 12);
  assert.equal(parseRetryAfter("Thu, 10 Dec 2026 12:00:30 GMT", now), 30);
  assert.equal(parseRetryAfter("soon", now), null);
  assert.equal(parseRetryAfter(undefined, now), null);
});

test("limiter: daily count seeded from the host ledger", async () => {
  const l = new ProviderLimiter("google/strong", { ...cfg, requestsPerMinute: 100, requestsPerDay: 20 }, fakeClock());
  l.seedDailyCount(18);
  assert.equal(l.remainingToday(), 2);
  await l.acquire(); await l.acquire();
  assert.equal(l.remainingToday(), 0);
  assert.equal((await l.acquire()).overDailyBudget, true);
});
