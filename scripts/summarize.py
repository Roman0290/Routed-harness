"""Build the results table from raw run files only (so every number in RESULTS.md can be re-made).
Usage: python3 -I scripts/summarize.py runs/harbor-jobs/tuning-D [more job folders...]
For each trial: reward (Harbor result.json), calls, model mix, switches, edits, cost at list price and
the same tokens re-priced at the strong model (both from the router receipt; ESTIMATES, paid = $0),
503/400 counts, and why the agent stopped (last assistant message in Pi's own log).
Folders whose name contains ".infra-fail" are listed apart: they are not results."""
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


def trial_row(trial: str) -> dict:
    r = json.load(open(os.path.join(trial, "result.json")))
    reward = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    exc = (r.get("exception_info") or {}).get("exception_type")
    rec, errs = None, {}
    for f in glob.glob(os.path.join(trial, "agent", "router", "trace-*.jsonl")):
        for line in open(f):
            x = json.loads(line)
            if x.get("kind") == "receipt":
                rec = x
            if x.get("kind") == "provider_error":
                errs[x["status"]] = errs.get(x["status"], 0) + 1
    mix = (rec or {}).get("modelMix", {})
    return {
        "task": os.path.basename(os.path.dirname(trial)).split("-", 2)[-1],
        "reward": reward, "exception": exc, "calls": sum(mix.values()),
        "strong_calls": sum(v for k, v in mix.items() if "hydrogen" in k),
        "switches": (rec or {}).get("switches"), "edits": (rec or {}).get("editsMade"),
        "usd_list": round((rec or {}).get("costUsd") or 0, 4),
        "usd_if_strong": round(((rec or {}).get("estPinnedToA") or {}).get("usd") or 0, 4),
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
    print("| task | reward | calls | strong calls | switches | edits | 503s | 400s | 429s | how it stopped | $ list (est.) | $ if all strong (est.) |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for x in rows:
        print(f"| {x['task']} | {x['reward']} | {x['calls']} | {x['strong_calls']} | {x['switches']} | {x['edits']} | {x['http503']} | {x['http400']} | {x['http429']} | {x['stop']}{' / '+x['exception'] if x['exception'] else ''} | {x['usd_list']} | {x['usd_if_strong']} |")
    n = len(rows); p = sum(1 for x in rows if x["reward"] == 1.0)
    cost = sum(x["usd_list"] for x in rows)
    print(f"\n{p}/{n} passed. List-price total (estimate) ${cost:.3f}; paid $0 (free tier)."
          + (f" Cost per passed task (estimate) ${cost / p:.3f}." if p else ""))
    if skipped:
        print(f"Not results (infrastructure, kept for the record): {', '.join(skipped)}")
