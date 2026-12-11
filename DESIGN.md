# DESIGN.md: the routed harness

**Goal:** Pi uses a **cheap** model for most calls and a **strong** model only when the task seems to need
it. Every switch has a reason, a price estimate and a record, and a person can see and stop the router.
Pool: cheap = Gemini 3.5 Flash-Lite ($0.30 / $2.50 / $0.03 cached per 1M), strong = Gemini 4 Hydrogen
($1.50 / $7.50 / $0.075): 5× on input, 3× on output. One provider: free OpenRouter (50 requests a day) is
configured but cannot finish one task.

## Parts

```
policy.yaml ─► policy.ts (strict loader) ─┐
task text ─► ENGINE (rules-v1 | features-v1) ─► decide.ts (policy rules, pure) ─► pi.setModel() at turn end
tool results ─► signals (tool_error, failing_tests after an edit) ─┘      ▲ pricing.ts: does a switch pay back?
subtask tool ─► subtask.ts: spec ─► fresh `pi -p --no-session` child (same router, own state, depth+1)
limiter.ts (shared per model) · sigfix.ts (thought signatures) · index.ts (hooks, JSONL trace, receipt, /route)
harbor_agent/routed_pi.py: installs the plugin in each Harbor 0.28.0 task container, mode, engine, quota ledger
```

## Engines and the shared interface

`Engine.propose(policy, {prompt, startTier?}) -> {engine, tierIndex, taskKind, confidence, reason}`.
Two engines, **both without an LLM**, picked by name (`ROUTER_ENGINE`, not the policy):
- `rules-v1`: classifies review / plan / code from the text; proposes the start tier (confidence 0.9 / 0.6).
- `features-v1`: points for long text, files named, stack traces, hard-problem words, code blocks; at 3+
  points it proposes one tier up.

An engine **only proposes**. `decide.ts` applies the policy after it, in a fixed order: off switch, daily
quota, step-up, step-down, latency, ceiling, **floor**, spacing, payback. **When the engine and a floor
disagree, the floor wins**: engine "cheap" plus a `payments/` path gives strong, rule `floor:sensitive-paths`.
So no engine output and no task text can go below a floor (injection test, RESULTS §4: 0 of 100).
Unit test: both engines give the same floor decision (`engines.test.ts`).

## Levels of routing and the context each gets

| Level | Context the work gets | Cost of a switch here |
|---|---|---|
| Between LLM calls, same session | Pi's own history, untouched. The plugin never rewrites the prefix; `before_provider_request` only adds missing thought signatures and waits on the limiter | the new model's cache is cold: D2 turn 72 step-up at 55,779 tokens, estimated +$0.083, real first call $0.059 |
| Sub-task (`subtask` tool) | a **fresh Pi process** with only a written spec: goal, files, already known, done-when (≤ 6,000 chars). No parent history, no session file | cold cache anyway, so a switch costs nothing extra: the spec is ~100–1,500 tokens, not the parent's 50K prefix |

**How a sub-task stays separate, at any depth** ([subtask.ts](plugin/router/subtask.ts)):
- Each child is its own process with its own router instance: its own state, signals, turn counter, limiter,
  receipt and trace file (`subtrace-d<depth>-*.jsonl`, with `depth` and `parentSession`).
- It inherits only the **safety rules**: the parent's floor (`PI_ROUTER_MIN_TIER`, so the child cannot route
  below it) and the same $1.00 ceiling (child cost counts in the parent's spend).
- Depth limit: `max_depth: 2`, so a grandchild can run but a third level is refused.
- The parent gets back only the child's final answer.

Tested live in Pi 1.8.0 against a fake server (`tests/subtask-live`): parent on small, child and grandchild
on big because of a `payments/` floor (inherited by the grandchild), third level refused. Not yet seen in a
real task run.

## Switch cost model ([pricing.ts](plugin/router/pricing.ts))

`stay` = cached prefix × cache-read price + new tokens × input price + expected output × output price, on
the current model. `switch` = whole prefix uncached on the new model (cold unless its last call is newer than
the cache lifetime: Google 300 s default; any compaction makes every cache cold). Gemini has no cache-write
fee, so uncached = input price. Before 11 Dec this was priced at the write price 0, which made a cold switch
look free. `extraNowUsd = switch − stay`; `breakEvenCalls = ceil(extra / saving per later warm call)`, ∞ if
the new model is dearer. Only **down**-switches must pay back within 5 calls. Up-switches are for quality,
and their cost is logged.

**Estimates against reported usage** (`scripts/estimate_check.py`, D2, 72 calls; RESULTS §5):
- The stay estimate is **too low by a median of 41%**: it assumes the whole previous prompt is cached, but
  the new tool output (2–3K tokens) is not, and Google's implicit cache **missed completely on 6 of 72
  calls** (turn 71: estimated $0.0020, reported $0.0174).
- Switches: the step-up was over-estimated by 44% (the real prompt was 38,766 tokens, not 55,779, because
  Pi drops the old model's thinking on a switch). The step-down was under-estimated by 16%.
- Both errors make step-downs **harder**, not easier, so the error is on the safe side.

## What a switch loses

- **The new model's cache:** the first Hydrogen call read 0 cached tokens. The **old** model's cache
  survives a short visit: the step-back at turn 77 read 53,979 cached tokens. `pricing.ts` still prices a
  return as cold (KNOWN_GAPS 8a).
- **The old model's thinking:** Pi drops it, and Gemini 3+ then rejects earlier tool calls (HTTP 400).
  `sigfix.ts` adds Google's placeholder signature only where one is missing.
- **Compaction** rewrites the prefix: `session_compact` marks every cache cold and logs `compaction`. None
  happened in our runs (80-turn cap).

## Other choices

- **Strict loader, fail closed:** any unknown, missing or misspelled key, unknown tier or unknown engine sets
  mode **off** (pinned strong). This removes incident 1 by design.
- **Two different signals to step up**, within 3 turns. The replay (REPLAY.md) shows that one signal would
  put 47% of calls on strong instead of 6%.
- **Latency target:** on a stepped-up tier, a median of the last 3 calls above 120 s steps down.
- **Shared limiter per model;** the host ledger counts today's requests across trials and sub-tasks.
- **Mid-run switch (Monday finding):** `pi.setModel()` takes effect at the next LLM call, at `turn_end` or
  mid-turn (`tests/switch-timing`: big, **small**, small). Confirmed on the real API in D2 turn 73.
