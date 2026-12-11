#!/usr/bin/env bash
# Live check of the policy loader and shared limiter inside Pi 1.8.0 (pi-sandbox), against the
# local fake model server. No API key, no network, no cost.
#   case 429:    the first request gets HTTP 429 + Retry-After: 5. Expect: a provider_error record,
#                Pi retries, and our gate holds the retry until the cool-down ends (limiter.reason = cooldown).
#   case broken: the policy has a renamed floor key (incident 1). Expect: policy_error, mode off,
#                and the run still finishes (the router never routes on a policy it cannot read).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/tests/limiter-live"
run_case() {
  local name=$1 policy=$2 fail=$3
  local out="$T/out/$name"; rm -rf "$out"; mkdir -p "$out"
  docker run --rm --network none \
    -v "$ROOT/tests/switch-timing:/t:ro" -v "$ROOT/plugin/router:/router:ro" -v "$T:/lt:ro" -v "$out:/out" \
    -e PI_CODING_AGENT_DIR=/tmp/agent -e PI_ROUTER_TRACE_DIR=/out -e PI_ROUTER_POLICY="$policy" -e MOCK_FAIL_FIRST="$fail" \
    --entrypoint bash pi-sandbox:1.8.0 -c '
      mkdir -p /tmp/agent && cp /t/agent/models.json /tmp/agent/
      node /t/mock-server.mjs & sleep 1
      pi --print --provider mock --model mock-small --extension /router/index.ts \
         "Run echo hello twice, then say done." > /out/pi-output.txt 2> /out/pi-stderr.txt || echo "pi exit $?"
    '
  echo "== $name: fake server requests"; cat "$out/mock-requests.jsonl"
  echo "== $name: router records"
  grep -h -E '"kind":"(plugin_loaded|policy_error|request|provider_error|receipt)"' "$out"/trace-*.jsonl | sort -u
  echo "== $name: pi output"; cat "$out/pi-output.txt"
}
run_case 429 /lt/policy.mock.yaml "429:5"
sed 's/    min_tier: strong/    minimum_tier: strong/' "$T/policy.mock.yaml" > "$T/out/policy.broken.yaml"
run_case broken /lt/out/policy.broken.yaml ""
