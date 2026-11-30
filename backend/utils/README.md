# utils

Tools shared by the take pipelines in `backend/vidtrack/`.

## The take monitor

A local page showing every take run while it runs: http://127.0.0.1:8790.

- `runlog.py` is what the tools call. `pipeline.py` (scan takes),
  `depth_take.py` (depth takes) and `batch.py` attach to it as they start:
  the run gets a record in `backend/vidtrack/work/_runs/` (the take, scan or
  depth, its stages, the one it is on, how it ended: done, failed with the
  error, or stopped), and everything it prints, its subprocesses' output
  too, still goes to the terminal and is copied into `<run>.log`. Then it
  starts the monitor unless one is already up.
- `take_monitor.py` is the page. It shows the runs going (and a batch's
  queue), each stage and how far through the current one it is (frames
  written, the focal sweep and anchors, refine's frame, depth's frames and
  rate, packing), the log, and what the run has made so far: for a scan
  take the solve (frames, inliers, the focal through a zoom take) and the
  verify sheets; for a depth take the depth pack, the camera track and the
  preview video. Below them, the last week's runs. It stops itself once no
  run has been going for a minute, so it comes and goes with the work.

Run it by hand, staying up: `../venv/bin/python take_monitor.py --stay`.
`TAKE_MONITOR=0` runs a tool without starting the monitor (the run is still
recorded); `TAKE_MONITOR_PORT` moves it off 8790. Standard library only.
