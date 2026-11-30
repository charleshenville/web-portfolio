"""
Run records for the take tools, and the monitor that shows them.

pipeline.py (scan takes), depth_take.py (depth takes) and batch.py call this
when they start. Each run gets a record in backend/vidtrack/work/_runs/: what
take, which kind, which stages, the stage it is on, and how it ended. All
its output - its own prints and every subprocess's, ffmpeg's included - still
goes to the terminal, and is copied into <run>.log beside the record, which
is what the monitor tails. Starting a run starts the monitor
(take_monitor.py, http://127.0.0.1:8790) if it is not already up; it stops
itself once no run is left.

    from runlog import attach, run_main
    def main():
        ...
        attach(name, "scan", todo, video=args.video, glb=args.glb)
        ...
    if __name__ == "__main__":
        run_main(main)

TAKE_MONITOR=0 in the environment leaves the monitor off (the run is still
recorded). batch.py hands each take its queued record with TAKE_RUN_ID.
"""

import atexit
import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

UTILS = Path(__file__).resolve().parent
BACKEND = UTILS.parent
WORK = BACKEND / "vidtrack" / "work"
RUNS = WORK / "_runs"
MONITOR = UTILS / "take_monitor.py"
PORT = int(os.environ.get("TAKE_MONITOR_PORT", "8790"))

# A stage's banner, as pipeline.py and depth_take.py print it:
# "=== solve: eyez ===", "=== verify (blend): eyez ===".
STAGE_RE = re.compile(r"^=== (\S+?)(?: \([^)]*\))?: ")

_run = None  # the record of this process's run, once attached


def write_record(rec: dict) -> None:
    """Write a run record whole (a reader never sees half of one)."""
    RUNS.mkdir(parents=True, exist_ok=True)
    path = RUNS / f"{rec['id']}.json"
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(rec, indent=1))
    os.replace(tmp, path)


def read_record(run_id: str) -> dict | None:
    try:
        return json.loads((RUNS / f"{run_id}.json").read_text())
    except (OSError, json.JSONDecodeError):
        return None


def pid_alive(pid) -> bool:
    if not pid:
        return False
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def new_id(name: str) -> str:
    return f"{time.strftime('%Y%m%d-%H%M%S')}-{name}-{os.getpid()}"


def count_frames(video) -> int | None:
    """The video's frame count, for the frames stage's progress."""
    if not video:
        return None
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=nb_frames", "-of", "default=nokey=1:noprint_wrappers=1", str(video)],
            capture_output=True, text=True, timeout=20).stdout.strip().splitlines()
        return int(out[0]) if out and out[0].isdigit() else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


# ---- the monitor ---------------------------------------------------------------

def monitor_up(port: int = PORT) -> bool:
    """Whether the take monitor answers on `port`."""
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5) as s:
            s.sendall(b"GET /api/ping HTTP/1.0\r\nHost: localhost\r\n\r\n")
            return b"take-monitor" in s.recv(4096)
    except OSError:
        return False


def ensure_monitor(port: int = PORT) -> str | None:
    """Start the monitor unless it is running (or turned off); its URL."""
    if os.environ.get("TAKE_MONITOR") == "0":
        return None
    url = f"http://127.0.0.1:{port}"
    if monitor_up(port):
        return url
    RUNS.mkdir(parents=True, exist_ok=True)
    with open(RUNS / "monitor.log", "a") as log:
        # Its own session: it outlives this run, and a Ctrl-C here is not its.
        subprocess.Popen([sys.executable, str(MONITOR), "--port", str(port)],
                         stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                         start_new_session=True, cwd=str(UTILS))
    for _ in range(20):
        if monitor_up(port):
            break
        time.sleep(0.1)
    return url


# ---- this process's run --------------------------------------------------------

class _Tee:
    """
    Copy everything written to fds 1 and 2 - this process's and its
    children's - into a log, still passing it to the terminal, and follow
    the stage banners into the run record.
    """

    def __init__(self, log_path: Path, on_line):
        self.on_line = on_line
        self.log = open(log_path, "ab", buffering=0)
        sys.stdout.flush()
        sys.stderr.flush()
        self.out = os.dup(1)
        self.err = os.dup(2)
        r, w = os.pipe()
        os.dup2(w, 1)
        os.dup2(w, 2)
        os.close(w)
        self.r = r
        try:
            sys.stdout.reconfigure(line_buffering=True)
        except (AttributeError, ValueError):
            pass
        self.thread = threading.Thread(target=self._pump, daemon=True)
        self.thread.start()

    def _pump(self):
        buf = b""
        while True:
            try:
                data = os.read(self.r, 65536)
            except OSError:
                break
            if not data:
                break
            try:
                os.write(self.out, data)
            except OSError:
                pass
            self.log.write(data)
            buf += data
            *lines, buf = re.split(rb"[\r\n]", buf)
            for line in lines:
                if line:
                    self.on_line(line.decode("utf-8", "replace"))

    def close(self):
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except (OSError, ValueError):
            pass
        os.dup2(self.out, 1)
        os.dup2(self.err, 2)
        self.thread.join(timeout=2)
        os.close(self.r)
        self.log.close()


class _Run:
    def __init__(self, rec: dict):
        self.rec = rec
        self.tee = None
        self.lock = threading.Lock()
        self.last_write = 0.0
        self.closed = False

    def save(self, force=False):
        with self.lock:
            now = time.time()
            if force or now - self.last_write > 1.0:
                self.rec["updated"] = now
                write_record(self.rec)
                self.last_write = now

    def on_line(self, line: str):
        m = STAGE_RE.match(line)
        if m and m.group(1) in self.rec["stages_all"]:
            self.rec["stage"] = m.group(1)
            done = self.rec.setdefault("stages_done", [])
            # Every stage before this one in the run's list has finished.
            for s in self.rec["stages"]:
                if s == m.group(1):
                    break
                if s not in done:
                    done.append(s)
            self.save(force=True)

    def finish(self, state: str, error: str | None = None):
        if self.closed:
            return
        self.closed = True
        if state == "done":
            self.rec["stages_done"] = list(self.rec["stages"])
        self.rec.update(state=state, ended=time.time(), error=error)
        if self.tee:
            self.tee.close()
        self.save(force=True)


def attach(name: str, kind: str, stages: list, all_stages: list, video=None, glb=None,
           label: str | None = None) -> dict:
    """
    Record this process as a run of take `name` and start the monitor.

    Args:
        kind: 'scan' (pipeline.py) or 'depth' (depth_take.py)
        stages: the stages this run does, in order
        all_stages: every stage the tool has, for the monitor to lay out
    """
    global _run
    if _run is not None:
        return _run.rec
    run_id = os.environ.get("TAKE_RUN_ID") or new_id(name)
    rec = read_record(run_id) or {}
    rec.update({
        "id": run_id, "name": name, "label": label or name, "kind": kind,
        "stages": list(stages), "stages_all": list(all_stages), "stages_done": [],
        "stage": None, "state": "running", "pid": os.getpid(),
        "started": time.time(), "ended": None, "error": None,
        "video": str(video) if video else rec.get("video"),
        "glb": str(glb) if glb else rec.get("glb"),
        "frames_total": count_frames(video) or rec.get("frames_total"),
        "cmd": " ".join(sys.argv),
        "log": f"{run_id}.log",
    })
    _run = _Run(rec)
    RUNS.mkdir(parents=True, exist_ok=True)
    (RUNS / rec["log"]).write_bytes(b"")
    _run.save(force=True)
    _run.tee = _Tee(RUNS / rec["log"], _run.on_line)
    url = ensure_monitor()
    if url:
        print(f"[monitor] {url}")
    return rec


def run_main(main) -> None:
    """
    Run a tool's main() and record how it ended: done, failed (with the
    error's last lines), or stopped (Ctrl-C, or killed with SIGTERM).
    """
    def term(signum, frame):  # noqa: ARG001
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, term)
    code = 0
    try:
        main()
    except SystemExit as e:
        code = e.code
        if _run:
            ok = code in (0, None)
            _run.finish("done" if ok else "failed", None if ok else str(code))
        raise
    except KeyboardInterrupt:
        if _run:
            _run.finish("stopped", "interrupted")
        raise
    except BaseException:
        if _run:
            tb = traceback.format_exc().strip().splitlines()
            _run.finish("failed", "\n".join(tb[-12:]))
        raise
    finally:
        if _run and not _run.closed:
            _run.finish("done")


@atexit.register
def _at_exit():
    # A run that ends without run_main (imported, say) still closes its record.
    if _run and not _run.closed:
        _run.finish("done")
