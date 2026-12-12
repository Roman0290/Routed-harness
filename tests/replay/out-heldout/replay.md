# Replay output

- Change: min_distinct_signals=1 (committed policy: min_distinct_signals = 2)
- Traces: 5; committed policy reproduces the recorded switches in 5/5
- Switches: 0 -> 25
- Strong-model share of calls: 0.0% -> 37.1%
- List-price estimate (re-priced recorded tokens): $0.883 -> $1.661 (x1.88)

| Job | Recorded switches | Replay, committed | Replay, changed | Strong calls, committed | Strong calls, changed | $ est. committed | $ est. changed |
|---|---|---|---|---|---|---|---|
| heldD3-01-nesquena__hermes-webui-330_interface | 0 | 0 | 6 | 0/52 | 12/52 | 0.182 | 0.269 |
| heldD3-02-pyinfra-dev__pyinfra-1679_interface | 0 | 0 | 4 | 0/24 | 10/24 | 0.149 | 0.305 |
| heldD3-03-copier-org__copier-2646 | 0 | 0 | 4 | 0/34 | 11/34 | 0.190 | 0.366 |
| heldD3-04-olofk__fusesoc-776_interface | 0 | 0 | 6 | 0/47 | 20/47 | 0.165 | 0.318 |
| heldD3-05-sigma67__ytmusicapi-909_interface | 0 | 0 | 5 | 0/37 | 19/37 | 0.197 | 0.403 |
