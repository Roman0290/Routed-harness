# POLICY.md: the routing rules in plain words

The rules live in [plugin/router/policy.yaml](plugin/router/policy.yaml) (version 1, hash `e8d288799fec`
at the freeze). This page explains each rule. If the two ever disagree, the YAML file is what runs.

## Who decides what

- The **engine** ([engine.ts](plugin/router/engine.ts), `rules-v1`, no LLM) proposes a starting tier from the
  task text: `review` or `plan` tasks are marked as such, everything else is `code`.
- The **policy** ([decide.ts](plugin/router/decide.ts)) makes the decision. It can overrule the engine, and
  floors are applied **after** the engine, so no engine output and no text in the task can push a floor task
  below its floor.
- A decision is made after **every turn** and takes effect at the **next** model call (tested: a switch
  applies to the very next request, `tests/routing-live`).

## The tiers

| Tier | Model | List price per 1M tokens (input / output / cached input) |
|---|---|---|
| cheap | `google/gemini-3.5-flash-lite` | $0.30 / $2.50 / $0.03 |
| strong | `google/gemini-4-hydrogen` | $1.50 / $7.50 / $0.075 |

The strong model is 5× the cheap one on input and 3× on output. A new task starts on **cheap**.

## The rules, in the order they are checked

1. **Off switch.** `/route off` (or `ROUTER_MODE=off`) pins the **strong** tier for the rest of the run.
   Nothing else is checked.
2. **Daily quota.** A tier whose model has no free requests left today is never switched to. If the
   current model runs out, the router moves to the highest tier that still has requests, and logs it loudly.
3. **Step up** one tier when **2 different signals** were seen within the **last 3 turns**. The signals:
   - `tool_error`: a tool call failed (for example a shell command exited with an error).
   - `failing_tests`: test output shows failures **after the agent has edited a file**. Failing tests before
     any edit are the agent reproducing the bug, which is expected, so they are not a signal. A shell
     command that failed only because tests failed counts once, as `failing_tests`.
4. **Step down** one tier after **4 calm turns** in a row (no signal), never below the engine's tier. A
   failed model call (for example a 503) is not a calm turn.
5. **Ceiling.** Once a task has cost $1.00 at list price, no more step-ups (a floor still applies).
6. **Floors.** Tasks of kind `review` or `plan`, and tasks that touch a path under `payments/` or `auth/`,
   run on **strong** or higher. A floor is never given up for cost or for the switch-spacing rule.
7. **Spacing.** No switch within **2 turns** of the last one (floors excepted).
8. **Payback, for switches down only.** A switch to a cheaper model throws away the warm prompt cache.
   [pricing.ts](plugin/router/pricing.ts) prices staying against switching; a step-down happens only if it
   pays back within **5 later calls**. Switches **up** are made for quality, so they do not need to pay back,
   but their extra cost is still estimated and logged.

## Rate limits (from Google AI Studio, project routing-agent, read 10 Dec 2026)

| Model | Requests/min | Requests/day | Input tokens/min (we pace at) |
|---|---|---|---|
| Hydrogen | 5 | 20 | 250,000 (225,000) |
| 3.8 Flash | 5 | 20 | 250,000 (225,000) |
| 3.5 Flash-Lite | 15 | 500 | 250,000 (225,000) |

Google counts **cached** tokens in the per-minute input limit, so we pace at 10% below it. One limiter per
model is shared by every caller in the Pi process. After a 429 the model rests 30 s, after a 503 10 s, or
as long as the server's `Retry-After` header asks.

## What makes the policy refuse to load

The loader ([policy.ts](plugin/router/policy.ts)) is strict: an unknown key, a missing key, a wrong type, a
tier name that does not exist, a tier model with no rate limit, a step-up that could never fire, or a floor
with no condition stops it. The router then logs `policy_error` and runs in **off** mode (pinned to
strong). A renamed key can never fall back to a default without anyone noticing. Before every held-out run,
[scripts/check_policy.ts](scripts/check_policy.ts) loads the file with the same code, and the run does not
start if it fails.
