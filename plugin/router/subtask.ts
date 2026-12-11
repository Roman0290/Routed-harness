// Sub-task routing (requirement 4, second level): hand a piece of work to a FRESH Pi process with a
// written spec instead of the full history.
//
// Context rules (how a child is kept separate from its parent, at any depth):
//   - The child is a separate `pi --mode json -p --no-session` process (as in Pi's own subagent example).
//     It shares no memory, no session file and no history with its parent. Its ONLY input is the spec below.
//   - The child loads this same router as a fresh instance: its own RouterState, signals, turn counter,
//     limiter, receipt and trace file (trace record "plugin_loaded" carries depth and parent session).
//   - What the child inherits is the SAFETY rules only: the parent's floor (a parent that touched payments/
//     makes the child start on the floor tier too) and the remaining cost ceiling.
//   - Depth: PI_ROUTER_DEPTH counts levels (task = 0). A call at depth >= subtasks.max_depth is refused, so
//     a grandchild can exist (max_depth 2) but not an endless chain.
//   - The parent gets back only the child's final answer (capped), never the child's history.
// Pure parts (spec, tier choice) are unit-tested in subtask.test.ts; runChild() is checked live in
// tests/subtask-live (fake model server).

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { Policy, TaskKind } from "./policy.ts";
import { applyFloor, tierIndex } from "./policy.ts";
import type { Engine } from "./engine.ts";

export interface SubtaskParams {
  goal: string;
  files?: string[];
  known?: string;
  done_when?: string;
}

/** The written spec: the only context a child gets. Same fields every time, so it is short and checkable. */
export function buildSpec(p: SubtaskParams): string {
  const files = (p.files ?? []).filter((f) => typeof f === "string" && f.trim());
  return [
    "You are working on a sub-task handed to you by another agent. You have NOT seen its conversation;",
    "everything you need is below. Work in the current directory. When done, answer with a short summary",
    "of what you found or changed (files, commands, results).",
    "",
    `## Goal\n${p.goal.trim()}`,
    `## Files that matter\n${files.length ? files.map((f) => `- ${f}`).join("\n") : "- (none given: find them yourself)"}`,
    `## Already known (do not rediscover)\n${p.known?.trim() || "(nothing)"}`,
    `## Done when\n${p.done_when?.trim() || "the goal is met; report what you did"}`,
  ].join("\n");
}

export interface SubtaskChoice {
  tier: number;
  rule: string;
  why: string;
  taskKind: TaskKind;
  engineTier: number;
  confidence: number;
}

/**
 * Tier for a sub-task: the engine proposes from the spec (starting at subtasks.start_tier); then the
 * floors apply to the spec's task kind and files AND to the parent's floor (inherited, never lowered).
 */
export function chooseSubtaskTier(policy: Policy, engine: Engine, spec: string, files: string[], parentFloorTier: number): SubtaskChoice {
  const st = policy.subtasks!;
  const prop = engine.propose(policy, { prompt: spec, startTier: st.startTier });
  const fl = applyFloor(policy, prop.tierIndex, { taskKind: prop.taskKind, paths: files });
  let tier = fl.tierIndex, rule = fl.rule === "engine" ? `engine:${prop.engine}` : fl.rule;
  let why = fl.rule === "engine" ? prop.reason : `floor ${fl.rule.slice(6)} on the spec`;
  if (parentFloorTier > tier) {
    tier = parentFloorTier; rule = "floor:inherited";
    why = `the parent task is under a floor that needs tier "${policy.tiers[tier].name}"; a sub-task cannot go below it`;
  }
  return { tier, rule, why, taskKind: prop.taskKind, engineTier: prop.tierIndex, confidence: prop.confidence };
}

/** Refuse before spawning anything: no policy section, too deep, spec too long, or no goal. */
export function refusal(policy: Policy | null, depth: number, spec: string, p: SubtaskParams): string | null {
  if (!policy) return "router policy is invalid: sub-tasks are off";
  if (!policy.subtasks) return "the policy has no subtasks section: sub-tasks are off";
  if (!p.goal || !p.goal.trim()) return "a sub-task needs a goal";
  if (depth >= policy.subtasks.maxDepth) return `depth limit: this agent is at depth ${depth}, policy max_depth is ${policy.subtasks.maxDepth}. Do the work here instead.`;
  if (spec.length > policy.subtasks.maxSpecChars) return `spec is ${spec.length} chars, policy max is ${policy.subtasks.maxSpecChars}: shorten "known"`;
  return null;
}

export interface ChildResult {
  exitCode: number | null;
  timedOut: boolean;
  finalText: string;
  calls: number;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };
  models: Record<string, number>;
  stderrTail: string;
  durationMs: number;
}

/** How to start Pi again from inside Pi (same logic as Pi's subagent example). */
function piInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
  const exe = basename(process.execPath).toLowerCase();
  if (!/^(node|bun)(\.exe)?$/.test(exe)) return { command: process.execPath, args };
  return { command: "pi", args };
}

/** Run the child Pi process with only the spec. Never throws: failures come back in the result. */
export function runChild(spec: string, model: string, env: Record<string, string>, cwd: string, timeoutSec: number, signal?: AbortSignal): Promise<ChildResult> {
  const started = Date.now();
  const inv = piInvocation(["--mode", "json", "-p", "--no-session", "--model", model, spec]);
  const res: ChildResult = { exitCode: null, timedOut: false, finalText: "", calls: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }, models: {}, stderrTail: "", durationMs: 0 };
  return new Promise((resolve) => {
    let buf = "", done = false;
    const finish = () => { if (done) return; done = true; res.durationMs = Date.now() - started; resolve(res); };
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(inv.command, inv.args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], shell: false });
    } catch (e) {
      res.stderrTail = `spawn failed: ${(e as Error).message}`; finish(); return;
    }
    const line = (l: string) => {
      if (!l.trim()) return;
      let ev: any; try { ev = JSON.parse(l); } catch { return; }
      if (ev.type !== "message_end" || ev.message?.role !== "assistant") return;
      const m = ev.message, u = m.usage ?? {};
      res.calls++;
      const key = `${m.provider}/${m.model}`; res.models[key] = (res.models[key] ?? 0) + 1;
      res.usage.input += u.input ?? 0; res.usage.output += u.output ?? 0; res.usage.cacheRead += u.cacheRead ?? 0; res.usage.cacheWrite += u.cacheWrite ?? 0;
      res.usage.costUsd += u.cost?.total ?? 0;
      const text = (m.content ?? []).filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n").trim();
      if (text) res.finalText = text;
    };
    proc.stdout?.on("data", (d) => { const parts = (buf + d.toString()).split("\n"); buf = parts.pop() ?? ""; parts.forEach(line); });
    proc.stderr?.on("data", (d) => { res.stderrTail = (res.stderrTail + d.toString()).slice(-2000); });
    const timer = setTimeout(() => { res.timedOut = true; proc.kill("SIGTERM"); setTimeout(() => proc.kill("SIGKILL"), 5000); }, timeoutSec * 1000);
    signal?.addEventListener("abort", () => proc.kill("SIGTERM"), { once: true });
    proc.on("error", (e) => { res.stderrTail += `\n${e.message}`; clearTimeout(timer); finish(); });
    proc.on("close", (code) => { if (buf.trim()) line(buf); res.exitCode = code; clearTimeout(timer); finish(); });
  });
}
