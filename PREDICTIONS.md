# Predictions

Probability that each incident happens during this week's **tuning and held-out runs**
(9–12 Dec 2026), written 9 Dec 2026 before the interim deadline. Not to be edited after
Wednesday 9 Dec 20:00 UTC (the deadline on the Sim Hours project page). Scored on Saturday against FAILURES.md with a Brier score.

"Happens" means the same mechanism shows up in our own runs, not the exact story in the world.

| # | Incident | Probability | Short reason |
|---|---|---|---|
| 1 | The floor that disappeared: the plugin reads a renamed policy key, gets the default, and floor tasks run on the cheap model | **0.15** | The policy file does not exist yet; we write it this week and will rename keys at most once |
| 2 | Four processes, one quota: separate callers each respect "the" limit and together go over the shared Gemini quota, giving 429s | **0.45** | We already got a 429 after 2 requests on the free tier; sub-tasks and retries add parallel callers on one project |
| 3 | The key that stayed behind: a key is rotated while Pi runs and Pi keeps the old one | **0.10** | Runs are short and each container reads the key at start; it needs a rotation during a run |

## Reasons

### 1. The floor that disappeared: 0.15
- Our plugin (`plugin/router/index.ts`) is **observe-only today**: no policy file, no floor yet. The floor and the policy loader are written this week, so the code that could misread a key is new and untested.
- The failure needs a **rename** of a policy key after the loader is written. We expect one tidy-up of the policy before the held-out run, which makes it possible, not likely.
- Against it: we write the policy and the loader together, and a unit test can check that every floor path resolves to tier 3. If we add a "fail on unknown key" check, it drops to near zero.

### 2. Four processes, one quota: 0.45
- **Observed**: on 7 Dec, gemini-4-hydrogen answered **429 "exceeded your current quota" on the second request** (Free-tier test). Free-tier limits are tight, and Google counts them **per project**, so every caller on our key shares one budget.
- Our plan adds callers: Pi's main loop, sub-tasks, a decision engine (a hosted decision model), and retries after 503s. None of them shares a request counter today; our plugin has **no limiter at all**.
- Against it: we run **one SWE-rebench task at a time** (7 GB RAM), so there is only one Pi process. The incident in the world needs several callers acting on their own, and we may only have two (main loop + engine).
- So the chance of some 429 storm is high, but the chance that it comes from *separate limiters adding up* is a bit below even.

### 3. The key that stayed behind: 0.10
- **Observed**: we already rotated a Gemini key this week, after it leaked in a screenshot (7 Dec). Rotation is real for us.
- But each Harbor trial starts a fresh container that reads the key at start (`docker run -e`). The old-key failure needs a rotation **while a run is going**, and our runs are short (one task, minutes). Between runs, a new container gets the new key, provided `~/.config/trp/keys.env` was updated.
- A second leak or a forced rotation during the held-out run is unlikely, but not zero.

## How these could change before Saturday (for FAILURES.md)
- If the policy loader gets a strict-key check, incident 1 should not happen.
- If we add one shared limiter for all calls on the Gemini project, incident 2 should not happen. It is the most likely of the three, so it is the first fix to make.
