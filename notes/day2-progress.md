# Progress after Day 1 (written Mon 7 Dec 2026, evening)

## Built
| File | What it does | Tested? |
|---|---|---|
| `plugin/router/pricing.ts` | Switch-cost model: stay vs switch price of the next call from prompt size, cache warm/cold (time since last call vs TTL, compaction flag) and model prices; break-even number of calls; actual cost from reported usage | ✅ 7 unit tests (`pricing.test.ts`), incl. the assignment's 60k example: switch = 5× dearer, pays back after 5 calls |
| `plugin/router/index.ts` | Pi extension, **observe mode** (never switches yet). Writes JSONL: `plugin_loaded`, `session_start`, `pre_call` (estimates for every pool model), `request` (model really sent), `usage` (reported tokens, cost, latency, effort change), `signal` (tool errors), `compaction` (cache reset), `model_select`, `thinking_select`, `receipt`. `/route` command in plain words | ✅ in Pi 1.8.0 with a fake model server |
| `harbor_agent/routed_pi.py` | Harbor agent = Harbor's Pi adapter + uploads the plugin to `~/.pi/agent/extensions/copperline-router/` (and Harbor's isolated agent dir) before Pi starts; trace goes to the agent logs dir | ⚠️ imports OK with real Harbor 0.28.0 (subclass of `Pi`, `name()` = `pi`); **not yet run on a task** |
| `tests/switch-timing/` | Fake OpenAI-compatible server + probe extension + `run.sh` | ✅ |

## Result: does a model change during a run apply at the next LLM call? → YES (Pi 1.8.0)
How tested (`tests/switch-timing/run.sh <hook>`): Pi 1.8.0 in the pi-sandbox container, model `mock/mock-big`, against a local fake server
that asks for a bash tool call twice and then answers. A probe extension calls `pi.setModel(mock/mock-small)` during turn 0.
Evidence = the fake server's own request log (model field of each HTTP request) + the router's `request` records.

| Switch made in | Request 1 (turn 0) | Request 2 (turn 1) | Request 3 (turn 2) |
|---|---|---|---|
| `turn_end` of turn 0 | mock-big | **mock-small** | mock-small |
| `tool_execution_end` in turn 0 (mid-turn) | mock-big | **mock-small** | mock-small |

`model_select` fires with `source: "set"`. Output kept in `tests/switch-timing/out/`.
Limit: proven with the openai-completions transport only; recheck once with each real provider.

## Other things learned while testing
- Our cost calculation equals Pi's own `usage.cost.total` (0.00351 = 0.00351) → same price source.
- Pi's `ctx.getContextUsage().tokens` is **0/null before the first response** (and after compaction) → added a rough chars/4 fallback, logged as `promptTokensSource: "rough_chars_div_4"` (630 estimated vs 602 actual in the mock — the mock also counts chars/4, so this says nothing about real tokenizers).
- With the openai-completions transport Pi reports `cacheWrite: 0` (Chat Completions has no write field). The estimator assumes every uncached prompt token is a cache write (1.25×). **Must check against real usage** for each provider.

## Known gaps (start of KNOWN_GAPS.md)
1. Observe mode only: no policy file, no engines, no step-up/down, no sub-tasks, no off-switch to a pinned model yet.
2. Switching back to a model used earlier is treated as a cold cache (its old cache may still be warm). Under-estimates the benefit of returning.
3. Pi's own idle cache warming (`cache_warming_decision`, usage kind `cache_warm`) is not yet counted in the receipt.
4. Receipt "pinned to A" = same tokens re-priced at A's prices. A would take a different path → only an estimate (labelled).
5. Harbor agent imports with Harbor 0.28.0 but has not run a real task yet.
6. Fake-server cache numbers are invented; only Pi's mechanics are proven, not provider cache behaviour.

## Next (needs the user)
1. ~~Install Harbor~~ ✅ done by the user (0.28.0).
2. ~~API keys~~ ✅ free Google + OpenRouter keys (see `notes/status.md`).
3. First real run: `harbor run --agent harbor_agent.routed_pi:RoutedPi` on 1 SWE-rebench task with the cheap model; confirm `plugin_loaded` appears in the trial's agent logs (`router/trace-*.jsonl`).
4. Start the interim world + scenarios (due Wed 20:00 UTC).

## Free-tier key test (Mon 7 Dec 2026, ~19:20 local) — OBSERVED
Pool plan: free tiers only (no budget). Keys in ~/.config/trp/keys.env (outside repo), passed only into the Pi container with `-e`.
One request each, prompt "Reply with exactly one word: OK", Pi 1.8.0 in pi-sandbox:

| Model | List price in/out per 1M (Pi catalogue = Google sheet) | Result |
|---|---|---|
| google/gemini-3.5-flash-lite | $0.30 / $2.50 | ✅ OK |
| openrouter/recursive/flint-v1.1:free | free | ✅ OK |
| google/gemini-4-hydrogen | $1.50 / $7.50 | ❌ 503 "high demand", then **429 "exceeded your current quota"** on the 2nd request |
| google/gemini-3.8-flash | $0.75 / $3.75 | ❌ 503 "high demand" |

Consequences:
- Free tiers fail with 503 (overload) and 429 (quota) → runs need retry/backoff, and a failed call must not be counted as a model failure. **Candidate interim scenario (observed provider behaviour).**
- Google cache prices in Pi's catalogue: cacheWrite = 0 (implicit caching, no write premium) — different switch economics from Anthropic/OpenAI.
- 3x rule risk: if Hydrogen stays unusable, 3.8 Flash ($0.75) vs Flash-Lite ($0.30) is only 2.5x. Need Hydrogen's free quota, or another pairing. Ask program team.
