# KNOWN_GAPS.md: what is missing, weak or different from the brief

Written 11 Dec 2026, updated 11 Dec 22:00 UTC (second freeze) and 12 Dec (after the held-out runs: 5h). Each gap says what it changes about the results.

## Missing

1. **No config A (strong model only) baseline.** Hydrogen's free tier allows **20 requests a day**; one
   task takes 50–80 calls, so not even one A task can finish in a day. We report config B (cheap only) and
   the routed config; "cost if all calls had gone to the strong model" is an **estimate**: the same tokens
   re-priced at Hydrogen's prices. It is **not** a measured pass rate for A.
2. **Engine 2 exists but was never run on a task (no config E).** `features-v1` (no LLM) was added on
   11 Dec evening, after the provisional review. It has unit tests (`engines.test.ts`: same interface,
   swapped without a policy change, floors hold after it) but no Harbor run. On hard-looking tasks it
   starts on Hydrogen, whose free tier is 20 requests a day. So "does the engine matter?" is **not answered** by runs. Offline (RESULTS §6), the two engines pick the same start tier on 24 of 25 task texts and on all 5 held-out tasks, so on these tasks engine 2 would rarely change a decision.
3. **Far fewer tasks than planned.** The plan had 20 tuning and 20 held-out tasks. With about 500 cheap
   calls a day, we ran 9 tuning tasks (config D) plus 1 rerun (D2), and 5 held-out tasks (given by the
   program team). With 5 tasks, an exact (Clopper-Pearson) 95% interval on a pass rate is very wide (for 1/5: 0.5%–72%). Any
   difference between configs on 5 tasks is **not** statistically meaningful.
4. **Config D was run only once per task**, not 3 times. Run-to-run noise is not measured.
5a. **Sub-task routing is new and only tested offline.** The `subtask` tool (fresh Pi process plus a
   written spec, depth limit 2, inherited floor) was added on 11 Dec evening. It is tested in real Pi 1.8.0
   against a fake model server (`tests/subtask-live`), not on a real task. Whether the agent calls it on
   held-out tasks is up to the model. If it never does, the held-out runs say nothing about sub-tasks.
   Each child has its **own** per-minute limiter. The daily count is shared through the host ledger, but
   only between Harbor trials. The parent waits while its child runs, so they never call at the same time.
5b. **No reasoning-effort routing.** The router changes the model, never the thinking level. It logs the
   thinking level on every call (`thinking`, `effortChangedSincePrevCall`), but we did not test whether a
   change of effort keeps Gemini's cache.
5c. **Configs A, C, E and F were not run.** A: see gap 1. C (pi-jev-router) needs a Vercel AI Gateway
   key. E: see gap 2. F (another harness) had no free-tier budget left.
5d. **Text in a task can raise the cost.** One review-like sentence puts a whole task on the strong model
   (RESULTS.md §4, 20/20 tasks). Floors stop text from lowering the tier, but not from raising it.

## Behaviour limits (what the router does NOT guarantee)

Added 12 Dec 2026, after the review. Found by reading the frozen code. The code was not changed (it is
frozen for the held-out runs), so these limits apply to every held-out result.

5e. **The path floor reacts one call late.** The router learns which files the agent touches only from its
   tool calls (`tool_execution_start`, [index.ts](plugin/router/index.ts)). Paths written in the task text
   are **not** used. A decision takes effect at the **next** model call. So in a task like "fix the bug in
   `auth/session.py`", the model call that first reads or **edits** a file under `auth/` or `payments/` is made
   on the current tier, usually **cheap**. The floor moves every call **after** that one to strong. What the
   floor guarantees is "strong from the call after the first sensitive path", not "strong for all work on
   sensitive paths". Task-kind floors (review, plan) are different: they come from the task text, so they
   hold from the first call (`tests/routing-live` floor-review).
   *Fix (not made, the code is frozen):* also read paths from the task text before the first call, and
   check the path of an `edit`/`write` call before it runs (Pi's `tool_call` hook can block it).
5f. **"Failing tests" is detected only in pytest/unittest output** (`FAILING_TESTS_RE` in
   [decide.ts](plugin/router/decide.ts): `N failed`, `FAILED ...`, `ERRORS`). Failing jest, go test, cargo
   test or mocha output is **not** a signal, so on those stacks a step-up needs two other signals. All
   SWE-rebench tasks here are Python, so our results are not affected, but a non-Python team would be.
5g. **A sub-task does not enforce the parent's remaining cost ceiling.** The parent logs
   `budgetLeftUsd` in the `subtask` start record, but does not pass it to the child. The child starts with
   the full `max_usd_per_task`. A comment at the top of [subtask.ts](plugin/router/subtask.ts) says that
   the child inherits "the remaining cost ceiling". That comment is **wrong**. Only the floor is inherited.
   The parent's receipt does report the child's cost (`subtasks.costUsd`), so spend is visible, but not capped.
5h. **One kind of trouble never moves a task to the strong model** (found in the held-out runs, 12 Dec).
   The step-up rule needs **two different** signals (`tool_error` and `failing_tests`) within **3 turns**
   (`step_up` in [policy.yaml](plugin/router/policy.yaml)). On the held-out tasks, failing tests showed up
   **alone**: hermes-webui-330 had `failing_tests` at turn 42, but its last `tool_error` was at turn 26;
   pyinfra-1679 had `failing_tests` at turn 16, last `tool_error` at turn 5. Both ended as fails on the
   cheap model, with 5/8 and 12/13 tests passing. Two more tasks missed by **one turn**: the window is
   the current turn and the 2 before it, and fusesoc-776 (turns 36 and 39) and ytmusicapi-909 (25, 28, 31)
   had their two kinds of signal exactly 3 turns apart. Result: **0 strong calls on all 5 held-out tasks.** So in practice the rule is "strong model only when two
   things go wrong at once", and an agent that fails tests calmly, with no command errors, **stays cheap to
   the end**. This is what keeps the strong share low (RESULTS §3), and it is also why the held-out runs
   say nothing about the strong model. The policy was **not** changed: it is frozen, and changing it after
   seeing held-out results would be tuning on the test set. An offline replay with one signal is in
   RESULTS §3 (labelled as after the fact).

## Weak

5. **The tuning results were damaged by infrastructure.** In config D, 6 of 9 tasks stopped because
   Google answered **503 UNAVAILABLE** several times in a row and Pi's default retry (3 tries) ran out.
   2 more were stopped by a bug in our router (the 400 below). Only 1 of 9 is a clean model result. These
   were fixed (config D2), but the fixes were tested on just **one** real task before the freeze.
6. **The tuning set is easier than the held-out set.** Tuning tasks were drawn from small fixes (≤ 30
   changed lines in ≤ 2 files, [scripts/choose_tuning.py](scripts/choose_tuning.py)), so the policy was tuned
   on easier tasks than it is judged on.
7. **The one routed pass did not come from the strong model.** In D2's sqlacodegen-371 run, Flash-Lite made
   all the edits; Hydrogen ran 4 checking calls (tests, `git diff`). We cannot claim the switch caused the pass.
8. **Prompt-size estimate before a call is rough** (payload characters / 4, or the last reported size).
   On run 4 the median error was −1%, but single calls can be further off; the limiter corrects itself
   with the size the provider reports after each call.

8b. **The "stay" estimate is too low by a median of 41%** (D2, 72 calls, RESULTS §5). It assumes the
   whole previous prompt is cached. In fact the new tool output is not, and Google's implicit cache missed
   completely on 6 of 72 calls. The error makes step-downs harder, not easier, so it is on the safe side.
   But a claim of "accurate estimates" would be wrong.
8a. **Returning to an earlier model is priced as a cold cache, but it is often warm.** In D2 the step-back
   to Flash-Lite read 53,979 cached tokens on its first call. The estimate over-states the cost of
   stepping down. It is safe (it can only hold a down-switch back), but it is not accurate.

## Different from the brief or the plan

9. **Two freezes.** First freeze: 11 Dec 20:54 UTC (tag `week1-frozen`, record
   `runs/freeze-v1-2026-12-11T2054Z.json`). After a provisional review the same evening, the plugin was
   changed: engine 2, the latency rule, sub-task routing, and the inherited floor for sub-tasks. It was frozen
   again at **21:54 UTC** (`runs/freeze.json`, tag `week1-frozen-v2`). **No held-out task had run, been
   opened or been pulled into a run before the second freeze** (`runs/harbor-jobs/` has no held-out folder
   at that time). The held-out config is called **D3** (D2 plus these changes; engine 1 unchanged), so it is
   not confused with the tuned D2. The tuning runs (D, D2) used the first version: none of the new code ran
   on a tuning task. The held-out script refuses to run if any of the 14 frozen files changed.
10. **Harbor setup changes, used for every config the same way:**
    - Node and Pi 1.8.0 are installed once into a folder that is mounted read-only into each task
      container (`--ak skip_install=true`), because downloading Node inside each container failed on this
      network.
    - Harbor's model name is `gemini/<id>` (so Harbor passes `GEMINI_API_KEY`), renamed to Pi's `google`
      provider in [harbor_agent/routed_pi.py](harbor_agent/routed_pi.py).
    - Pi's retry settings are raised to 8 retries with waits of 5 to 60 s (`settings.json` written by the
      agent), because the default gave up on Google's 503 bursts.
    - Each task image is downloaded before the run, and network failures that happen **before Pi starts**
      (no model call, no quota) are retried up to 4 times. The failed attempts are kept as `*.infra-fail-*`.
11. **The laptop suspended once during a run** (11 Dec, 09:56–15:20 UTC). That trial is marked invalid
    and was rerun; runs since then block sleep with `systemd-inhibit`.
12. **Routed requests carry a placeholder thought signature.** After a switch, Pi drops the earlier
    model's signatures, and Gemini rejects the request (HTTP 400). The router adds Google's documented
    placeholder `skip_thought_signature_validator` to tool calls that have no signature. Google warns that
    this "may lead to degraded model performance" for those turns.
