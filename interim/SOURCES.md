# Sources

Every mechanism in the world and the three incidents, with where it is documented **[doc]** or where we
saw it in our own runs this week **[obs]**. Aliases in bold; full references at the end.

## Incident 1: The floor that disappeared (plugin)

| Mechanism in the incident | Source | Kind |
|---|---|---|
| The plugin reads `route-policy.yaml` at the start of every turn and applies a floor tier to `review` and `plan` task paths | **Router design** (our plugin's planned policy file; the current code is observe-only) | design |
| A Pi extension can change the model for the very next LLM call, so a wrong tier takes effect at once | **Pi extensions** (`pi.setModel`, `turn_end`, `before_provider_request`); **Switch test** (setModel in `turn_end` → next request used the new model) | [doc] + [obs] |
| A reader that does not know a renamed key gets "nothing" and silently uses its default (`policy.floor ?? default_tier`) | **Sim Hours catalogue** mechanism `renamed-field-read-as-default`; ordinary JavaScript/YAML behaviour: a missing key is `undefined`, not an error | [doc] |
| Pool and prices: gemini-4-hydrogen $1.50/$7.50, gemini-3.8-flash $0.75/$3.75, gemini-3.5-flash-lite $0.30/$2.50 per 1M tokens | **Pi catalogue 1.8.0** = Google price sheet, checked 7 Dec 2026; **Free-tier test** | [doc] + [obs] |
| Decoy: Gemini 503 "model overloaded" burst | **Free-tier test**: hydrogen and 3.8-flash answered 503 "high demand" on 7 Dec | [obs] |
| Decoy: scheduled key rotation | **Key leak**: we really had to delete and replace a Gemini key this week | [obs] |

## Incident 2: Four processes, one quota (provider + plugin)

| Mechanism in the incident | Source | Kind |
|---|---|---|
| Gemini returns 429 when the quota is spent | **Gemini rate limits** ("the API returns a `429 RESOURCE_EXHAUSTED` error"); **Free-tier test**: hydrogen answered 429 "exceeded your current quota" on the 2nd request | [doc] + [obs] |
| The limit can change under you: it depends on the usage tier, and "your rate limits will automatically update" | **Gemini rate limits** | [doc] |
| One limit shared by every caller; a limiter in each process does not see the others | **Gemini rate limits** ("applied per project, not per API key"); **Sim Hours catalogue** mechanism `rate-limit-per-process` | [doc] |
| OpenRouter free limits: 20 requests/min, 50/day | **OpenRouter limits** | [doc] |
| Decoys: the 503 burst and the 13:30 key rotation | **Free-tier test**, **Key leak** | [obs] |

Simplification: Google counts limits **per project**; the world has one team key in one project, so
"per key" in the world's text means the same thing. The tier change at 12:30 is invented; the docs only
say the limits can change.

## Incident 3: The key that stayed behind (Pi + provider)

| Mechanism in the incident | Source | Kind |
|---|---|---|
| Pi gets the provider key from the environment (`GEMINI_API_KEY`), which is read when the process starts | **Gemini API keys** ("Set the environment variable `GEMINI_API_KEY`… client libraries automatically detect and use these variables"); **Status notes**: our keys go into the Pi container only with `docker run -e` at start | [doc] + [obs] |
| A rotated or deleted key stops working; a process that keeps the old one fails until it is restarted | **Gemini API keys** ("Disable or delete the compromised key", "delete or revoke your old traffic key"; that the old key then stops working is implied, not stated); **Sim Hours catalogue** `stale-credential-cache` | [doc] |
| Key rotation really happens here | **Key leak**: a Gemini key leaked in a screenshot on 7 Dec and had to be deleted and replaced | [obs] |
| Failed turns wait in the queue and are retried, so purging the queue loses work | **Sim Hours catalogue** (queue retries until `max_attempts`); world design | [doc] |

## World (all incidents)

| Part of the world | Source | Kind |
|---|---|---|
| Pi 1.8.0 turns, compaction, cache warming, usage fields, `/route` command | **Pi extensions** | [doc] |
| Cache prices and lifetimes (Anthropic 5 min / 1 h, read 0.1× or less; OpenAI 30 min) | **Prompt caching prices A**, **Prompt caching prices B** | [doc] |
| Google: implicit caching, cacheWrite = 0 in Pi's catalogue; no cache on the free tier in our test | **Pi catalogue 1.8.0**, **Free-tier test** | [doc] + [obs] |
| Harbor 0.28.0 runs Pi in a container, one SWE-rebench task at a time (7 GB RAM) | **Day 1 notes** | [obs] |

## Full references

- **Pi extensions**: Pi coding agent 1.8.0, `docs/extensions.md` in the npm package `@earendil-works/pi-coding-agent@1.8.0`. Read 7 Dec 2026.
- **Pi catalogue 1.8.0**: model catalogue shipped in the same package (prices, cache fields). Read 7 Dec 2026.
- **Switch test**: our test `tests/switch-timing/run.sh`, results in `tests/switch-timing/out/` and `notes/day2-progress.md`. Run 7 Dec 2026.
- **Free-tier test**: one request per model with our free keys, Pi 1.8.0 in container, `notes/day2-progress.md` ("Free-tier key test"). Run 7 Dec 2026, ~19:20.
- **Key leak**: `notes/status.md`, "Keys — current state" (old key deleted and replaced). 7 Dec 2026.
- **Status notes / Day 1 notes**: `notes/status.md`, `notes/day1.md`.
- **Router design**: `plugin/router/index.ts` (observe mode today) and the policy file planned in the Week 1 brief.
- **Gemini rate limits**: Google, "Rate limits", https://ai.google.dev/gemini-api/docs/rate-limits (now served at aistudio.google.com/docs/rate-limits). Read 9 Dec 2026.
- **Gemini API keys**: Google, "Using Gemini API keys", https://ai.google.dev/gemini-api/docs/api-key (now aistudio.google.com/docs/api-key). Read 9 Dec 2026.
- **OpenRouter limits**: OpenRouter, API reference "Limits", https://openrouter.ai/docs/api-reference/limits. Read 7 Dec 2026.
- **Prompt caching prices A**: Anthropic, Prompt caching, developer documentation. Read 7 Dec 2026.
- **Prompt caching prices B**: OpenAI, Prompt caching, API documentation. Read 7 Dec 2026.
- **Sim Hours catalogue**: `simhours-scenario-author` skill, `reference/catalog.json` (mechanisms, fault drivers, grader checks), downloaded from Sim Hours 8 Dec 2026.
