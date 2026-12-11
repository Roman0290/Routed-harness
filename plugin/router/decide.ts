// The decision step: engine proposal + policy -> which tier the NEXT call runs on.
// Pure (no Pi imports), so every rule is unit-tested in decide.test.ts.
//
// Order of rules (first match decides the target; later checks can only hold a cost-saving switch):
//   1. off switch      -> pinned tier, always.
//   2. step-up         -> one tier up after >= min_distinct_signals DIFFERENT signals in the last within_turns turns.
//   3. step-down       -> one tier down after calm_turns turns without any signal (never below the engine's tier).
//   3b. latency        -> one tier down when the median of the last 3 calls is slower than latency_target_ms
//                         and the router is above the engine's tier (a step-up must not make the agent too slow).
//   4. floor           -> raise to the floor's tier (task kind or a touched path). Never held back by 5-7.
//   5. ceiling         -> once spend >= max_usd_per_task, no step-up beyond the floor (cost cap).
//   6. too soon        -> hold a non-floor switch if the last switch was < min_turns_between_switches ago.
//   7. payback         -> hold a DOWNWARD switch unless pricing.ts says it pays back within max_breakeven_calls.
// Daily quota (free tier, not a policy rule but a hard limit): a tier whose model has no requests left
// today is never switched TO (rule "no-switch:daily-quota"), and if the CURRENT tier runs out the router
// moves to the highest tier that still has budget (rule "quota-exhausted"), even below a floor, logged loudly.
// Upward switches (step-up, floor) are for quality: they cost more by design, so 7 does not apply;
// their estimated extra cost is still logged.

import type { Policy, Signal, TaskFacts } from "./policy.ts";
import { applyFloor } from "./policy.ts";
import type { Proposal } from "./engine.ts";

export interface RouterState {
  tier: number;
  engineTier: number;
  pinned: boolean;
  lastSwitchTurn: number | null;
  calmTurns: number;
  /** Signals seen, with the turn they happened in. Cleared after a step-up. */
  signals: { turn: number; signal: Signal }[];
}

export function initialState(p: Proposal): RouterState {
  return { tier: p.tierIndex, engineTier: p.tierIndex, pinned: false, lastSwitchTurn: null, calmTurns: 0, signals: [] };
}

export interface SwitchCost { breakEvenCalls: number | null; extraNowUsd: number; savingPerLaterCallUsd: number }

export interface DecideInput {
  turn: number;
  facts: TaskFacts;
  spentUsd: number;
  /** Price of moving from the current tier to `to` (pricing.ts), or null if unknown. */
  switchCost: (from: number, to: number) => SwitchCost | null;
  /** Does this tier's model still have daily budget? Omitted = always. */
  available?: (tier: number) => boolean;
  /** Median latency (ms) of the last 3 successful calls on the current tier; null/omitted = not known yet. */
  recentLatencyMs?: number | null;
}

export interface Decision {
  fromTier: number;
  toTier: number;
  switch: boolean;
  /** The policy rule that decided, e.g. "step-up", "floor:sensitive-paths", "no-switch:no-payback". */
  rule: string;
  why: string;
  cost: SwitchCost | null;
}

export function distinctRecentSignals(p: Policy, s: RouterState, turn: number): Signal[] {
  const from = turn - p.stepUp.withinTurns + 1;
  return [...new Set(s.signals.filter((x) => x.turn >= from && p.stepUp.signals.includes(x.signal)).map((x) => x.signal))];
}

/** Record the signals of one finished turn (empty list = a calm turn). */
export function recordTurn(s: RouterState, turn: number, signals: Signal[]): void {
  for (const sig of signals) s.signals.push({ turn, signal: sig });
  s.calmTurns = signals.length ? 0 : s.calmTurns + 1;
}

export function decide(p: Policy, s: RouterState, x: DecideInput): Decision {
  const top = p.tiers.length - 1;
  const from = s.tier;
  const done = (to: number, rule: string, why: string, cost: SwitchCost | null = null): Decision =>
    ({ fromTier: from, toTier: to, switch: to !== from, rule, why, cost });

  // 1. off switch
  if (s.pinned) {
    const pin = p.tiers.findIndex((t) => t.name === p.offSwitch.pinnedTier);
    return done(pin, "off-switch", `router is off: pinned to "${p.offSwitch.pinnedTier}"`);
  }

  const avail = x.available ?? (() => true);
  // quota: the current model ran out today -> highest tier that still has budget
  if (!avail(from)) {
    let alt = -1;
    for (let i = top; i >= 0; i--) if (i !== from && avail(i)) { alt = i; break; }
    if (alt >= 0) return done(alt, "quota-exhausted", `"${p.tiers[from].name}" (${p.tiers[from].model}) has no daily requests left; moving to "${p.tiers[alt].name}"`);
    return done(from, "quota-exhausted", "no tier has daily requests left; expect 429s");
  }

  // 2-3. step-up / step-down / stay
  let target = from, rule = "stay", why = "no rule asks for a change";
  const recent = distinctRecentSignals(p, s, x.turn);
  if (recent.length >= p.stepUp.minDistinctSignals && from < top) {
    target = from + 1; rule = "step-up"; why = `${recent.length} different signals in the last ${p.stepUp.withinTurns} turns: ${recent.join(", ")}`;
  } else if (s.calmTurns >= p.stepDown.calmTurns && from > s.engineTier) {
    target = from - 1; rule = "step-down"; why = `${s.calmTurns} calm turns in a row`;
  } else if (x.recentLatencyMs != null && x.recentLatencyMs > p.ceilings.latencyTargetMs && from > s.engineTier) {
    target = from - 1; rule = "step-down:latency"; why = `median latency of the last calls ${Math.round(x.recentLatencyMs)} ms > target ${p.ceilings.latencyTargetMs} ms`;
  }

  // 5. ceiling: over budget, do not climb (a floor below still applies)
  if (target > from && x.spentUsd >= p.ceilings.maxUsdPerTask) {
    target = from; rule = "ceiling"; why = `spent $${x.spentUsd.toFixed(4)} >= ceiling $${p.ceilings.maxUsdPerTask}: no step-up`;
  }

  // 4. floor (after the ceiling: a floor is never given up for cost)
  const fl = applyFloor(p, target, x.facts);
  if (fl.rule !== "engine") {
    target = fl.tierIndex; rule = fl.rule; why = `floor: ${fl.rule.slice(6)} needs tier "${p.tiers[target].name}" or higher`;
    if (target !== from && !avail(target)) return done(from, "no-switch:daily-quota", `${why}, but ${p.tiers[target].model} has no daily requests left: FLOOR NOT MET`);
    return done(target, rule, why, target !== from ? x.switchCost(from, target) : null);
  }
  if (target === from) return done(from, rule, why);
  if (!avail(target)) return done(from, "no-switch:daily-quota", `${rule} wanted "${p.tiers[target].name}", but ${p.tiers[target].model} has no daily requests left`);

  // 6. too soon since the last switch
  if (s.lastSwitchTurn !== null && x.turn - s.lastSwitchTurn < p.switching.minTurnsBetweenSwitches) {
    return done(from, "no-switch:too-soon", `${rule} wanted "${p.tiers[target].name}", but the last switch was ${x.turn - s.lastSwitchTurn} turn(s) ago (min ${p.switching.minTurnsBetweenSwitches})`);
  }

  const cost = x.switchCost(from, target);
  // 7. payback, for cost-saving (downward) switches only
  if (target < from && p.switching.requirePayback) {
    const be = cost?.breakEvenCalls;
    if (be === null || be === undefined || be > p.switching.maxBreakevenCalls) {
      return done(from, "no-switch:no-payback", `${rule} wanted "${p.tiers[target].name}", but the switch pays back after ${be ?? "never/unknown"} calls (max ${p.switching.maxBreakevenCalls})`, cost);
    }
  }
  return done(target, rule, why, cost);
}

/** Apply a decision to the state (call it only when the switch was really made, or in observe mode to simulate). */
export function applyDecision(s: RouterState, d: Decision, turn: number): void {
  if (!d.switch) return;
  if (d.rule === "step-up") s.signals = [];
  s.tier = d.toTier;
  s.lastSwitchTurn = turn;
  s.calmTurns = 0;
}

// ---- signals from tool results ----

/** pytest / unittest summary lines that mean tests are failing. */
const FAILING_TESTS_RE = /\b\d+ failed\b|^FAILED |^=+ ERRORS =+|\bERROR collecting\b|^FAILED \(failures=\d+/m;

export function toolSignals(toolName: string, isError: boolean, resultText: string, editsSoFar: number): Signal[] {
  const failing = toolName === "bash" && FAILING_TESTS_RE.test(resultText);
  const out: Signal[] = [];
  // Failing tests BEFORE any edit = the agent reproducing the bug, which is expected: not a signal.
  if (failing && editsSoFar > 0) out.push("failing_tests");
  // A bash command that failed only because tests failed is not counted twice.
  if (isError && !failing) out.push("tool_error");
  return out;
}

/** File paths a tool call touches (for path floors). */
export function toolPaths(toolName: string, args: any): string[] {
  if (!args || typeof args !== "object") return [];
  if (typeof args.path === "string") return [args.path];
  if (toolName === "bash" && typeof args.command === "string") {
    return [...args.command.matchAll(/(?:^|[\s'"=])((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]*)+)/g)].map((m) => m[1]);
  }
  return [];
}
