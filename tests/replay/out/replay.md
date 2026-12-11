# Replay output

- Change: min_distinct_signals=1 (committed policy: min_distinct_signals = 2)
- Traces: 10; committed policy reproduces the recorded switches in 9/10
- Switches: 5 -> 28
- Strong-model share of calls: 5.7% -> 47.0%
- List-price estimate (re-priced recorded tokens): $1.243 -> $2.385 (x1.92)

| Job | Recorded switches | Replay, committed | Replay, changed | Strong calls, committed | Strong calls, changed | $ est. committed | $ est. changed |
|---|---|---|---|---|---|---|---|
| tuneD2-09-agronholm__sqlacodegen-371 | 2 | 2 | 10 | 4/72 | 36/72 | 0.359 | 0.703 |
| tuneD-01-macbre__sql-metadata-583 | 0 | 0 | 4 | 0/42 | 28/42 | 0.164 | 0.480 |
| tuneD-02-pab1it0__prometheus-mcp-server-76 | 0 | 0 | 2 | 0/20 | 4/20 | 0.034 | 0.050 |
| tuneD-03-hgrecco__pint-pandas-287 | 0 | 0 | 2 | 0/40 | 20/40 | 0.084 | 0.215 |
| tuneD-04-astropy__astroquery-3224 | 0 | 0 | 0 | 0/11 | 0/11 | 0.022 | 0.022 |
| tuneD-05-sympy__sympy-27741 | 0 | 0 | 3 | 0/10 | 7/10 | 0.015 | 0.041 |
| tuneD-06-googlefonts__glyphsLib-1060 | 0 | 0 | 1 | 0/8 | 0/8 | 0.024 | 0.024 |
| tuneD-07-deepset-ai__haystack-9527 | 0 | 0 | 0 | 0/19 | 0/19 | 0.046 | 0.046 |
| tuneD-08-packit__packit-2684 | 1 | 1 | 3 | 8/40 | 23/40 | 0.308 | 0.441 |
| tuneD-09-agronholm__sqlacodegen-371 | 1 | 2 ⚠ | 3 | 6/53 | 30/53 | 0.186 | 0.362 |
