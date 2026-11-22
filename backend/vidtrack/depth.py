#!/usr/bin/env python3
"""
Depth for every frame of a take, consistent from frame to frame, for takes
that have footage but no scan.

The depth comes from Video Depth Anything (vda/, vendored): a monocular model
whose decoder attends across 32 frames at a time, run over the clip in
overlapping windows that all share the take's first frame as a reference, so
the depth of a wall does not breathe as the camera moves. Per-frame models
(Depth Anything V2, MiDaS) flicker: each frame's scale is its own guess. The
default model is the metric Small one (Apache-2.0): it gives depth in metres,
which is what turning pixels into points needs; `--relative` gives the
relative model's disparity instead, which has finer detail but no scale.

Two steps, each resumable:

    estimate  the model over work/<take>/frames/, into work/<take>/depth/raw.npy
              (float16, frames x H x W, at the network's resolution - about
              518 on the short side; upstream only resizes that up bilinearly)
    pack      raw.npy -> depth.bin + depth.json, the compositor's copy

The pack (see pack() for the byte layout) holds every frame at the model's
resolution, with a quantisation step too fine to see: depth is stored as
16-bit log depth over the take's own full range, so a step is the same
fraction of the distance everywhere - by default 0.1%, a millimetre at a
metre (DEFAULT_STEP) - and nothing is clipped. Each frame is coded on its own
(JPEG-LS's predictor, zigzagged residuals in two byte planes, deflate), so
any frame decodes alone (fflate's unzlibSync in the browser, which three.js
ships) and scrubbing or ping-pong costs one inflate a frame.

depth_take.py runs these as its stages and publishes the result; by hand:

    python depth.py work/<take> estimate [--encoder vits] [--relative]
    python depth.py work/<take> pack [--focal 1536]   # -> work/<take>/depth/pack/
    python depth.py work/<take> preview               # colour-mapped check video

(Never pack straight into public/: the dev server reloads the compositor
when a file there changes. depth_take.py's publish moves files in safely.)
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import zlib
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))

PACK_FORMAT = "vidtrack-depth"
PACK_VERSION = 1

# Metric depth below this is taken as this, so its log is finite. The models
# never get near it (a millimetre) on real footage.
MIN_DEPTH = 1e-3

# Quantisation step: relative for metric depth (log), so 1e-3 is a step of
# 0.1% of the distance - a millimetre at a metre. That is about the model's
# own resolution (it computes in fp16, whose step is 0.05-0.1%), and half the
# spacing between neighbouring points across the image at the network's
# ~518px (a pixel there spans ~0.2% of the distance on a phone lens), so the
# steps never show as terraces in the points. Finer mostly stores fp16's noise:
# 1e-4 makes the pack 1.6x the size (152 kB a frame against 94 on Kickass).
DEFAULT_STEP = 1e-3


def frame_paths(work_dir: Path) -> list[Path]:
    paths = sorted((work_dir / "frames").glob("*.jpg"))
    if not paths:
        raise SystemExit(f"[depth] no frames in {work_dir / 'frames'}; run the frames stage first")
    return paths


# ---- estimate ------------------------------------------------------------------

def estimate(work_dir: Path, encoder: str = "vits", metric: bool = True, input_size: int = 518,
             half: bool = True, device: str | None = None) -> Path:
    """
    Run the model over the take's frames into work_dir/depth/raw.npy.

    Frames are read off disk as the windows need them, and depth written to
    a memory-mapped array as it comes out, so memory stays flat however long
    the take is. float16 keeps about three significant figures, finer than
    anything the model resolves (its own fp16 inference differs from fp32 by
    ~0.03%).
    """
    import torch
    import vda

    paths = frame_paths(work_dir)
    first = cv2.imread(str(paths[0]))
    fh, fw = first.shape[:2]
    size = vda.network_size(fw, fh, input_size)
    n = len(paths)

    model, dev = vda.load_model(encoder, metric=metric, device=device)
    licence = vda.licence_of(encoder, metric)
    kind = "metric" if metric else "relative"
    print(f"[depth] {n} frames {fw}x{fh} -> {size[0]}x{size[1]}, {encoder} {kind} ({licence}) "
          f"on {dev}{'' if half else ', fp32'}", flush=True)
    if licence != "Apache-2.0":
        print(f"[depth] note: the {encoder} weights are {licence} (non-commercial use only)")

    out_dir = work_dir / "depth"
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = out_dir / "raw.npy.part"
    raw = np.lib.format.open_memmap(tmp, mode="w+", dtype=np.float16, shape=(n, size[1], size[0]))

    def read(i: int) -> np.ndarray:
        img = cv2.imread(str(paths[i]), cv2.IMREAD_COLOR)
        if img is None:
            raise SystemExit(f"[depth] cannot read {paths[i]}")
        return cv2.cvtColor(img, cv2.COLOR_BGR2RGB)

    t0 = time.time()
    last = [0.0, -1]  # time and count of the last line printed

    def progress(done: int, total: int) -> None:
        now = time.time()
        if done != last[1] and (now - last[0] > 10 or done == total):
            last[:] = [now, done]
            rate = done / max(now - t0, 1e-6)
            print(f"[depth] {done}/{total} frames, {rate:.1f} fps", flush=True)

    for i, d in vda.infer_video(model, read, n, size, dev, half=half, progress=progress):
        raw[i] = np.minimum(d, np.finfo(np.float16).max)
    raw.flush()
    del raw
    tmp.replace(out_dir / "raw.npy")

    info = {
        "model": f"Video Depth Anything {encoder} {kind}",
        "encoder": encoder,
        "metric": metric,
        "licence": licence,
        # What the numbers are: metres along the optical axis (metric), or
        # affine-invariant disparity, inverse depth up to scale and shift.
        "quantity": "depth" if metric else "disparity",
        "frames": n,
        "width": size[0],
        "height": size[1],
        "frame_width": fw,
        "frame_height": fh,
        "input_size": input_size,
        "fp16": half,
        "seconds": round(time.time() - t0, 1),
    }
    (out_dir / "raw.json").write_text(json.dumps(info, indent=2) + "\n")
    print(f"[depth] wrote {out_dir / 'raw.npy'} in {info['seconds']}s")
    return out_dir / "raw.npy"


def load_raw(work_dir: Path) -> tuple[np.ndarray, dict]:
    d = work_dir / "depth"
    if not (d / "raw.npy").exists():
        raise SystemExit(f"[depth] no {d / 'raw.npy'}; run estimate first")
    return np.load(d / "raw.npy", mmap_mode="r"), json.loads((d / "raw.json").read_text())


# ---- pack ----------------------------------------------------------------------

def quantiser(raw: np.ndarray, info: dict, step: float) -> dict:
    """
    How depth maps to 16 bits for this take: the same mapping on every frame
    (so a value means one distance throughout the take), spanning the take's
    whole range, nothing clipped.

    Metric depth is stored as log depth, so `step` is relative: 1e-3 is a
    step of 0.1% of the distance, made coarser only if the take's range
    would not otherwise fit in 16 bits. Disparity is stored linearly from 0
    on all 16 bits: a relative step cannot be had at every distance on a
    linear scale, and 65535 levels keep it under 0.1% of the depth out to
    fifteen times the nearest thing's distance.
    """
    lo = hi = None
    for k in range(0, len(raw), 64):  # chunks, so a long take is never read whole
        block = np.asarray(raw[k:k + 64], dtype=np.float32)
        bl, bh = float(block.min()), float(block.max())
        lo = bl if lo is None else min(lo, bl)
        hi = bh if hi is None else max(hi, bh)
    if info["quantity"] == "depth":
        lo = max(lo, MIN_DEPTH)
        hi = max(hi, lo * (1 + step))
        span = float(np.log(hi) - np.log(lo))
        levels = int(min(65535, max(1, np.ceil(span / step))))
        return {"type": "log", "min": lo, "max": hi, "levels": levels}
    return {"type": "linear", "min": 0.0, "max": max(hi, 1e-6), "levels": 65535}


def quantise(d: np.ndarray, q: dict) -> np.ndarray:
    d = d.astype(np.float64)
    if q["type"] == "log":
        lo, hi = np.log(q["min"]), np.log(q["max"])
        v = (np.log(np.maximum(d, q["min"])) - lo) / (hi - lo)
    else:
        v = (d - q["min"]) / (q["max"] - q["min"])
    return np.clip(np.rint(v * q["levels"]), 0, q["levels"]).astype(np.uint16)


def dequantise(u: np.ndarray, q: dict) -> np.ndarray:
    v = u.astype(np.float64) / q["levels"]
    if q["type"] == "log":
        lo, hi = np.log(q["min"]), np.log(q["max"])
        return np.exp(lo + v * (hi - lo))
    return q["min"] + v * (q["max"] - q["min"])


def med_predict(u: np.ndarray) -> np.ndarray:
    """
    Each code predicted from its decoded neighbours, as JPEG-LS (LOCO-I)
    does: with left L, up U and up-left UL, the median edge detector picks
    min(L, U) or max(L, U) across an edge and L + U - UL on a smooth slope.
    The first row is predicted from the left, the first column from above,
    the first code from 0.
    """
    u = u.astype(np.int32)
    L = np.zeros_like(u)
    U = np.zeros_like(u)
    UL = np.zeros_like(u)
    L[:, 1:] = u[:, :-1]
    U[1:, :] = u[:-1, :]
    UL[1:, 1:] = u[:-1, :-1]
    hi, lo = np.maximum(L, U), np.minimum(L, U)
    p = np.where(UL >= hi, lo, np.where(UL <= lo, hi, L + U - UL))
    p[0, :] = L[0, :]
    p[1:, 0] = U[1:, 0]
    return p


def encode_frame(u: np.ndarray, level: int = 6) -> bytes:
    """
    One frame of 16-bit codes as a zlib stream.

    The residual from med_predict, wrapped to 16 bits and zigzagged (0, -1,
    1, -2 ... -> 0, 1, 2, 3 ...) so small residuals of either sign are small
    numbers, split into a plane of every high byte then one of every low
    byte. Depth is smooth, so the high plane is nearly all zeros. On a
    phone take at the default step this is ~13% of the raw 16 bits, a third
    smaller than predicting from the left alone. Level 9 saves another 6%
    at thirteen times the time, so it is not the default.
    """
    r = u.astype(np.int32) - med_predict(u)
    r = ((r + 32768) & 0xFFFF) - 32768                  # wrap to int16
    z = ((r << 1) ^ (r >> 31)) & 0xFFFF                 # zigzag
    planes = np.concatenate([(z >> 8).astype(np.uint8).ravel(), (z & 0xFF).astype(np.uint8).ravel()])
    return zlib.compress(planes.tobytes(), level)


def decode_frame(blob: bytes, width: int, height: int) -> np.ndarray:
    """
    The inverse of encode_frame, as the compositor does it in JS: each row
    from the one above it, left to right. Slow in Python (a reference, and
    for spot checks), a few milliseconds a frame in JS.
    """
    planes = np.frombuffer(zlib.decompress(blob), dtype=np.uint8)
    n = width * height
    z = ((planes[:n].astype(np.int32) << 8) | planes[n:2 * n]).reshape(height, width)
    r = (z >> 1) ^ -(z & 1)                              # un-zigzag
    out = np.zeros((height, width), dtype=np.int32)
    for y in range(height):
        row, res = out[y], r[y].tolist()
        if y == 0:
            prev = 0
            for x in range(width):
                prev = (prev + res[x]) & 0xFFFF
                row[x] = prev
            continue
        up = out[y - 1].tolist()
        left = (up[0] + res[0]) & 0xFFFF
        row[0] = left
        for x in range(1, width):
            U, UL = up[x], up[x - 1]
            hi, lo = (left, U) if left > U else (U, left)
            p = lo if UL >= hi else hi if UL <= lo else left + U - UL
            left = (p + res[x]) & 0xFFFF
            row[x] = left
    return out.astype(np.uint16)


def frame_stats(d: np.ndarray) -> list[float]:
    """Per-frame min, median and max (metres or disparity), for the compositor's ranges."""
    flat = d.astype(np.float32).ravel()
    return [round(float(flat.min()), 5), round(float(np.median(flat)), 5), round(float(flat.max()), 5)]


def pack(work_dir: Path, out_dir: Path, fps: float, focal: float | None = None,
         step: float = DEFAULT_STEP, verify: bool = True) -> dict:
    """
    Write depth.bin and depth.json into out_dir (a staging directory; the
    caller moves them into public/).

    depth.bin is the frames' zlib streams back to back; depth.json has, for
    frame i, offsets[i] and offsets[i+1] bounding its stream, plus how to
    turn a decoded 16-bit code c back into depth:

        v = c / levels
        log:     depth = exp(ln(min) + v * (ln(max) - ln(min)))      metres
        linear:  value = min + v * (max - min)                       disparity

    and the camera that unprojects it: pixel (x, y) of the W x H grid, its
    centre at ((x + 0.5) / W, (y + 0.5) / H) of the frame, at depth z lies at
    ((u - cx) / fx * z, -(v - cy) / fy * z, -z) in the camera's frame (three.js
    axes: looking down -Z, Y up), with u, v in footage pixels.
    """
    raw, info = load_raw(work_dir)
    n, h, w = raw.shape
    q = quantiser(raw, info, step)
    fw, fh = info["frame_width"], info["frame_height"]

    out_dir.mkdir(parents=True, exist_ok=True)
    offsets = [0]
    stats = []
    worst = 0.0
    # The codec is exact by construction; a spread of frames is decoded back
    # to prove it (the Python decoder is a slow reference). The quantisation
    # error is measured on every frame.
    spot = set(np.linspace(0, n - 1, min(n, 8)).round().astype(int).tolist()) if verify else set()
    with open(out_dir / "depth.bin", "wb") as f:
        for i in range(n):
            d = np.asarray(raw[i], dtype=np.float32)
            u = quantise(d, q)
            blob = encode_frame(u)
            if i in spot and not np.array_equal(decode_frame(blob, w, h), u):
                raise SystemExit(f"[depth] frame {i} does not round-trip")
            if q["type"] == "log":
                err = float(np.max(np.abs(dequantise(u, q) / np.maximum(d, q["min"]) - 1)))
            else:
                err = float(np.max(np.abs(dequantise(u, q) - d)) / q["max"])
            worst = max(worst, err)
            f.write(blob)
            offsets.append(offsets[-1] + len(blob))
            stats.append(frame_stats(d))
            if (i + 1) % 100 == 0 or i + 1 == n:
                print(f"[depth] packed {i + 1}/{n} ({offsets[-1] / 1e6:.1f} MB)", flush=True)

    # The camera. The model does not know the lens; a focal given on the
    # command line (or a scan take's solved one) is used, otherwise a phone
    # main camera's is assumed: 0.8 x the long side (iPhone 14 Pro: 1536 px
    # at 1920). The compositor's field of view can change it afterwards,
    # since points are unprojected there, not here.
    assumed = focal is None
    f_px = float(focal) if focal else 0.8 * max(fw, fh)
    intr = {
        "width": fw, "height": fh, "fx": f_px, "fy": f_px, "cx": fw / 2, "cy": fh / 2,
        "fov_y_deg": float(np.degrees(2 * np.arctan(fh / (2 * f_px)))),
        "aspect": fw / fh,
        "focal_assumed": assumed,
    }
    all_stats = np.asarray(stats)
    meta = {
        "format": PACK_FORMAT,
        "version": PACK_VERSION,
        "model": info["model"],
        "licence": info["licence"],
        "quantity": info["quantity"],
        "units": "m" if info["quantity"] == "depth" else None,
        "fps": fps,
        "frame_count": n,
        "width": w,
        "height": h,
        "intrinsics": intr,
        "encoding": {
            "codec": "zlib-med-zigzag-u16-planes",
            "bits": 16,
            **q,
            "max_error": worst if verify else None,  # relative (log) or of max (linear)
        },
        # The take's overall range, robust and absolute: what a colour map
        # should span by default, and what nothing exceeds.
        "range": {
            "min": float(all_stats[:, 0].min()),
            "p02": float(np.percentile(all_stats[:, 1], 2)),
            "median": float(np.median(all_stats[:, 1])),
            "p98": float(np.percentile(all_stats[:, 1], 98)),
            "max": float(all_stats[:, 2].max()),
        },
        "bytes": offsets[-1],
        "offsets": offsets,
        "frames": stats,  # [min, median, max] per frame
    }
    (out_dir / "depth.json").write_text(json.dumps(meta, separators=(",", ":")))
    raw_mb = n * w * h * 2 / 1e6
    print(f"[depth] {n} frames {w}x{h}: {offsets[-1] / 1e6:.1f} MB "
          f"({offsets[-1] / 1e6 / raw_mb * 100:.0f}% of raw 16-bit), "
          f"{q['type']} {q['levels']} levels over {q['min']:.4g}-{q['max']:.4g}"
          + (f", worst error {worst:.2e}" if verify else ""))
    return meta


# ---- preview -------------------------------------------------------------------

def colourise(d: np.ndarray, lo: float, hi: float, log: bool) -> np.ndarray:
    """Near is bright: turbo over [lo, hi] (inverse-depth spacing for metric)."""
    if log:
        v = (1.0 / np.maximum(d, 1e-6) - 1.0 / hi) / (1.0 / lo - 1.0 / hi)
    else:
        v = (d - lo) / max(hi - lo, 1e-9)
    u8 = (np.clip(v, 0, 1) * 255).astype(np.uint8)
    return cv2.applyColorMap(u8, cv2.COLORMAP_TURBO)


def preview(work_dir: Path, fps: float, out: Path | None = None) -> Path:
    """
    The footage beside its depth, colour-mapped on one fixed range for the
    whole take, as an mp4 under work/. Flicker in depth shows up here as the
    colours of a still surface pulsing.
    """
    raw, info = load_raw(work_dir)
    paths = frame_paths(work_dir)
    n, h, w = raw.shape
    metric = info["quantity"] == "depth"
    sample = np.asarray(raw[:: max(1, n // 40)], dtype=np.float32)
    lo, hi = np.percentile(sample, 1), np.percentile(sample, 99)
    out = out or work_dir / "depth" / "preview.mp4"
    ph = 540
    pw_img = int(round(info["frame_width"] * ph / info["frame_height"])) // 2 * 2
    proc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{pw_img * 2}x{ph}",
         "-r", str(fps), "-i", "-", "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", str(out)],
        stdin=subprocess.PIPE)
    for i in range(n):
        img = cv2.resize(cv2.imread(str(paths[i])), (pw_img, ph), interpolation=cv2.INTER_AREA)
        dep = cv2.resize(colourise(np.asarray(raw[i], dtype=np.float32), lo, hi, metric), (pw_img, ph),
                         interpolation=cv2.INTER_LINEAR)
        proc.stdin.write(np.hstack([img, dep]).tobytes())
    proc.stdin.close()
    proc.wait()
    print(f"[depth] wrote {out}")
    return out


def main():
    ap = argparse.ArgumentParser(description="Temporally consistent depth for a take's frames")
    ap.add_argument("work_dir", type=Path)
    ap.add_argument("step", choices=["estimate", "pack", "preview"])
    ap.add_argument("--encoder", default="vits", choices=["vits", "vitb", "vitl"],
                    help="model size; vitb and vitl weights are CC-BY-NC-4.0")
    ap.add_argument("--relative", action="store_true",
                    help="relative disparity rather than metric depth")
    ap.add_argument("--input-size", type=int, default=518, help="network short side")
    ap.add_argument("--fp32", action="store_true")
    ap.add_argument("--device", default=None)
    ap.add_argument("--out-dir", type=Path, default=None, help="pack: where depth.bin/json go")
    ap.add_argument("--fps", type=float, default=30.0)
    ap.add_argument("--focal", type=float, default=None, help="pack: focal length in footage pixels")
    ap.add_argument("--step", dest="qstep", type=float, default=DEFAULT_STEP,
                    help="pack: quantisation step (relative, for metric depth)")
    args = ap.parse_args()

    if args.step == "estimate":
        estimate(args.work_dir, args.encoder, not args.relative, args.input_size, not args.fp32, args.device)
    elif args.step == "pack":
        pack(args.work_dir, args.out_dir or args.work_dir / "depth" / "pack", args.fps, args.focal, args.qstep)
    else:
        preview(args.work_dir, args.fps)


if __name__ == "__main__":
    main()
