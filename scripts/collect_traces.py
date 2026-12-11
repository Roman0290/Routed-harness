"""Copy the decision records of every graded run into traces/ (Final deliverable 4).
traces/<job folder>/<task>.jsonl          the task's own trace (the session trace-<uuid>.jsonl)
traces/<job folder>/<task>.sub-d<N>-<i>.jsonl   each sub-task child's trace
The originals stay in runs/harbor-jobs/<job>/<task folder>/<trial>/agent/router/ (Harbor's output). Infrastructure
failures (*.infra-fail-*) are not graded runs and are skipped. Only copies files; safe to rerun.
Usage: python3 -I scripts/collect_traces.py runs/harbor-jobs/tuning-D runs/harbor-jobs/tuning-D2 runs/harbor-jobs/heldout-D3 ...
"""
import glob, os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
n = 0
for folder in sys.argv[1:]:
    group = os.path.basename(os.path.normpath(folder))
    for trial in sorted(glob.glob(os.path.join(folder, "*", "*", "agent", "router"))):
        job = trial.split(os.sep)[-4]
        if ".infra-fail" in job:
            continue
        task = job.split("-", 2)[-1]
        dest = os.path.join(ROOT, "traces", group)
        os.makedirs(dest, exist_ok=True)
        # the session trace (trace-<uuid>) holds the decisions; trace-<ms> files hold only plugin_loaded
        mains = [f for f in glob.glob(os.path.join(trial, "trace-*.jsonl")) if os.path.getsize(f) > 0]
        main = max(mains, key=os.path.getsize) if mains else None
        if main:
            shutil.copyfile(main, os.path.join(dest, f"{task}.jsonl")); n += 1
        for i, f in enumerate(sorted(glob.glob(os.path.join(trial, "subtrace-d*-*.jsonl")))):
            d = os.path.basename(f).split("-")[1]
            shutil.copyfile(f, os.path.join(dest, f"{task}.sub-{d}-{i}.jsonl")); n += 1
print(f"copied {n} trace files into traces/")
