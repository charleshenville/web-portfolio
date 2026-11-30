#!/usr/bin/env python3
"""
A local page showing the take tools' runs: scan takes (pipeline.py), depth
takes (depth_take.py) and batches of either (batch.py).

Started by runlog.py whenever one of those starts, if it is not already up,
and stops itself once no run has been going for a minute (--idle), so it
comes and goes with the work. For each run: the take, its stages and the
one it is on, how far through that stage, how it ended, and its log; for a
scan take the solve (frames, inliers, the focal through a zoom take) and the
verify sheets, for a depth take the depth pack, the camera track and the
preview. It only reads backend/vidtrack/work; stopping it changes nothing.

Usage (by hand, it stays up until stopped):
    python take_monitor.py --stay        then open http://127.0.0.1:8790
"""

import argparse
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from runlog import PORT, RUNS, WORK, pid_alive

LIVE = ("running", "queued")
HISTORY_DAYS = 7
HISTORY_MAX = 40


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
        n = len(list((WORK / name / "frames").glob("*.jpg"))) if (WORK / name / "frames").exists() else 0
        return {"fraction": n / total if total else None, "note": f"{n} frames written"}
    if stage == "depth":
        m = last(r"\[depth\] (\d+)/(\d+) frames, ([\d.]+) fps")
        if m:
            d, t, fps = int(m.group(1)), int(m.group(2)), float(m.group(3))
            eta = (t - d) / fps if fps > 0 else None
            return {"fraction": d / t, "note": f"{d}/{t} frames at {fps:.1f} fps"
                    + (f", ~{eta / 60:.0f} min left" if eta else "")}
    if stage == "export":
        m = last(r"\[depth\] packed (\d+)/(\d+)")
        if m:
            return {"fraction": int(m.group(1)) / int(m.group(2)), "note": f"packing depth {m.group(1)}/{m.group(2)}"}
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
            out["track"] = {"solver": t.get("solver"), "solved": t.get("solved_count"), "total": t.get("frame_count")}
        except (OSError, json.JSONDecodeError):
            pass
    out["media"] = ["preview.mp4"] if (d / "preview.mp4").exists() else []
    return out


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
    history.sort(key=lambda r: -(r.get("ended") or r.get("started") or 0))
    history = history[:HISTORY_MAX]

    def view(r, full):
        lines = lines_of(tail_text(RUNS / r["log"])) if r.get("log") else []
        info = (depth_info if r.get("kind") == "depth" else scan_info)(r["name"]) if full else {}
        return {
            **{k: r.get(k) for k in ("id", "name", "label", "kind", "stage", "stages", "stages_all",
                                    "stages_done", "started", "ended", "error", "video", "glb", "cmd")},
            "state": shown_state(r),
            "progress": progress(r, lines) if r.get("state") == "running" else None,
            "log": lines[-30:],
            **info,
        }

    return {"now": now, "active": [view(r, True) for r in active],
            "history": [view(r, True) for r in history[:12]] + [view(r, False) for r in history[12:]]}


PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Take monitor</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--ink:#1d1d1b;--mute:#76746e;--line:#e4e2dc;
--run:#2f6fd6;--ok:#2e8a4f;--bad:#c8402f;--wait:#a7a39a;--chip:#efede8;--depth:#8a5cd6}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--ink:#ecebe6;
--mute:#9a978f;--line:#2f2e2b;--run:#6aa0ff;--ok:#5cc17f;--bad:#ff7a66;--wait:#6b6861;--chip:#2a2927;--depth:#b693ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);
font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px 16px 60px}
h1{font-size:18px;margin:0 0 2px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--mute);margin:22px 0 8px;font-weight:600}
.sub{color:var(--mute);margin-bottom:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:12px}
.card.small{padding:9px 14px}
.head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.name{font-weight:600;font-size:15px}.pill{font-size:12px;padding:1px 8px;border-radius:99px;color:#fff}
.kind{font-size:11px;padding:0 7px;border-radius:99px;border:1px solid var(--line);color:var(--mute)}
.kind.depth{color:var(--depth);border-color:var(--depth)}
.queued{background:var(--wait)}.running{background:var(--run)}.done{background:var(--ok)}.failed{background:var(--bad)}
.stopped,.cancelled{background:var(--wait)}
.meta{color:var(--mute);font-size:12.5px;margin-left:auto;font-variant-numeric:tabular-nums}
.stages{display:flex;gap:4px;margin:10px 0 6px;flex-wrap:wrap}
.st{font-size:11.5px;padding:2px 8px;border-radius:5px;background:var(--chip);color:var(--mute)}
.st.off{opacity:.35}.st.past{color:var(--ok)}.st.cur{background:var(--run);color:#fff}.st.err{background:var(--bad);color:#fff}.st.halt{background:var(--wait);color:#fff}
.bar{height:6px;background:var(--chip);border-radius:3px;overflow:hidden;margin:6px 0 2px;max-width:420px}
.bar i{display:block;height:100%;background:var(--run)}
.note{font-size:12.5px;color:var(--mute)}
.stats{display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin:6px 0;font-variant-numeric:tabular-nums}
.stats b{font-weight:600}.stats span{color:var(--mute)}
svg.focal{width:100%;max-width:420px;height:56px;display:block;margin-top:4px}
pre{background:var(--chip);border-radius:6px;padding:8px 10px;font-size:11.5px;overflow-x:auto;margin:8px 0 0;max-height:240px}
pre.err{border-left:3px solid var(--bad)}
.media{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.media>*{flex:1 1 300px;min-width:0}
.media img,.media video{width:100%;border-radius:6px;border:1px solid var(--line);display:block}
details summary{cursor:pointer;color:var(--mute);font-size:12.5px;margin-top:6px}
.empty{color:var(--mute);padding:6px 0}
</style></head><body><main>
<h1>Take monitor</h1><div class="sub" id="sub">loading…</div>
<div id="active"></div><h2 id="hh">Earlier runs</h2><div id="history"></div>
</main><script>
const fmt=s=>{s=Math.max(0,Math.round(s));const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return h?`${h}h ${m}m`:m?`${m}m ${x}s`:`${x}s`};
const ago=(t,now)=>t?fmt(now-t)+' ago':'';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const open={};
function spark(series,total){if(!series||series.length<2)return'';
 const fs=series.map(p=>p[1]),lo=Math.min(...fs),hi=Math.max(...fs),pad=(hi-lo)*0.1||lo*0.02;
 const W=420,H=56,X=i=>i/Math.max(1,total-1)*W,Y=f=>H-4-(f-(lo-pad))/((hi+pad)-(lo-pad))*(H-8);
 const d=series.map((p,k)=>(k?'L':'M')+X(p[0]).toFixed(1)+' '+Y(p[1]).toFixed(1)).join(' ');
 return `<svg class="focal" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="var(--run)" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`}
function stats(t){let out='';
 if(t.solve){const s=t.solve,fs=s.focal_series;
  out+=`<div class="stats"><div><span>solved</span> <b>${s.solved}/${s.total}</b></div><div><span>median inliers</span> <b>${s.median_inliers??'–'}</b></div>`+
  (fs?`<div><span>focal</span> <b>${Math.round(Math.min(...fs.map(p=>p[1])))}–${Math.round(Math.max(...fs.map(p=>p[1])))} px</b></div>`:`<div><span>focal</span> <b>${s.focal?Math.round(s.focal)+' px':'–'}</b></div>`)+
  `<div><span>${s.refined?'refined':'solved, not refined'}</span></div></div>`+(fs?spark(fs,s.total):'')}
 if(t.depth){const d=t.depth;out+=d.raw?`<div class="stats"><div><span>depth</span> <b>estimated, not packed</b></div></div>`:
  `<div class="stats"><div><span>depth</span> <b>${d.frames} frames ${esc(d.size)}</b></div><div><span>${esc(d.quantity)}</span></div><div><span>pack</span> <b>${d.mb} MB</b></div><div><span>focal</span> <b>${d.focal?Math.round(d.focal)+' px':'–'}${d.focal_assumed?' (assumed)':''}</b></div></div>`}
 if(t.track){const k=t.track;out+=`<div class="stats"><div><span>camera</span> <b>${k.solver==='static'?'still':`${k.solved}/${k.total} solved`}</b></div><div><span>${esc(k.solver)}</span></div></div>`}
 return out}
function media(t){if(!t.media||!t.media.length)return'';
 return `<div class="media">${t.media.map(m=>{const u=`/media/${encodeURIComponent(t.id)}/${m}?v=${t.ended||t.started}`;
  return m.endsWith('.mp4')?`<video src="${u}" controls muted loop playsinline preload="metadata"></video>`:`<a href="${u}" target="_blank"><img loading="lazy" src="${u}" alt="${m}"></a>`}).join('')}</div>`}
function card(t,now,small){
 const st=t.state,all=t.stages_all||t.stages||[],run=new Set(t.stages||[]),done=new Set(t.stages_done||[]);
 const chips=all.map(s=>{let c='st';if(!run.has(s))c+=' off';else if(done.has(s)&&s!==t.stage)c+=' past';
  if(s===t.stage&&st==='running')c+=' cur';if(s===t.stage&&st==='failed')c+=' err';if(s===t.stage&&(st==='stopped'||st==='cancelled'))c+=' halt';if(st==='done'&&run.has(s))c+=' past';return`<span class="${c}">${s}</span>`}).join('');
 const el=t.started?fmt((t.ended||now)-t.started):'';
 const src=[t.video,t.glb].filter(Boolean).map(p=>esc(p.split('/').pop())).join(' + ');
 const head=`<div class="head"><span class="name">${esc(t.name)}</span><span class="kind ${t.kind}">${t.kind==='depth'?'depth take':'scan take'}</span><span class="pill ${st}">${st}</span>
  <span class="meta">${[src,el,t.ended&&!small?ago(t.ended,now):''].filter(Boolean).join(' · ')}</span></div>`;
 if(small)return `<div class="card small">${head}</div>`;
 const p=t.progress;const prog=p?`${p.fraction!=null?`<div class="bar"><i style="width:${(p.fraction*100).toFixed(1)}%"></i></div>`:''}<div class="note">${esc(p.note)}</div>`:'';
 const err=t.error&&st!=='done'?`<pre class="err">${esc(t.error)}</pre>`:'';
 const last=st==='running'&&t.log.length?`<div class="note">${esc(t.log[t.log.length-1])}</div>`:'';
 const log=t.log.length?`<details data-k="${esc(t.id)}" ${open[t.id]?'open':''}><summary>log</summary><pre>${esc(t.log.join('\n'))}</pre></details>`:'';
 return `<div class="card">${head}<div class="stages">${chips}</div>${prog}${p?'':last}${stats(t)}${err}${media(t)}${log}</div>`}
let gone=0;
async function tick(){try{const r=await fetch('/api/status',{cache:'no-store'});const d=await r.json();gone=0;
 document.querySelectorAll('details[data-k]').forEach(e=>open[e.dataset.k]=e.open);
 const c={};d.active.forEach(t=>c[t.state]=(c[t.state]||0)+1);
 document.getElementById('sub').textContent=(d.active.length?['running','queued'].filter(k=>c[k]).map(k=>`${c[k]} ${k}`).join(' · '):'Nothing running; this page stops shortly after the last run')+` · ${new Date().toLocaleTimeString()}`;
 const keepVid=[...document.querySelectorAll('video')].some(v=>!v.paused);
 if(!keepVid){document.getElementById('active').innerHTML=d.active.map(t=>card(t,d.now,false)).join('')||'<div class="empty">No take running.</div>';
  document.getElementById('history').innerHTML=d.history.map((t,i)=>card(t,d.now,i>=12)).join('')||'<div class="empty">None in the last week.</div>';}
}catch(e){if(++gone>1)document.getElementById('sub').textContent='The monitor has stopped (no take running). It starts again with the next run.'}}
tick();setInterval(tick,3000);
</script></body></html>"""


class Handler(BaseHTTPRequestHandler):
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

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path == "/":
            return self.send(200, PAGE.encode(), "text/html; charset=utf-8")
        if path == "/api/ping":
            return self.send(200, json.dumps({"app": "take-monitor", "pid": os.getpid()}).encode(), "application/json")
        if path == "/api/status":
            return self.send(200, json.dumps(snapshot()).encode(), "application/json")
        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "media" and "/" not in parts[1] and ".." not in parts[1]:
            try:
                rec = json.loads((RUNS / f"{parts[1]}.json").read_text())
            except (OSError, json.JSONDecodeError):
                return self.send(404, b"not found", "text/plain")
            f = media_path(rec, parts[2])
            if f and f.exists():
                return self.send_file(f)
        self.send(404, b"not found", "text/plain")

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
    ap = argparse.ArgumentParser(description="Show the take tools' runs")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--idle", type=float, default=60.0,
                    help="seconds with no run going before it stops itself")
    ap.add_argument("--stay", action="store_true", help="never stop by itself")
    args = ap.parse_args()
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        print(f"[monitor] port {args.port} is taken; another monitor is probably up")
        return
    print(f"[monitor] http://127.0.0.1:{args.port} (pid {os.getpid()})", flush=True)

    def watch():
        last = time.time()
        while True:
            time.sleep(5)
            if any(is_alive(r) for r in records()):
                last = time.time()
            elif not args.stay and time.time() - last > args.idle:
                print("[monitor] no run going; stopping", flush=True)
                srv.shutdown()
                return
    threading.Thread(target=watch, daemon=True).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
