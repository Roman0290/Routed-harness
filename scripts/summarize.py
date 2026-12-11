"""Build the results table from raw run files only (so every number in RESULTS.md can be re-made).
Usage: python3 -I scripts/summarize.py runs/harbor-jobs/tuning-D [more job folders...]
For each trial: reward (Harbor result.json), calls, model mix, switches, edits, cost at list price and
the same tokens re-priced at the strong model (both from the router receipt; ESTIMATES, paid = $0),
503/400 counts, and why the agent stopped (last assistant message in Pi's own log).
Folders whose name contains ".infra-fail" are listed apart: they are not results."""
from datetime import datetime
import glob, json, os, sys


def last_stop(pi_txt: str) -> str:
    stop = "?"
    try:
        for line in open(pi_txt, errors="ignore"):
            if '"message_end"' not in line:
                continue
            try:
                x = json.loads(line)
            except ValueError:
                continue
            m = x.get("message", {})
            if m.get("role") == "assistant":
                err = m.get("errorMessage") or ""
                code = next((c for c in ("503", "400", "429") if f'"code\\": {c}' in err or f'"code":{c}' in err or f"{c}" in err[:40]), "")
                stop = m.get("stopReason", "?") + (f":{code}" if m.get("stopReason") == "error" else "")
    except FileNotFoundError:
        pass
    return stop


def _ts(x: str) -> datetime:
    return datetime.fromisoformat(x.replace("Z", "+00:00"))


def _pct(xs: list, q: float):
    if not xs:
        return None
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(q * len(xs)))]


def trial_row(trial: str) -> dict:
    r = json.load(open(os.path.join(trial, "result.json")))
    reward = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    exc = (r.get("exception_info") or {}).get("exception_type")
    wall = (_ts(r["finished_at"]) - _ts(r["started_at"])).total_seconds() if r.get("started_at") and r.get("finished_at") else None
    # One receipt per Pi process: the task ("trace-*") and each sub-task child ("subtrace-d<depth>-*").
    # A receipt's costUsd/modelMix cover only its own process, so the task total is the sum of all receipts.
    receipts, errs, lat, subs = [], {}, [], 0
    for f in glob.glob(os.path.join(trial, "agent", "router", "*trace-*.jsonl")):
        for line in open(f):
            x = json.loads(line)
            k = x.get("kind")
            if k == "receipt":
                receipts.append(x)
            elif k == "provider_error":
                errs[x["status"]] = errs.get(x["status"], 0) + 1
            elif k == "usage" and x.get("stopReason") != "error" and x.get("latencyMs") is not None:
                lat.append(x["latencyMs"])
            elif k == "subtask" and x.get("stage") == "start":
                subs += 1
    mix: dict = {}
    usd = usd_a = read = prompt = 0.0
    for x in receipts:
        for m, n in (x.get("modelMix") or {}).items():
            mix[m] = mix.get(m, 0) + n
        usd += x.get("costUsd") or 0
        usd_a += ((x.get("estPinnedToA") or {}).get("usd") or 0)
    for f in glob.glob(os.path.join(trial, "agent", "router", "*trace-*.jsonl")):
        for line in open(f):
            if '"kind":"usage"' in line:
                u = json.loads(line)
                read += u.get("cacheRead") or 0
                prompt += (u.get("input") or 0) + (u.get("cacheRead") or 0) + (u.get("cacheWrite") or 0)
    main = next((x for x in receipts if not x.get("depth")), receipts[0] if receipts else {})
    return {
        "task": os.path.basename(os.path.dirname(trial)).split("-", 2)[-1],
        "reward": reward, "exception": exc, "calls": sum(mix.values()),
        "strong_calls": sum(v for k, v in mix.items() if "hydrogen" in k),
        "switches": main.get("switches"), "edits": main.get("editsMade"), "subtasks": subs,
        "usd_list": round(usd, 4), "usd_if_strong": round(usd_a, 4),
        "cache_hit": round(read / prompt, 3) if prompt else None,
        "lat_p50_s": round(_pct(lat, 0.5) / 1000, 1) if lat else None, "lat_p90_s": round(_pct(lat, 0.9) / 1000, 1) if lat else None,
        "wall_min": round(wall / 60, 1) if wall is not None else None,
        "http503": errs.get(503, 0), "http400": errs.get(400, 0), "http429": errs.get(429, 0),
        "stop": last_stop(os.path.join(trial, "agent", "pi.txt")),
    }

for folder in sys.argv[1:]:
    rows, skipped = [], []
    for job in sorted(glob.glob(os.path.join(folder, "*"))):
        if not os.path.isdir(job):
            continue
        if ".infra-fail" in job:
            skipped.append(os.path.basename(job)); continue
        for trial in glob.glob(os.path.join(job, "*", "result.json")):
            rows.append(trial_row(os.path.dirname(trial)))
    print(f"\n## {folder}\n")
    print("| task | reward | calls | strong calls | switches | sub-tasks | edits | cache hit | latency/call p50 / p90 (s) | wall (min) | 503s | 400s | 429s | how it stopped | $ list (est.) | $ if all strong (est.) |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for x in rows:
        print(f"| {x['task']} | {x['reward']} | {x['calls']} | {x['strong_calls']} | {x['switches']} | {x['subtasks']} | {x['edits']} | {x['cache_hit']} | {x['lat_p50_s']} / {x['lat_p90_s']} | {x['wall_min']} | {x['http503']} | {x['http400']} | {x['http429']} | {x['stop']}{' / '+x['exception'] if x['exception'] else ''} | {x['usd_list']} | {x['usd_if_strong']} |")
    n = len(rows); p = sum(1 for x in rows if x["reward"] == 1.0)
    cost = sum(x["usd_list"] for x in rows)
    print(f"\n{p}/{n} passed. List-price total (estimate) ${cost:.3f}; paid $0 (free tier)."
          + (f" Cost per passed task (estimate) ${cost / p:.3f}." if p else ""))
    if skipped:
        print(f"Not results (infrastructure, kept for the record): {', '.join(skipped)}")
