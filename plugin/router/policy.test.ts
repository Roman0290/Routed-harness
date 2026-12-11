// Run: plugin/router/test.sh   (node --test in the pi-sandbox container, Node 24 strips TS types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml, YamlError } from "./miniyaml.ts";
import { parsePolicy, PolicyError, floorFor, applyFloor, tierIndex } from "./policy.ts";

const here = dirname(fileURLToPath(import.meta.url));
const shipped = readFileSync(join(here, "policy.yaml"), "utf8");

function problems(text: string): string[] {
  try { parsePolicy(text); } catch (e) { if (e instanceof PolicyError) return e.problems; throw e; }
  assert.fail("expected the policy to be rejected");
}

// ---------- miniyaml ----------

test("yaml: maps, lists, list of maps, inline lists, scalars, comments", () => {
  const v = parseYaml(`
a: 1        # comment
b: hello world
c: "quoted # not a comment"
d: [x, 'y z', 3]
e:
  - one
  - k: v
    n: 2.5
f:
- t
g: true
h: ~
m: openrouter/recursive/flint-v1.1:free
`);
  assert.deepEqual(v, {
    a: 1, b: "hello world", c: "quoted # not a comment", d: ["x", "y z", 3],
    e: ["one", { k: "v", n: 2.5 }], f: ["t"], g: true, h: null, m: "openrouter/recursive/flint-v1.1:free",
  });
});

for (const [name, text] of [
  ["duplicate key", "a: 1\na: 2\n"],
  ["tab indent", "a:\n\tb: 1\n"],
  ["anchor", "a: &x 1\n"],
  ["multi-line string", "a: |\n  text\n"],
  ["inline map", "a: { b: 1 }\n"],
  ["yes/no boolean", "a: yes\n"],
  ["bad indentation", "a:\n  b: 1\n    c: 2\n"],
  ["unclosed quote", 'a: "x\n'],
  ["unclear number", "a: 1e3\n"],
] as const) {
  test(`yaml: rejects ${name}`, () => assert.throws(() => parseYaml(text), YamlError));
}

// ---------- strict policy loader ----------

test("policy: the shipped policy.yaml loads", () => {
  const p = parsePolicy(shipped);
  assert.deepEqual(p.tiers.map((t) => t.name), ["cheap", "strong"]);
  assert.match(p.hash, /^[0-9a-f]{12}$/);
});

test("policy: floors put review/plan tasks and payments/ + auth/ paths on the strong tier (shipped policy)", () => {
  const p = parsePolicy(shipped);
  const strong = tierIndex(p, "strong");
  for (const taskKind of ["review", "plan"] as const) assert.equal(floorFor(p, { taskKind })?.tierIndex, strong, taskKind);
  for (const path of ["payments/charge.py", "src/payments/x.py", "./auth/login.ts", "app/auth/token.go"]) {
    assert.equal(floorFor(p, { taskKind: "code", paths: [path] })?.tierIndex, strong, path);
  }
  assert.equal(floorFor(p, { taskKind: "code", paths: ["src/payment_utils.py", "docs/authors.md"] }), null);
  // The engine proposes cheap; the floor wins.
  assert.deepEqual(applyFloor(p, 0, { taskKind: "review" }), { tierIndex: strong, rule: "floor:review-and-plan" });
  assert.deepEqual(applyFloor(p, 0, { taskKind: "code" }), { tierIndex: 0, rule: "engine" });
});

test("policy: INCIDENT 1 replay: renaming a floor key fails loudly instead of falling back", () => {
  const renamed = shipped.replace("    min_tier: strong\n  - name: sensitive-paths", "    minimum_tier: strong\n  - name: sensitive-paths");
  assert.notEqual(renamed, shipped);
  const ps = problems(renamed);
  assert.ok(ps.some((x) => x.includes("floors[0].minimum_tier: unknown key")), ps.join("\n"));
  assert.ok(ps.some((x) => x.includes("floors[0].min_tier: missing required key")), ps.join("\n"));
});

test("policy: unknown top-level key, missing section, wrong version", () => {
  let ps = problems(shipped + "\nexperimental: true\n");
  assert.ok(ps.some((x) => x.startsWith("policy.experimental: unknown key")));
  ps = problems(shipped.replace(/^step_down:\n  calm_turns: 4\n/m, ""));
  assert.ok(ps.some((x) => x === "policy.step_down: missing required key"), ps.join("\n"));
  ps = problems(shipped.replace("version: 1", "version: 2"));
  assert.ok(ps.some((x) => x.startsWith("version:")));
});

test("policy: tier references must resolve", () => {
  const ps = problems(shipped.replace("pinned_tier: strong", "pinned_tier: frontier").replace("start_tier: cheap", "start_tier: Cheap"));
  assert.ok(ps.some((x) => x.includes('off_switch.pinned_tier: unknown tier "frontier"')));
  assert.ok(ps.some((x) => x.includes('start_tier: unknown tier "Cheap"')));
});

test("policy: every tier's model needs a rate limit, its own or its provider's (nothing unlimited by omission)", () => {
  let ps = problems(shipped.replace("model: google/gemini-4-hydrogen", "model: anthropic/claude-x"));
  assert.ok(ps.some((x) => x.startsWith("rate_limits.anthropic: missing")), ps.join("\n"));
  // a Google model with no entry of its own, and no plain "google" entry, is also rejected
  ps = problems(shipped.replace("model: google/gemini-4-hydrogen", "model: google/gemini-9-unlisted"));
  assert.ok(ps.some((x) => x.startsWith("rate_limits.google: missing")), ps.join("\n"));
  // the shipped policy limits Hydrogen to its free-tier 5/min, 20/day
  assert.deepEqual(parsePolicy(shipped).rateLimits["google/gemini-4-hydrogen"], { requestsPerMinute: 5, requestsPerDay: 20, inputTokensPerMinute: 225000, cooldownAfter429Sec: 30, cooldownAfter503Sec: 10 });
});

test("policy: bad values are each reported", () => {
  const ps = problems(shipped
    .replace("signals: [tool_error, failing_tests]", "signals: [tool_error, flaky_vibes]")
    .replace("require_payback: true", 'require_payback: "true"')
    .replace("requests_per_minute: 15", "requests_per_minute: 0")
    .replace("when_task_kind: [review, plan]", "when_task_kind: [review, design]"));
  for (const want of ["step_up.signals[1]", "switching.require_payback", "rate_limits.google/gemini-3.5-flash-lite.requests_per_minute", "floors[0].when_task_kind[1]"]) {
    assert.ok(ps.some((x) => x.startsWith(want)), `${want} not reported in:\n${ps.join("\n")}`);
  }
});

test("policy: step-up that could never fire is rejected", () => {
  const ps = problems(shipped.replace("min_distinct_signals: 2", "min_distinct_signals: 3"));
  assert.ok(ps.some((x) => x.startsWith("step_up.min_distinct_signals")));
});

test("policy: a floor with no condition is rejected", () => {
  const ps = problems(shipped.replace("    when_path_prefix: [payments/, auth/]\n", ""));
  assert.ok(ps.some((x) => x.startsWith("floors[1]: needs when_task_kind")), ps.join("\n"));
});
