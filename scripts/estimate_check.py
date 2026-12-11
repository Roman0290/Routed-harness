"""Switch-cost estimates against the usage the provider reported (rubric: switch economics).

For every call in the given run folders' traces:
  - the router's pre-call estimate of THIS call ("stay" price of the model it ran on, from the pre_call record
    of the same turn: the estimate for staying is in every option's stayUsd) against the reported cost
    (usage.ourCostUsd = reported tokens x Pi's prices);
  - for every APPLIED switch: the decision's estimate of the first call on the new model (stay + extraNowUsd)
    against that call's reported cost, and the predicted cache state against the reported cacheRead.
Failed calls (stopReason "error", no tokens) are skipped. Only reads trace files; prints markdown.
Usage: python3 -I scripts/estimate_check.py runs/harbor-jobs/tuning-D runs/harbor-jobs/tuning-D2 [...]
"""
import glob, json, os, statistics, sys


def load(f):
    return [json.loads(l) for l in open(f) if l.strip()]


rows, switch_rows, skipped_traces = [], [], []
for folder in sys.argv[1:]:
    for f in sorted(glob.glob(os.path.join(folder, "*", "*", "agent", "router", "*trace-*.jsonl"))):
        if ".infra-fail" in f:
            continue
        recs = load(f)
        if not any(r["kind"] == "usage" for r in recs):
            continue
        # Matching an estimate to its call needs turn numbers that only go up. Traces from before the 11 Dec
        # fix used Pi's turnIndex, which restarts on every retry (FAILURES 2c): skipped, and counted.
        turns = [r["turn"] for r in recs if r["kind"] == "usage"]
        if turns != sorted(turns):
            skipped_traces.append(f.split(os.sep)[-5])
            continue
        job = f.split(os.sep)[-5]
        pre = {}
        for r in recs:
            if r["kind"] == "pre_call":
                pre.setdefault(r["turn"], r)
        usage = {}
        for r in recs:
            if r["kind"] == "usage" and not (r.get("stopReason") == "error" and not r.get("input") and not r.get("cacheRead")):
                usage.setdefault(r["turn"], r)
        for t, u in usage.items():
            p = pre.get(t)
            opts = [o for o in (p or {}).get("options", []) if o.get("stayUsd") is not None]
            if not p or not opts or p.get("model") != u["model"] or not u.get("ourCostUsd"):
                continue
            est, act = opts[0]["stayUsd"], u["ourCostUsd"]
            rows.append({"job": job, "turn": t, "model": u["model"], "est": est, "act": act,
                         "errPct": 100 * (est - act) / act, "estTokens": p.get("promptTokens"),
                         "repTokens": u["input"] + u["cacheRead"] + u["cacheWrite"], "src": p.get("promptTokensSource")})
        for d in recs:
            if d["kind"] == "decision" and d.get("switch") and d.get("applied") and d.get("estimate"):
                first = usage.get(d["turn"] + 1) if d["turn"] >= 0 else usage.get(0)
                stay = next((r for r in rows if r["job"] == job and r["turn"] == d["turn"]), None)
                if not first:
                    continue
                e = d["estimate"]
                est_switch = (stay["est"] if stay else 0) + e["extraNowUsd"]
                switch_rows.append({"job": job, "turn": d["turn"], "rule": d["rule"], "to": d["to"],
                                    "estTokens": d["inputs"].get("promptTokens"), "extraNow": e["extraNowUsd"],
                                    "breakEven": e.get("breakEvenCalls"), "estSwitch": est_switch, "act": first["ourCostUsd"],
                                    "repTokens": first["input"] + first["cacheRead"] + first["cacheWrite"],
                                    "cacheRead": first["cacheRead"], "stopReason": first.get("stopReason")})

print("## Estimate vs reported cost, every call (staying on the same model)\n")
if skipped_traces:
    print(f"Skipped (turn numbers restart, cannot match estimate to call): {', '.join(sorted(set(skipped_traces)))}\n")
by_model = {}
for r in rows:
    by_model.setdefault(r["model"], []).append(r)
print("| model | calls | median error | middle 80% of errors | estimate total $ | reported total $ |")
print("|---|---|---|---|---|---|")
for m, rs in sorted(by_model.items()):
    errs = sorted(r["errPct"] for r in rs)
    lo, hi = errs[int(0.1 * len(errs))], errs[min(len(errs) - 1, int(0.9 * len(errs)))]
    print(f"| {m} | {len(rs)} | {statistics.median(errs):+.0f}% | {lo:+.0f}% to {hi:+.0f}% | {sum(r['est'] for r in rs):.4f} | {sum(r['act'] for r in rs):.4f} |")
allr = sorted(r["errPct"] for r in rows)
if allr:
    print(f"\nAll {len(allr)} calls: median error {statistics.median(allr):+.0f}%; "
          f"estimate total ${sum(r['est'] for r in rows):.4f} vs reported ${sum(r['act'] for r in rows):.4f}.")
    big = [r for r in rows if abs(r["errPct"]) > 100]
    print(f"Calls off by more than 100%: {len(big)} (mostly cache misses the estimate did not expect, see below).")
    miss = [r for r in rows if r["errPct"] < -100]
    if miss:
        print(f"Under-estimates over 100%: {len(miss)}; e.g. {miss[0]['job']} turn {miss[0]['turn']}: estimated ${miss[0]['est']:.4f}, reported ${miss[0]['act']:.4f}.")

print("\n## Applied switches: estimate of the first call on the new model vs reported\n")
print("| run | turn | rule | to | prefix est. (tokens) | prompt reported | extraNowUsd | breakEvenCalls | est. first call $ | reported $ | cacheRead reported | error |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
for s in switch_rows:
    err = f"{100 * (s['estSwitch'] - s['act']) / s['act']:+.0f}%" if s["act"] else f"(call failed: {s['stopReason']})"
    print(f"| {s['job']} | {s['turn']} | {s['rule']} | {s['to'].split('/')[-1]} | {s['estTokens']} | {s['repTokens']} | {s['extraNow']:.4f} | {s['breakEven']} | {s['estSwitch']:.4f} | {s['act']:.4f} | {s['cacheRead']} | {err} |")
