# Final plan: The Routed Harness (due Sat 12 Dec 2026)

Written Thu 10 Dec 2026. Simple steps, in order. **Bold = needs you** (a decision, a screenshot or a run).

## Where we start

| Have | Missing |
|---|---|
| Pi 1.8.0 in Docker, Harbor 0.28.0 | The policy file and its loader |
| Router plugin in **observe mode** (JSONL trace, `/route`, receipt) | Engines (2, one with no LLM) |
| `pricing.ts` + 7 tests (switch pays back or not) | Step-up / step-down rules with 2+ signals |
| Mid-run switch test: a switch applies at the next call | Off switch |
| `RoutedPi` Harbor agent (imports, never run on a task) | A real Harbor run, the tuning list, any results |
| Free keys: Gemini (new key, not retested), OpenRouter | A model pool that meets the 3× rule and survives free limits |

## The floor (minimum to pass), aim for this first

Requirements **1** (policy separate from engine), **3** (price every switch, log real usage),
**7** (see and stop: `/route`, receipt, off switch), **8** (JSONL traces), **9** (pinned platform, plugin
loaded in Harbor). Runs: **A, B, D on tuning**; **A, B, best on held-out**. Every number traceable.

## The biggest risk: free-tier volume

One SWE-rebench task can take 30 to 100 model calls. 20 tasks × 3 configs is thousands of calls.
OpenRouter free = 50 requests a day; Gemini-4-Hydrogen gave 429 after 2 requests on 7 Dec.
So before building more, we must know the real daily limits, and decide the number of tasks honestly
(fewer tasks = wider confidence intervals, which we must state).

## Thursday 10 Dec (today)

1. **Interim close-out:** wait for the tutors' answer on the 20:00 UTC auto-submit. Then sync the repo
   (`interim/` files) and push.
2. **Retest the keys and models:** one tiny request each (Hydrogen, 3.8 Flash, 3.5 Flash-Lite,
   OpenRouter free model). About 4 requests. Keys checked by length only.
3. **Screenshot AI Studio → Rate limits** (requests per minute and per day for each model).
4. Choose the pool: strong model A, cheap model B, 2 providers, strong at least 3× the cheap price.
5. **First Harbor run:** 1 small SWE-rebench task, config B (cheap), plugin in observe mode.
   Goal: `plugin_loaded` and a trace in the trial logs (requirement 9). Count calls per task.
6. From step 5's call count and the limits, fix the tuning set size; commit the task list first.
7. Build the floor:
   - `policy.yaml` + loader that **fails on unknown or missing keys** (prevents incident 1)
   - engine interface + **engine 1: rules, no LLM** (task path, signals, prefix size)
   - floors (review, plan, `payments/`, `auth/`), step-up on 2 signals (failed command, failing tests),
     step-down after N calm turns
   - switch only when `pricing.ts` says it pays back
   - **one shared limiter + retry with backoff** for each provider (prevents incident 2)
   - off switch: `/route off` pins one model
   - trace fields: policy rule, estimate, real usage, outcome
   - unit tests for the loader, floors and the limiter

## Friday 11 Dec

8. Engine 2 (a second engine; hosted decision model if the limits allow, else a second rules engine).
9. **Tuning runs:** A, B and D on the tuning set (D 3× if the limits allow).
10. Fix what the tuning runs show; then **freeze**: git tag, no plugin or policy changes after it.
11. **Held-out runs:** A, B and the best config on the 20 drawn tasks.

## Saturday 12 Dec

12. RESULTS.md: pass rate, cost per passed task, paired comparison with a 95% CI, smallest detectable drop.
13. FAILURES.md (scored against PREDICTIONS.md: do **not** edit PREDICTIONS.md), CLAIMS.md, KNOWN_GAPS.md,
    REPLAY.md, HELDOUT.md, POLICY.md, DESIGN.md (2 pages max), MEMO.md (1 page to the VP), README.
14. Push, submit the link and commit, do the interview.

## Rules we keep

- Ask before every run that spends quota, every commit and every push.
- Keys only in `~/.config/trp/keys.env`; check for keys before each commit.
- Report costs twice: paid ($0, free tier) and at list prices (labelled estimate).
- "Routing does not pay" is an allowed, honest answer.
