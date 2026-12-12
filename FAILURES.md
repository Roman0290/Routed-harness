# FAILURES.md: what went wrong, and the predictions scored

Status: **12 Dec 2026, after the held-out runs.** The scoring covers the tuning and the held-out runs. [PREDICTIONS.md](PREDICTIONS.md) is not edited.

## 1. The three predicted incidents

"Happened" means the same **mechanism** showed up in our runs (the rule written in PREDICTIONS.md).

| # | Incident | Predicted | Happened? | Evidence |
|---|---|---|---|---|
| 1 | The floor that disappeared (renamed key, default used, floor task on the cheap model) | 0.15 | **No** (0) | The loader is strict: a renamed key stops the policy loading, and the router runs pinned to strong. Tested: `tests/limiter-live` "broken" case (`floors[0].minimum_tier: unknown key`, mode off) and `scripts/check_policy.ts` on a renamed copy. No floor task ran in tuning. |
| 2 | Four processes, one quota (separate callers each keep "the" limit, together exceed it) | 0.45 | **No** (0) | We did get a quota 429 (run 3, 11 Dec, call 22: input tokens per minute). But it came from **one** caller whose limiter paced requests per minute only, not input tokens per minute, not from several callers that each kept a limit. After the shared limiter: 0 × 429 in run 4, the 9 config D tasks and the D2 task. |
| 3 | The key that stayed behind (key rotated during a run, Pi keeps the old one) | 0.10 | **No** (0) | Keys were replaced once (10 Dec, the old ones returned 401) **between** runs. Each trial is a fresh container that reads the key at start. |

**Brier score (tuning and held-out):** ((0.15 − 0)² + (0.45 − 0)² + (0.10 − 0)²) / 3 = (0.0225 + 0.2025 + 0.0100) / 3
= **0.078**. The largest part is incident 2: we expected parallel callers, but there was only ever one Pi
process, and the shared limiter was built before most runs.

## 2. Failures we did not predict

Ordered by how much they changed the results.

### a. Google 503 bursts ended 6 of 9 tuning tasks (config D)
- **What:** Google answered `503 UNAVAILABLE` ("model overloaded") several times in a row. Pi's default
  retry (3 tries, waits of 2, 4 and 8 s) ran out and the agent stopped mid-task. 6 of 9 config D tasks
  ended this way, with no edits.
- **How we found it:** at first we misread it as "the cheap model gives up without editing" and planned a
  new step-up rule. Reading Pi's own session log (`agent/pi.txt`: the last assistant messages were
  `stopReason: error`, code 503) showed the real cause. The new rule was dropped.
- **Fix:** Pi's retry raised to 8 tries, waits 5 to 60 s (about 5 minutes in total). Same for every config.
- **Evidence it works:** `tests/google-mock` "503-default" (4 × 503: the agent gives up) against
  "503-settings" (the same 503s: it finishes). On the real API, D2 met 7 × 503 and never stopped.

### b. A switch to the strong model crashed the run (HTTP 400)
- **What:** Both config D step-ups (packit-2684, sqlacodegen-371) were followed by
  `400 Function call is missing a thought_signature`. Gemini 3+ needs a signature on every earlier tool
  call; after a model switch, Pi drops the old model's signatures (they only work for the model that made
  them). Pi does not retry a 400, so the agent stopped right after the switch.
- **Why our tests missed it:** our switch tests used a fake **OpenAI-style** server, which has no
  signatures.
- **Fix:** [sigfix.ts](plugin/router/sigfix.ts) adds Google's placeholder signature to unsigned tool calls.
- **Evidence:** a fake **Google** server that returns the real 400 (`tests/google-mock`): with the fix off,
  the strong model gets 400; with it on, 200. On the real API (D2), all 4 Hydrogen calls got 200.

### c. Pi's turn counter restarts on every retry
- **What:** Pi's `turnIndex` went 0, 1, 2, 0, 1, 0… inside one task, because each automatic retry starts a
  new low-level run. Our "2 signals within the last 3 turns" and "2 turns between switches" rules used it.
- **Fix:** the router keeps its own counter; failed calls are logged as `turn_error` and are not counted
  as calm turns.

### d. Quota 429 on input tokens per minute (run 3)
- **What:** at call 22 Google refused with 429: the **input tokens per minute** limit (250K), which counts
  **cached** tokens too. Pi does not retry a quota 429, so the task ended (reward 0).
- **Fix:** the limiter paces input tokens per minute (225K), estimating each prompt before sending and
  correcting with the reported size after. Run 4 on the same task: 0 × 429, 33 waits.

### e. Infrastructure that cost time but no results
- Docker Hub `TLS handshake timeout` while Harbor built the task environment (before Pi started; 3 config
  D tasks). Fixed by downloading images first and retrying such failures; kept as `*.infra-fail-*`.
- Node download inside the task container failed (slow network). Fixed with a prepared, read-only
  Node + Pi folder.
- The laptop suspended during task 4 (09:56–15:20 UTC); the trial timed out and was marked invalid and
  rerun. Runs now block sleep.

## 3. What a model really got wrong

Only 2 tuning results are clean model results (no infrastructure stop, no router crash):
- **sql-metadata-583 (config D, fail):** 23 of 24 tests passed; `test_double_inner_join` failed. The
  cheap model edited, ran out of ideas and stopped. There was no step-up because only one kind of signal
  (`tool_error`) was seen.
- **sqlacodegen-371 (config D2, pass):** see RESULTS.md.

### Held-out (config D3, 12 Dec)

<!-- HELDOUT-FAILURES -->
D3 passed 2 of 5 (RESULTS §3). The 3 fails, from the verifier output (`verifier/test-stdout.txt`):
- **hermes-webui-330:** 5 of 8 target tests pass; 3 fail (`test_skip_env_unset_leaves_default_false` and
  2 `TestApplyOnboardingKeySync` tests). The cheap model fixed part of the behaviour and stopped.
- **pyinfra-1679:** 12 of 13 pass; `test_load_ssh_config_proxyjump` fails. A near miss.
- **ytmusicapi-909:** 0 of 25: the test file cannot import, because the model never added
  `PlaylistSortOrder` to `ytmusicapi/models/content/enums.py`, a name the task's interface asks for.
- **In all 3, the strong model was never asked.** Each had failing tests after an edit, but no second kind of
  signal inside the 3-turn window (KNOWN_GAPS 5h). This is the main held-out finding: **the step-up rule is
  too strict to ever fire on these tasks.** Whether the strong model would have fixed them is not known.
- **No infrastructure failure:** 0 tasks stopped by 503, 429 or 400; 0 infrastructure retries. The fixes
  of 11 Dec (Pi retry 8×) held: 3 single 503s were retried and the tasks went on.

**The predicted incidents on the held-out runs:** none happened. One Pi process per trial (incident 2 needs
several callers), no key change during the runs (incident 3), and no held-out task matched a floor, while
the strict loader passed the frozen policy before the run (incident 1). The scoring above does not change:
all three outcomes stay 0, **Brier 0.078.**
<!-- /HELDOUT-FAILURES -->
