# CLAIMS.md

Status: **11 Dec 2026, 22:00 UTC, before the held-out runs.** Held-out claims are added after the runs
(12 Dec). Each claim has a confidence and the kind of evidence behind it. A claim without evidence is not made.

**Confidence scale.** **High**: shown by code plus a test that would fail if it were false, and seen in a
real run where it applies. **Medium**: shown by tests or offline runs, or in only one real run. **Low**: a
single observation, or an estimate.
**Evidence kinds:** U = unit test (no model), L = real Pi 1.8.0 against a fake model server, R = real
Harbor run on the Google API (tuning set only so far: 9 tasks in config D, 1 in D2).

## We claim

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| 1 | The router loads and acts inside Harbor trials (requirement 9). | **High** | R: `plugin_loaded` and `decision` records in the trace of every trial where Pi started; D2 sqlacodegen-371: 2 applied switches |
| 2 | The policy is separate from the engine. Floors are applied after the engine, so no engine output goes below a floor. | **High** | U: `decide.test.ts`, `engines.test.ts` (both engines give the same floor decision); L: `tests/routing-live` floor-review (first request on strong) |
| 3 | Two engines share one interface and swap by name with no policy change. | **Medium** | U: `engines.test.ts`. Engine 2 has **never run a real task** (KNOWN_GAPS 2) |
| 4 | A bad policy file or an unknown engine never routes silently; the router fails closed. | **High** | U: `policy.test.ts`, `engines.test.ts`; L: `tests/limiter-live` broken case; `scripts/check_policy.ts` blocks held-out runs |
| 5 | Every switch is priced before it happens, and reported usage is logged after. | **High** | R: `decision.estimate` and `usage` records on every call; RESULTS §5 compares them |
| 6 | The estimates are **not** accurate: the stay estimate is a median of 41% too low; on switches, +44% (up) and −16% (down). The errors make step-downs harder, not easier. | **Medium** | R: D2 only, 72 calls, 2 switches (`scripts/estimate_check.py`). Config D traces cannot be matched (turn reset) |
| 7 | A switch takes effect at the very next model call. | **High** | L: `tests/switch-timing`, `tests/routing-live` (small, small, small, **big**); R: D2 turn 73 went to Hydrogen |
| 8 | After the fixes, a mid-task switch to Gemini 4 Hydrogen works, and 503 bursts no longer stop the agent. | **Medium** | L: `tests/google-mock` before/after; R: **one** task (D2 sqlacodegen-371: 4/4 Hydrogen calls 200, 7 × 503 survived) |
| 9 | One caller stays under Google's per-minute limits. | **Medium** | R: run 4, config D, D2: 0 × 429 after the token limiter (`receipt.limiter`) |
| 10 | The router can be seen and stopped: `/route` explains, receipt per task, `/route off` pins one model. | **High** | L: `tests/routing-live` off case; R: receipts in every trace |
| 11 | No text in a task can move it below a floor or down a tier; text **can** move it up (a cost attack). | **High** (decision path) | U-level run of the frozen code on 20 real task texts, 100 injected cases: 0 below a floor, 0 down, 20/20 up (RESULTS §4). Not tested in a live Pi run |
| 12 | Two *different* signals keep the strong model to about 6% of calls; one signal would make it about 47%, at about 1.9× the cost. | **Medium** | Open-loop replay of 10 traces (REPLAY.md): exact for D2, approximate for config D. It shows what the rules decide, not the pass rate |
| 13 | A sub-task gets only its written spec, runs with its own router state, inherits the parent's floor, and stops at depth 2. | **Medium** | U: `engines.test.ts` (spec, refusals, inherited floor); L: `tests/subtask-live` (parent small, child and grandchild big under an inherited `payments/` floor, third level refused). **No real task run** |
| 14 | The latency target is enforced: a slow stepped-up tier steps down, never below a floor. | **Medium** | U: `engines.test.ts`. Never triggered in a real run (no call reached 120 s in D2; p90 11.5 s) |
| 15 | Routing kept the strong model to 4 of 79 calls on one task, at $0.36 list price against about $1.24 if all calls had been on Hydrogen. | **Low** | R: one task, one run (D2 sqlacodegen-371). The $1.24 is the same tokens re-priced, not a run |

## We do not claim

- That routing keeps the pass rate of a strong-only agent. Config A was never run (20 strong requests a
  day), and 5 held-out tasks cannot show it either way (RESULTS.md §3).
- That the strong model caused any pass. In the one routed pass, the cheap model made every edit.
- That sub-tasks save money on real tasks. The tool exists and is tested offline; no real run has used it yet.
- That engine 2 is better or worse than engine 1 (config E was not run).
- That the tuning numbers measure routing. 8 of 9 config D results were stopped by infrastructure or
  by our own bug.
