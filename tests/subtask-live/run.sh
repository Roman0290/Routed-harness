#!/usr/bin/env bash
# Live check of sub-task routing inside Pi 1.8.0 (pi-sandbox) against the local fake model server.
# No API key, no network, no cost. Policy: tests/subtask-live/policy.mock.yaml
# (cheap = mock/mock-small, strong = mock/mock-big; floor sensitive-paths on payments/; subtasks max_depth 2).
# The router is installed in the agent's extensions folder (as Harbor does), so child Pi processes load it too.
# The fake server plays MOCK_SCRIPT[k] for a request with k tool results, so EVERY agent (parent, child,
# grandchild) first calls `subtask`, then answers "done":
#   nested-floor (route):  parent (small) -> child gets files [payments/ledger.py] -> floor -> child on BIG
#                          -> child starts a grandchild -> inherited floor -> grandchild on BIG
#                          -> grandchild's own sub-task is REFUSED (depth 2 = max_depth 2).
#   plain (route):         no sensitive file -> child and grandchild on SMALL (start tier).
#   observe:               same as nested-floor, mode observe -> children run where the parent runs (small),
#                          the trace says routing would have chosen strong.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/tests/subtask-live"
FLOOR='[{"name":"subtask","args":{"goal":"Check how ledger rounding works","files":["payments/ledger.py"],"known":"the bug is a rounding error","done_when":"you can name the function"}}]'
PLAIN='[{"name":"subtask","args":{"goal":"List the failing tests","done_when":"you have the list"}}]'
run_case() {
  local name=$1 mode=$2 script=$3
  local out="$T/out/$name"; rm -rf "$out"; mkdir -p "$out"
  docker run --rm --network none \
    -v "$ROOT/tests/switch-timing:/t:ro" -v "$ROOT/plugin/router:/router:ro" -v "$T:/st:ro" -v "$out:/out" \
    -e PI_CODING_AGENT_DIR=/tmp/agent -e PI_ROUTER_TRACE_DIR=/out -e PI_ROUTER_POLICY=/st/policy.mock.yaml \
    -e PI_ROUTER_MODE="$mode" -e MOCK_SCRIPT="$script" \
    --entrypoint bash pi-sandbox:1.8.0 -c '
      mkdir -p /tmp/agent/extensions/copperline-router && cp /t/agent/models.json /tmp/agent/
      cp /router/*.ts /tmp/agent/extensions/copperline-router/ && rm -f /tmp/agent/extensions/copperline-router/*.test.ts
      node /t/mock-server.mjs 2>/dev/null & sleep 1
      cd /tmp && pi --print --provider mock --model mock-small "Fix the bug in fix.py" > /out/pi-output.txt 2> /out/pi-stderr.txt || echo "pi exit $?"
    '
  echo "== $name ($mode): model per request (fake server)"
  python3 -c 'import json,sys; rs=[json.loads(l) for l in open(sys.argv[1])]; print("  " + " ".join(str(r["request"])+":"+r["model"] for r in rs))' "$out/mock-requests.jsonl"
  echo "== $name: trace files and sub-task records"
  python3 -c '
import json,sys,glob,os
for f in sorted(glob.glob(sys.argv[1]+"/*trace-*.jsonl")):
    recs=[json.loads(l) for l in open(f)]
    pl=next((r for r in recs if r["kind"]=="plugin_loaded"),{})
    print("  ", os.path.basename(f), "depth", pl.get("depth"), "inheritedFloor", pl.get("inheritedFloor"))
    for r in recs:
        if r["kind"]=="subtask":
            keep=("stage","depth","childDepth","chosenTier","rule","model","applied","refused","calls","exitCode","specChars")
            print("      subtask", {k:r[k] for k in keep if k in r and r[k] is not None})
        if r["kind"]=="engine": print("      engine", r.get("proposedTier"), "|", r.get("reason"))
        if r["kind"]=="receipt": print("      receipt subtasks", r.get("subtasks",{}).get("started"), "started,", r.get("subtasks",{}).get("refused"), "refused, mix", r.get("modelMix"))
' "$out"
}
run_case nested-floor route   "$FLOOR"
run_case plain        route   "$PLAIN"
run_case observe      observe "$FLOOR"
