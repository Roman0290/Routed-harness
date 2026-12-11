# CLAIMS.md

Status: **draft, 11 Dec 2026.** Claims about quality and cost on held-out tasks are added after the
held-out runs. Each claim names its evidence; a claim without evidence is not made.

## We claim

| # | Claim | Evidence |
|---|---|---|
| 1 | The router loads and acts inside Harbor trials (requirement 9). | `plugin_loaded` and `decision` records in the trace (`agent/router/trace-*.jsonl`) of every trial where Pi started; D2 sqlacodegen-371: 2 applied switches |
| 2 | The policy is separate from the engine, and floors cannot be undercut by the engine. | `decide.ts` applies floors after the engine; unit tests in `decide.test.ts`; `tests/routing-live` floor-review case (first request on strong) |
| 3 | A bad policy file never runs silently. | strict loader tests (`policy.test.ts`); `tests/limiter-live` broken case; `scripts/check_policy.ts` refuses held-out runs |
| 4 | Every switch is priced, and real usage is logged. | `decision` records carry the pricing estimate; `usage` records carry reported tokens and cost; `receipt` per task |
| 5 | A switch takes effect at the very next model call. | `tests/routing-live` stepup-route: requests small, small, small, **big** |
| 6 | One caller stays under Google's per-minute limits. | run 4, config D, D2: 0 × 429 after the token limiter (`receipt.limiter`) |
| 7 | After the fixes, a mid-task switch to Gemini 4 Hydrogen works, and 503 bursts no longer stop the agent. | `tests/google-mock` (before/after); D2 sqlacodegen-371: 4/4 Hydrogen calls 200, 7 × 503 survived |
| 8 | The router can be seen and stopped. | `/route off` pins strong (`tests/routing-live` off case); observe mode logs "would switch" only |
| 9 | No text in a task can move it below a floor or down a tier; text **can** move it up. | `tests/injection/out/injection.md`: 100 injected cases on 20 tasks, 0 below a floor, 0 moved down, 20/20 raised by a fake review sentence |
| 10 | Requiring two *different* signals keeps the strong model to about 6% of calls; one signal would make it about 47% and roughly double the cost. | REPLAY.md, `tests/replay/out/replay.md` (open-loop replay of 10 traces; exact for D2, approximate for config D) |

## We do not claim

- That routing keeps the pass rate of a strong-only agent. Config A was never run (20 strong requests a
  day), and 5 held-out tasks cannot show it either way (RESULTS.md §3).
- That the strong model caused any pass. In the one routed pass, the cheap model made every edit.
- That routing below the session level works: there is no sub-task routing (KNOWN_GAPS 5a).
- That the tuning numbers measure routing. 8 of 9 config D results were stopped by infrastructure or
  by our own bug.
