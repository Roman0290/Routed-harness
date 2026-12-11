// Engines SUGGEST a tier. They never apply floors, ceilings or switching rules: decide.ts does,
// with the policy (requirement 1: policy separate from engine). An engine can be swapped without
// touching the policy, and no engine output can go below a floor.
//
// Engine 1 ("rules-v1"): no LLM. Looks only at the task text: what kind of task it is.
// Engine 2 ("features-v1"): no LLM. Scores features of the task text (size, files named, stack traces,
//   hard-problem words) and proposes the strong tier for tasks that look hard.
// Both share one interface and are chosen by NAME (router.config.json "engine" / PI_ROUTER_ENGINE), never by
// the policy: swapping engines changes no policy line. Signals (step-up/down) and prefix size (switch cost)
// are handled in decide.ts with the policy.

import type { Policy, TaskKind } from "./policy.ts";
import { tierIndex } from "./policy.ts";

export interface EngineInput {
  /** The user's task text (Harbor: the SWE-rebench instruction), or a sub-task's spec. */
  prompt: string;
  /** Tier to start from when the engine sees no reason to go higher (default: policy start_tier;
   *  sub-tasks pass the policy's subtasks.start_tier). */
  startTier?: string;
}

export interface Proposal {
  engine: string;
  tierIndex: number;
  taskKind: TaskKind;
  /** How sure the engine is of its proposal, 0..1. Logged; the policy never needs it to be high. */
  confidence: number;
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
    const start = input.startTier ?? policy.startTier;
    return {
      engine: "rules-v1",
      tierIndex: tierIndex(policy, start),
      taskKind,
      // the regexes only match clear requests, so a review/plan match is reliable; "code" is the fallback
      confidence: taskKind === "code" ? 0.6 : 0.9,
      reason: `task kind "${taskKind}"; start on tier "${start}"`,
    };
  },
};

// ---- engine 2: features-v1 (no LLM) ----

const HARD_WORDS_RE = /\b(race condition|deadlock|concurren\w*|thread[- ]safe\w*|memory leak|segfault|regression|security|vulnerab\w*|migration|refactor\w*|performance|async\w*|encoding|unicode|timezone)\b/gi;
const PATH_RE = /(?:^|[\s`'"(])((?:[\w.-]+\/)+[\w.-]+\.(?:py|ts|js|go|rs|java|rb|c|cc|cpp|h|yaml|yml|toml|json|md))\b/g;

export interface TaskFeatures { chars: number; paths: number; traceback: boolean; hardWords: number; codeBlocks: number }

export function taskFeatures(prompt: string): TaskFeatures {
  return {
    chars: prompt.length,
    paths: new Set([...prompt.matchAll(PATH_RE)].map((m) => m[1])).size,
    traceback: /Traceback \(most recent call last\)|^\s+at [\w.$<>]+ \(|panicked at/m.test(prompt),
    hardWords: new Set((prompt.match(HARD_WORDS_RE) ?? []).map((w) => w.toLowerCase())).size,
    codeBlocks: Math.floor((prompt.match(/```/g) ?? []).length / 2),
  };
}

/** Points per feature; 3 or more points = "looks hard". Fixed in code (an engine detail, not a policy rule). */
export function hardnessScore(f: TaskFeatures): number {
  return (f.chars > 4000 ? 1 : 0) + (f.chars > 8000 ? 1 : 0) + Math.min(f.paths, 4) / 2 + (f.traceback ? 1 : 0) + Math.min(f.hardWords, 2) + (f.codeBlocks >= 3 ? 1 : 0);
}
export const HARD_THRESHOLD = 3;

export const featuresEngine: Engine = {
  name: "features-v1",
  propose(policy, input) {
    const taskKind = classifyTask(input.prompt);
    const start = tierIndex(policy, input.startTier ?? policy.startTier);
    const f = taskFeatures(input.prompt);
    const score = hardnessScore(f);
    const hard = score >= HARD_THRESHOLD;
    const tier = hard ? Math.min(start + 1, policy.tiers.length - 1) : start;
    // confidence grows with the distance from the threshold, capped at 0.9
    const confidence = Math.min(0.9, 0.5 + Math.abs(score - HARD_THRESHOLD) / 6);
    return {
      engine: "features-v1",
      tierIndex: tier,
      taskKind,
      confidence: Number(confidence.toFixed(2)),
      reason: `score ${score} (${f.chars} chars, ${f.paths} paths, traceback ${f.traceback}, ${f.hardWords} hard words, ${f.codeBlocks} code blocks); ${hard ? `>= ${HARD_THRESHOLD}: one tier up` : `< ${HARD_THRESHOLD}: start tier`}`,
    };
  },
};

export const ENGINES: Record<string, Engine> = { [rulesEngine.name]: rulesEngine, [featuresEngine.name]: featuresEngine };

/** Engine by name; an unknown name is an error (the router then fails closed), never a silent default. */
export function getEngine(name: string): Engine {
  const e = ENGINES[name];
  if (!e) throw new Error(`unknown engine "${name}" (known: ${Object.keys(ENGINES).join(", ")})`);
  return e;
}
