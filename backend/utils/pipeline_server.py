#!/usr/bin/env python3
"""
The compositor's Pipeline page's back end: the take tools' runs, uploads,
and a queue of takes to run.

The page itself is React, in the compositor (/vfx/compositor/pipeline). The
dev server (src/setupProxy.js) forwards /__compositor/pipeline/* here and
starts this the first time the page asks, as it does the Roto server.

What it does:
- shows every run of the take tools, scan takes (pipeline.py), depth takes
  (depth_take.py) and batches of either (batch.py), whoever started them:
  the stage each is on and how far through it, how it ended, its log, and
  what it has made so far (for a scan take the solve and the verify sheets,
  for a depth take the depth pack, the camera track and the preview). It
  reads them from the run records runlog.py keeps in work/_runs/.
- takes uploads (a video, a GLB) into work/_uploads/, named by their
  contents, so the same file sent twice is kept once.
- queues takes and runs them one at a time, each as its own process in its
  own session (a run outlives this server and the dev server both), never
  while another run, from a terminal say, is going. A running take can be
  stopped, a queued one cancelled, and a failed or stopped one resumed from
  the stage it ended on.

It stops itself once nothing has asked for a minute and no run is going or
queued (--idle). Standard library only.

Usage (by hand, it stays up until stopped):
    python pipeline_server.py --stay
"""

import argparse
import hashlib
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from runlog import BACKEND, RUNS, WORK, count_frames, new_id, pid_alive, read_record, write_record

PORT = int(os.environ.get("PIPELINE_PORT", "8790"))
VIDTRACK = BACKEND / "vidtrack"
UPLOADS = WORK / "_uploads"
PUBLIC = BACKEND.parent / "public" / "mv"
PY = BACKEND / "venv" / "bin" / "python"

LIVE = ("running", "queued")
HISTORY_DAYS = 14
HISTORY_MAX = 40
HISTORY_FULL = 12  # the newest ones with their results; the rest one line each

TOOLS = {"scan": "pipeline.py", "depth": "depth_take.py"}
STAGES = {
    "scan": ["frames", "cloud", "solve", "refine", "export", "verify", "publish", "roto"],
    "depth": ["frames", "depth", "export", "track", "verify", "publish"],
}
# What may come in, and how big.
UPLOAD_EXT = {".mov", ".mp4", ".m4v", ".webm", ".mkv", ".avi", ".glb"}
UPLOAD_MAX = 8 * 1024 ** 3
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")

LAST_ASK = time.time()


# ---- reading runs ----------------------------------------------------------------

def tail_text(path: Path, nbytes: int = 48000) -> str:
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - nbytes))
            return fh.read().decode("utf-8", "replace")
    except OSError:
        return ""


def lines_of(text: str) -> list:
    return [ln for ln in re.split(r"[\r\n]", text) if ln.strip()]


def is_alive(rec: dict) -> bool:
    if rec.get("state") == "running":
        return pid_alive(rec.get("pid"))
    if rec.get("state") == "queued":
        return pid_alive(rec.get("owner"))
    return False


def shown_state(rec: dict) -> str:
    """A run whose process has gone without saying so was stopped."""
    st = rec.get("state") or "queued"
    if st == "running" and not pid_alive(rec.get("pid")):
        return "stopped"
    if st == "queued" and not pid_alive(rec.get("owner")):
        return "cancelled"
    return st


def progress(rec: dict, lines: list) -> dict | None:
    """How far through its current stage a running take is, from its log."""
    stage = rec.get("stage")
    name = rec["name"]
    total = rec.get("frames_total")

    def last(pattern):
        for ln in reversed(lines):
            m = re.search(pattern, ln)
            if m:
                return m
        return None

    if stage == "frames":
        d = WORK / name / "frames"
        n = len(list(d.glob("*.jpg"))) if d.exists() else 0
        return {"fraction": min(1.0, n / total) if total else None, "note": f"{n} frames written"}
    if stage == "depth":
        m = last(r"\[depth\] (\d+)/(\d+) frames, ([\d.]+) fps")
        if m:
            d, t, fps = int(m.group(1)), int(m.group(2)), float(m.group(3))
            eta = (t - d) / fps if fps > 0 else None
            return {"fraction": d / t, "note": f"{d}/{t} frames at {fps:.1f} fps"
                    + (f", ~{max(1, round(eta / 60))} min left" if eta else "")}
        return {"fraction": None, "note": "loading the model"}
    if stage == "export":
        m = last(r"\[depth\] packed (\d+)/(\d+)")
        if m:
            return {"fraction": int(m.group(1)) / int(m.group(2)), "note": f"packing depth {m.group(1)}/{m.group(2)}"}
        if rec.get("kind") == "depth":
            return {"fraction": None, "note": "encoding the footage"}
    if stage == "track":
        # depth_track.py: odometry, then the bundle adjustment, then its checks.
        if last(r"^\[bundle\] reprojection"):
            return {"fraction": None, "note": "checking the solve"}
        if last(r"^\[bundle\] \d+ cameras"):
            return {"fraction": None, "note": "bundle adjustment"}
        m = last(r"^\[track\] (\d+)/(\d+)\s+corners")
        if m:
            return {"fraction": int(m.group(1)) / int(m.group(2)), "note": f"odometry, frame {m.group(1)}/{m.group(2)}"}
    if stage == "solve":
        anchors = last(r"\[loc\] anchors at \[([\d, ]+)\]")
        if anchors:
            ks = [int(x) for x in anchors.group(1).split(",") if x.strip()]
            seen = {int(m.group(1)) for ln in lines for m in [re.search(r"\[loc\] anchor (\d+):", ln)] if m}
            sweep = sum(1 for ln in lines if ln.startswith("[focal]   f="))
            if not seen and sweep:
                return {"fraction": None, "note": f"focal sweep, {sweep} focal{'s' if sweep != 1 else ''} tried"}
            done = len([k for k in ks if k in seen])
            return {"fraction": done / len(ks) if ks else None, "note": f"anchor {done}/{len(ks)}"}
    if stage == "refine":
        m = last(r"\[refine\]\s+frame (\d+):")
        if m and total:
            return {"fraction": min(1.0, int(m.group(1)) / total), "note": f"frame {m.group(1)} of {total}"}
    return None


def scan_info(name: str) -> dict:
    out = {}
    sfm = WORK / name / "sfm.json"
    if sfm.exists():
        try:
            data = json.loads(sfm.read_text())
            frames = data.get("frames", [])
            inl = sorted(f.get("num_points", 0) for f in frames)
            out["solve"] = {
                "refined": "flow-refine" in data.get("solver", ""),
                "solved": len(frames),
                "total": len(list((WORK / name / "frames").glob("*.jpg"))),
                "median_inliers": inl[len(inl) // 2] if inl else None,
                "focal": data.get("intrinsics", {}).get("fy"),
            }
            fs = [(f["index"], f["focal"]) for f in frames if "focal" in f]
            if fs:
                out["solve"]["focal_series"] = fs[::max(1, len(fs) // 200)]
        except (OSError, json.JSONDecodeError):
            pass
    out["media"] = [m for m in ("verify_blend.jpg", "verify_edge.jpg") if (WORK / name / m).exists()]
    return out


def depth_info(name: str) -> dict:
    out = {}
    d = WORK / name / "depth"
    meta = d / "export" / "depth.json"
    if meta.exists():
        try:
            m = json.loads(meta.read_text())
            out["depth"] = {
                "frames": m.get("frame_count"), "size": f"{m.get('width')}x{m.get('height')}",
                "quantity": m.get("quantity"), "mb": round((m.get("offsets") or [0])[-1] / 1e6, 1),
                "focal": (m.get("intrinsics") or {}).get("fx"),
                "focal_assumed": (m.get("intrinsics") or {}).get("focal_assumed"),
            }
        except (OSError, json.JSONDecodeError):
            pass
    elif (d / "raw.npy").exists():
        out["depth"] = {"raw": True}
    track = d / "export" / "track.json"
    if track.exists():
        try:
            t = json.loads(track.read_text())
            stats = (t.get("alignment") or {}).get("quality") or {}
            out["track"] = {"solver": t.get("solver"), "solved": t.get("solved_count"), "total": t.get("frame_count"),
                            "travel_m": stats.get("travel_m")}
        except (OSError, json.JSONDecodeError):
            pass
    out["media"] = ["preview.mp4"] if (d / "preview.mp4").exists() else []
    return out


def published(name: str, kind: str) -> bool:
    """Whether the take is in the compositor's take list, as this kind."""
    try:
        manifest = json.loads((PUBLIC / "manifest.json").read_text())
    except (OSError, json.JSONDecodeError):
        return False
    entry = next((m for m in manifest if m.get("id") == name), None)
    return bool(entry) and (entry.get("kind") or "scan") == kind


def media_path(rec: dict, which: str) -> Path | None:
    name = rec["name"]
    if rec.get("kind") == "depth" and which == "preview.mp4":
        return WORK / name / "depth" / "preview.mp4"
    if which in ("verify_blend.jpg", "verify_edge.jpg"):
        return WORK / name / which
    return None


def records() -> list:
    out = []
    for p in RUNS.glob("*.json"):
        try:
            out.append(json.loads(p.read_text()))
        except (OSError, json.JSONDecodeError):
            continue
    return out


def snapshot() -> dict:
    now = time.time()
    recs = records()
    active, history = [], []
    for r in recs:
        if is_alive(r):
            active.append(r)
        elif now - (r.get("ended") or r.get("updated") or r.get("started") or 0) < HISTORY_DAYS * 86400:
            history.append(r)
    active.sort(key=lambda r: (r.get("state") != "running", r.get("queue_pos", 0), r.get("started") or 0))
    history.sort(key=lambda r: -(r.get("ended") or r.get("updated") or r.get("started") or 0))
    history = history[:HISTORY_MAX]
    me = os.getpid()

    def view(r, full):
        st = shown_state(r)
        lines = lines_of(tail_text(RUNS / r["log"])) if r.get("log") and full else []
        if full and not lines and st == "failed" and (RUNS / f"{r['id']}.boot.log").exists():
            lines = lines_of(tail_text(RUNS / f"{r['id']}.boot.log"))
        kind = r.get("kind") or "scan"
        info = (depth_info if kind == "depth" else scan_info)(r["name"]) if full else {}
        return {
            **{k: r.get(k) for k in ("id", "name", "label", "stage", "stages", "stages_all",
                                    "stages_done", "started", "ended", "error", "video", "glb", "cmd",
                                    "queue_pos", "updated")},
            "kind": kind,
            "state": st,
            "ours": r.get("owner") == me,
            "resumable": st in ("failed", "stopped", "cancelled") and kind in TOOLS,
            "published": "publish" in (r.get("stages") or []) and st == "done" and published(r["name"], kind),
            "progress": progress(r, lines) if r.get("state") == "running" and full else None,
            "log": lines[-40:],
            "full": full,
            **info,
        }

    return {"now": now, "pid": me, "running_job": RUNNER.current,
            "active": [view(r, True) for r in active],
            "history": [view(r, i < HISTORY_FULL) for i, r in enumerate(history)]}


# ---- uploads -----------------------------------------------------------------------

def safe_stem(name: str) -> str:
    stem = Path(name).stem
    return re.sub(r"[^a-zA-Z0-9_.-]+", "-", stem).strip("-.")[:60] or "upload"


def receive(rfile, length: int, filename: str) -> dict:
    """
    Stream an upload into work/_uploads/, named <stem>-<hash><ext> by its
    contents; a file already there is kept and the copy dropped.
    """
    ext = Path(filename).suffix.lower()
    if ext not in UPLOAD_EXT:
        raise ValueError(f"not a video or GLB: {filename}")
    if length <= 0:
        raise ValueError("empty file")
    if length > UPLOAD_MAX:
        raise ValueError("too large")
    UPLOADS.mkdir(parents=True, exist_ok=True)
    tmp = UPLOADS / f".incoming-{os.getpid()}-{threading.get_ident()}-{time.time_ns()}"
    h = hashlib.sha1()
    left = length
    try:
        with open(tmp, "wb") as fh:
            while left > 0:
                chunk = rfile.read(min(left, 1 << 20))
                if not chunk:
                    raise ValueError("the upload was cut short")
                h.update(chunk)
                fh.write(chunk)
                left -= len(chunk)
        dst = UPLOADS / f"{safe_stem(filename)}-{h.hexdigest()[:10]}{ext}"
        if dst.exists():
            tmp.unlink()
        else:
            os.replace(tmp, dst)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return {"path": str(dst), "size": length, "name": filename}


# ---- the queue ---------------------------------------------------------------------

def validate(job: dict) -> dict:
    """A job as the page sends it, checked; the cleaned job."""
    kind = job.get("kind")
    if kind not in TOOLS:
        raise ValueError("kind is 'scan' or 'depth'")
    name = str(job.get("name") or "").strip()
    if not NAME_RE.match(name):
        raise ValueError("a take name is lower case letters, digits, - and _")
    if kind == "depth" and (PUBLIC / name / f"{name}.glb").exists():
        raise ValueError(f"'{name}' is a scan take already; give the depth take another name")

    def upload(key, exts):
        p = job.get(key)
        if not p:
            return None
        path = Path(p).resolve()
        if path.parent != UPLOADS.resolve() or not path.is_file():
            raise ValueError(f"{key}: not an upload")
        if path.suffix.lower() not in exts:
            raise ValueError(f"{key}: wrong kind of file ({path.suffix})")
        return str(path)

    only = job.get("only")
    if only:
        only = [s for s in only if s in STAGES[kind]]
        if not only:
            raise ValueError("no stages to run")
    video = upload("video", UPLOAD_EXT - {".glb"})
    glb = upload("glb", {".glb"}) if kind == "scan" else None
    needs_video = not only or "frames" in only or (kind == "depth" and "export" in only)
    if needs_video and not video:
        raise ValueError("a take needs its video")
    if kind == "scan" and not glb and not (VIDTRACK / "assets" / f"{name}.glb").exists():
        raise ValueError("a scan take needs its model (.glb)")
    args = job.get("args") or []
    if isinstance(args, str):
        args = shlex.split(args)
    if not all(isinstance(a, (str, int, float)) for a in args):
        raise ValueError("args are a list of strings")
    label = str(job.get("label") or "").strip()[:80] or None
    return {"kind": kind, "name": name, "label": label, "video": video, "glb": glb,
            "args": [str(a) for a in args], "only": only or None}


def command(job: dict) -> list:
    cmd = [str(PY), "-u", str(VIDTRACK / TOOLS[job["kind"]]), "--name", job["name"]]
    if job.get("video"):
        cmd += ["--video", job["video"]]
    if job.get("glb"):
        cmd += ["--glb", job["glb"]]
    if job.get("label"):
        cmd += ["--label", job["label"]]
    if job.get("only"):
        cmd += ["--only", ",".join(job["only"])]
    return cmd + job["args"]


class Runner:
    """Runs queued takes one at a time, each in its own session."""

    def __init__(self):
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.queue = []  # run ids, in order
        self.current = None  # the id running now
        self.proc = None
        threading.Thread(target=self.loop, daemon=True).start()

    def add(self, job: dict) -> str:
        run_id = new_id(job["name"])
        kind = job["kind"]
        with self.lock:
            write_record({
                # As the tools name it themselves when no --label is given.
                "id": run_id, "name": job["name"], "kind": kind,
                "label": job["label"] or job["name"].replace("_", " ").replace("-", " ").title(),
                "stages": job["only"] or STAGES[kind], "stages_all": STAGES[kind], "stages_done": [],
                "stage": None, "state": "queued", "owner": os.getpid(),
                "queue_pos": len(self.queue) + (1 if self.current else 0),
                "started": None, "ended": None, "error": None, "video": job["video"], "glb": job["glb"],
                "frames_total": count_frames(job["video"]), "log": f"{run_id}.log", "updated": time.time(),
                "job": job, "source": "compositor",
            })
            self.queue.append(run_id)
        self.wake.set()
        return run_id

    def cancel(self, run_id: str) -> bool:
        with self.lock:
            if run_id not in self.queue:
                return False
            self.queue.remove(run_id)
            rec = read_record(run_id)
            if rec:
                rec.update(state="cancelled", ended=time.time(), updated=time.time())
                write_record(rec)
            self.renumber()
        return True

    def renumber(self):
        for pos, rid in enumerate(self.queue):
            rec = read_record(rid)
            if rec and rec.get("queue_pos") != pos + 1:
                rec["queue_pos"] = pos + 1
                write_record(rec)

    def busy_elsewhere(self) -> bool:
        """Another run going (a terminal's, a batch's): the next waits for it."""
        return any(r.get("state") == "running" and pid_alive(r.get("pid")) and r.get("id") != self.current
                   for r in records())

    def loop(self):
        while True:
            self.wake.wait(timeout=3)
            self.wake.clear()
            with self.lock:
                if self.current or not self.queue:
                    continue
            if self.busy_elsewhere():
                continue
            with self.lock:
                if not self.queue:
                    continue
                run_id = self.queue.pop(0)
                self.current = run_id
                self.renumber()
            try:
                self.run(run_id)
            finally:
                with self.lock:
                    self.current = None
                    self.proc = None
                self.wake.set()

    def run(self, run_id: str):
        rec = read_record(run_id)
        if not rec or not rec.get("job"):
            return
        boot = RUNS / f"{run_id}.boot.log"
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "TAKE_RUN_ID": run_id, "TAKE_RUN_QUIET": "1"}
        try:
            with open(boot, "wb") as out:
                # Its own session: it outlives this server, and the dev server.
                self.proc = subprocess.Popen(command(rec["job"]), cwd=str(VIDTRACK), env=env,
                                             stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                             start_new_session=True)
            code = self.proc.wait()
        except OSError as e:
            code, rec["error"] = -1, str(e)
        # A run that died before it attached (bad arguments, an import) never
        # took its record over: say so, with what it printed.
        after = read_record(run_id) or rec
        if after.get("state") in LIVE:
            tail = lines_of(tail_text(boot, 8000))
            after.update(state="failed" if code else "done", ended=time.time(), updated=time.time(),
                         error=after.get("error") or ("\n".join(tail[-12:]) or f"exited {code}"))
            write_record(after)

    def stop(self, run_id: str) -> bool:
        rec = read_record(run_id)
        with self.lock:
            proc = self.proc if run_id == self.current else None
        if proc and (not rec or rec.get("state") != "running"):
            # Started, not yet attached to its record.
            proc.terminate()
            return True
        if not rec or rec.get("state") != "running" or not pid_alive(rec.get("pid")):
            return False
        # run_main takes SIGTERM as a stop, and records it.
        try:
            os.kill(int(rec["pid"]), signal.SIGTERM)
        except OSError:
            return False
        return True


RUNNER = None


def resume_job(rec: dict) -> dict:
    """A job that picks a run up again from the stage it ended on."""
    kind = rec.get("kind") or "scan"
    job = dict(rec.get("job") or {})
    if not job:
        # A run from a terminal: what its record says, and the options it
        # was given (its command line, less what the job sets itself).
        args, skip = [], False
        for tok in shlex.split(rec.get("cmd") or "")[1:]:
            if skip:
                skip = False
            elif tok in ("--name", "--video", "--glb", "--label", "--only"):
                skip = True
            elif not tok.startswith(("--name=", "--video=", "--glb=", "--label=", "--only=")):
                args.append(tok)
        job = {"kind": kind, "name": rec["name"], "label": rec.get("label") if rec.get("label") != rec["name"] else None,
               "video": rec.get("video"), "glb": rec.get("glb"), "args": args}
    stages = rec.get("stages") or STAGES[kind]
    done = set(rec.get("stages_done") or [])
    left = [s for s in stages if s not in done]
    if rec.get("stage") in stages:
        left = stages[stages.index(rec["stage"]):]
    job["only"] = left or stages
    # Uploads go through validate(); a terminal run's own paths are taken as they are.
    if job.get("video") and Path(job["video"]).resolve().parent != UPLOADS.resolve():
        if not Path(job["video"]).expanduser().is_file():
            raise ValueError(f"the video is gone: {job['video']}")
        return {**job, "args": job.get("args") or []}
    return validate(job)


# ---- HTTP --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    # HTTP/1.0: every answer closes its connection, so an upload refused
    # before its body is read never leaves the rest of it on a kept socket.

    def log_message(self, *a):
        pass

    def send(self, code, body: bytes, ctype: str, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the page moved on (a video seeking, a closed tab)

    def json(self, code, data):
        self.send(code, json.dumps(data).encode(), "application/json")

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1024 * 1024:
            raise ValueError("too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        global LAST_ASK
        url = urlparse(self.path)
        path = unquote(url.path)
        if path in ("/health", "/api/ping"):
            return self.json(200, {"app": "pipeline-server", "pid": os.getpid()})
        # The editor's bar peeks now and then; that alone keeps nothing up.
        if "peek" not in parse_qs(url.query, keep_blank_values=True):
            LAST_ASK = time.time()
        if path == "/summary":
            states = [shown_state(r) for r in records() if is_alive(r)]
            return self.json(200, {"running": states.count("running"), "queued": states.count("queued")})
        if path == "/status":
            return self.json(200, snapshot())
        parts = path.strip("/").split("/")
        if len(parts) == 2 and parts[0] == "log" and re.match(r"^[\w.-]+$", parts[1]):
            rec = read_record(parts[1])
            if not rec:
                return self.json(404, {"error": "no such run"})
            text = tail_text(RUNS / rec["log"], 400_000) if rec.get("log") else ""
            if not text.strip():
                text = tail_text(RUNS / f"{parts[1]}.boot.log", 400_000)
            return self.send(200, text.encode(), "text/plain; charset=utf-8")
        if len(parts) == 3 and parts[0] == "media" and re.match(r"^[\w.-]+$", parts[1]):
            rec = read_record(parts[1])
            f = media_path(rec, parts[2]) if rec else None
            if f and f.exists():
                return self.send_file(f)
        self.json(404, {"error": "not found"})

    def do_POST(self):
        global LAST_ASK
        LAST_ASK = time.time()
        url = urlparse(self.path)
        path = unquote(url.path)
        parts = path.strip("/").split("/")
        try:
            if path == "/upload":
                name = (parse_qs(url.query).get("name") or [""])[0]
                return self.json(200, receive(self.rfile, int(self.headers.get("Content-Length") or 0), name))
            if path == "/jobs":
                job = validate(self.body_json())
                return self.json(200, {"id": RUNNER.add(job)})
            if len(parts) == 3 and parts[0] == "jobs" and re.match(r"^[\w.-]+$", parts[1]):
                run_id, action = parts[1], parts[2]
                rec = read_record(run_id)
                if not rec:
                    return self.json(404, {"error": "no such run"})
                if action == "stop":
                    ok = RUNNER.stop(run_id) or RUNNER.cancel(run_id)
                    return self.json(200 if ok else 409, {"ok": ok} if ok else {"error": "not running or queued here"})
                if action == "resume":
                    if shown_state(rec) not in ("failed", "stopped", "cancelled"):
                        return self.json(409, {"error": "only a failed or stopped run resumes"})
                    return self.json(200, {"id": RUNNER.add(resume_job(rec))})
            return self.json(404, {"error": "not found"})
        except ValueError as e:
            return self.json(400, {"error": str(e)})

    def send_file(self, f: Path):
        ctype = "video/mp4" if f.suffix == ".mp4" else "image/jpeg"
        size = f.stat().st_size
        rng = self.headers.get("Range")
        m = re.match(r"bytes=(\d*)-(\d*)", rng or "")
        if m and (m.group(1) or m.group(2)):
            start = int(m.group(1)) if m.group(1) else size - int(m.group(2))
            end = int(m.group(2)) if m.group(1) and m.group(2) else size - 1
            # An open-ended range is answered a piece at a time.
            if not m.group(2):
                end = start + 4 * 1024 * 1024 - 1
            start, end = max(0, start), min(size - 1, end)
            with open(f, "rb") as fh:
                fh.seek(start)
                body = fh.read(end - start + 1)
            return self.send(206, body, ctype, {"Content-Range": f"bytes {start}-{end}/{size}", "Accept-Ranges": "bytes"})
        return self.send(200, f.read_bytes(), ctype, {"Accept-Ranges": "bytes"})


def main():
    global RUNNER
    ap = argparse.ArgumentParser(description="The compositor's Pipeline page's back end")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--idle", type=float, default=60.0,
                    help="seconds with nothing asked and no run going before it stops itself")
    ap.add_argument("--stay", action="store_true", help="never stop by itself")
    args = ap.parse_args()
    if not PY.exists():
        sys.exit(f"[pipeline] no Python at {PY}")
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        print(f"[pipeline] port {args.port} is taken; another server is probably up")
        return
    srv.daemon_threads = True
    RUNNER = Runner()
    print(f"[pipeline] http://127.0.0.1:{args.port} (pid {os.getpid()})", flush=True)

    def watch():
        last = time.time()
        while True:
            time.sleep(5)
            if RUNNER.current or RUNNER.queue or any(is_alive(r) for r in records()):
                last = time.time()
            quiet = time.time() - max(last, LAST_ASK)
            if not args.stay and quiet > args.idle:
                print("[pipeline] nothing going; stopping", flush=True)
                srv.shutdown()
                return
    threading.Thread(target=watch, daemon=True).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
