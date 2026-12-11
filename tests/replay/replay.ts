// Policy replay over recorded traces (Final deliverable 6, REPLAY.md).
// Offline: no model, no key. Uses the FROZEN decide.ts / policy.ts read-only.
//
// For each trace it re-runs the decision rules turn by turn on the SAME recorded signals, once with the
// committed policy (sanity check: must reproduce the recorded switches) and once with a changed policy.
// It is open-loop: the agent's later turns are the recorded ones, so it shows what the rules would have
// DECIDED, not how a different model would then have behaved.
//
// Cost per call is re-priced from the recorded usage of that call: input/cached/output tokens at the
// tier the replay had chosen (prices from the receipt's price table, i.e. Pi's catalogue).
//
// Usage: node replay.ts <policy.yaml> <change "key=value"> <out dir> <trace> [<trace> ...]

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { parsePolicy, tierIndex, type Signal } from "/router/policy.ts";
import { decide, initialState, recordTurn, applyDecision } from "/router/decide.ts";

const [policyPath, change, outDir, ...traces] = process.argv.slice(2);
const text = readFileSync(policyPath, "utf8");
const base = parsePolicy(text);
const [ck, cv] = change.split("=");
// the only change: one numeric value of one key, done on the text so the strict loader still checks it
const changedText = text.replace(new RegExp(`(^\\s*${ck}:\\s*)\\S+`, "m"), `$1${cv}`);
if (changedText === text) throw new Error(`key ${ck} not found in policy`);
const changed = parsePolicy(changedText);

// List prices per 1M tokens, Pi 1.8.0 catalogue (no cache-write fee for Gemini). Checked against the
// receipts: re-pricing D2 sqlacodegen-371's recorded tokens gives exactly its costUsd ($0.3590) and its
// estPinnedToA ($1.2407).
const PRICE: Record<string, { in: number; out: number; cached: number }> = {
  "google/gemini-3.5-flash-lite": { in: 0.30, out: 2.50, cached: 0.03 },
  "google/gemini-4-hydrogen": { in: 1.50, out: 7.50, cached: 0.075 },
};

function load(f: string) { return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); }

function replay(policy: typeof base, recs: any[]) {
  const cheap = tierIndex(policy, policy.startTier);
  const st = initialState({ engine: "rules-v1", tierIndex: cheap, taskKind: "code", reason: "" });
  const sigByTurn = new Map<number, Signal[]>();
  for (const r of recs) if (r.kind === "signal") sigByTurn.set(r.turn, [...(sigByTurn.get(r.turn) ?? []), r.signal]);
  const tierAtTurn = new Map<number, number>(); // tier in effect for calls of turn t
  const switches: { turn: number; rule: string; to: string }[] = [];
  let cur = cheap, lastTurn = -1;
  for (const r of recs.filter((x) => x.kind === "decision" && x.stage === "turn_end").sort((a, b) => a.turn - b.turn)) {
    const t = r.turn;
    for (let k = lastTurn + 1; k <= t; k++) tierAtTurn.set(k, cur);
    lastTurn = t;
    recordTurn(st, t, sigByTurn.get(t) ?? []);
    const d = decide(policy, st, {
      turn: t, facts: { taskKind: "code", paths: [] }, spentUsd: r.inputs?.spentUsd ?? 0,
      // downward: Gemini lists no cache-write premium; the recorded step-downs paid back at once (breakEven 0)
      switchCost: (from, to) => ({ breakEvenCalls: to < from ? 0 : null, extraNowUsd: 0, savingPerLaterCallUsd: 0 }),
    });
    if (d.switch) { applyDecision(st, d, t); cur = d.toTier; switches.push({ turn: t, rule: d.rule, to: policy.tiers[cur].name }); }
  }
  let calls = 0, strong = 0, usd = 0;
  // failed calls (stopReason "error" and no tokens billed) are not counted as calls
  for (const u of recs.filter((x) => x.kind === "usage" && !(x.stopReason === "error" && !x.input && !x.cacheRead && !x.output))) {
    const tier = tierAtTurn.get(u.turn) ?? cur;
    const model = policy.tiers[tier].model;
    const p = PRICE[model];
    const inTok = u.input ?? 0, cached = u.cacheRead ?? 0, out = u.output ?? 0;
    usd += (inTok * p.in + cached * p.cached + out * p.out) / 1e6;
    calls++; if (tier > cheap) strong++;
  }
  return { switches, calls, strong, usd };
}

mkdirSync(outDir, { recursive: true });
const rows: string[] = [], recsOut: string[] = [];
const tot = { b: { sw: 0, strong: 0, calls: 0, usd: 0 }, c: { sw: 0, strong: 0, calls: 0, usd: 0 } };
let mismatch = 0;
for (const f of traces) {
  const recs = load(f);
  if (!recs.some((r) => r.kind === "decision")) continue;
  const job = basename(dirname(dirname(dirname(dirname(f)))));
  const recorded = recs.filter((r) => r.kind === "decision" && r.stage === "turn_end" && r.switch && r.applied).map((r) => `${r.turn}:${r.rule}`);
  const b = replay(base, recs), c = replay(changed, recs);
  const same = JSON.stringify(b.switches.map((s) => `${s.turn}:${s.rule}`)) === JSON.stringify(recorded);
  if (!same) mismatch++;
  for (const [k, v] of [["b", b], ["c", c]] as const) { tot[k].sw += v.switches.length; tot[k].strong += v.strong; tot[k].calls += v.calls; tot[k].usd += v.usd; }
  recsOut.push(JSON.stringify({ job, trace: f, recordedSwitches: recorded, base: b, changed: c, baseReproducesRecord: same }));
  rows.push(`| ${job} | ${recorded.length} | ${b.switches.length}${same ? "" : " ⚠"} | ${c.switches.length} | ${b.strong}/${b.calls} | ${c.strong}/${c.calls} | ${b.usd.toFixed(3)} | ${c.usd.toFixed(3)} |`);
}
const pct = (s: number, n: number) => (n ? (100 * s / n).toFixed(1) : "0") + "%";
const summary = [
  `Change: ${change} (committed policy: ${ck} = ${(text.match(new RegExp(`^\\s*${ck}:\\s*(\\S+)`, "m")) ?? [])[1]})`,
  `Traces: ${recsOut.length}; committed policy reproduces the recorded switches in ${recsOut.length - mismatch}/${recsOut.length}`,
  `Switches: ${tot.b.sw} -> ${tot.c.sw}`,
  `Strong-model share of calls: ${pct(tot.b.strong, tot.b.calls)} -> ${pct(tot.c.strong, tot.c.calls)}`,
  `List-price estimate (re-priced recorded tokens): $${tot.b.usd.toFixed(3)} -> $${tot.c.usd.toFixed(3)} (x${(tot.c.usd / tot.b.usd).toFixed(2)})`,
].join("\n");
writeFileSync(join(outDir, "replay.jsonl"), recsOut.join("\n") + "\n");
writeFileSync(join(outDir, "replay.md"), `# Replay output\n\n${summary.split("\n").map((l) => `- ${l}`).join("\n")}\n\n| Job | Recorded switches | Replay, committed | Replay, changed | Strong calls, committed | Strong calls, changed | $ est. committed | $ est. changed |\n|---|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`);
console.log(summary);
