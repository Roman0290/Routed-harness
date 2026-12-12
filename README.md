# The Routed Harness (TRP2 Week 1)

A model router for the [Pi](https://pi.dev) coding agent, run on SWE-rebench tasks with Harbor. The agent
starts on a cheap model (Gemini 3.5 Flash-Lite) and steps up to a strong one (Gemini 4 Hydrogen) when two
different trouble signals appear. It can hand small jobs to a fresh sub-agent with a written spec. Every
decision is priced, recorded and can be switched off.

**Pinned platform:** Pi **1.8.0** (`@earendil-works/pi-coding-agent`, image `pi-sandbox:1.8.0`, [docker/](docker/)),
Harbor **0.28.0**, agent adapter **`harbor_agent.routed_pi:RoutedPi`** (a subclass of Harbor's built-in Pi
agent that uploads this plugin into each task container). The plugin was frozen at 11 Dec 2026, 21:54 UTC
(`runs/freeze.json`, tag `week1-frozen-v2`; see KNOWN_GAPS 9).

## Install (one command)

```
scripts/install_plugin.sh            # into $PI_CODING_AGENT_DIR or ~/.pi/agent/extensions/copperline-router
```
Then run Pi as usual. `PI_ROUTER_MODE=observe|route|off` (default observe), `PI_ROUTER_ENGINE=rules-v1|features-v1`,
`PI_ROUTER_TRACE_DIR=<dir>`. In a session: `/route` explains the last decisions, `/route off` pins one model,
`/route on` resumes.

## Run a configuration through Harbor (one command)

```
scripts/run_tuning.sh <A|B|D|D2|D3|E> <first#> <last#>    # tuning tasks, numbered as in TUNING.md
scripts/run_heldout.sh <D3|B>                             # the 5 held-out tasks (HELDOUT.md); checks the freeze first
```
Keys are read from `~/.config/trp/keys.env` (`GEMINI_API_KEY`) and are never stored in this repository.
Configs C (pi-jev-router) and F (another harness) are not supported (KNOWN_GAPS 5c).

## Read first

| File | What it says |
|---|---|
| [MEMO.md](MEMO.md) | one page for the VP: the recommendation |
| [RESULTS.md](RESULTS.md) | every run, the numbers, the held-out method and results (D3: 2/5 passed, 0 strong calls), the injection test, estimates vs usage |
| [CLAIMS.md](CLAIMS.md) | each claim, its confidence, and the evidence |
| [FAILURES.md](FAILURES.md) | what broke; the predictions scored |
| [KNOWN_GAPS.md](KNOWN_GAPS.md) | what is missing or weak |
| [DESIGN.md](DESIGN.md) | how it works and why |
| [POLICY.md](POLICY.md) | the routing rules in plain words |
| [REPLAY.md](REPLAY.md) | one policy change replayed over the traces; how to check every number |
| [HELDOUT.md](HELDOUT.md), [TUNING.md](TUNING.md) | the task lists |

## Layout

- `plugin/router/`: the Pi extension.
  - `index.ts`: hooks, trace, receipt, `/route`, the `subtask` tool.
  - `policy.yaml` + `policy.ts`: the rules and their strict loader.
  - `engine.ts`: engines `rules-v1` and `features-v1` (no LLM) behind one interface.
  - `decide.ts`: the policy rules.
  - `pricing.ts`: switch cost and payback.
  - `subtask.ts`: sub-task spec, tier and child process.
  - `limiter.ts`: shared rate limits.
  - `sigfix.ts`: thought signatures after a switch.
  - `*.test.ts`: unit tests.
- `harbor_agent/routed_pi.py`: the Harbor agent.
- `traces/`: one JSONL decision record per decision for every graded run, copied from `runs/` by
  `scripts/collect_traces.py` (sub-task children as `<task>.sub-d<N>-<i>.jsonl`).
- `runs/`: raw Harbor job folders: per-task test result, provider-reported usage, receipts, Pi logs.
- `scripts/`: task selection, runners, install, freeze, policy preflight, results summary, estimate check,
  trace collection.
- `tests/`: Pi + router against fake model servers (`routing-live`, `limiter-live`, `google-mock`,
  `switch-timing`, `subtask-live`), plus the offline `injection` test and the policy `replay`.

## Quick check (no key, no network)

```
plugin/router/test.sh          # 70 unit tests + YAML cross-check
tests/subtask-live/run.sh      # sub-tasks in real Pi against a fake server
tests/injection/run.sh         # injection test on the 20 tuning task texts
tests/replay/run.sh            # policy replay (REPLAY.md)
tests/replay/run_heldout.sh    # same replay over the held-out D3 traces (after the fact)
```

## Credits

Written for this project, with AI coding agents (Claude Code), and checked by the author. The sub-task
process start (`pi --mode json -p --no-session`, how Pi starts itself) follows Pi's own
`examples/extensions/subagent` (MIT, Pi 1.8.0). No code from pi-jev-router or other routers was copied.
