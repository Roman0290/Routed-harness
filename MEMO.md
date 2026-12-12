# MEMO: Should Copperline route Pi's model calls?

To: VP Engineering · From: Agent tooling (TRP2 Week 1) · 11 Dec 2026 · Updated 12 Dec with the held-out results

## Recommendation

**Do not switch routing on for every team yet. Turn it on in "observe" mode for one team for two
weeks, with a paid strong-model baseline running next to it.** Then decide with real numbers.

Routing looks cheap: in our one fully working routed task, the strong model handled 4 of 79 calls, and the
task cost **$0.36 instead of about $1.24** at list prices, about 70% less. But that is **one task**. We
could not measure what routing costs in failed tasks: the free tier gave us 20 strong-model calls a day,
not enough for even one strong-only task, so there is no strong baseline to compare against. You asked
for the honest answer. Today it is: **the saving is likely, and the quality cost is unknown.**

**Held-out results (5 new tasks, 12 Dec, rules frozen the night before):** the routed agent passed
**2 of 5** (40%; the honest range is 5% to 85%), at about **$0.44 per passed task** at list price ($0 paid).
But **the router never moved a task to the strong model**: on these tasks the agent never showed two
kinds of trouble close together, which our rule requires. So the 2 passes are the cheap model's, and the
held-out runs tell you **the system works end to end on new tasks, not that switching helps**. Two tasks
missed a switch by one turn. We did not change the rule after seeing this, because that would be fitting
the rule to the test. A replay of the recorded calls says a looser rule would have used the strong model on
about 37% of calls, at about 1.9× the cost; whether it would have passed more tasks is unknown.

<!-- MEMO-B -->
<!-- /MEMO-B -->

## What routing does

- Every task starts on the **cheap** model.
- It moves to the **strong** model when the agent shows two different kinds of trouble within 3 turns
  (for example, a failed command **and** failing tests after an edit). On our 5 held-out tasks this never
  happened, so in practice the agent stayed on the cheap model. The first thing to tune in a pilot is this
  rule, for example "failing tests after an edit" alone.
- It goes back down after 4 calm turns, but only if the switch pays back within 5 calls.
- **Payments and auth code, code reviews and plans always run on the strong model.** No text in a ticket
  can lower this. We tested 100 injected sentences and none got through. A sentence *can* push a task up to
  the strong model, which costs more but never less safety.
- The agent can hand a small job to a fresh helper agent, which gets a short written brief, not the whole
  conversation. The helper keeps the parent's payments/auth rule.

## What an engineer will see

- One line per decision, for example: *"Turn 72: step up to gemini-4-hydrogen: 2 different signals in the
  last 3 turns: tool error, failing tests."*
- `/route` shows the last decisions in plain words.
- At the end of each task, a receipt: models used, cost, cache hit rate, and what the same work would have
  cost on the strong model only (marked as an estimate).

## How to turn it off

- In a session: type **`/route off`**. Every following call runs on the strong model.
- For a team: set **`PI_ROUTER_MODE=off`** (or `observe`, which only logs what it would do).
- If the rules file is broken, the router **turns itself off** and says so. It never guesses.

## What went wrong, and is fixed

- Google's free tier returned "overloaded" errors in bursts, which ended 6 of 9 test tasks. Fixed with
  longer retries.
- Switching between Google models crashed the agent until we added a missing field to the requests. Fixed
  and tested.
- Both are provider problems, not routing problems, but **an engineer would have blamed the router**.

## What it would take to decide

A paid key to run the strong model alone on the same tasks (about **$1.24 per task** at list price), and
**about 100 tasks** to reliably see a 10-point drop in pass rate (paired test, 80% power, if routing loses
about 12% of tasks and wins 2%). That is roughly **$125 of strong-model baseline** plus the routed runs. The
router, its rules file and every decision record are ready for that pilot.
