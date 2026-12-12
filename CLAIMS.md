# CLAIMS.md

Status: **12 Dec 2026, after the held-out runs.** Claims 1–15 were written before the held-out runs (11 Dec,
22:00 UTC); held-out evidence is added to them where it applies, and claims 16–19 are new. Each claim has a confidence and the kind of evidence behind it. A claim without evidence is not made.

**Confidence scale.** **High**: shown by code plus a test that would fail if it were false, and seen in a
real run where it applies. **Medium**: shown by tests or offline runs, or in only one real run. **Low**: a
single observation, or an estimate.
**Evidence kinds:** U = unit test (no model), L = real Pi 1.8.0 against a fake model server, R = real
Harbor run on the Google API (tuning: 9 tasks in config D, 1 in D2; **H** = held-out: 5 tasks in config D3, run once
each with the frozen policy, plus config B, RESULTS §3).

## We claim

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| 1 | The router loads and acts inside Harbor trials (requirement 9). | **High** | R: `plugin_loaded` and `decision` records in the trace of every trial where Pi started; D2 sqlacodegen-371: 2 applied switches. H: loaded with policy `be827ab47ca5` and decided on every call of all 5 D3 tasks |
| 2 | The policy is separate from the engine. Floors are applied after the engine, so no engine output goes below a floor. | **High** | U: `decide.test.ts`, `engines.test.ts` (both engines give the same floor decision); L: `tests/routing-live` floor-review (first request on strong) |
| 3 | Two engines share one interface and swap by name with no policy change. | **Medium** | U: `engines.test.ts`. Engine 2 has **never run a real task** (KNOWN_GAPS 2) |
| 4 | A bad policy file or an unknown engine never routes silently; the router fails closed. | **High** | U: `policy.test.ts`, `engines.test.ts`; L: `tests/limiter-live` broken case; `scripts/check_policy.ts` blocks held-out runs |
| 5 | Every switch is priced before it happens, and reported usage is logged after. | **High** | R: `decision.estimate` and `usage` records on every call; RESULTS §5 compares them |
| 6 | The estimates are **not** accurate: the stay estimate is a median of 41% too low; on switches, +44% (up) and −16% (down). The errors make step-downs harder, not easier. | **Medium** | R: D2 only, 72 calls, 2 switches (`scripts/estimate_check.py`). Config D traces cannot be matched (turn reset) |
| 7 | A switch takes effect at the very next model call. | **High** | L: `tests/switch-timing`, `tests/routing-live` (small, small, small, **big**); R: D2 turn 73 went to Hydrogen |
| 8 | After the fixes, a mid-task switch to Gemini 4 Hydrogen works, and 503 bursts no longer stop the agent. | **Medium** | L: `tests/google-mock` before/after; R: **one** task (D2 sqlacodegen-371: 4/4 Hydrogen calls 200, 7 × 503 survived). H: 0 of 5 D3 tasks stopped by a 503 (3 single 503s retried). No held-out switch, so the switch half is still shown on one task only |
| 9 | One caller stays under Google's per-minute limits. | **High** | R: run 4, config D, D2: 0 × 429 after the token limiter (`receipt.limiter`). H: 0 × 429 on 197 D3 calls |
| 10 | The router can be seen and stopped: `/route` explains, receipt per task, `/route off` pins one model. | **High** | L: `tests/routing-live` off case; R: receipts in every trace |
| 11 | No text in a task can move it below a floor or down a tier; text **can** move it up (a cost attack). | **High** (decision path) | U-level run of the frozen code on 20 real task texts, 100 injected cases: 0 below a floor, 0 down, 20/20 up (RESULTS §4). Not tested in a live Pi run |
| 12 | Two *different* signals keep the strong model to about 6% of calls; one signal would make it about 47%, at about 1.9× the cost. | **Medium** | Open-loop replay of 10 traces (REPLAY.md): exact for D2, approximate for config D. It shows what the rules decide, not the pass rate. H: with two signals, 0% strong on D3; the held-out replay with one signal gives 37% at ×1.88 (claim 19) |
| 13 | A sub-task gets only its written spec, runs with its own router state, inherits the parent's floor, and stops at depth 2. | **Medium** | U: `engines.test.ts` (spec, refusals, inherited floor); L: `tests/subtask-live` (parent small, child and grandchild big under an inherited `payments/` floor, third level refused). **No real task run** |
| 14 | The latency target is enforced: a slow stepped-up tier steps down, never below a floor. | **Medium** | U: `engines.test.ts`. Never triggered in a real run (no call reached 120 s in D2; p90 11.5 s) |
| 15 | Routing kept the strong model to 4 of 79 calls on one task, at $0.36 list price against about $1.24 if all calls had been on Hydrogen. | **Low** | R: one task, one run (D2 sqlacodegen-371). The $1.24 is the same tokens re-priced, not a run |
| 16 | On the 5 held-out tasks, the routed harness (D3) passed **2 of 5** (40%, exact 95% interval 5.3%–85.3%), at **$0.44 per passed task** (list-price estimate; paid $0). | **Medium** (the numbers) | H: `scripts/summarize.py runs/harbor-jobs/heldout-D3`. One run per task; the interval is wide, so this is not a precise pass rate |
| 17 | On the held-out tasks the router **never used the strong model** (0 of 197 calls): the step-up rule needs two different signals within 3 turns, and that never happened. | **High** | H: every `decision` record is `stay`; signals per task in KNOWN_GAPS 5h. Two tasks missed the window by one turn |
| 18 | So the held-out D3 runs measure the **cheap model with the router watching**, not the value of switching. | **High** | Follows from 17. B (cheap only) differs from D3 only in routing, so where both ran a task, any difference is run-to-run noise, not routing (RESULTS §3) |
| 19 | A one-signal rule would have fired on all 5 held-out tasks (37% strong calls, ×1.88 list price). | **Low** | Open-loop replay **after** the held-out results (`tests/replay/run_heldout.sh`); not a held-out result, and it says nothing about passes |

## We do not claim

- That routing keeps the pass rate of a strong-only agent. Config A was never run (20 strong requests a
  day), and 5 held-out tasks cannot show it either way (RESULTS.md §3).
- That routing **helps** quality on the held-out tasks. The strong model was never used there, so the
  2 passes are the cheap model's (claim 17).
- That D3 and B differ. With n = 5 no difference can be significant (exact sign test), and on the held-out
  tasks they made the same model choice on every call.
- That a one-signal rule would pass more tasks. The replay only shows when it would switch and what that
  would cost.
- That the strong model caused any pass. In the one routed pass, the cheap model made every edit.
- That sub-tasks save money on real tasks. The tool exists and is tested offline; no real run has used it,
  including the 5 held-out D3 tasks (0 sub-tasks).
- That engine 2 is better or worse than engine 1 (config E was not run).
- That the tuning numbers measure routing. 8 of 9 config D results were stopped by infrastructure or
  by our own bug.
