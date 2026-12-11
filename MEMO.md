# MEMO: Does model routing pay? (draft)

To: VP Engineering · From: TRP2 Week 1 · Status: **draft, 11 Dec 2026; final after the held-out runs**

## Short answer

_To be written after the held-out runs (12 Dec)._ "Routing does not pay (yet)" is an allowed answer.

## What we know already

- **The harness works end to end.** A Pi agent in Harbor starts on a cheap model, steps up to a strong one
  after two different trouble signals, steps back down when calm, and logs and prices every decision. It
  can be switched off with one command.
- **Cost:** in the one fully working routed run, the strong model handled 4 of 79 calls. The list-price
  estimate was $0.36, against about $1.24 if every call had gone to the strong model (paid: $0, free tier).
- **Quality is not shown.** We could not afford a strong-only baseline on the free tier (20 strong calls
  a day), and 5 held-out tasks are too few to detect any quality drop.
- **The real risk was not routing, but the provider.** Google's free tier returned "overloaded" errors in
  bursts, which ended 6 of 9 tuning tasks before we raised the retry limits. A switch between Gemini models
  also broke until we added signature handling. Both are fixed and tested.

## Recommendation

_After the held-out runs._
