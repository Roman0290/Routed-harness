// Run: plugin/router/test.sh
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePolicy } from "./policy.ts";
import { rulesEngine, classifyTask } from "./engine.ts";
import { decide, initialState, recordTurn, applyDecision, toolSignals, toolPaths, type SwitchCost } from "./decide.ts";

const here = dirname(fileURLToPath(import.meta.url));
const P = parsePolicy(readFileSync(join(here, "policy.yaml"), "utf8")); // tiers: 0 cheap, 1 strong
const CHEAP = 0, STRONG = 1;
const paysBack: () => SwitchCost = () => ({ breakEvenCalls: 2, extraNowUsd: 0.01, savingPerLaterCallUsd: 0.005 });
const never: () => SwitchCost = () => ({ breakEvenCalls: null, extraNowUsd: 0.05, savingPerLaterCallUsd: -0.001 });
const input = (turn: number, over: Partial<Parameters<typeof decide>[2]> = {}) =>
  ({ turn, facts: { taskKind: "code" as const, paths: [] }, spentUsd: 0, switchCost: paysBack, ...over });
const start = (prompt = "Fix the bug in parser.py") => initialState(rulesEngine.propose(P, { prompt }));

// ---------- engine 1 ----------

test("engine: task kinds; bug reports that only mention 'plan' or 'review' stay code", () => {
  assert.equal(classifyTask("Please review this PR for security problems"), "review");
  assert.equal(classifyTask("Write a plan for migrating the auth service"), "plan");
  assert.equal(classifyTask("Fix: parser crashes. I plan to use it in CI; after review of the docs I found..."), "code");
  assert.equal(classifyTask("The `review` command of our CLI ignores --all"), "code");
});

test("engine: proposes the policy's start tier", () => {
  assert.equal(rulesEngine.propose(P, { prompt: "fix it" }).tierIndex, CHEAP);
});

// ---------- rules ----------

test("rule: stay when nothing happens", () => {
  const d = decide(P, start(), input(0));
  assert.deepEqual([d.switch, d.rule], [false, "stay"]);
});

test("rule: step-up needs TWO DIFFERENT signals within 3 turns, not one signal twice", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error"]); recordTurn(s, 1, ["tool_error"]);
  assert.equal(decide(P, s, input(1)).rule, "stay");
  recordTurn(s, 2, ["failing_tests"]);
  const d = decide(P, s, input(2));
  assert.deepEqual([d.switch, d.toTier, d.rule], [true, STRONG, "step-up"]);
});

test("rule: signals older than within_turns do not count", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error"]); recordTurn(s, 1, []); recordTurn(s, 2, []); recordTurn(s, 3, ["failing_tests"]);
  assert.equal(decide(P, s, input(3)).rule, "stay");
});

test("rule: step-up is quality: allowed even though it never pays back in money", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  const d = decide(P, s, input(0, { switchCost: never }));
  assert.deepEqual([d.switch, d.rule], [true, "step-up"]);
});

test("rule: step-down after 4 calm turns, only if the switch pays back", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  applyDecision(s, decide(P, s, input(0)), 0);
  assert.equal(s.tier, STRONG);
  for (let t = 1; t <= 4; t++) recordTurn(s, t, []);
  assert.equal(decide(P, s, input(4, { switchCost: never })).rule, "no-switch:no-payback");
  const d = decide(P, s, input(4));
  assert.deepEqual([d.switch, d.toTier, d.rule], [true, CHEAP, "step-down"]);
});

test("rule: never step down below the engine's tier", () => {
  const s = start();
  for (let t = 0; t < 10; t++) recordTurn(s, t, []);
  assert.equal(decide(P, s, input(9)).rule, "stay");
});

test("rule: too soon after a switch holds a step-down", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  applyDecision(s, decide(P, s, input(0)), 0);
  s.calmTurns = 10; // pretend calm
  assert.equal(decide(P, s, input(1)).rule, "no-switch:too-soon");
  assert.equal(decide(P, s, input(2)).rule, "step-down");
});

test("rule: a floor raises the tier at once, even right after a switch and even if it never pays back", () => {
  const s = start();
  s.lastSwitchTurn = 3;
  const d = decide(P, s, input(3, { facts: { taskKind: "code", paths: ["src/payments/charge.py"] }, switchCost: never }));
  assert.deepEqual([d.switch, d.toTier, d.rule], [true, STRONG, "floor:sensitive-paths"]);
});

test("rule: a floor blocks a step-down", () => {
  const s = start("Please review this PR");
  s.tier = STRONG; s.calmTurns = 10;
  const d = decide(P, s, input(5, { facts: { taskKind: "review", paths: [] } }));
  assert.deepEqual([d.switch, d.rule], [false, "floor:review-and-plan"]);
});

test("rule: ceiling stops a step-up, but not a floor", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  assert.equal(decide(P, s, input(0, { spentUsd: 5 })).rule, "ceiling");
  assert.equal(decide(P, s, input(0, { spentUsd: 5, facts: { taskKind: "code", paths: ["auth/x.py"] } })).rule, "floor:sensitive-paths");
});

test("rule: off switch pins the policy's tier and wins over everything", () => {
  const s = start();
  s.pinned = true;
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  const d = decide(P, s, input(0));
  assert.deepEqual([d.toTier, d.rule], [STRONG, "off-switch"]);
});

// ---------- signals from real-looking tool output ----------

const PYTEST_FAIL = "test/test_x.py::test_a FAILED\n=========================== short test summary info ============================\nFAILED test/test_x.py::test_a - AssertionError\n========================= 1 failed, 23 passed in 0.23s =========================";

test("signals: failing tests BEFORE any edit = reproducing the bug, not a signal; no double count", () => {
  assert.deepEqual(toolSignals("bash", true, PYTEST_FAIL, 0), []);
  assert.deepEqual(toolSignals("bash", true, PYTEST_FAIL, 1), ["failing_tests"]);
  assert.deepEqual(toolSignals("bash", true, "bash: poetry: command not found", 1), ["tool_error"]);
  assert.deepEqual(toolSignals("bash", false, "===== 24 passed in 0.2s =====", 1), []);
  assert.deepEqual(toolSignals("edit", true, "Could not find the exact text", 0), ["tool_error"]);
});

test("paths: from tool args and from bash commands", () => {
  assert.deepEqual(toolPaths("edit", { path: "sql_metadata/parser.py" }), ["sql_metadata/parser.py"]);
  assert.deepEqual(toolPaths("bash", { command: "cd /testbed && pytest test/test_getting_columns.py -x" }), ["test/test_getting_columns.py"]);
  assert.deepEqual(toolPaths("bash", { command: "grep -rn token auth/ src/payments/api.py" }), ["auth/", "src/payments/api.py"]);
  assert.deepEqual(toolPaths("bash", { command: "git status" }), []);
});

test("quota: no step-up to a model with no daily requests left; a floor that cannot be met is logged", () => {
  const s = start();
  recordTurn(s, 0, ["tool_error", "failing_tests"]);
  const noStrong = (t: number) => t !== STRONG;
  assert.equal(decide(P, s, input(0, { available: noStrong })).rule, "no-switch:daily-quota");
  const d = decide(P, start(), input(0, { available: noStrong, facts: { taskKind: "code", paths: ["auth/a.py"] } }));
  assert.deepEqual([d.switch, d.rule], [false, "no-switch:daily-quota"]);
  assert.match(d.why, /FLOOR NOT MET/);
});

test("quota: the current model runs out -> move to the highest tier with budget left", () => {
  const s = start();
  s.tier = STRONG;
  const d = decide(P, s, input(5, { available: (t: number) => t !== STRONG }));
  assert.deepEqual([d.switch, d.toTier, d.rule], [true, CHEAP, "quota-exhausted"]);
});
