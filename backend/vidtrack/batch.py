#!/usr/bin/env python3
"""
Run a list of takes, scan or depth, one after another.

A jobs file is a JSON list, one entry per take:

    [{"name": "eyez", "video": "~/takes/eyez.MOV", "glb": "~/takes/eyez.glb",
      "args": ["--zoom"], "only": "solve,refine"},
     {"name": "street", "kind": "depth", "video": "~/takes/street.MOV",
      "args": ["--focal", "1536"]}]

A scan take (the default) runs pipeline.py, a depth take (`"kind": "depth"`)
depth_take.py; `args` go to it as they are and `only` (optional) limits the
stages. The take monitor (backend/utils/take_monitor.py) shows the whole
queue while the batch runs: each take's record is made queued here and
handed to its run (TAKE_RUN_ID), which fills it in. work/_batch/status.json
remembers which takes finished, so a stopped batch resumes where it was;
--retry reruns the failed ones, --redo NAME reruns one regardless.

Usage:
    python batch.py jobs.json [--retry] [--redo eyez]
"""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
BATCH = HERE / "work" / "_batch"
PY = HERE.parent / "venv" / "bin" / "python"
sys.path.insert(0, str(HERE.parent / "utils"))
from runlog import ensure_monitor, new_id, write_record  # noqa: E402

TOOLS = {"scan": "pipeline.py", "depth": "depth_take.py"}
STAGES = {
    "scan": ["frames", "cloud", "solve", "refine", "export", "verify", "publish", "roto"],
    "depth": ["frames", "depth", "export", "track", "verify", "publish"],
}


def load_status() -> dict:
    path = BATCH / "status.json"
    return json.loads(path.read_text()) if path.exists() else {}


def save_status(status: dict) -> None:
    path = BATCH / "status.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(status, indent=2))
    os.replace(tmp, path)


def command(job: dict) -> list:
    kind = job.get("kind", "scan")
    cmd = [str(PY), "-u", str(HERE / TOOLS[kind]), "--name", job["name"]]
    if job.get("video"):
        cmd += ["--video", str(Path(job["video"]).expanduser())]
    if job.get("glb") and kind == "scan":
        cmd += ["--glb", str(Path(job["glb"]).expanduser())]
    if job.get("only"):
        cmd += ["--only", job["only"]]
    return cmd + [str(a) for a in job.get("args", [])]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("jobs", type=Path)
    ap.add_argument("--retry", action="store_true", help="rerun takes that failed last time")
    ap.add_argument("--redo", action="append", default=[], help="rerun this take even if it finished")
    args = ap.parse_args()

    BATCH.mkdir(parents=True, exist_ok=True)
    jobs = json.loads(args.jobs.read_text())
    bad = [j["name"] for j in jobs if j.get("kind", "scan") not in TOOLS]
    if bad:
        raise SystemExit(f"unknown kind for {bad}; use 'scan' or 'depth'")
    status = load_status()
    todo = []
    for j in jobs:
        prev = status.get(j["name"], {}).get("state")
        if j["name"] in args.redo or prev in (None, "queued", "running") or (prev == "failed" and args.retry):
            todo.append(j)
    if not todo:
        print("[batch] nothing to do (every take finished; --redo NAME or --retry to rerun)")
        return

    # The queue, as the monitor shows it: a record per take, owned by this
    # process, which each take's run takes over when it starts.
    ids = {}
    for pos, j in enumerate(todo):
        kind = j.get("kind", "scan")
        ids[j["name"]] = new_id(j["name"])
        only = [s.strip() for s in j["only"].split(",")] if j.get("only") else STAGES[kind]
        write_record({
            "id": ids[j["name"]], "name": j["name"], "label": j["name"], "kind": kind,
            "stages": only, "stages_all": STAGES[kind], "stages_done": [], "stage": None,
            "state": "queued", "owner": os.getpid(), "queue_pos": pos, "started": None,
            "ended": None, "error": None, "video": j.get("video"), "glb": j.get("glb"),
            "log": f"{ids[j['name']]}.log", "updated": time.time(),
        })
        status[j["name"]] = {"state": "queued"}
    save_status(status)
    url = ensure_monitor()
    if url:
        print(f"[monitor] {url}", flush=True)

    failed = []
    for j in todo:
        name = j["name"]
        print(f"[batch] {name} ...", flush=True)
        status[name] = {"state": "running", "started": time.time()}
        save_status(status)
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "TAKE_RUN_ID": ids[name]}
        try:
            rc = subprocess.run(command(j), cwd=HERE, env=env).returncode
        except KeyboardInterrupt:
            status[name] = {"state": "stopped"}
            save_status(status)
            raise
        ok = rc == 0
        status[name] = {"state": "done" if ok else "failed", "ended": time.time()}
        save_status(status)
        print(f"[batch] {name}: {'done' if ok else 'FAILED'}", flush=True)
        if not ok:
            failed.append(name)
    print(f"[batch] finished; failed: {failed or 'none'}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
