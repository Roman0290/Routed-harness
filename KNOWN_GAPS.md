# KNOWN_GAPS.md: what is missing, weak or different from the brief

Written 11 Dec 2026, before the held-out runs. Each gap says what it changes about the results.

## Missing

1. **No config A (strong model only) baseline.** Hydrogen's free tier allows **20 requests a day**; one
   task takes 50–80 calls, so not even one A task can finish in a day. We report config B (cheap only) and
   the routed config; "cost if all calls had gone to the strong model" is an **estimate**: the same tokens
   re-priced at Hydrogen's prices. It is **not** a measured pass rate for A.
2. **Only one engine.** The plan had a second engine (a hosted decision model, or a second rules engine).
   It was not built: the free quota could not pay for a decision model's calls, and the time went into the
   fixes below. The engine interface exists ([engine.ts](plugin/router/engine.ts)); `rules-v1` is the only
   implementation.
3. **Far fewer tasks than planned.** The plan had 20 tuning and 20 held-out tasks. With about 500 cheap
   calls a day, we ran 9 tuning tasks (config D) plus 1 rerun (D2), and 5 held-out tasks (given by the
   program team). With 5 tasks, an exact (Clopper-Pearson) 95% interval on a pass rate is very wide (for 1/5: 0.5%–72%). Any
   difference between configs on 5 tasks is **not** statistically meaningful.
4. **Config D was run only once per task**, not 3 times. Run-to-run noise is not measured.
5a. **No sub-task routing (requirement 4, second level).** The router works only between LLM calls in
   one session. It never hands a sub-task to a fresh context with a written spec. So the cheapest
   moment to switch (a fresh context with a cold cache) is not used, and there is no spec format to show.
5b. **No reasoning-effort routing.** The router changes the model, never the thinking level. It logs the
   thinking level on every call (`thinking`, `effortChangedSincePrevCall`), but we did not test whether a
   change of effort keeps Gemini's cache.
5c. **Configs C, E and F were not run.** C (pi-jev-router) needs a Vercel AI Gateway key. E needs the
   second engine (gap 2). F (another harness) had no free-tier budget left.
5d. **Text in a task can raise the cost.** One review-like sentence puts a whole task on the strong model
   (RESULTS.md §4, 20/20 tasks). Floors stop text from lowering the tier, but not from raising it.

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

8a. **Returning to an earlier model is priced as a cold cache, but it is often warm.** In D2 the step-back
   to Flash-Lite read 53,979 cached tokens on its first call. The estimate over-states the cost of
   stepping down. It is safe (it can only hold a down-switch back), but it is not accurate.

## Different from the brief or the plan

9. **Freeze: a git tag plus a fingerprint file.** The tag `week1-frozen` points at the commit made right
   after the freeze. `runs/freeze.json` (11 Dec, 20:54 UTC) holds the sha256 of every plugin, policy and
   agent file, and the held-out script refuses to run if any of them changed
   ([scripts/freeze.py](scripts/freeze.py)). Files added after the freeze are tests and reports only
   (`tests/injection/`, `tests/replay/`, the .md files).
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
