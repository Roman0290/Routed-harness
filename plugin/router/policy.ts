// Policy = the readable rules (policy.yaml). Engines DECIDE nothing about floors or limits:
// they propose a tier, and the policy clamps it (requirement 1: policy separate from engine).
//
// The loader is strict on purpose (incident 1, "the floor that disappeared"): every key must be
// known, every required key present, and every tier name a reference resolves. There are no
// defaults inside the loader, so a renamed key is an error, never a silent default.

import { createHash } from "node:crypto";
import { parseYaml, type YamlValue } from "./miniyaml.ts";

export const KNOWN_SIGNALS = ["tool_error", "failing_tests"] as const;
export type Signal = (typeof KNOWN_SIGNALS)[number];
export const TASK_KINDS = ["code", "review", "plan"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface Tier { name: string; model: string; provider: string }
export interface Floor { name: string; whenTaskKind: TaskKind[]; whenPathPrefix: string[]; minTier: string }
export interface RateLimit { requestsPerMinute: number; requestsPerDay: number; inputTokensPerMinute: number; cooldownAfter429Sec: number; cooldownAfter503Sec: number }

export interface Policy {
  version: 1;
  tiers: Tier[];
  startTier: string;
  floors: Floor[];
  stepUp: { signals: Signal[]; minDistinctSignals: number; withinTurns: number };
  stepDown: { calmTurns: number };
  switching: { requirePayback: boolean; maxBreakevenCalls: number; minTurnsBetweenSwitches: number };
  ceilings: { maxUsdPerTask: number; latencyTargetMs: number };
  offSwitch: { pinnedTier: string };
  rateLimits: Record<string, RateLimit>;
  /** Sub-task routing (a fresh Pi process that gets only a written spec). null = the policy has no
   *  `subtasks:` section, so the sub-task tool refuses every call (never a silent default). */
  subtasks: { startTier: string; maxDepth: number; maxSpecChars: number; timeoutSec: number } | null;
  /** sha256 of the file text, first 12 hex chars: goes into every trace record. */
  hash: string;
}

export class PolicyError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(`invalid policy:\n  - ${problems.join("\n  - ")}`);
    this.problems = problems;
  }
}

type Obj = { [k: string]: YamlValue };

/** Collects every problem instead of stopping at the first, so one run of the loader shows them all. */
class Checker {
  problems: string[] = [];
  fail(path: string, msg: string): void { this.problems.push(`${path}: ${msg}`); }

  /** Check that `v` is a map with exactly the required keys (plus optional ones). */
  map(path: string, v: YamlValue | undefined, required: string[], optional: string[] = []): Obj | undefined {
    if (v === null || typeof v !== "object" || Array.isArray(v)) { this.fail(path, "must be a map of keys"); return undefined; }
    for (const k of Object.keys(v)) {
      if (!required.includes(k) && !optional.includes(k)) {
        this.fail(`${path}.${k}`, `unknown key (allowed: ${[...required, ...optional].join(", ")})`);
      }
    }
    for (const k of required) if (!(k in v)) this.fail(`${path}.${k}`, "missing required key");
    return v as Obj;
  }
  // `undefined` = the key is missing, which map() has already reported: do not report it twice.
  str(path: string, v: YamlValue | undefined): string {
    if (v === undefined) return "";
    if (typeof v !== "string" || !v) { this.fail(path, "must be a non-empty string"); return ""; }
    return v;
  }
  int(path: string, v: YamlValue | undefined, min: number): number {
    if (v === undefined) return min;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min) { this.fail(path, `must be an integer >= ${min}`); return min; }
    return v;
  }
  num(path: string, v: YamlValue | undefined, minExclusive: number): number {
    if (v === undefined) return minExclusive;
    if (typeof v !== "number" || !(v > minExclusive)) { this.fail(path, `must be a number > ${minExclusive}`); return minExclusive; }
    return v;
  }
  bool(path: string, v: YamlValue | undefined): boolean {
    if (v === undefined) return false;
    if (typeof v !== "boolean") { this.fail(path, "must be true or false"); return false; }
    return v;
  }
  list(path: string, v: YamlValue | undefined, nonEmpty = true): YamlValue[] {
    if (v === undefined) return [];
    if (!Array.isArray(v)) { this.fail(path, "must be a list"); return []; }
    if (nonEmpty && v.length === 0) this.fail(path, "must not be empty");
    return v;
  }
  oneOf<T extends string>(path: string, v: YamlValue | undefined, allowed: readonly T[]): T {
    const s = this.str(path, v);
    if (s && !allowed.includes(s as T)) this.fail(path, `"${s}" is not one of: ${allowed.join(", ")}`);
    return s as T;
  }
}

export function parsePolicy(text: string): Policy {
  const c = new Checker();
  let raw: YamlValue;
  try { raw = parseYaml(text); } catch (e) { throw new PolicyError([(e as Error).message]); }

  const top = c.map("policy", raw, ["version", "tiers", "start_tier", "floors", "step_up", "step_down", "switching", "ceilings", "off_switch", "rate_limits"], ["subtasks"]);
  if (!top) throw new PolicyError(c.problems);

  if (top.version !== 1) c.fail("version", `must be 1 (this loader reads version 1), got ${JSON.stringify(top.version)}`);

  const tiers: Tier[] = c.list("tiers", top.tiers).map((t, i) => {
    const p = `tiers[${i}]`;
    const m = c.map(p, t, ["name", "model"]);
    const name = c.str(`${p}.name`, m?.name);
    const model = c.str(`${p}.model`, m?.model);
    const slash = model.indexOf("/");
    if (model && (slash <= 0 || slash === model.length - 1)) c.fail(`${p}.model`, `must be "provider/model-id", got "${model}"`);
    return { name, model, provider: model.slice(0, Math.max(slash, 0)) };
  });
  const names = tiers.map((t) => t.name);
  names.forEach((n, i) => { if (n && names.indexOf(n) !== i) c.fail(`tiers[${i}].name`, `duplicate tier name "${n}"`); });
  const tierRef = (path: string, v: YamlValue | undefined): string => {
    const s = c.str(path, v);
    if (s && !names.includes(s)) c.fail(path, `unknown tier "${s}" (tiers: ${names.join(", ")})`);
    return s;
  };

  const startTier = tierRef("start_tier", top.start_tier);

  const floors: Floor[] = c.list("floors", top.floors, false).map((f, i) => {
    const p = `floors[${i}]`;
    const m = c.map(p, f, ["name", "min_tier"], ["when_task_kind", "when_path_prefix"]);
    const whenTaskKind = m && "when_task_kind" in m ? c.list(`${p}.when_task_kind`, m.when_task_kind).map((k, j) => c.oneOf(`${p}.when_task_kind[${j}]`, k, TASK_KINDS)) : [];
    const whenPathPrefix = m && "when_path_prefix" in m ? c.list(`${p}.when_path_prefix`, m.when_path_prefix).map((k, j) => c.str(`${p}.when_path_prefix[${j}]`, k)) : [];
    if (m && !whenTaskKind.length && !whenPathPrefix.length) c.fail(p, "needs when_task_kind or when_path_prefix (a floor with no condition)");
    return { name: c.str(`${p}.name`, m?.name), whenTaskKind, whenPathPrefix, minTier: tierRef(`${p}.min_tier`, m?.min_tier) };
  });

  const su = c.map("step_up", top.step_up, ["signals", "min_distinct_signals", "within_turns"]);
  const stepUp = {
    signals: c.list("step_up.signals", su?.signals).map((s, i) => c.oneOf(`step_up.signals[${i}]`, s, KNOWN_SIGNALS)),
    minDistinctSignals: c.int("step_up.min_distinct_signals", su?.min_distinct_signals, 1),
    withinTurns: c.int("step_up.within_turns", su?.within_turns, 1),
  };
  if (stepUp.minDistinctSignals > stepUp.signals.length) c.fail("step_up.min_distinct_signals", "is larger than the number of signals listed, so step-up could never happen");

  const sd = c.map("step_down", top.step_down, ["calm_turns"]);
  const stepDown = { calmTurns: c.int("step_down.calm_turns", sd?.calm_turns, 1) };

  const sw = c.map("switching", top.switching, ["require_payback", "max_breakeven_calls", "min_turns_between_switches"]);
  const switching = {
    requirePayback: c.bool("switching.require_payback", sw?.require_payback),
    maxBreakevenCalls: c.int("switching.max_breakeven_calls", sw?.max_breakeven_calls, 0),
    minTurnsBetweenSwitches: c.int("switching.min_turns_between_switches", sw?.min_turns_between_switches, 0),
  };

  const ce = c.map("ceilings", top.ceilings, ["max_usd_per_task", "latency_target_ms"]);
  const ceilings = {
    maxUsdPerTask: c.num("ceilings.max_usd_per_task", ce?.max_usd_per_task, 0),
    latencyTargetMs: c.int("ceilings.latency_target_ms", ce?.latency_target_ms, 1),
  };

  const os = c.map("off_switch", top.off_switch, ["pinned_tier"]);
  const offSwitch = { pinnedTier: tierRef("off_switch.pinned_tier", os?.pinned_tier) };

  let subtasks: Policy["subtasks"] = null;
  if ("subtasks" in top) {
    const st = c.map("subtasks", top.subtasks, ["start_tier", "max_depth", "max_spec_chars", "timeout_sec"]);
    subtasks = {
      startTier: tierRef("subtasks.start_tier", st?.start_tier),
      maxDepth: c.int("subtasks.max_depth", st?.max_depth, 1),
      maxSpecChars: c.int("subtasks.max_spec_chars", st?.max_spec_chars, 200),
      timeoutSec: c.int("subtasks.timeout_sec", st?.timeout_sec, 10),
    };
  }

  const rateLimits: Record<string, RateLimit> = {};
  // Keys are "provider/model" or "provider" (free), each value is strict.
  const rlRaw = top.rate_limits;
  const rl = rlRaw !== null && typeof rlRaw === "object" && !Array.isArray(rlRaw) ? (rlRaw as Obj) : undefined;
  if (!rl) c.fail("rate_limits", "must be a map of provider or provider/model names");
  if (rl) {
    for (const [prov, v] of Object.entries(rl)) {
      const p = `rate_limits.${prov}`;
      const m = c.map(p, v, ["requests_per_minute", "requests_per_day", "input_tokens_per_minute", "cooldown_after_429_sec", "cooldown_after_503_sec"]);
      rateLimits[prov] = {
        requestsPerMinute: c.int(`${p}.requests_per_minute`, m?.requests_per_minute, 1),
        requestsPerDay: c.int(`${p}.requests_per_day`, m?.requests_per_day, 1),
        inputTokensPerMinute: c.int(`${p}.input_tokens_per_minute`, m?.input_tokens_per_minute, 1),
        cooldownAfter429Sec: c.num(`${p}.cooldown_after_429_sec`, m?.cooldown_after_429_sec, 0),
        cooldownAfter503Sec: c.num(`${p}.cooldown_after_503_sec`, m?.cooldown_after_503_sec, 0),
      };
    }
    // Every tier's model needs a limit (its own or its provider's): nothing runs unlimited by omission (incident 2).
    for (const t of tiers) {
      if (t.provider && !rateLimits[t.model] && !rateLimits[t.provider]) c.fail(`rate_limits.${t.provider}`, `missing: tier "${t.name}" (${t.model}) has no limit for its model or its provider`);
    }
  }

  if (c.problems.length) throw new PolicyError(c.problems);
  return {
    version: 1, tiers, startTier, floors, stepUp, stepDown, switching, ceilings, offSwitch, rateLimits, subtasks,
    hash: createHash("sha256").update(text).digest("hex").slice(0, 12),
  };
}

// ---- helpers the engines and the plugin use ----

export function tierIndex(p: Policy, name: string): number {
  const i = p.tiers.findIndex((t) => t.name === name);
  if (i < 0) throw new Error(`unknown tier ${name}`);
  return i;
}

export interface TaskFacts { taskKind?: TaskKind; paths?: string[] }

/** The highest floor that matches, or null. Paths match on a prefix anywhere in the path ("src/payments/x.py" matches "payments/"). */
export function floorFor(p: Policy, facts: TaskFacts): { floor: Floor; tierIndex: number } | null {
  let best: { floor: Floor; tierIndex: number } | null = null;
  for (const f of p.floors) {
    const kindHit = facts.taskKind !== undefined && f.whenTaskKind.includes(facts.taskKind);
    const pathHit = (facts.paths ?? []).some((path) => {
      const norm = path.replace(/\\/g, "/").replace(/^\.?\//, "");
      return f.whenPathPrefix.some((pre) => norm.startsWith(pre) || norm.includes(`/${pre}`));
    });
    if (!kindHit && !pathHit) continue;
    const ti = tierIndex(p, f.minTier);
    if (!best || ti > best.tierIndex) best = { floor: f, tierIndex: ti };
  }
  return best;
}

/** Clamp an engine's proposed tier to the floor. Returns the tier to use and the rule that decided. */
export function applyFloor(p: Policy, proposed: number, facts: TaskFacts): { tierIndex: number; rule: string } {
  const f = floorFor(p, facts);
  if (f && f.tierIndex > proposed) return { tierIndex: f.tierIndex, rule: `floor:${f.floor.name}` };
  return { tierIndex: proposed, rule: "engine" };
}
