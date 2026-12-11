# The Routed Harness (TRP2 Week 1)

A model router for the [Pi](https://pi.dev) coding agent (1.8.0), run on SWE-rebench tasks with Harbor
0.28.0. The agent starts on a cheap model (Gemini 3.5 Flash-Lite) and steps up to a strong one (Gemini 4
Hydrogen) when two different trouble signals appear. Every decision is priced, recorded and can be
switched off.

## Read first

| File | What it says |
|---|---|
| [MEMO.md](MEMO.md) | one page: does routing pay? |
| [RESULTS.md](RESULTS.md) | every run, the numbers, the held-out method |
| [CLAIMS.md](CLAIMS.md) | what we claim and the evidence for each claim |
| [FAILURES.md](FAILURES.md) | what broke; the predictions scored |
| [KNOWN_GAPS.md](KNOWN_GAPS.md) | what is missing or weak |
| [DESIGN.md](DESIGN.md) | how it works and why |
| [POLICY.md](POLICY.md) | the routing rules in plain words |
| [REPLAY.md](REPLAY.md) | how to check every number |
| [HELDOUT.md](HELDOUT.md), [TUNING.md](TUNING.md) | the task lists |

## Layout

- `plugin/router/`: the Pi extension.
  - `index.ts`: hooks, trace, receipt, `/route`.
  - `policy.yaml` + `policy.ts`: rules and their strict loader.
  - `engine.ts`, `decide.ts`: proposal and decision.
  - `pricing.ts`: switch payback.
  - `limiter.ts`: shared rate limits.
  - `sigfix.ts`: thought signatures after a switch.
  - `*.test.ts`: unit tests.
- `harbor_agent/routed_pi.py`: Harbor agent that installs the plugin into each task container.
- `scripts/`: task selection, tuning and held-out runners, freeze, policy preflight, results summary.
- `tests/`: Pi + router against fake model servers (`routing-live`, `limiter-live`, `google-mock`,
  `switch-timing`).
- `runs/`: raw Harbor job folders, run logs, the tuning selection and the freeze record.
- `docker/`: the pinned Pi 1.8.0 sandbox image.

## Quick check (no key, no network)

```
plugin/router/test.sh
tests/google-mock/run.sh
```

## Keys

Keys are read from `~/.config/trp/keys.env` and are never stored in this repository.
