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
