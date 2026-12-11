# Status and decisions — updated Mon 7 Dec 2026, ~19:35 local

## Platform (checked)
| Item | State |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0**, container image `pi-sandbox:1.8.0` (`docker/Dockerfile.pi`) |
| Harbor | **0.28.0** in `.venv/` (Python 3.12.3). `harbor_agent.routed_pi:RoutedPi` imports OK as a subclass of Harbor's `Pi` agent |
| Machine | 7.1 GiB RAM → one SWE-rebench task at a time, close Chrome before runs. 4 GB swap |
| Repo | `git init` done, **no commit yet**, no GitHub remote yet |

## Decisions made today
1. **Free tiers only — no budget for credits.** The assignment allows free tiers (p.7: "Free tiers are allowed, but their limits are tight"). The document names **no specific provider or key**; Anthropic/OpenAI price sheets are cited only as sources.
2. **Providers: Google AI Studio (free tier) + OpenRouter (`:free` models).**
   Pi env names: `GEMINI_API_KEY`, `OPENROUTER_API_KEY` (Harbor also accepts `GEMINI_API_KEY`).
3. **Key storage:** real keys only in `~/.config/trp/keys.env` (chmod 600, outside the repo). Project `.env` stays empty (git-ignored). `.env.example` = empty template, safe to commit. Keys go only into containers (`docker run -e NAME`).
4. **Honest cost reporting:** actually paid = **$0**. Costs in RESULTS will also be shown at **list prices, labelled as estimates**, with the price sheet and date.
5. **Engine 2 candidate:** a hosted decision model instead of Jev (Jev needs a Vercel AI Gateway key): Google **Gemini Decision 1** (free: 200 RPM, 10,000 RPD) or OpenRouter free decision models.

## Candidate model pool (not final — waiting for rate limits)
| Role | Model | List price in / out per 1M | Free-tier test |
|---|---|---|---|
| A (strong) | google/gemini-4-hydrogen | $1.50 / $7.50 | ❌ 503 then **429 quota** after 2 requests |
| A backup | google/gemini-3.8-flash | $0.75 / $3.75 | ❌ 503 busy |
| B (cheap) | google/gemini-3.5-flash-lite | $0.30 / $2.50 | ✅ OK (no cache on free tier) |
| 2nd provider | openrouter/recursive/flint-v1.1:free | free | ✅ OK |

3× rule: Hydrogen/Flash-Lite = 5× ✅; 3.8 Flash/Flash-Lite = 2.5× ❌.
Free limits: OpenRouter **50 requests/day**, 20/min with < $10 credits ever purchased (openrouter.ai/docs/api-reference/limits, read 7 Dec). Google per-model limits are not on the docs page; see AI Studio → Rate Limit.
Google free tier: data "used to improve our products" — fine for public SWE-rebench code, never private data.

## Keys — current state (lengths only, never values)
| File | GEMINI_API_KEY | OPENROUTER_API_KEY |
|---|---|---|
| `~/.config/trp/keys.env` (19:19) | 53 chars = **OLD key, leaked in a screenshot** | 73 chars |
| project `.env` (19:31) | 53 chars = new key saved by user | 73 chars |

**Incident:** the old Gemini key (ending …C0kA) appeared in a screenshot sent to chat → must be deleted in AI Studio and replaced.
**To do:** move both keys from project `.env` into `~/.config/trp/keys.env`, empty the project `.env`, retest.

## To-do (in order)
- [ ] A1 Move keys to private file, empty project `.env` (waiting for user's "go")
- [ ] A2 Retest keys with one tiny request each
- [ ] A3 User: confirm old key …C0kA deleted in AI Studio
- [ ] B1 User: screenshot AI Studio → Rate Limit (RPD for Hydrogen, 3.8 Flash, 3.5 Flash-Lite)
- [ ] B2 Choose final pool A / B / 2nd provider; check 3× rule
- [ ] C1 Find Harbor SWE-rebench dataset name; pick one small tuning task
- [ ] C2 First real Harbor run with `RoutedPi` on Flash-Lite; confirm `plugin_loaded` in the trial logs
- [ ] C3 Compare estimates vs reported usage; count requests per task
- [ ] D1 User: create GitHub repo → first commit/push after a no-keys check
- [ ] E1 User: read Sim Hours Author page / authoring skill
- [ ] E2 Draft world + 4 scenarios, SOURCES.md, PREDICTIONS.md (interim due **Wed 9 Dec 20:00 UTC**)

## Questions for the program team (stand-up)
1. Do we get API credits or keys?
2. With free models, may the 3× price rule use list prices?
3. How many held-out tasks? (one task at a time on 7 GB RAM)
4. Must the repository be public?

## Key retest, Thu 10 Dec 2026
Run 1 (old keys in ~/.config/trp/keys.env): all 4 got 401 (Google `ACCESS_TOKEN_TYPE_UNSUPPORTED`, OpenRouter "User not found"): old keys invalid. 0 quota used.
Run 2 (new keys, currently in repo `.env`, git-ignored): all 4 got **HTTP 200**, 1 request each.

| Model | Result | Notes |
|---|---|---|
| google/gemini-4-hydrogen | ✅ 200 | 20-token cap spent on thinking (empty text); prompt counted 41 tokens vs 7 on the others |
| google/gemini-3.8-flash | ✅ 200 "OK" | 15 thinking tokens |
| google/gemini-3.5-flash-lite | ✅ 200 "OK" | no thinking |
| openrouter/recursive/flint-v1.1:free | ✅ 200 | 20-token cap spent on reasoning; cost 0; key info: is_free_tier=true |

New-style Google keys start `AQ.` (53 chars) and work on generativelanguage.googleapis.com. One success does not show the daily limits: still need the AI Studio → Rate limits screenshot.
TODO: move the new keys to ~/.config/trp/keys.env (rule: keys only there).

## Built Thu 10 Dec (not committed yet)
- `plugin/router/policy.yaml` + `policy.ts` (strict loader: unknown/missing keys, unresolved tier names, providers without a rate limit = error) + `miniyaml.ts` (strict YAML subset; PyYAML cross-check)
- `plugin/router/limiter.ts`: one shared limiter per provider (per-minute pacing, cool-down after 429/503, Retry-After), wired into `before_provider_request` / `after_provider_response`
- Invalid policy → `policy_error` record + router off (no silent defaults)
- Tests: `plugin/router/test.sh` (33 unit tests + PyYAML check), `tests/limiter-live/run.sh` (real Pi 1.8.0 + fake server: 429 then retry held 5 s; renamed key → router off)
- Open: host preflight (refuse a Harbor run on an invalid policy), daily budget ledger across trials, real rate numbers, OpenRouter in the pool

## Fri 11 Dec: first real Harbor runs (task macbre__sql-metadata-583, Flash-Lite, observe mode)
Dataset: `swe-rebench/swe-rebench-leaderboard` (860 tasks, windows 2025_01..2026_03; held-out window 05-07/2026 is a separate 111-task set). Task files in ~/Desktop/tenacias/harbor-datasets (outside repo).
| Run | Result | Cause / fix |
|---|---|---|
| first-run (10 Dec) | stopped in env setup, 0 calls | 1.2 GB image download + session ended; image now pulled |
| run2 | Pi install failed, 0 calls | slow network: nvm Node download broke. Fix: Node 22.24.0 + Pi 1.8.0 prepared once in ~/Desktop/tenacias/harbor-cache/nvm, mounted read-only at /root/.nvm, `--ak skip_install=true` (disclose in KNOWN_GAPS: agent install differs from Harbor's default; task image unchanged) |
| run3 | **plugin_loaded in Harbor ✅ (req. 9)**, 22 calls, reward 0 | 429 `generate_content_free_tier_input_token_count` (250K input tokens/min, **cached tokens count**). Pi does not retry quota 429 → agent stopped. Fix: limiter `input_tokens_per_minute` (225K, 10% headroom), estimate = max(payload chars/4, last reported prompt), settle() with reported usage. Replay of run3: max 215K/min, 1 wait (+34 s) |
| run4 | **ran to the end, reward 0** (honest model failure: 23/24 tests pass, target test `test_double_inner_join` still fails) | 44 calls, **0 × 429**, 33 limiter waits (32 tpm, 1 cooldown) = 9 min of 12.5 min agent time; 2.42M prompt tokens (93% cached), 16.6K output; latency median 4.2 s, p90 7.3 s; $0.157 list (paid $0) vs est. $0.53 pinned to Hydrogen; token estimate median -1% |
Other harbor gotchas: `PYTHONPATH=$PWD` needed for `--agent harbor_agent.routed_pi:RoutedPi`; model must be `gemini/<id>` (RoutedPi renames provider to Pi's `google`); `--mounts` needs the long dict form.
run3 numbers (observe): median latency 2.1 s, p90 4.0 s, cache hit 70%, $0.043 list price vs est. $0.175 pinned to Hydrogen; paid $0.

Budget from run4 (~45 calls, ~2.4M prompt tokens per task): Flash-Lite 500 req/day -> ~10 tasks/day, >= ~11 min/task (225K tokens/min). Hydrogen 20 req/day < 45 calls -> config A cannot finish ONE task per day on the free tier.

## Fri 11 Dec: tuning set + engine 1 (not committed; user commits)
- `TUNING.md` (20 tasks, rule + seed 20261211, `scripts/choose_tuning.py`, `runs/tuning-selection.json`). All issue dates < held-out window (latest 2026-04-21; plopp-435 date not in public split). Bias: fixes <= 30 lines -> easier than held-out.
- Images for tasks 2-10 pulling in background (shared base ~850 MB cached; ~400-700 MB new per task).
- `engine.ts` (rules-v1: task kind review/plan/code; proposes start tier) + `decide.ts` (pure: off switch > step-up (2 different signals / 3 turns) > step-down (4 calm turns, payback-checked) > ceiling > floor (never held back) > too-soon > payback for downward switches). Plugin modes: observe | route | off; `/route off|on`; one `decision` record per turn (inputs, engine, rule, why, estimate, applied).
- Signals from real run4 data: failing tests BEFORE any edit = reproducing the bug (ignored); a bash call that failed because tests failed counts once (failing_tests).
- Bug fixed: Pi catalogue has cacheWrite 0 for Gemini -> cold switch priced as free. Now uncached tokens = input price when no write price.
- Finding: setModel in `before_agent_start` applies to the FIRST call (tests/routing-live: floor-review and off cases).
- Tests: 54 unit + PyYAML check + tests/limiter-live + tests/routing-live (4 cases) all pass.
- Open: engine 2; host preflight for invalid policy; daily ledger; config D tuning runs (needs Flash-Lite budget: ~10 tasks/day).

## Fri 11 Dec: config D tuning batch (route mode, engine 1) - in progress
| # | Task | Result | Notes |
|---|---|---|---|
| 1 | sql-metadata-583 | reward 0 | 42 calls, 0 switches, 8 tool_error, 2 edits, never failing_tests -> no step-up |
| 2 | prometheus-mcp-server-76 | reward 0 | 18 calls, 0 edits (agent gave up) |
| 3 | pint-pandas-287 | reward 0 | 39 calls, 0 edits, 11 x 503 |
| 4 | astroquery-3224 | INVALID | laptop suspended 09:57-15:20 UTC mid-run; rerun under systemd-inhibit |
Infra problems: Docker Hub TLS timeouts (driver now pre-pulls + retries infra failures before Pi starts); laptop sleep (batch now runs under `systemd-inhibit --what=sleep:idle:handle-lid-switch`).
Tuning observation (not acted on yet): cheap model often stops with 0 edits -> no signal -> never steps up. Candidate signal: "no edit after N turns" / "finished with 0 edits".

### Config D batch finished (11 Dec, 16:31 UTC)

| # | Task | Reward | Calls | Edits | Switch |
|---|---|---|---|---|---|
| 8 | packit-2684 | **1.0** | 53 | 2 | step-up at the end, Hydrogen call failed with 400 |
| 9 | sqlacodegen-371 | 0 | 75 | 2 | step-up, Hydrogen call failed with 400 |

Total config D: 1/9 passed. 2 switches, both broken.

**Bug found:** a switch from Flash-Lite to Hydrogen in the middle of a task gets
HTTP 400 "Function call is missing a thought_signature". Earlier tool calls in
the history have no signature Hydrogen accepts. Pi does not retry a 400, so the
agent stops. Planned fix: in before_provider_request, give every functionCall
part without a signature Google's placeholder
`thoughtSignature: "skip_thought_signature_validator"`. Test on the mock first.

### Correction + fixes after config D (11 Dec, ~16:45 UTC)

**Correction.** Earlier I wrote that in tasks 2-7 "the cheap model gives up without editing". That was
wrong. Pi's session logs show every one of tasks 2-7 ended on Google **503 UNAVAILABLE** several times in a
row: Pi's default retry (3 tries, 2/4/8 s) ran out and the agent stopped. These 6 results are
**infrastructure failures, not model results**. The proposed "no edit -> step up" rule was based on the
wrong reading and is dropped.

Config D, re-read: 1 pass (packit-2684), 2 fails that reached the switch and then hit the 400 bug
(sql-metadata-583 had no switch but did edit; sqlacodegen-371 switched), 6 stopped by 503s.

**Three fixes (all tested offline, no key, no quota):**
1. Switch bug (400 missing thought_signature): `plugin/router/sigfix.ts`. In `before_provider_request` every
   unsigned functionCall part of a model turn gets Google's placeholder
   `skip_thought_signature_validator`. Same-model history keeps its real signatures (Pi keeps them), so
   the fix only acts after a switch. The trace's `request` record has `signaturesAdded`.
2. 503 give-ups: the Harbor agent writes a Pi `settings.json` with `retry: maxRetries 8, baseDelayMs 5000,
   maxAgentDelayMs 60000` (waits 5, 10, 20, 40, 60, 60, 60, 60 s). Same for every config.
3. Turn counter: Pi's `turnIndex` restarts at 0 with every automatic retry, which broke `within_turns` and
   `min_turns_between_switches`. The plugin now keeps its own counter (`turn`; Pi's value is `piTurn`).
   A failed call (stopReason error) is logged as `turn_error` and does not count as a calm turn.

**Offline evidence:** `tests/google-mock/run.sh` (fake Google API that returns the real 400 for unsigned
tool calls and can return 503s; real policy.yaml):
- switch-nofix: step-up -> hydrogen gets **400** (the mock reproduces the bug)
- switch-fixed: step-up -> hydrogen gets **200**, agent finishes "done"
- 503-default: 4 x 503 in a row, Pi defaults -> agent gives up (exit 1)
- 503-settings: same 503s, new settings -> agent waits them out and finishes
Unit tests 59/59; routing-live and limiter-live unchanged.

### Config D2 check: sqlacodegen-371 (11 Dec, 18:40-19:01 UTC)

Same task and policy as config D #9, plus the 3 fixes. **Reward 1.0** (config D: 0, agent stopped by the 400).
- 79 calls: 75 Flash-Lite, 4 Hydrogen. 2 switches: step-up at turn 72 (tool_error + failing_tests after
  the edit), step-down at turn 76 (4 calm turns).
- **Switch fix works on the real API:** all 4 Hydrogen calls got 200; 66 placeholder signatures added per call.
- **Retry fix works:** 7 x 503 from Google, the agent never stopped.
- What Hydrogen did: checked the behaviour with 2 python commands, read `git diff`, ran the wider test
  suite. Flash-Lite made all the edits and wrote the final answer. So we can NOT say Hydrogen fixed it; the
  honest claim is "the switch no longer kills the run, and the strong model verified the fix".
- Cost (list-price estimate): $0.359; same tokens pinned to Hydrogen ~ $1.24. Paid: $0.
- One task, one run: not a statistic.

### Step 3 done: freeze, held-out script, document drafts (11 Dec, ~21:00 UTC)

- **Freeze:** `runs/freeze.json` (20:54 UTC): sha256 of 13 files (plugin .ts/.yaml, routed_pi.py,
  run_heldout.sh, check_policy.ts, HELDOUT.md). `scripts/freeze.py --check` passes; tested that a changed
  byte breaks it. A git tag can be added by the user after committing.
- **Held-out runner:** `scripts/run_heldout.sh <D2|B>`. Refuses if the freeze is broken or policy.yaml
  is invalid (`scripts/check_policy.ts`, the plugin's own loader; tested on a renamed key). Never reruns
  a held-out task that already ran. Log: runs/heldout-<C>.log.
- **Images:** the 5 held-out task images are downloading tonight (no quota); log runs/heldout-pull.log.
- **Docs drafted:** README, POLICY, DESIGN, KNOWN_GAPS, REPLAY, FAILURES (Brier 0.078, provisional),
  RESULTS (tuning final; held-out method written before the runs), CLAIMS, MEMO (skeleton).
- **Results tables:** `scripts/summarize.py` (from result.json + traces + pi.txt only).

### Provisional review 36/100 -> fixes and second freeze (11 Dec, 21:00-22:30 UTC)

Provisional autograder feedback (before held-out runs): Switch economics 3/5, Policy & engines 1/5,
Context integrity 1/5, Results 1/5, Calibrated claims 3/5, Explanation 1/5. What was done:

| Feedback | Fix | Where |
|---|---|---|
| No numbers for estimate vs reported usage | `scripts/estimate_check.py`: stay estimate median -41% (D2, 72 calls); switches +44% up, -16% down; 6/72 Google cache misses | RESULTS §5, DESIGN |
| Engine vs floor conflict not explained | "floor wins" section + example | POLICY, DESIGN |
| Only one engine | engine 2 `features-v1` (no LLM), engine registry, `confidence` on every proposal | engine.ts, engines.test.ts |
| Latency target not enforced | rule `step-down:latency` (median of last 3 calls > 120 s on a stepped-up tier) | decide.ts |
| No sub-task routing / spec | `subtask` tool: fresh `pi -p --no-session` child, spec only, own router state, depth limit 2, inherited floor (`PI_ROUTER_MIN_TIER`), child cost in parent ceiling | subtask.ts, index.ts, tests/subtask-live |
| Held-out results empty | runs after the quota reset (08:00 UTC 12 Dec): `scripts/run_heldout.sh D3`, then `B` | — |
| Claims without confidence | CLAIMS rewritten: confidence + evidence kind per claim | CLAIMS.md |
| Memo does not lead with a recommendation | rewritten: recommendation first (observe-mode pilot + paid baseline, ~100 tasks) | MEMO.md |
| (also) README install/run commands, traces/ | `scripts/install_plugin.sh`, configs D3/E in run_tuning.sh, `scripts/collect_traces.py` | README, traces/ |

Tests: unit 70/70; subtask-live (parent small, child+grandchild big under inherited payments floor, 3rd
level refused); routing-live, limiter-live, google-mock unchanged. Second freeze: 11 Dec 21:54 UTC, 14 files
(old record kept as runs/freeze-v1-2026-12-11T2054Z.json). Held-out config renamed **D3**. No held-out task
had run before it. Not yet seen in a real run: sub-task tool, engine 2, latency rule.
