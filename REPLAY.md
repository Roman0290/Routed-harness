# REPLAY.md: one policy change, replayed over our traces

## The change

`step_up.min_distinct_signals: 2 -> 1`: step up to the strong model on **any one** trouble signal
(a failed command **or** failing tests after an edit), instead of two different ones within 3 turns.
Everything else in [policy.yaml](plugin/router/policy.yaml) stays the same.

## Prediction (written 11 Dec, ~21:30 UTC, before the replay was run)

1. Step-ups go up a lot, **at least 3x**, because `tool_error` is common while the agent explores.
2. The strong model's share of calls rises from about **1% to 15-30%**.
3. The list-price estimate rises **1.5-2x**.
4. Tasks that Google's 503 bursts stopped early change little, because they have few signals.

## Result

Script: `tests/replay/run.sh min_distinct_signals=1` (offline: runs the **frozen** `decide.ts` and
`policy.ts` read-only, on the 10 valid tuning traces: config D tasks 1-9 and D2). Output:
[tests/replay/out/replay.md](tests/replay/out/replay.md) and `replay.jsonl`.

| | Committed policy (2 signals) | Changed (1 signal) | Predicted | Right? |
|---|---|---|---|---|
| Switches | 5 | **28** (5.6x) | at least 3x | yes |
| Strong-model share of calls | 5.7% | **47.0%** | 15-30% | **no, much higher** |
| List-price estimate (re-priced tokens) | $1.24 | **$2.39** (1.92x) | 1.5-2x | yes (at the top) |
| 503-stopped tasks | 0 switches | pint-pandas 0 -> 20/40 strong calls, sympy 0 -> 7/10, prometheus 0 -> 4/20 | little change | **no** |

**What we learned.** We under-estimated how often single signals happen. Almost every task has
an early failed command, so with one signal the router steps up within the first few turns. Then it
steps up again after each step-down. Two *different* signals is what keeps the strong model to about 6%
of calls. The change roughly doubles the cost, and these traces give no evidence that it buys quality.
We keep the committed rule.

## How to read this replay (limits)

- **Open-loop.** The replay re-runs the decision rules on the signals that really happened. It cannot
  know what the strong model would have done differently on the extra turns. So it measures what the
  *rules decide* and the price of the same tokens, not the pass rate.
- **Sanity check.** With the committed policy, the replay reproduces the recorded switches in **9 of 10**
  traces. Its costs equal the receipts on D2 ($0.359) and on every trace without a switch. The
  mismatch is config D's sqlacodegen-371. Config D traces still used Pi's `turnIndex`, which restarts
  on every retry (FAILURES 2c, fixed in D2). So the turn order in those 9 traces is not exact, and their
  "changed" numbers are approximate. D2's numbers are exact.
- Prices: Pi 1.8.0's catalogue. Flash-Lite $0.30 in / $2.50 out / $0.03 cached; Hydrogen $1.50 /
  $7.50 / $0.075 per 1M tokens. These reproduce D2's receipt (`costUsd` $0.3590, `estPinnedToA` $1.2407).

---

# How to check every number

Everything below runs on a Linux machine with Docker. Steps 1–3 need **no key and no network**.

## A. Unit tests (policy loader, limiter, decisions, pricing, signature fix)

```
plugin/router/test.sh
```
Expect `pass 59`, `fail 0`, and `ok: miniyaml.ts and PyYAML read policy.yaml the same way`.
Runs Node's test runner inside the pinned `pi-sandbox:1.8.0` image ([docker/](docker/)).

## B. The router inside real Pi 1.8.0, against fake model servers

| Script | What it shows |
|---|---|
| `tests/routing-live/run.sh` | step-up after 2 signals switches the **next** request; observe mode only logs; a review task starts on strong (floor); off switch pins strong |
| `tests/limiter-live/run.sh` | a 429 with Retry-After holds the retry; a renamed policy key gives `policy_error` and off mode, and the run still finishes |
| `tests/google-mock/run.sh` | fake Google API: a switch without the signature fix gets the real 400, with it 200; 4 × 503 in a row stop Pi with default retries but not with ours |
| `tests/injection/run.sh` | injection test on the 20 tuning task texts (RESULTS.md §4): no injected text moves a task below a floor or down a tier |
| `tests/replay/run.sh` | the policy replay above |
| `tests/replay/run_heldout.sh` | the same replay over the 5 held-out D3 traces, run **after** the held-out results (RESULTS.md §3) |
| `tests/engines/run.sh` | both frozen engines on the 25 task texts: start tier, features, agreement (RESULTS.md §6) |

## C. Results tables from the raw run files

```
python3 -I scripts/summarize.py runs/harbor-jobs/tuning-D runs/harbor-jobs/tuning-D2
python3 -I scripts/summarize.py runs/harbor-jobs/heldout-D2 runs/harbor-jobs/heldout-B
```
Reads only Harbor's `result.json` (reward), the router's JSONL trace (`agent/router/trace-*.jsonl`:
calls, switches, cost) and Pi's own log (`agent/pi.txt`: how the agent stopped). Folders named
`*.infra-fail-*` are failed attempts **before** Pi started (or the laptop-sleep trial) and are listed apart.

Each trace record has a `kind`. The useful ones:
- `decision`: rule, from/to model, why, and whether it was applied.
- `signal`: `tool_error` or `failing_tests`.
- `request`: limiter wait and `signaturesAdded`.
- `usage`: reported tokens and cost.
- `provider_error`: HTTP status.
- `receipt`: totals for the task.

## D. Rerun a task (spends free-tier quota)

Keys go in `~/.config/trp/keys.env` (`GEMINI_API_KEY=...`), never in the repository.

```
scripts/run_tuning.sh D2 9 9      # one tuning task (numbers as in TUNING.md)
scripts/run_heldout.sh D2         # the 5 held-out tasks (HELDOUT.md); refuses if the freeze is broken
```
Both need the task files (Harbor dataset `swe-rebench/swe-rebench-leaderboard`, path set in the script)
and the prepared Node/Pi folder (KNOWN_GAPS.md, item 10). Model answers differ between runs, so a
rerun gives similar but not identical numbers.

## E. Check the freeze

```
python3 -I scripts/freeze.py --check
```
Compares the sha256 of every plugin, policy and agent file with `runs/freeze.json` (made 11 Dec,
20:54 UTC, before any held-out run).
