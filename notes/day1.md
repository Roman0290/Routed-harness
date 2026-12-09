# Day 1 notes — Mon 7 Dec 2026

## Setup state
| Item | Status |
|---|---|
| Docker 29.6.2 | works, user in `docker` group |
| Machine | 12 CPU, **7.1 GiB RAM (only ~1.4 GiB free while desktop runs)**, 284 GB disk free |
| Pi | **@earendil-works/pi-coding-agent 1.8.0** (published 3 Dec 2026), needs Node ≥ 22.19 → host has Node 20, so Pi runs only in container |
| Pi container | `docker/Dockerfile.pi` → image `pi-sandbox:1.8.0` built; `pi --version` = 1.8.0 |
| Plugin loads | `plugin/probe/probe.ts` loaded in container: "extension loaded" + `session_start` fired (no API key yet, so no model call) |
| Harbor | **0.28.0 installed** by the user (7 Dec, 18:57) in `.venv/` (Python 3.12.3), after `sudo apt install python3.12-venv`. `.venv/bin/harbor --version` → 0.28.0 |
| API keys | **Free tiers only** (no budget): Google AI Studio + OpenRouter. Stored in `~/.config/trp/keys.env` (chmod 600, outside repo). See `notes/status.md` |

## Pi extension API — what matters for the router (docs/extensions.md in the 1.8.0 package)
- Each **turn = one LLM request**. Hooks per request, in order: `context` → `context_with_system` → `before_provider_headers` → `before_provider_request` → `after_provider_response` → `message_*`.
- `pi.setModel(model)` / `pi.setThinkingLevel(level)` change model / effort for the session; fire `model_select` / `thinking_level_select`. Returns false if no key.
  - **Docs do NOT say whether a change made mid-run applies at the next LLM call.** → must test (Day 2). Plan: probe extension calls `setModel` in `turn_end` of turn 1 and logs the model in `before_provider_request` of turn 2.
- `turn_end` sees the tool results → place to read signals (failed command, failing tests) and decide for the next call.
- `tool_execution_end` sees every finished tool call incl. errors → failure signal.
- **Compaction**: auto when `contextTokens > contextWindow − 16384` (reserveTokens), keeps last ~20k tokens + a summary. Events `session_before_compact` / `session_compact` (reason manual/threshold/overflow). Summary requests disable cache writes. After compaction the prefix changes → **treat as a cache reset (cheap moment to switch)**.
- `cache_warming_decision`: Pi *already* has its own idle cache-warming with `warmCost` / `missCost` estimates. Our plugin must account for it (it adds `usage` entries of kind `cache_warm`).
- Usage per assistant message: `input, output, cacheRead, cacheWrite, totalTokens, cost{...}`. `cost.totalFromProvider` says if cost is billed or catalog-estimated.
- `pi.appendUsage({kind:"subagent",...})` to count sub-task usage in the parent session.
- `pi.registerCommand("route", ...)` for `/route`; `pi.registerFlag` for an off switch.
- `before_provider_request` can rewrite the payload — **avoid outside sub-tasks** (every byte changed near the front = cache miss).
- Examples shipped with Pi: `examples/extensions/jev-router.ts` (113 lines), `examples/extensions/subagent/` (sub-agent starting point, 1258 lines), `custom-compaction.ts`, `trigger-compact.ts`, `model-status.ts`, `provider-payload.ts`.
- Pi catalogue has a compat flag **`supportsMidConvoEffort`** per model (true for Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.1/5.2, GPT-6.x). Hint for "is changing effort cheaper than changing model".

## pi-jev-router 0.5.0 (MIT)
- Chooses model + effort **once per session** with Jev (via Vercel AI Gateway key), then stays pinned. No mid-session switching, no evaluation. Command `/jev`. Config in `~/.pi/agent/settings.json` → `jevRouter`.

## Harbor 0.28.0 — Pi adapter (`harbor/agents/installed/pi.py`)
- Runs `pi --print --mode json --session-dir ... --model ... [--extension ...] [--thinking ...]`.
- Options: `reasoning_effort`/`thinking`, `max_turns`, `model_api`, `context_window`, `max_output_tokens`.
- **It only adds its own extensions (MCP adapter, max-turns). No option to load ours.**
  → Plan: write `harbor_agent/routed_pi.py`, a subclass of Harbor's `Pi` that uploads our plugin and adds `--extension`; run it with `harbor run --agent harbor_agent.routed_pi:RoutedPi ...` (Harbor's `--agent` accepts `module.path:ClassName`).
- Harbor collects usage incl. `cacheRead`/`cacheWrite` from Pi's session files → good for runs/.

## Prices (checked 7 Dec 2026 on the official pages)
Anthropic (platform.claude.com/docs/en/about-claude/pricing, prompt-caching):
- Cache write 5 min = **1.25×** input, 1 h = **2×**. Cache read = **0.1×** on most models; **0.05×** Opus 5.5 / Sonnet 5.5; **0.025×** Fable 5.1/5.2.
- Lifetime 5 min default (refreshed free on every hit), 1 h optional. Min cacheable prompt 512 tokens (new models).
- Changing thinking config **invalidates message cache**; effort change "can invalidate message blocks"; setting effort to the default = no invalidation.
- Usage fields: `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`.

OpenAI (developers.openai.com/api/docs/guides/prompt-caching, /pricing):
- GPT-5.6+: cache write **1.25×** (30 min) or 2.5× (12 h); read **0.1×**, or **0.05×** for GPT-6.2 Astra/Sol, 6.1 Sol/Terra.
- Lifetime 30 min minimum (GPT-5.6+). Min 1,024 tokens. Automatic.
- Changing `reasoning.effort` "can rewrite hidden system instructions" → cache miss; on GPT-6+ use a `configuration_update` message to keep the prefix.
- Usage: `input_tokens_details.cached_tokens`, `input_tokens_details.cache_write_tokens`.

| Model | in $/M | cache read | cache write (short) | out $/M |
|---|---|---|---|---|
| Claude Opus 5.5 | 4 | 0.20 | 5 | 20 |
| Claude Sonnet 5.5 | 2 | 0.10 | 2.5 | 10 |
| Claude Haiku 5.5 (≤100k) | 0.10 | 0.01 | 0.125 | 0.50 |
| GPT-6.2 Astra | 8 | 0.40 | 10 | 40 |
| GPT-6.2 Sol | 2 | 0.10 | 2.5 | 10 |
| GPT-6.1 Terra | 1 | 0.05 | 1.25 | 5 |
| GPT-6 Luna | 0.10 | 0.01 | 0.125 | 0.50 |

Pi's catalogue matches these for the rows checked. **Gap: Pi's catalogue has no `promptCache` lifetime for any OpenAI model** (Anthropic: 300 s / 3600 s). Our switch-cost estimator must supply OpenAI's 30 min itself.

Note: the assignment's example (read 0.05×) matches Opus 5.5 / GPT-6.2, but not older models (0.1×). The ratio depends on the model.

## Draft model pool (to decide with the team / budget)
- **A (strongest)**: Claude Opus 5.5 ($4 / $20) — or GPT-6.2 Astra ($8 / $40) if budget allows.
- **Middle**: GPT-6.2 Sol ($2 / $10).
- **B (cheapest)**: GPT-6 Luna or Claude Haiku 5.5 ($0.10 / $0.50) — 40× cheaper than Opus 5.5 (rule needs ≥ 3×).
- Two providers ✔. Second engine idea if no Jev: OpenAI's `gpt-6-luna` classifier ("openai-decisions" API in Pi's catalogue).

## Open questions for Day 2
1. Does `setModel` during a run take effect at the very next call? (test with probe + real key)
2. Does a thinking/effort change keep the cache with each provider? (read usage cacheRead after the change)
3. How does the Harbor Pi run show that our extension loaded? (probe writes a line at load → check Harbor logs)
4. RAM: one SWE-rebench task needs ≥ 4 GB; this machine has 7 GB → run **one task at a time**, close the browser.
