# Admission results

World: `software/copperline-pi-routing-w1` v1.1.0 (Copperline agent platform, 15 components, domain `software`).
Loaded with **Upload package (zip) → Check → Save drafts** on the Week 1 Interim project card, then each
scenario's **Check** (Sim Hours Admission). Files as loaded: `interim/world/`.

| # | Incident (scenario id) | Caused by | Version | Admission | Date passed |
|---|---|---|---|---|---|
| 1 | The floor that disappeared (`floor-that-disappeared`) | plugin (policy file + dispatcher reader) | 1.1.1 | **admitted** | 9 Dec 2026 |
| 2 | Four processes, one quota (`quota-split-four-ways`) | provider (quota cut) + plugin (per-process limiter) | 1.0.1 | **admitted** | 9 Dec 2026 |
| 3 | The key that stayed behind (`the-key-that-stayed`) | provider key rotation + Pi (key loaded once at start) | 1.0.0 | **admitted** | 9 Dec 2026 |

## History of incident 1 (what failed, and why)

| Version | Result | Reasons given by Admission | What we changed |
|---|---|---|---|
| 1.0.0 (world 1.0.0) | failed | `no_symptom_checks` ×2, `baseline_not_failing`, `sealed_string_in_tool_result` | The fault sat on the composed `software/model-router` component, which has no fix actions or fix checks in the engine registry, so nothing could tell "broken" from "fixed". World 1.1.0 adds built-in units the engine can grade (`turn-queue`, `dispatcher`, `gemini-api`); the fault moved to `dispatcher` (`renamed-field-read-as-default`), with fix checks `reader_schema_current` and `fields_read_correctly`. Router views were removed from the scenario (likely source of the leak). |
| 1.1.0 | failed | `symptom_not_observed`, `symptom_resolves_itself`, `baseline_not_failing` | The fault was planted at 09:00, before the policy rename at 11:10, so it had nothing to pin. It is now planted right after the rename beat. |
| 1.1.1 | **admitted** | all six checks passed | |

Sim Hours ids carry the author prefix: `romankebede69-quota-split-four-ways`, `romankebede69-the-key-that-stayed`.
Project checklist on 9 Dec 2026: all six items green (3 of 3 admitted, 3 sealed halves complete).

## History of incident 2

| Version | Result | Reasons given by Admission | What we changed |
|---|---|---|---|
| 1.0.0 | failed | `oracle_did_not_repair`, `clean_world_shows_symptom` | Each dispatcher process could send 200 calls a minute, above the new 40/min limit, so even the healthy world (one shared limiter) broke the limit. A `worker.throttle` beat now sets 4 processes with a 40/min limiter: shared it fits the limit, per process it can reach 160/min. |
| 1.0.1 | **admitted** | all six checks passed | |

Incident 3 passed on its first admission run.

Lesson for the final week: a failure Sim Hours can grade needs a repair the engine can observe.
That is the same question our router must answer: what evidence shows a routing fault is really fixed?
