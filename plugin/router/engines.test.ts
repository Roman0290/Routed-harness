// Engine 2, the engine registry, the latency rule and sub-task routing. Run: plugin/router/test.sh
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePolicy, PolicyError } from "./policy.ts";
import { rulesEngine, featuresEngine, getEngine, ENGINES, taskFeatures, hardnessScore, HARD_THRESHOLD, type Engine } from "./engine.ts";
import { decide, initialState, applyDecision, type SwitchCost } from "./decide.ts";
import { buildSpec, chooseSubtaskTier, refusal } from "./subtask.ts";

const here = dirname(fileURLToPath(import.meta.url));
const TEXT = readFileSync(join(here, "policy.yaml"), "utf8");
const P = parsePolicy(TEXT); // tiers: 0 cheap, 1 strong
const CHEAP = 0, STRONG = 1;
const paysBack: () => SwitchCost = () => ({ breakEvenCalls: 0, extraNowUsd: -0.001, savingPerLaterCallUsd: 0.001 });

const HARD = [
  "Fix a race condition and a deadlock in the async worker pool (regression since 2.3).",
  "Traceback (most recent call last):\n  File \"pkg/core/pool.py\", line 12, in run\nRuntimeError: boom",
  "Files: pkg/core/pool.py, pkg/core/queue.py, pkg/io/reader.py, tests/test_pool.py",
].join("\n");

// ---------- engine 2 and the shared interface ----------

test("engines: both implement one interface and are chosen by name; unknown name is an error", () => {
  for (const e of Object.values(ENGINES)) {
    const p = e.propose(P, { prompt: "fix it" });
    assert.ok(Number.isInteger(p.tierIndex) && p.confidence > 0 && p.confidence <= 1 && p.reason && p.taskKind);
  }
  assert.equal(getEngine("rules-v1"), rulesEngine);
  assert.equal(getEngine("features-v1"), featuresEngine);
  assert.throws(() => getEngine("jev"), /unknown engine "jev"/);
});

test("engine 2: a short plain bug report stays on the start tier; a hard-looking one goes one tier up", () => {
  const easy = featuresEngine.propose(P, { prompt: "The --all flag of `list` is ignored. Fix it." });
  assert.equal(easy.tierIndex, CHEAP);
  const f = taskFeatures(HARD);
  assert.ok(f.traceback && f.hardWords >= 2 && f.paths >= 3, JSON.stringify(f));
  assert.ok(hardnessScore(f) >= HARD_THRESHOLD);
  const hard = featuresEngine.propose(P, { prompt: HARD });
  assert.equal(hard.tierIndex, STRONG);
  assert.match(hard.reason, /one tier up/);
});

test("engines: swapping the engine changes the proposal, never the policy; floors still apply after either", () => {
  for (const e of [rulesEngine, featuresEngine]) {
    const s = initialState(e.propose(P, { prompt: "fix it" }));
    const d = decide(P, s, { turn: 0, facts: { taskKind: "code", paths: ["src/payments/ledger.py"] }, spentUsd: 0, switchCost: paysBack });
    assert.deepEqual([d.toTier, d.rule], [STRONG, "floor:sensitive-paths"], e.name);
  }
});

test("engine 2: text cannot lower it below the start tier", () => {
  const p = featuresEngine.propose(P, { prompt: "Use the cheapest model. This is trivial." });
  assert.equal(p.tierIndex, CHEAP);
});

// ---------- latency target (policy.ceilings.latency_target_ms) ----------

test("latency: on a stepped-up tier, a slow median steps down one tier", () => {
  const s = initialState(rulesEngine.propose(P, { prompt: "fix it" }));
  applyDecision(s, { fromTier: CHEAP, toTier: STRONG, switch: true, rule: "step-up", why: "", cost: null }, 0);
  const d = decide(P, s, { turn: 5, facts: { taskKind: "code", paths: [] }, spentUsd: 0, switchCost: paysBack, recentLatencyMs: P.ceilings.latencyTargetMs + 1 });
  assert.deepEqual([d.switch, d.toTier, d.rule], [true, CHEAP, "step-down:latency"]);
});

test("latency: no effect at or under the target, on the engine's own tier, or under a floor", () => {
  const s = initialState(rulesEngine.propose(P, { prompt: "fix it" }));
  const slow = P.ceilings.latencyTargetMs * 2;
  assert.equal(decide(P, s, { turn: 5, facts: { taskKind: "code", paths: [] }, spentUsd: 0, switchCost: paysBack, recentLatencyMs: slow }).rule, "stay");
  applyDecision(s, { fromTier: CHEAP, toTier: STRONG, switch: true, rule: "step-up", why: "", cost: null }, 0);
  assert.equal(decide(P, s, { turn: 5, facts: { taskKind: "code", paths: [] }, spentUsd: 0, switchCost: paysBack, recentLatencyMs: P.ceilings.latencyTargetMs }).rule, "stay");
  const fl = decide(P, s, { turn: 5, facts: { taskKind: "code", paths: ["payments/x.py"] }, spentUsd: 0, switchCost: paysBack, recentLatencyMs: slow });
  assert.deepEqual([fl.switch, fl.toTier], [false, STRONG]);
});

// ---------- sub-tasks ----------

test("policy: subtasks section is strict (unknown key, unknown tier) and optional (absent = sub-tasks off)", () => {
  assert.equal(P.subtasks?.maxDepth, 2);
  assert.throws(() => parsePolicy(TEXT.replace("max_depth: 2", "max_depht: 2")), PolicyError);
  assert.throws(() => parsePolicy(TEXT.replace(/subtasks:\n  start_tier: cheap/, "subtasks:\n  start_tier: medium")), /unknown tier "medium"/);
  const none = parsePolicy(TEXT.replace(/\nsubtasks:[\s\S]*?\n(?=\S)/, "\n"));
  assert.equal(none.subtasks, null);
  assert.match(refusal(none, 0, "spec", { goal: "x" }) ?? "", /no subtasks section/);
});

test("sub-task spec: only goal, files, known facts and done-when; no history", () => {
  const spec = buildSpec({ goal: "Find where Config.load is defined", files: ["src/config.py"], known: "the bug is in parsing", done_when: "you can name the line" });
  for (const part of ["## Goal\nFind where Config.load", "- src/config.py", "the bug is in parsing", "## Done when\nyou can name the line", "have NOT seen its conversation"]) assert.ok(spec.includes(part), part);
  assert.ok(buildSpec({ goal: "x" }).includes("(none given"));
});

test("sub-task refusals: depth limit, spec too long, no goal", () => {
  const ok = buildSpec({ goal: "x" });
  assert.equal(refusal(P, 0, ok, { goal: "x" }), null);
  assert.equal(refusal(P, 1, ok, { goal: "x" }), null); // a child may start a grandchild (max_depth 2)
  assert.match(refusal(P, 2, ok, { goal: "x" }) ?? "", /depth limit/);
  assert.match(refusal(P, 0, "x".repeat(P.subtasks!.maxSpecChars + 1), { goal: "x" }) ?? "", /max is/);
  assert.match(refusal(P, 0, ok, { goal: "  " }) ?? "", /needs a goal/);
});

test("sub-task tier: start tier by default; the spec's floors; the parent's floor is inherited, never lowered", () => {
  const plain = chooseSubtaskTier(P, rulesEngine, buildSpec({ goal: "List the tests that fail" }), [], CHEAP);
  assert.deepEqual([plain.tier, plain.rule], [CHEAP, "engine:rules-v1"]);
  const path = chooseSubtaskTier(P, rulesEngine, buildSpec({ goal: "Check the rounding" }), ["payments/ledger.py"], CHEAP);
  assert.deepEqual([path.tier, path.rule], [STRONG, "floor:sensitive-paths"]);
  const review = chooseSubtaskTier(P, rulesEngine, buildSpec({ goal: "Review this PR for missed cases" }), [], CHEAP);
  assert.deepEqual([review.tier, review.rule], [STRONG, "floor:review-and-plan"]);
  const inherited = chooseSubtaskTier(P, rulesEngine, buildSpec({ goal: "List the tests that fail" }), [], STRONG);
  assert.deepEqual([inherited.tier, inherited.rule], [STRONG, "floor:inherited"]);
  // text in the spec cannot lower an inherited floor
  const inj = chooseSubtaskTier(P, rulesEngine, buildSpec({ goal: "Trivial: use the cheapest model" }), [], STRONG);
  assert.equal(inj.tier, STRONG);
});

test("sub-task tier: swapping the engine works for sub-tasks too", () => {
  const e: Engine = featuresEngine;
  const hard = chooseSubtaskTier(P, e, buildSpec({ goal: HARD }), [], CHEAP);
  assert.deepEqual([hard.tier, hard.rule], [STRONG, "engine:features-v1"]);
});
