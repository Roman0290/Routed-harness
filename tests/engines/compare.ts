// Engine comparison, offline: no key, no network, no quota. Runs the FROZEN engine.ts and policy.ts
// (mounted read-only) on the real task texts (instruction.md) of the 20 tuning and 5 held-out tasks.
// For each task: what each engine proposes, why, and the START tier after the policy's floors.
// It answers "do the two engines behave differently on our tasks?", not "which engine passes more tasks"
// (that needs real runs; engine 2 was never run on a task, KNOWN_GAPS 2).
// Usage: node compare.ts <policy.yaml> <dataset dir> <out dir> <set:task>...
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parsePolicy, applyFloor } from "/router/policy.ts";
import { rulesEngine, featuresEngine, taskFeatures, hardnessScore } from "/router/engine.ts";

const [policyPath, dsDir, outDir, ...items] = process.argv.slice(2);
const policy = parsePolicy(readFileSync(policyPath, "utf8"));
const name = (i: number) => policy.tiers[i].name;
mkdirSync(outDir, { recursive: true });
const rows: any[] = [];
for (const item of items) {
  const [set, task] = item.split(":");
  const text = readFileSync(join(dsDir, task, "instruction.md"), "utf8");
  const f = taskFeatures(text);
  const out: any = { set, task, features: f, score: hardnessScore(f) };
  for (const e of [rulesEngine, featuresEngine]) {
    const p = e.propose(policy, { prompt: text });
    // the start decision applies floors to the task kind (paths are only known after tool calls: KNOWN_GAPS 5e)
    const fl = applyFloor(policy, p.tierIndex, { taskKind: p.taskKind, paths: [] });
    out[e.name] = { proposed: name(p.tierIndex), taskKind: p.taskKind, confidence: p.confidence, start: name(fl.tierIndex), rule: fl.rule, reason: p.reason };
  }
  rows.push(out);
}
writeFileSync(join(outDir, "engines.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const md: string[] = [
  `# Engine comparison (policy ${policy.hash}, frozen engine.ts)`, "",
  "| set | task | chars | paths | traceback | hard words | code blocks | score | rules-v1 start | features-v1 start | same? |",
  "|---|---|---|---|---|---|---|---|---|---|---|",
];
for (const r of rows) {
  const a = r["rules-v1"], b = r["features-v1"];
  md.push(`| ${r.set} | ${r.task} | ${r.features.chars} | ${r.features.paths} | ${r.features.traceback ? "yes" : "no"} | ${r.features.hardWords} | ${r.features.codeBlocks} | ${r.score} | ${a.start}${a.rule !== "engine" ? ` (${a.rule})` : ""} | ${b.start}${b.rule !== "engine" ? ` (${b.rule})` : ""} | ${a.start === b.start ? "yes" : "**no**"} |`);
}
for (const set of ["tuning", "heldout"]) {
  const s = rows.filter((r) => r.set === set);
  const diff = s.filter((r) => r["rules-v1"].start !== r["features-v1"].start).length;
  const strongB = s.filter((r) => r["features-v1"].start === "strong").length;
  const strongA = s.filter((r) => r["rules-v1"].start === "strong").length;
  const kinds = s.filter((r) => r["rules-v1"].taskKind !== "code").length;
  md.push("", `**${set}** (${s.length} tasks): engines disagree on ${diff}; strong start: rules-v1 ${strongA}, features-v1 ${strongB}; non-code task kinds (floor): ${kinds}.`);
}
writeFileSync(join(outDir, "engines.md"), md.join("\n") + "\n");
console.log(md.join("\n"));
