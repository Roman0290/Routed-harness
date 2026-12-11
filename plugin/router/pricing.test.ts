// Run: plugin/router/test.sh  (node --test in the pi-sandbox container; Node 24 strips TypeScript types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateCall, estimateSwitch, isWarm, actualUsd, type ModelInfo } from "./pricing.ts";

// The assignment's worked example: read = 0.05x, write = 1.25x, cheap model = 1/5 of the price.
const frontier: ModelInfo = { provider: "anthropic", id: "frontier", cost: { input: 5, output: 0, cacheRead: 0.25, cacheWrite: 6.25 } };
const fifth: ModelInfo = { provider: "anthropic", id: "fifth", cost: { input: 1, output: 0, cacheRead: 0.05, cacheWrite: 1.25 } };
const t0 = 1_000_000_000;

test("assignment example: 60k warm prefix, switching makes the next call 5x dearer", () => {
  const warm = { lastCallAtMs: t0, cachedPrefixTokens: 60_000, invalidated: false };
  const e = estimateSwitch(frontier, warm, fifth, undefined, { promptTokens: 60_000, expectedOutputTokens: 0, nowMs: t0 + 10_000 });
  assert.equal(e.stay.usd.toFixed(6), (60_000 * 0.25 / 1e6).toFixed(6)); // 3,000 frontier-input-token equivalents
  assert.equal(e.switch.usd.toFixed(6), (60_000 * 1.25 / 1e6).toFixed(6)); // 15,000 equivalents
  assert.equal(Math.round(e.switch.usd / e.stay.usd), 5);
  // pays back after 5 later calls: extra 0.06 / saving 0.012 per call
  assert.equal(e.breakEvenCalls, 5);
});

test("cold cache (idle longer than TTL): switching costs the same as staying, so it pays at once", () => {
  const stale = { lastCallAtMs: t0, cachedPrefixTokens: 60_000, invalidated: false };
  const now = t0 + 301_000; // Anthropic 5-min TTL passed
  assert.equal(isWarm(frontier, stale, now), false);
  const e = estimateSwitch(frontier, stale, fifth, undefined, { promptTokens: 60_000, expectedOutputTokens: 0, nowMs: now });
  assert.ok(e.extraNowUsd < 0);
  assert.equal(e.breakEvenCalls, 0);
});

test("compaction marks the cache invalid even inside the TTL", () => {
  const compacted = { lastCallAtMs: t0, cachedPrefixTokens: 60_000, invalidated: true };
  assert.equal(isWarm(frontier, compacted, t0 + 1000), false);
});

test("OpenAI default TTL is 30 min (Pi's catalogue has none for OpenAI)", () => {
  const oa: ModelInfo = { provider: "openai", id: "x", cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1.25 } };
  const s = { lastCallAtMs: t0, cachedPrefixTokens: 1000, invalidated: false };
  assert.equal(isWarm(oa, s, t0 + 29 * 60_000), true);
  assert.equal(isWarm(oa, s, t0 + 31 * 60_000), false);
});

test("warm call writes only the new tail", () => {
  const s = { lastCallAtMs: t0, cachedPrefixTokens: 50_000, invalidated: false };
  const e = estimateCall(frontier, s, { promptTokens: 52_000, expectedOutputTokens: 0, nowMs: t0 + 1000 });
  assert.equal(e.cachedTokens, 50_000);
  assert.equal(e.writtenTokens, 2_000);
});

test("switching to a dearer model never pays back", () => {
  const warm = { lastCallAtMs: t0, cachedPrefixTokens: 60_000, invalidated: false };
  const e = estimateSwitch(fifth, warm, frontier, undefined, { promptTokens: 60_000, expectedOutputTokens: 500, nowMs: t0 + 1000 });
  assert.equal(e.breakEvenCalls, Infinity);
});

test("actualUsd prices reported usage", () => {
  assert.equal(actualUsd(frontier, { input: 1e6, output: 0, cacheRead: 1e6, cacheWrite: 0 }), 5.25);
});

test("Gemini (no cache-write price): a cold switch costs input price, not zero", () => {
  // Pi catalogue prices, 11 Dec 2026 (USD per 1M tokens)
  const lite: ModelInfo = { provider: "google", id: "gemini-3.5-flash-lite", cost: { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 } };
  const hydrogen: ModelInfo = { provider: "google", id: "gemini-4-hydrogen", cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 } };
  const warm = { lastCallAtMs: t0, cachedPrefixTokens: 60_000, invalidated: false };
  const e = estimateSwitch(hydrogen, warm, lite, undefined, { promptTokens: 60_000, expectedOutputTokens: 500, nowMs: t0 + 10_000 });
  assert.equal(e.switch.usd.toFixed(6), ((60_000 * 0.3 + 500 * 2.5) / 1e6).toFixed(6)); // 0.019250, not 0.00125
  assert.equal(e.stay.usd.toFixed(6), ((60_000 * 0.075 + 500 * 7.5) / 1e6).toFixed(6)); // 0.008250
  // stepping DOWN to the cheap model costs more on the first call and pays back after 3 calls
  assert.ok(e.extraNowUsd > 0);
  assert.equal(e.breakEvenCalls, 3);
});
