# DESIGN.md: the routed harness

## Goal

Let the Pi coding agent use a **cheap** model for most calls and a **strong** model only when the task
seems to need it, without hiding any decision. Every switch must have a reason, a price estimate and a
record, and a person must be able to see and stop the router.

## Parts

```
policy.yaml ──► policy.ts (strict loader) ──┐
                                            ▼
task text ──► engine.ts (rules-v1) ──► decide.ts (policy rules, pure) ──► pi.setModel() at turn end
                                            ▲
tool results ──► signals (tool_error, failing_tests after an edit)
pricing.ts ──► "does this switch pay back?" (cache-aware)
limiter.ts ──► one shared limiter per model: requests/min, input tokens/min, cool-down after 429/503
sigfix.ts  ──► placeholder thought signatures after a switch (Gemini 3+ needs them)
index.ts   ──► Pi 1.8.0 extension: wires the hooks, writes the JSONL trace and the receipt, /route command
harbor_agent/routed_pi.py ──► Harbor 0.28.0 agent: installs the plugin, passes mode, quota ledger, retry settings
```

## Key choices

1. **The policy is separate from the engine.** The engine only proposes a tier; the policy decides.
   Floors are applied after the engine, so a wrong engine output, or text in the task, cannot push a
   floor task below its floor. `decide.ts` is pure (no Pi imports), so every rule has a unit test.
2. **A strict loader instead of defaults.** Any unknown, missing or misspelled key stops the policy
   loading, and the router falls back to **off** (pinned strong, the safe and expensive choice). This
   removes incident 1 ("the floor that disappeared") by design.
3. **Two different signals to step up.** One kind of signal is noisy: agents hit tool errors all the
   time while exploring. Two kinds within 3 turns (for example a failed command **and** failing tests
   after an edit) is a stronger sign of trouble. Failing tests before any edit do not count, because
   reproducing the bug is the normal first step.
4. **Payback only for switches down.** Going up is for quality and costs more by design. Going down
   throws away a warm prompt cache, so it must pay back within 5 calls (`pricing.ts`). Pricing a cold
   cache at the **input** price fixed an early bug: Gemini lists no cache-write price, which made a cold
   switch look free.
5. **One shared limiter per model, and quota as a hard limit.** All callers in the process go through one
   queue. Input tokens per minute count cached tokens (Google does). Each Harbor trial is a new container,
   so the host counts today's requests from earlier traces (`used_today`) and passes the count in.
6. **Decisions at turn end, applied at the next call.** `pi.setModel()` takes effect at the next request
   (tested). A decision at the start of a task applies to the first call, so floors hold from call 1.
7. **See and stop.** Every decision, signal, request, error and usage is a JSONL record. Each task ends
   with a receipt (switches, rules used, model mix, cost, cost if all calls had gone to strong, limiter
   waits). `/route off` pins strong; observe mode logs "would switch" without switching.

## Levels of routing and the context each gets

| Level | Built? | Context the work gets | Cost of a switch here |
|---|---|---|---|
| Between LLM calls, same session | **yes** | Pi's own full history, untouched. The plugin never rewrites the prefix; `before_provider_request` only adds missing thought signatures (below) and waits on the limiter | the new model has no cache for this prefix. On Gemini there is no write fee, so the next call pays the full input price once (D2 step-up at 55.8K tokens: +$0.083 estimated) |
| Sub-task in a fresh context with a spec | **no** (KNOWN_GAPS 5a) | (would be: a written spec, not the history) | (would be: cold cache anyway, the cheapest moment to switch) |

## What a switch loses

- **The prompt cache.** Caches are per model. The first call on the new model reads nothing from cache
  (D2, turn 73: `cacheRead` 0 on the first Hydrogen call). **But the old model's cache is not lost.**
  After 4 Hydrogen calls (~35 s), the step-down to Flash-Lite at turn 77 read **53,979 cached tokens**:
  its cache was still warm. `pricing.ts` prices a return to an earlier model as a cold cache, so it
  over-estimates what stepping back costs (KNOWN_GAPS 8a).
- **The old model's thinking.** Pi drops the previous model's thinking blocks and thought signatures
  after a switch. Gemini 3+ then rejects the history (HTTP 400 "missing thought_signature").
  `sigfix.ts` adds Google's placeholder `skip_thought_signature_validator` to unsigned tool calls only.
  Same-model history keeps its real signatures. Google warns that this may lower quality for those turns.
- Tool and reasoning formats would also differ across providers. Our pool is one provider (Google), so
  this did not arise.

## Compaction

`session_compact` marks **every** model's cache as cold and resets the prompt-size estimate
([index.ts](plugin/router/index.ts), "Compaction rewrites the prefix"). A `compaction` trace record is
written, and the switch-cost estimate then treats the next call as a full cache write. A compaction is
therefore a cheap moment to switch down. No compaction happened in our runs (the 80-turn cap came first),
so this path is tested only by reading the code.

## Mid-run model change (Monday finding)

In Pi 1.8.0, `pi.setModel()` called during a run takes effect at the **next** LLM call, whether it is
called at `turn_end` or mid-turn at `tool_execution_end`. Tested with a fake OpenAI-compatible server
that logs the model of each HTTP request (`tests/switch-timing/`, output in `tests/switch-timing/out/`):
requests big, **small**, small after a switch in turn 0. Rechecked on the real Google API in D2: the
request after the step-up decision at turn 72 went to Hydrogen.

## Pool and prices

Cheap: Gemini 3.5 Flash-Lite ($0.30 / $2.50 per 1M in/out). Strong: Gemini 4 Hydrogen ($1.50 / $7.50),
5× / 3× the cheap model. One provider only: the free OpenRouter models allow 50 requests a day, too few
for one task, so the second provider is configured (limits in the policy) but not in the pool.

## What the runs taught us (details in FAILURES.md)

- Free-tier 503 bursts, not model quality, ended most tuning tasks. A harness on a free tier needs
  patient retries more than clever routing.
- Cross-model switching on Gemini 3+ needs signature handling; a fake server of the wrong API shape
  hid this bug until real runs.
- Pi's turn index restarts with each retry, so the router keeps its own counter.

## Limits

One engine, no strong-only baseline (20 strong requests a day), 5 held-out tasks. See KNOWN_GAPS.md.
