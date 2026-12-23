#!/usr/bin/env python3
"""
A depth take: footage with no scan, given depth for every frame instead.

pipeline.py needs a GLB - the scan is what the camera is solved against and
what the compositor draws. When a scan is not feasible, this makes a take
from the video alone: Video Depth Anything (depth.py, vda/) estimates depth
for every frame, consistent across the take, and the compositor draws the
footage's own pixels as points at that depth, or the depth itself through a
colour map.

Stages, resumable like pipeline.py's:

    frames   ffmpeg splits the video into JPEGs (as pipeline.py)
    depth    the model over every frame -> work/<take>/depth/raw.npy
    export   the footage as web H.264 plus a reversed copy (as a scan take's),
             the depth pack (depth.bin + depth.json) and a track.json whose
             camera stands still at the origin, with the lens
    verify   the footage beside its colour-mapped depth (work/<take>/depth/
             preview.mp4) and one frame's points (points_<frame>.ply)
    publish  all of that into public/mv/<take>/, listed in the manifest as
             {"kind": "depth"}

The camera moves as it did: each frame's depth is in that frame's camera,
and the track places the camera in a world the depth itself defines, so the
compositor leaves the points where they are and moves the camera through
them. --still keeps the camera at the origin instead (each frame's points
in front of a camera that never moves), as does relative depth, which has
no scale to solve in. The lens is not known to the model; pass --focal if
you know it (1536 for an iPhone 14 Pro's main camera at 1920 wide),
otherwise a phone main camera is assumed. The solve uses the lens, so a
different --focal needs the track stage again, not just export.

Usage:
    python depth_take.py --video ~/Downloads/thing.MOV
    python depth_take.py --video thing.MOV --name thing --focal 1536
    python depth_take.py --name thing --only export,track,publish
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import depth as D  # noqa: E402
import depth_track  # noqa: E402
from export_track import write_reverse  # noqa: E402
from pipeline import PUBLIC, WORK, place_public, probe_fps, register_take, stage_frames  # noqa: E402
from runlog import attach, run_main  # noqa: E402  (run records for the Pipeline page; backend/utils, via pipeline)

STAGES = ["frames", "depth", "export", "track", "verify", "publish"]


def staging(name: str) -> Path:
    return WORK / name / "depth" / "export"


def stage_depth(name: str, encoder: str, metric: bool, input_size: int, half: bool) -> None:
    print(f"\n=== depth: {name} ===")
    D.estimate(WORK / name, encoder=encoder, metric=metric, input_size=input_size, half=half)


def count_frames(video: Path) -> int:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
         "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(video)],
        check=True, capture_output=True, text=True).stdout
    # Side data (a phone's rotation matrix) can repeat the row: "465\n\n465".
    nums = re.findall(r"\d+", out)
    if not nums:
        raise SystemExit(f"[export] ffprobe gave no frame count for {video}: {out!r}")
    return int(nums[0])


def transcode(source: Path, dst: Path) -> None:
    """
    The footage as the compositor plays a scan take's: H.264 with a keyframe
    every 15 frames (it seeks every frame, both ways), with the sound.
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", str(source),
        "-map", "0:v:0", "-map", "0:a:0?",
        "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-g", "15", "-keyint_min", "5",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", str(dst)], check=True)
    print(f"[export] wrote {dst} ({dst.stat().st_size / 1e6:.1f} MB)")


def lens(meta: dict) -> dict:
    """The track's intrinsics, from the pack's."""
    intr = {k: meta["intrinsics"][k] for k in ("width", "height", "fx", "fy", "cx", "cy", "fov_y_deg", "aspect")}
    return {**intr, "undistorted": False, "focal_assumed": meta["intrinsics"]["focal_assumed"]}


def static_track(name: str, meta: dict) -> dict:
    """
    track.json for a camera that never moves, in the format export_track.py
    writes for a solved one, so the compositor's camera code takes it as is.
    """
    n, fps = meta["frame_count"], meta["fps"]
    return {
        "source": name,
        "fps": fps,
        "frame_count": n,
        "solved_count": n,
        "solver": "static",
        "intrinsics": lens(meta),
        "alignment": {"scale": 1.0, "quality": {"solver": "static"}},
        "frames": [{"i": i, "t": round(i / fps, 6), "p": [0.0, 0.0, 0.0], "q": [0.0, 0.0, 0.0, 1.0], "solved": True}
                   for i in range(n)],
    }


def stage_export(name: str, video: Path | None, fps: float, focal: float | None, step: float) -> None:
    print(f"\n=== export: {name} ===")
    out = staging(name)
    out.mkdir(parents=True, exist_ok=True)
    meta = D.pack(WORK / name, out, fps, focal=focal, step=step)
    if video:
        transcode(video, out / f"{name}.mp4")
        write_reverse(out / f"{name}.mp4", out / f"{name}_rev.mp4")
        frames = count_frames(out / f"{name}.mp4")
        if frames != meta["frame_count"]:
            # The depth is indexed by frame; a different count would slide it off the picture.
            raise SystemExit(f"[export] the encoded footage has {frames} frames, the depth "
                             f"{meta['frame_count']}; re-run the frames stage from the same video")
    elif not (out / f"{name}.mp4").exists():
        raise SystemExit("[export] --video is needed to encode the footage")


def stage_track(name: str, still: bool) -> None:
    print(f"\n=== track: {name} ===")
    out = staging(name)
    if not (out / "depth.json").exists():
        raise SystemExit("[track] no depth.json; run export first")
    meta = json.loads((out / "depth.json").read_text())
    if not still and meta["quantity"] != "depth":
        print("[track] relative depth has no scale to solve the camera in; the camera stands still")
        still = True
    if still:
        track = static_track(name, meta)
    else:
        track = depth_track.solve_take(WORK / name, lens(meta), meta["fps"], do_check=True)
        if track["solved_count"] < track["frame_count"]:
            print(f"[track] {track['frame_count'] - track['solved_count']} frames carried on, not solved")
    (out / "track.json").write_text(json.dumps(track, separators=(",", ":")))
    print(f"[track] wrote {out / 'track.json'} ({track['solver']})")


def unproject(depth: np.ndarray, intr: dict) -> np.ndarray:
    """
    The depth grid's points in the camera's frame, three.js axes (looking
    down -Z, Y up) - the same sum the compositor does in its shader. Pixel
    (x, y) of a w x h grid has its centre at ((x + 0.5) / w, (y + 0.5) / h)
    of the frame.
    """
    h, w = depth.shape
    u = (np.arange(w) + 0.5) / w * intr["width"]
    v = (np.arange(h) + 0.5) / h * intr["height"]
    uu, vv = np.meshgrid(u, v)
    z = depth
    return np.stack([(uu - intr["cx"]) / intr["fx"] * z, -(vv - intr["cy"]) / intr["fy"] * z, -z], axis=-1)


def write_ply(path: Path, xyz: np.ndarray, rgb: np.ndarray) -> None:
    pts = xyz.reshape(-1, 3).astype("<f4")
    col = rgb.reshape(-1, 3).astype(np.uint8)
    rec = np.empty(len(pts), dtype=[("x", "<f4"), ("y", "<f4"), ("z", "<f4"),
                                    ("red", "u1"), ("green", "u1"), ("blue", "u1")])
    rec["x"], rec["y"], rec["z"] = pts.T
    rec["red"], rec["green"], rec["blue"] = col.T
    header = (f"ply\nformat binary_little_endian 1.0\nelement vertex {len(pts)}\n"
              "property float x\nproperty float y\nproperty float z\n"
              "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
    with open(path, "wb") as f:
        f.write(header.encode())
        f.write(rec.tobytes())


def stage_verify(name: str, fps: float) -> None:
    """
    The colour-mapped depth beside the footage, and the middle frame as a
    coloured point cloud decoded from the pack itself (so it checks the
    codec and the unprojection, not just the model): open it in any PLY
    viewer and it should read as the scene seen from slightly off-axis.
    """
    print(f"\n=== verify: {name} ===")
    D.preview(WORK / name, fps)
    out = staging(name)
    meta = json.loads((out / "depth.json").read_text())
    i = meta["frame_count"] // 2
    blob = (out / "depth.bin").read_bytes()[meta["offsets"][i]:meta["offsets"][i + 1]]
    z = D.dequantise(D.decode_frame(blob, meta["width"], meta["height"]), meta["encoding"])
    if meta["quantity"] != "depth":
        z = 1.0 / np.maximum(z / z.max(), 1e-3)  # disparity: depth up to scale, for a look
    frame = cv2.imread(str(D.frame_paths(WORK / name)[i]))
    rgb = cv2.cvtColor(cv2.resize(frame, (meta["width"], meta["height"]), interpolation=cv2.INTER_AREA),
                       cv2.COLOR_BGR2RGB)
    ply = WORK / name / "depth" / f"points_{i:04d}.ply"
    write_ply(ply, unproject(z, meta["intrinsics"]), rgb)
    print(f"[verify] wrote {ply} ({meta['width'] * meta['height']} points)")

    # Several frames' points at once, each where its camera was: one scene if
    # the track holds (three.js axes, as the compositor places them).
    track = json.loads((out / "track.json").read_text())
    if track.get("solver") == "static" or meta["quantity"] != "depth":
        return
    xyz_all, rgb_all = [], []
    for i in np.linspace(0, meta["frame_count"] - 1, 6).round().astype(int):
        blob = (out / "depth.bin").read_bytes()[meta["offsets"][i]:meta["offsets"][i + 1]]
        z = D.dequantise(D.decode_frame(blob, meta["width"], meta["height"]), meta["encoding"])
        frame = cv2.imread(str(D.frame_paths(WORK / name)[i]))
        rgb = cv2.cvtColor(cv2.resize(frame, (meta["width"], meta["height"]), interpolation=cv2.INTER_AREA),
                           cv2.COLOR_BGR2RGB)
        keep = (z < meta["range"]["p98"]).ravel()[::3]
        cam = unproject(z, meta["intrinsics"]).reshape(-1, 3)[::3][keep]
        f = track["frames"][i]
        R = Rotation.from_quat(f["q"]).as_matrix()
        xyz_all.append(cam @ R.T + np.asarray(f["p"]))
        rgb_all.append(rgb.reshape(-1, 3)[::3][keep])
    ply = WORK / name / "depth" / "points_world.ply"
    write_ply(ply, np.concatenate(xyz_all), np.concatenate(rgb_all))
    print(f"[verify] wrote {ply} (6 frames where the track puts them)")


def stage_publish(name: str, label: str) -> None:
    print(f"\n=== publish: {name} ===")
    out = staging(name)
    files = [f"{name}.mp4", f"{name}_rev.mp4", "depth.bin", "depth.json", "track.json"]
    missing = [f for f in files if not (out / f).exists()]
    if missing:
        raise SystemExit(f"[publish] missing {missing} in {out}; run export and track first")
    for f in files:
        wrote = place_public(out / f, PUBLIC / name / f)
        print(f"  {PUBLIC / name / f}{'' if wrote else ' (unchanged)'}")
    register_take(name, label, kind="depth")
    meta = json.loads((out / "depth.json").read_text())
    if meta["intrinsics"]["focal_assumed"]:
        print(f"  note: focal assumed ({meta['intrinsics']['fx']:.0f} px); pass --focal and re-run "
              "export,track,publish if you know the lens")


def main():
    ap = argparse.ArgumentParser(description="Make a take from footage alone, with per-frame depth")
    ap.add_argument("--video", type=Path, help="source .MOV/.mp4")
    ap.add_argument("--name", type=str, default=None, help="take id; defaults to the video's stem")
    ap.add_argument("--label", type=str, default=None, help="display name in the take list")
    ap.add_argument("--focal", type=float, default=None,
                    help="focal length in footage pixels; by default 0.8 x the long side")
    ap.add_argument("--encoder", default="vits", choices=["vits", "vitb", "vitl"],
                    help="model size: vits (default, Apache-2.0); vitb and vitl are sharper and "
                         "slower, and their weights are CC-BY-NC-4.0 (non-commercial)")
    ap.add_argument("--relative", action="store_true",
                    help="relative disparity rather than metric depth (finer detail, no scale)")
    ap.add_argument("--input-size", type=int, default=518, help="network short side")
    ap.add_argument("--fp32", action="store_true", help="full precision (slower, no better to the eye)")
    ap.add_argument("--step", type=float, default=D.DEFAULT_STEP,
                    help="depth quantisation step (relative); smaller is a bigger pack")
    ap.add_argument("--still", action="store_true",
                    help="keep the camera at the origin rather than solving how it moved")
    ap.add_argument("--only", type=str, default=None, help=f"comma-separated subset of: {','.join(STAGES)}")
    args = ap.parse_args()

    name = args.name or (args.video.stem if args.video else None)
    if not name:
        raise SystemExit("need --name or --video")
    label = args.label or name.replace("_", " ").replace("-", " ").title()
    todo = STAGES if not args.only else [s.strip() for s in args.only.split(",")]
    bad = [s for s in todo if s not in STAGES]
    if bad:
        raise SystemExit(f"unknown stage(s): {bad}; choose from {STAGES}")
    # A scan take of the same name would have its track.json overwritten.
    if (PUBLIC / name / f"{name}.glb").exists():
        raise SystemExit(f"'{name}' is a scan take in {PUBLIC / name}; give the depth take another --name")

    (WORK / name).mkdir(parents=True, exist_ok=True)
    attach(name, "depth", todo, STAGES, video=args.video, label=label)
    fps = probe_fps(args.video) if args.video else None
    if fps is None:
        meta = staging(name) / "depth.json"
        fps = json.loads(meta.read_text())["fps"] if meta.exists() else 30.0
    print(f"depth take '{name}' ({label}), fps={fps:g}, stages={todo}")

    if "frames" in todo:
        if not args.video:
            raise SystemExit("--video is required for the frames stage")
        stage_frames(name, args.video)
    if "depth" in todo:
        stage_depth(name, args.encoder, not args.relative, args.input_size, not args.fp32)
    if "export" in todo:
        stage_export(name, args.video, fps, args.focal, args.step)
    if "track" in todo:
        stage_track(name, args.still)
    if "verify" in todo:
        stage_verify(name, fps)
    if "publish" in todo:
        stage_publish(name, label)
    print(f"\ndone: {name}")


if __name__ == "__main__":
    run_main(main)
