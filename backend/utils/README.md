# utils

Tools shared by the take pipelines in `backend/vidtrack/`.

## Run records and the Pipeline page

The compositor's **Pipeline** page (`/vfx/compositor/pipeline`, drawn by
`src/components/compositor/ui/Pipeline.js`) makes takes and shows every take
run while it runs. These are its Python half.

- `runlog.py` is what the tools call. `pipeline.py` (scan takes),
  `depth_take.py` (depth takes) and `batch.py` attach to it as they start:
  the run gets a record in `backend/vidtrack/work/_runs/` (the take, scan or
  depth, its stages, the one it is on, how it ended: done, failed with the
  error, or stopped), and everything it prints, its subprocesses' output
  too, still goes to the terminal and is copied into `<run>.log`.
- `pipeline_server.py` is the page's back end, on 127.0.0.1:8790
  (`PIPELINE_PORT` moves it). The dev server (`src/setupProxy.js`) forwards
  `/__compositor/pipeline/*` to it and starts it the first time the page
  asks; it stops itself once nothing has asked for a minute and no run is
  going or queued. It:
  - reads the run records for the page: the runs going and queued, each
    stage and how far through the current one it is (from the log), the
    log, and what the run has made so far (a scan take's solve and verify
    sheets; a depth take's depth pack, camera track and preview video),
    and the last two weeks' runs;
  - takes uploads (`POST /upload?name=`, the file as the body) into
    `work/_uploads/<stem>-<hash><ext>`, so a file sent twice is kept once;
  - queues takes (`POST /jobs`: kind, name, label, the uploads, arguments)
    and runs them one at a time, each in its own session (it outlives this
    server and the dev server), waiting while any other run is going;
    `POST /jobs/<run>/stop` stops a run (SIGTERM, which the tool records as
    stopped) or cancels a queued one, `POST /jobs/<run>/resume` queues a
    failed or stopped one again from the stage it ended on.
  A queued take's record is made at once and handed to its run with
  `TAKE_RUN_ID`, as `batch.py` does; whatever a run prints before it
  attaches (a bad argument) is kept in `<run>.boot.log`.

Run the server by hand, staying up: `../venv/bin/python pipeline_server.py
--stay`. Standard library only.
