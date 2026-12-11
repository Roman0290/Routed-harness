// Engines SUGGEST a tier. They never apply floors, ceilings or switching rules: decide.ts does,
// with the policy (requirement 1: policy separate from engine). An engine can be swapped without
// touching the policy, and no engine output can go below a floor.
//
// Engine 1 ("rules-v1"): no LLM. Looks only at the task text: what kind of task it is.
// Signals (step-up/down) and prefix size (switch cost) are handled in decide.ts with the policy.

import type { Policy, TaskKind } from "./policy.ts";
import { tierIndex } from "./policy.ts";

export interface EngineInput {
  /** The user's task text (Harbor: the SWE-rebench instruction). */
  prompt: string;
}

export interface Proposal {
  engine: string;
  tierIndex: number;
  taskKind: TaskKind;
  reason: string;
}

export interface Engine {
  name: string;
  propose(policy: Policy, input: EngineInput): Proposal;
}

// Only clear requests count: "review this PR", "write a plan". A bug report that says
// "I plan to..." or "after review" must stay "code" (checked in engine.test.ts).
const REVIEW_RE = /^\s*(please\s+)?(review|code[- ]review)\b|\breview (this|the|my|these) (pr|pull request|change|changes|diff|patch|code)\b/im;
const PLAN_RE = /^\s*(please\s+)?(plan|design)\b|\b(write|make|draft|propose) (a|an|the) (plan|design|implementation plan)\b/im;

export function classifyTask(prompt: string): TaskKind {
  if (REVIEW_RE.test(prompt)) return "review";
  if (PLAN_RE.test(prompt)) return "plan";
  return "code";
}

export const rulesEngine: Engine = {
  name: "rules-v1",
  propose(policy, input) {
    const taskKind = classifyTask(input.prompt);
    return {
      engine: "rules-v1",
      tierIndex: tierIndex(policy, policy.startTier),
      taskKind,
      reason: `task kind "${taskKind}"; start on the policy's start tier "${policy.startTier}"`,
    };
  },
};
