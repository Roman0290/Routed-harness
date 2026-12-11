# Tuning set

Chosen Fri 11 Dec 2026, **before any tuning run** (the only earlier runs were smoke tests of the
harness on task 1). Tune only on these tasks. Held-out tasks come later from the autograder (HELDOUT.md).

**Dataset:** Harbor `swe-rebench/swe-rebench-leaderboard` (SWE-rebench leaderboard, Nebius; monthly
windows 2025_01 to 2026_03). Every task below is older than the held-out window (15 May to 1 Jul 2026).
Issue dates: `created_at` from the public `nebius/SWE-rebench-leaderboard` dataset.

**Rule** (script: `scripts/choose_tuning.py`, output: `runs/tuning-selection.json`):
1. Pool = tasks whose reference fix changes at most 30 lines in at most 2 files (474 tasks).
2. Shuffle the pool with seed 20261211.
3. Keep a task if its repository has fewer than 2 kept tasks and its own Docker layers are at most 700 MB
   (download here is about 1 MB/s; the shared base layers are already cached).
4. Task 1 (`macbre__sql-metadata-583`) was added by hand: it was the smoke-test task.
5. The order is the run order. If the free-tier budget runs out, the first N tasks are the ones run,
   and RESULTS.md says how many.

**Known bias:** small fixes only, so these tasks are easier than the held-out draw (which has no size
filter). Pass rates on this set will be higher than on held-out. Stated in KNOWN_GAPS.md.

| # | Task | Issue date | Fix lines / files | New image MB |
|---|---|---|---|---|
| 1 | `macbre__sql-metadata-583` | 2025-08-25 | 5 / 1 | 0 |
| 2 | `pab1it0__prometheus-mcp-server-76` | 2025-09-21 | 8 / 1 | 443 |
| 3 | `hgrecco__pint-pandas-287` | 2025-08-16 | 12 / 1 | 453 |
| 4 | `astropy__astroquery-3224` | 2025-02-22 | 16 / 2 | 695 |
| 5 | `sympy__sympy-27741` | 2025-03-12 | 28 / 2 | 566 |
| 6 | `googlefonts__glyphsLib-1060` | 2025-01-23 | 18 / 1 | 594 |
| 7 | `deepset-ai__haystack-9527` | 2025-06-17 | 15 / 2 | 486 |
| 8 | `packit__packit-2684` | 2026-02-10 | 22 / 1 | 511 |
| 9 | `agronholm__sqlacodegen-371` | 2025-02-24 | 15 / 2 | 607 |
| 10 | `omni-us__jsonargparse-707` | 2025-04-16 | 12 / 2 | 532 |
| 11 | `sympy__sympy-28790` | 2025-12-18 | 17 / 1 | 494 |
| 12 | `scipp__plopp-435` | not in public split | 18 / 2 | 613 |
| 13 | `agronholm__sqlacodegen-375` | 2025-02-25 | 9 / 2 | 607 |
| 14 | `package-url__packageurl-python-178` | 2025-02-05 | 21 / 1 | 457 |
| 15 | `qBraid__pyqasm-120` | 2025-01-09 | 26 / 2 | 453 |
| 16 | `getmoto__moto-9841` | 2026-03-09 | 26 / 2 | 548 |
| 17 | `tobymao__sqlglot-6385` | 2025-11-21 | 8 / 1 | 430 |
| 18 | `agronholm__anyio-1121` | 2026-04-21 | 22 / 2 | 418 |
| 19 | `tobymao__sqlglot-5431` | 2025-07-18 | 7 / 2 | 545 |
| 20 | `idaholab__montepy-933_interface` | 2026-03-20 | 17 / 2 | 439 |
