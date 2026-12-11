#!/usr/bin/env bash
# Run one configuration on the 5 held-out tasks (HELDOUT.md), one task at a time, in that order.
# Usage: scripts/run_heldout.sh <config> [first#] [last#]     e.g. scripts/run_heldout.sh D3
#   D3 = route, engine rules-v1: D2 (engine 1 + fixes of 11 Dec) + sub-task tool + latency rule (12 Dec freeze)
#   B  = observe on Flash-Lite (cheap only; the router logs but never switches; sub-tasks run on the same model)
# Before anything else, two checks; if either fails, NOTHING runs:
#   1. freeze: every plugin/agent file must match runs/freeze.json (scripts/freeze.py --check).
#   2. policy: plugin/router/policy.yaml must load with the plugin's own strict loader.
# A held-out task that already ran (a router trace exists) is NEVER rerun: no picking the best try.
# Network errors before Pi starts (no model call, no quota) are retried, as in run_tuning.sh.
# Stops BEFORE a task if fewer than MIN_LEFT requests are left today for the start model.
set -uo pipefail
CONFIG=$1; FIRST=${2:-1}; LAST=${3:-5}
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
DS=/home/romina/Desktop/tenacias/harbor-datasets/swe-rebench-leaderboard/swe-rebench-leaderboard
NVM=/home/romina/Desktop/tenacias/harbor-cache/nvm
MIN_LEFT=${MIN_LEFT:-90}
case $CONFIG in
  B)  MODE=observe; MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;
  D3) MODE=route;   MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;
  *) echo "unknown config $CONFIG (held-out configs: D3, B)"; exit 2 ;;
esac
LOG=runs/heldout-$CONFIG.log
python3 -I scripts/freeze.py --check || { echo "$(date -u +%FT%TZ) REFUSED: files changed since the freeze" | tee -a "$LOG"; exit 3; }
docker run --rm -v "$ROOT/plugin/router:/router:ro" -v "$ROOT/scripts:/s:ro" --entrypoint node pi-sandbox:1.8.0 \
  /s/check_policy.ts /router/policy.yaml | tee -a "$LOG"
[ "${PIPESTATUS[0]}" -eq 0 ] || { echo "$(date -u +%FT%TZ) REFUSED: policy.yaml is invalid" | tee -a "$LOG"; exit 4; }
set -a; source ~/.config/trp/keys.env; set +a
export ROUTER_MODE=$MODE ROUTER_ENGINE=rules-v1 PYTHONPATH="$ROOT"
mapfile -t TASKS < <(grep -oE '^[0-9]+\. [A-Za-z0-9_.-]+' HELDOUT.md | awk '{print $2}')
[ "${#TASKS[@]}" -eq 5 ] || { echo "expected 5 tasks in HELDOUT.md, found ${#TASKS[@]}"; exit 2; }
pull_image() {
  local img; img=$(grep -m1 '^FROM ' "$DS/$1/environment/Dockerfile" | awk '{print $2}')
  docker image inspect "$img" >/dev/null 2>&1 && return 0
  for try in 1 2 3 4 5; do
    timeout 3600 docker pull -q "$img" >/dev/null 2>&1 && return 0
    echo "$(date -u +%FT%TZ) pull try $try failed: $img" >> "$LOG"; sleep 30
  done
  return 1
}
for i in $(seq "$FIRST" "$LAST"); do
  task=${TASKS[$((i-1))]}
  job="held$CONFIG-$(printf %02d "$i")-$task"
  jobdir="runs/harbor-jobs/heldout-$CONFIG/$job"
  if ls "$jobdir"/*/agent/router/trace-0*.jsonl >/dev/null 2>&1; then
    echo "$(date -u +%FT%TZ) SKIP  #$i $task: already ran (held-out tasks are never rerun)" | tee -a "$LOG"; continue
  fi
  if ! pull_image "$task"; then
    echo "$(date -u +%FT%TZ) SKIP  #$i $task: image did not download (no quota used)" | tee -a "$LOG"; continue
  fi
  used=$(.venv/bin/python -c "from harbor_agent.routed_pi import used_today; print(used_today().get('$KEY', 0))")
  left=$((PER_DAY - used))
  if [ "$left" -lt "$MIN_LEFT" ]; then
    echo "$(date -u +%FT%TZ) STOP before #$i $task: $KEY has $left requests left today (< $MIN_LEFT)" | tee -a "$LOG"; exit 0
  fi
  echo "$(date -u +%FT%TZ) START #$i $task config=$CONFIG mode=$MODE model=$MODEL ($left left today)" | tee -a "$LOG"
  for attempt in 1 2 3 4; do
    [ -d "$jobdir" ] && mv "$jobdir" "$jobdir.infra-fail-$(date -u +%H%M%S)"
    .venv/bin/harbor run --agent harbor_agent.routed_pi:RoutedPi --model "$MODEL" \
      --ak version=1.8.0 --ak max_turns=80 --ak skip_install=true \
      --mounts "[{\"type\":\"bind\",\"source\":\"$NVM\",\"target\":\"/root/.nvm\",\"read_only\":true}]" \
      -p "$DS/$task" --override-memory-mb 4096 -n 1 -o "runs/harbor-jobs/heldout-$CONFIG" --job-name "$job" \
      > "runs/harbor-jobs/heldout-$CONFIG-$job.log" 2>&1
    if ls "$jobdir"/*/agent/router/trace-0*.jsonl >/dev/null 2>&1; then break; fi   # Pi ran: never retry
    if grep -qE "TLS handshake timeout|failed to resolve source metadata|i/o timeout|connection reset|EOF" "$jobdir"/*/trial.log 2>/dev/null; then
      echo "$(date -u +%FT%TZ) INFRA #$i $task attempt $attempt: network error before Pi started (no quota); retry in 60 s" | tee -a "$LOG"; sleep 60
    else break; fi
  done
  res=$(python3 -I -c "
import json,glob
f=glob.glob('$jobdir/*/result.json')
r=json.load(open(f[0])) if f else {}
v=(r.get('verifier_result') or {}).get('rewards') or {}
e=(r.get('exception_info') or {}).get('exception_type')
print(f\"reward={v.get('reward')} exception={e}\")" 2>/dev/null)
  echo "$(date -u +%FT%TZ) END   #$i $task $res" | tee -a "$LOG"
done
