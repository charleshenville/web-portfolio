#!/usr/bin/env python3
"""
Solve a depth take's camera from its footage and its depth.

A depth take has no scan to solve against, but it has something nearly as
good: a depth for every pixel of every frame. So this is RGB-D visual
odometry. Corners are tracked through the footage with optical flow; where
one is first seen, its depth puts it at a point in the world; every later
frame is then solved by PnP against those points, which is the camera's pose
in that world, at the depth's own scale. The points are the fixed thing and
the camera moves through them - which is what lets the compositor leave each
frame's depth where it was in the world, rather than glued to the lens.

Corners keep coming: when too few of the tracked ones remain, new ones are
picked in the frame just solved and placed by its pose and that frame's
depth, so the map grows as the camera goes. A corner whose solve disagrees
with the rest (something moving, a leaf in the wind, a track slid onto an
occluder) is dropped. Each pose is held to the frame's depth as well as to
where its corners are seen (with_depth).

A chain like that drifts: each new point is placed by a pose that has
drifted a little and so agrees with it, and on Antenna the oldest points
ended 6-7% further off than the frames still seeing them said. So a bundle
adjustment then moves every pose and point together to agree with every
observation - where each frame sees each point and how far its depth says
it is there - which brings that to 2-2.5% with no bias left.

Each frame's depth is used as the model gave it. Video Depth Anything's
metric scale holds across a take (on Antenna, the solved points sit within
1-3% of where each frame's depth puts them, start to end), and correcting it
frame by frame did not land frames on each other any better. Worse, scaling
new corners by the last frame's correction compounds: a 1% bias per refill
had grown the world by half by the end of the take. The ratio is still
measured, as a check on the model, and reported.

The world is the first frame's camera, turned level: a hand-held camera's
right-hand side stays nearly horizontal however it pans and tilts, so up is
the direction most nearly square to all of them. The origin is the first
frame's camera centre. The path is lightly smoothed.

Writes work/<take>/depth/track.json, the format export_track.py writes for a
scan take, so the compositor's camera takes it as is. With --check, also how
well each frame's depth lands on the depth and picture of frames after it,
carried by the solved camera and by a still one.

Usage:
    python depth_track.py <work_dir> [--check]

(depth_take.py runs this as its "track" stage.)
"""

import argparse
import json
import time
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import least_squares
from scipy.sparse import coo_matrix
from scipy.spatial.transform import Rotation

# OpenCV camera axes (+Z forward, Y down) -> three.js camera axes (-Z forward, Y up).
CV_TO_GL = np.diag([1.0, -1.0, -1.0])

WORK_W = 960            # tracking width; the footage is resized to this
MAX_CORNERS = 1200      # corners alive at once
REFILL_BELOW = 700      # pick more when fewer than this survive
MIN_SPACING = 10        # px at WORK_W between corners
FB_ERR = 0.8            # px: a corner that does not track back to itself is dropped
REPROJ = 1.5            # px at WORK_W: RANSAC's inlier threshold
EDGE_TOL = 0.04         # a corner where log-depth jumps by more than this nearby has no reliable depth
FAR_FRACTION = 0.97     # depth at the model's ceiling is sky, not a distance
DEPTH_W = 50.0          # px of reprojection that a 1 (log) disagreement with this frame's depth costs:
                        # 1% of depth ~ half a pixel


def load_frames(frames_dir: Path):
    paths = sorted(frames_dir.glob("*.jpg"))
    if not paths:
        raise SystemExit(f"[track] no frames in {frames_dir}")
    return paths


def gray(path: Path, size) -> np.ndarray:
    return cv2.resize(cv2.imread(str(path), cv2.IMREAD_GRAYSCALE), size, interpolation=cv2.INTER_AREA)


class DepthSampler:
    """Depth at tracking-resolution pixel positions, from the model's grid."""

    def __init__(self, raw: np.ndarray, work_size):
        self.raw = raw
        self.n, self.h, self.w = raw.shape
        self.sx = self.w / work_size[0]
        self.sy = self.h / work_size[1]
        self.ceiling = float(np.max(raw[:: max(1, self.n // 16)]))

    def frame(self, i: int) -> np.ndarray:
        return np.asarray(self.raw[i], dtype=np.float32)

    def at(self, d: np.ndarray, pts: np.ndarray) -> np.ndarray:
        """Bilinear depth at (N,2) tracking-pixel positions (pixel centres)."""
        x = (pts[:, 0] + 0.5) * self.sx - 0.5
        y = (pts[:, 1] + 0.5) * self.sy - 0.5
        return cv2.remap(d, x.astype(np.float32).reshape(-1, 1), y.astype(np.float32).reshape(-1, 1),
                         cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).ravel()

    def reliable(self, d: np.ndarray, work_size) -> np.ndarray:
        """
        Where depth can be trusted, as a mask at tracking resolution: not on
        or beside a jump (a corner there is as likely on the far side as the
        near), and not at the model's ceiling (sky).
        """
        l = np.log(np.maximum(d, 1e-3))
        k = np.ones((5, 5), np.uint8)
        spread = cv2.dilate(l, k) - cv2.erode(l, k)
        ok = (spread < EDGE_TOL) & (d < self.ceiling * FAR_FRACTION)
        return cv2.resize(ok.astype(np.uint8) * 255, work_size, interpolation=cv2.INTER_NEAREST)


def rays(pts: np.ndarray, K: np.ndarray) -> np.ndarray:
    return np.stack([(pts[:, 0] - K[0, 2]) / K[0, 0], (pts[:, 1] - K[1, 2]) / K[1, 1], np.ones(len(pts))], 1)


def solve(X, pts, K, guess):
    """PnP on the live corners: RANSAC from the last pose, refined on the inliers."""
    rvec, tvec = guess
    ok, r, t, inl = cv2.solvePnPRansac(
        X.reshape(-1, 1, 3), pts.reshape(-1, 1, 2).astype(np.float64), K, None,
        rvec=rvec.copy(), tvec=tvec.copy(), useExtrinsicGuess=True,
        iterationsCount=300, reprojectionError=REPROJ, confidence=0.999, flags=cv2.SOLVEPNP_ITERATIVE)
    if not ok or inl is None or len(inl) < 12:
        return None
    idx = inl.ravel()
    r, t = cv2.solvePnPRefineLM(X[idx].reshape(-1, 1, 3), pts[idx].reshape(-1, 1, 2).astype(np.float64), K, None, r, t)
    return r, t, idx


def with_depth(X, pts, zd, K, r, t):
    """
    The pose again, held to this frame's depth as well as to where its
    corners are seen. Reprojection alone hardly pins how far the camera has
    moved along its own view when the scene is tens of metres off: the
    corners barely shift for a metre or two of it, so PnP lets the camera
    lag behind, and the map's points end up further off than each new
    frame's depth says (6-7% on Antenna's oldest points). The depth there
    says it directly, so each corner also asks that it sit at the depth
    this frame sees there.
    """
    ok = np.isfinite(zd) & (zd > 0)
    lz = np.log(np.where(ok, zd, 1.0))
    fx, fy, cx, cy = K[0, 0], K[1, 1], K[0, 2], K[1, 2]

    def res(x):
        P = Rotation.from_rotvec(x[:3]).apply(X) + x[3:]
        z = np.maximum(P[:, 2], 1e-6)
        ru = fx * P[:, 0] / z + cx - pts[:, 0]
        rv = fy * P[:, 1] / z + cy - pts[:, 1]
        rd = np.where(ok, DEPTH_W * (np.log(z) - lz), 0.0)
        return np.concatenate([ru, rv, rd])

    x0 = np.concatenate([r.ravel(), t.ravel()])
    sol = least_squares(res, x0, loss="soft_l1", f_scale=1.0, method="trf", max_nfev=30)
    return sol.x[:3].reshape(3, 1), sol.x[3:].reshape(3, 1)


def odometry(paths, sampler: DepthSampler, K, size, log=print):
    """
    The frame-to-frame solve. Returns rvecs, tvecs (world -> camera,
    OpenCV), which frames solved, each frame's depth against the map (the
    median ratio, a check on the model's scale) and the map's points.
    """
    n = len(paths)
    lk = dict(winSize=(21, 21), maxLevel=4, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
    R = np.zeros((n, 3))
    T = np.zeros((n, 3))
    scale = np.ones(n)
    solved = np.zeros(n, bool)

    world = []        # every point, where its first frame's depth put it
    obs = []          # (frame, point, u, v, that frame's depth there), for the bundle adjustment
    ids = np.empty(0, int)
    pts = np.empty((0, 2), np.float32)

    def refill(i, img, d, r, t):
        nonlocal ids, pts
        if len(ids) >= REFILL_BELOW:
            return
        mask = sampler.reliable(d, size)
        for p in pts:
            cv2.circle(mask, (int(p[0]), int(p[1])), MIN_SPACING, 0, -1)
        new = cv2.goodFeaturesToTrack(img, MAX_CORNERS - len(ids), 0.005, MIN_SPACING, mask=mask, blockSize=5)
        if new is None:
            return
        new = new.reshape(-1, 2)
        z = sampler.at(d, new)
        Rm, _ = cv2.Rodrigues(r)
        Xc = rays(new, K) * z[:, None]
        Xw = (Xc - t.reshape(1, 3)) @ Rm  # R^T (Xc - t)
        base = len(world)
        world.extend(Xw)
        new_ids = np.arange(base, base + len(new))
        obs.extend(zip([i] * len(new), new_ids, new[:, 0], new[:, 1], z))
        ids = np.concatenate([ids, new_ids])
        pts = np.concatenate([pts, new.astype(np.float32)])

    prev = gray(paths[0], size)
    r, t = np.zeros((3, 1)), np.zeros((3, 1))
    solved[0] = True
    refill(0, prev, sampler.frame(0), r, t)
    vel = (np.zeros((3, 1)), np.zeros((3, 1)))
    t0 = time.time()

    for i in range(1, n):
        img = gray(paths[i], size)
        d = sampler.frame(i)
        if len(pts):
            fwd, st, _ = cv2.calcOpticalFlowPyrLK(prev, img, pts.reshape(-1, 1, 2), None, **lk)
            back, st2, _ = cv2.calcOpticalFlowPyrLK(img, prev, fwd, None, **lk)
            err = np.linalg.norm((back - pts.reshape(-1, 1, 2)).reshape(-1, 2), axis=1)
            fwd = fwd.reshape(-1, 2)
            inside = (fwd[:, 0] >= 0) & (fwd[:, 1] >= 0) & (fwd[:, 0] < size[0] - 1) & (fwd[:, 1] < size[1] - 1)
            keep = (st.ravel() == 1) & (st2.ravel() == 1) & (err < FB_ERR) & inside
            ids, pts = ids[keep], fwd[keep]

        guess = (r + vel[0], t + vel[1])
        got = solve(np.asarray(world)[ids], pts, K, guess) if len(ids) >= 12 else None
        if got is None:
            # Nothing to solve on: carry the camera on as it was going, and start the map again from here.
            r, t = guess
            log(f"[track] frame {i}: lost ({len(ids)} corners), carrying on and re-seeding")
            ids, pts = np.empty(0, int), np.empty((0, 2), np.float32)
        else:
            r2, t2, inl = got
            good = sampler.at(d, pts[inl])
            good[good >= sampler.ceiling * FAR_FRACTION] = np.nan
            r2, t2 = with_depth(np.asarray(world)[ids[inl]], pts[inl].astype(np.float64), good, K, r2, t2)
            obs.extend(zip([i] * len(inl), ids[inl], pts[inl, 0], pts[inl, 1], good))
            vel = (r2 - r, t2 - t)
            r, t = r2, t2
            ids, pts = ids[inl], pts[inl]
            solved[i] = True
            # This frame's depth against where the map's points sit along its rays.
            Rm, _ = cv2.Rodrigues(r)
            zc = (np.asarray(world)[ids] @ Rm.T + t.reshape(1, 3))[:, 2]
            zd = sampler.at(d, pts)
            good = (zd > 0) & (zd < sampler.ceiling * FAR_FRACTION) & (zc > 0)
            if good.sum() > 30:
                scale[i] = float(np.median(zc[good] / zd[good]))
            else:
                scale[i] = scale[i - 1]
        R[i], T[i] = r.ravel(), t.ravel()
        refill(i, img, d, r, t)
        prev = img
        if i % 60 == 0:
            log(f"[track] {i}/{n}  corners {len(ids)}  map {len(world)}  depth scale {scale[i]:.3f}  "
                f"{i / (time.time() - t0):.1f} fps")

    return dict(R=R, T=T, scale=scale, solved=solved, world=np.asarray(world),
                obs=np.asarray(obs, dtype=np.float64))


def bundle(od, K, min_views=3, log=print):
    """
    Every pose and every point seen from at least `min_views` frames, moved
    together to agree with every observation: where each frame sees each
    point, and how far its depth says it is there. A chain of frame-to-frame
    solves drifts (each new point is placed by a pose that has drifted a
    little, and agrees with it), and the depth of each frame alone cannot
    undo that; every frame's depth of the same point at once can. Frame 0
    is held still.
    """
    obs = od["obs"]
    f_idx = obs[:, 0].astype(int)
    p_idx = obs[:, 1].astype(int)
    use_pt = np.bincount(p_idx, minlength=len(od["world"])) >= min_views
    sel = use_pt[p_idx] & od["solved"][f_idx]
    f_idx, p_idx, uv, zd = f_idx[sel], p_idx[sel], obs[sel, 2:4], obs[sel, 4]
    has_z = np.isfinite(zd) & (zd > 0)
    lz = np.log(np.where(has_z, zd, 1.0))

    frames = np.flatnonzero(od["solved"])
    frames = frames[frames != 0]
    fmap = -np.ones(len(od["solved"]), int)
    fmap[frames] = np.arange(len(frames))
    pts = np.flatnonzero(use_pt)
    pmap = -np.ones(len(od["world"]), int)
    pmap[pts] = np.arange(len(pts))
    nf, npt, m = len(frames), len(pts), len(f_idx)
    fj, pj = fmap[f_idx], pmap[p_idx]
    moving = fj >= 0
    fx, fy, cx, cy = K[0, 0], K[1, 1], K[0, 2], K[1, 2]
    log(f"[bundle] {nf} cameras, {npt} points, {m} observations")

    def residuals(x):
        cams = x[: nf * 6].reshape(nf, 6)
        X = x[nf * 6:].reshape(npt, 3)
        rv = np.zeros((m, 3))
        tv = np.zeros((m, 3))
        rv[moving] = cams[fj[moving], :3]
        tv[moving] = cams[fj[moving], 3:]
        P = Rotation.from_rotvec(rv).apply(X[pj]) + tv
        z = np.maximum(P[:, 2], 1e-6)
        return np.concatenate([fx * P[:, 0] / z + cx - uv[:, 0], fy * P[:, 1] / z + cy - uv[:, 1],
                               np.where(has_z, DEPTH_W * (np.log(z) - lz), 0.0)])

    rows = np.arange(m)
    r_all = np.concatenate([rows, rows + m, rows + 2 * m])
    pr = np.repeat(r_all, 3)
    pc = np.tile(nf * 6 + pj[:, None] * 3 + np.arange(3), (3, 1)).ravel()
    cr = np.repeat(np.concatenate([rows[moving], rows[moving] + m, rows[moving] + 2 * m]), 6)
    cc = np.tile(fj[moving][:, None] * 6 + np.arange(6), (3, 1)).ravel()
    A = coo_matrix((np.ones(len(pr) + len(cr), np.int8), (np.concatenate([pr, cr]), np.concatenate([pc, cc]))),
                   shape=(3 * m, nf * 6 + npt * 3)).tocsr()

    x0 = np.concatenate([np.concatenate([od["R"][frames], od["T"][frames]], 1).ravel(), od["world"][pts].ravel()])
    r0 = residuals(x0)
    t0 = time.time()
    sol = least_squares(residuals, x0, jac_sparsity=A, method="trf", x_scale="jac", loss="soft_l1",
                        f_scale=1.0, max_nfev=30, tr_solver="lsmr")
    rms = lambda r: float(np.sqrt(np.mean(r[: 2 * m] ** 2)))  # noqa: E731
    dz = lambda r: float(np.median(np.abs(r[2 * m:][has_z])) / DEPTH_W)  # noqa: E731
    log(f"[bundle] reprojection rms {rms(r0):.2f} -> {rms(sol.fun):.2f} px, depth off {dz(r0) * 100:.1f}% -> "
        f"{dz(sol.fun) * 100:.1f}% (median), {time.time() - t0:.0f} s")
    out = dict(od, R=od["R"].copy(), T=od["T"].copy(), world=od["world"].copy())
    cams = sol.x[: nf * 6].reshape(nf, 6)
    out["R"][frames], out["T"][frames] = cams[:, :3], cams[:, 3:]
    out["world"][pts] = sol.x[nf * 6:].reshape(npt, 3)
    out["bundle"] = {"points": int(npt), "observations": int(m), "rms_px": round(rms(sol.fun), 3),
                     "depth_off": round(dz(sol.fun), 4)}
    return out


def level(od):
    """
    The rotation that turns the first camera's frame level: up is the
    direction most nearly square to every camera's right-hand side, kept
    near the first camera's own up when the camera never pans enough to
    say.
    """
    Rs = Rotation.from_rotvec(od["R"][od["solved"]]).as_matrix()  # world -> cam
    right = Rs[:, 0, :]  # camera x axis in world (rows of R)
    up0 = np.array([0.0, -1.0, 0.0])  # the first camera's up, OpenCV world
    M = right.T @ right + 0.02 * len(right) * (np.eye(3) - np.outer(up0, up0))
    w, v = np.linalg.eigh(M)
    up = v[:, 0] * np.sign(v[:, 0] @ up0)
    # Rotate `up` onto the first camera's up, as little as possible.
    axis = np.cross(up, up0)
    s = np.linalg.norm(axis)
    if s < 1e-9:
        return np.eye(3), 0.0
    ang = np.arctan2(s, up @ up0)
    return Rotation.from_rotvec(axis / s * ang).as_matrix(), float(np.degrees(ang))


def smooth(R, T, window):
    """A light low-pass on the camera path (the hand has nothing real at the frame rate)."""
    if window < 3:
        return R, T
    n, half = len(R), window // 2
    rot = Rotation.from_rotvec(R)
    C = -rot.inv().apply(T)  # centres
    Rn, Cn = R.copy(), C.copy()
    for i in range(n):
        k = min(half, i, n - 1 - i)
        lo, hi = i - k, i + k + 1
        Cn[i] = C[lo:hi].mean(0)
        Rn[i] = rot[lo:hi].mean().as_rotvec()
    Tn = -Rotation.from_rotvec(Rn).apply(Cn)
    return Rn, Tn


def to_track(name, od, intr, fps, levelled, smooth_window, stats):
    """track.json: camera-to-world poses in three.js axes, a level world, frame 0's camera at the origin."""
    L, tilt = levelled
    R, T = smooth(od["R"], od["T"], smooth_window)
    n = len(R)
    frames = []
    for i in range(n):
        Rw = Rotation.from_rotvec(R[i]).as_matrix()  # world -> cam (CV)
        centre = -Rw.T @ T[i]
        # OpenCV world -> three.js world (y up, z back), then levelled.
        basis = CV_TO_GL @ L @ Rw.T @ CV_TO_GL
        pos = CV_TO_GL @ L @ centre
        q = Rotation.from_matrix(basis).as_quat()
        frames.append({"i": i, "t": round(i / fps, 6), "p": [round(float(v), 5) for v in pos],
                       "q": [round(float(v), 6) for v in q], "solved": bool(od["solved"][i])})
    return {
        "source": name,
        "fps": fps,
        "frame_count": n,
        "solved_count": int(od["solved"].sum()),
        "solver": "depth-odometry",
        "intrinsics": intr,
        "alignment": {"scale": 1.0, "level_deg": round(tilt, 2), "quality": stats},
        "frames": frames,
    }


def check(paths, sampler: DepthSampler, K, size, R, T, gaps=(5, 20, 60), stride=6):
    """
    How well each frame's depth lands on later frames' when carried by the
    poses: the median |log| ratio of where a pixel's point arrives to the
    later frame's depth there, and how far its brightness is off, against the
    same for a camera that never moved.
    """
    n = len(R)
    gy, gx = np.mgrid[4:size[1] - 4:stride, 4:size[0] - 4:stride]
    grid = np.stack([gx.ravel(), gy.ravel()], 1).astype(np.float64)
    ray = rays(grid, K)
    out = {}
    for g in gaps:
        dz_s, dz_0, ph_s, ph_0 = [], [], [], []
        for i in range(0, n - g, max(1, (n - g) // 40)):
            j = i + g
            di, dj = sampler.frame(i), sampler.frame(j)
            zi = sampler.at(di, grid)
            ok = (zi > 0) & (zi < sampler.ceiling * FAR_FRACTION)
            Ri = Rotation.from_rotvec(R[i]).as_matrix()
            Rj = Rotation.from_rotvec(R[j]).as_matrix()
            Xc = ray[ok] * zi[ok][:, None]
            Xw = (Xc - T[i]) @ Ri
            Pj = Xw @ Rj.T + T[j]
            front = Pj[:, 2] > 0.1
            u = K[0, 0] * Pj[:, 0] / Pj[:, 2] + K[0, 2]
            v = K[1, 1] * Pj[:, 1] / Pj[:, 2] + K[1, 2]
            inside = front & (u >= 0) & (v >= 0) & (u < size[0] - 1) & (v < size[1] - 1)
            uv = np.stack([u, v], 1)[inside]
            zj = sampler.at(dj, uv)
            fine = zj > 0
            dz_s.append(np.abs(np.log(Pj[inside, 2][fine] / zj[fine])))
            ii, ij = gray(paths[i], size).astype(np.float32), gray(paths[j], size).astype(np.float32)
            src = cv2.remap(ii, grid[ok][inside][:, 0].astype(np.float32).reshape(-1, 1),
                            grid[ok][inside][:, 1].astype(np.float32).reshape(-1, 1), cv2.INTER_LINEAR).ravel()
            dst = cv2.remap(ij, uv[:, 0].astype(np.float32).reshape(-1, 1),
                            uv[:, 1].astype(np.float32).reshape(-1, 1), cv2.INTER_LINEAR).ravel()
            ph_s.append(np.abs(src - dst))
            # The still camera: the same pixel, both frames.
            z0 = sampler.at(dj, grid[ok])
            dz_0.append(np.abs(np.log(zi[ok] / np.maximum(z0, 1e-3))))
            ph_0.append(np.abs(cv2.remap(ii, grid[ok][:, 0].astype(np.float32).reshape(-1, 1),
                                         grid[ok][:, 1].astype(np.float32).reshape(-1, 1), cv2.INTER_LINEAR).ravel()
                               - cv2.remap(ij, grid[ok][:, 0].astype(np.float32).reshape(-1, 1),
                                           grid[ok][:, 1].astype(np.float32).reshape(-1, 1), cv2.INTER_LINEAR).ravel()))
        cat = np.concatenate
        out[g] = {
            "depth_err_solved": round(float(np.median(cat(dz_s))), 4),
            "depth_err_still": round(float(np.median(cat(dz_0))), 4),
            "photo_err_solved": round(float(np.median(cat(ph_s))), 2),
            "photo_err_still": round(float(np.median(cat(ph_0))), 2),
        }
    return out


def solve_take(work_dir: Path, intr: dict, fps: float, smooth_window=3, do_bundle=True, do_check=False, log=print):
    """
    Solve a depth take's camera from work/<take>/frames and depth/raw.npy.
    `intr` is the take's lens at the footage's resolution (as depth.json has
    it). Returns the track dict.
    """
    paths = load_frames(work_dir / "frames")
    raw = np.load(work_dir / "depth" / "raw.npy", mmap_mode="r")
    if len(raw) != len(paths):
        raise SystemExit(f"[track] {len(paths)} frames but {len(raw)} depth frames")
    W, H = intr["width"], intr["height"]
    k = WORK_W / W
    size = (WORK_W, int(round(H * k)))
    K = np.array([[intr["fx"] * k, 0, (intr["cx"] + 0.5) * k - 0.5],
                  [0, intr["fy"] * k, (intr["cy"] + 0.5) * k - 0.5],
                  [0, 0, 1]], dtype=np.float64)
    sampler = DepthSampler(raw, size)

    t0 = time.time()
    od = odometry(paths, sampler, K, size, log=log)
    n_solved = int(od["solved"].sum())
    log(f"[track] {n_solved}/{len(paths)} frames solved, {len(od['world'])} points placed, {time.time() - t0:.0f} s")
    sc = od["scale"][od["solved"]]
    stats = {"solver": "depth-odometry", "solved": n_solved, "points": int(len(od["world"])),
             "depth_vs_map": {"p05": round(float(np.percentile(sc, 5)), 4),
                              "median": round(float(np.median(sc)), 4),
                              "p95": round(float(np.percentile(sc, 95)), 4)}}
    log(f"[track] each frame's depth against the map: {stats['depth_vs_map']}")
    if do_bundle and n_solved > 2:
        od = bundle(od, K, log=log)
        stats["bundle"] = od["bundle"]
    if do_check:
        stats["check"] = check(paths, sampler, K, size, od["R"], od["T"])
        for g, c in stats["check"].items():
            log(f"[check] {g:>3} frames on: depth off {c['depth_err_solved'] * 100:.1f}% solved, "
                f"{c['depth_err_still'] * 100:.1f}% still; picture off {c['photo_err_solved']:.1f}/255 solved, "
                f"{c['photo_err_still']:.1f}/255 still")
    L = level(od)
    C = -np.einsum("nji,nj->ni", Rotation.from_rotvec(od["R"]).as_matrix(), od["T"])
    stats["travel_m"] = round(float(np.linalg.norm(np.diff(C, axis=0), axis=1).sum()), 3)
    log(f"[track] levelled by {L[1]:.1f} deg; the camera travelled {stats['travel_m']:.2f} m, "
        f"ending {np.linalg.norm(C[-1] - C[0]):.2f} m from where it began")
    return to_track(work_dir.name, od, intr, fps, L, smooth_window, stats)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("work_dir", type=Path)
    ap.add_argument("--meta", type=Path, help="depth.json with the lens (default: the export's)")
    ap.add_argument("--smooth", type=int, default=3)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--no-bundle", action="store_true", help="the frame-to-frame solve alone (faster, drifts)")
    args = ap.parse_args()
    meta_path = args.meta or args.work_dir / "depth" / "export" / "depth.json"
    meta = json.loads(meta_path.read_text())
    intr = {k: meta["intrinsics"][k] for k in ("width", "height", "fx", "fy", "cx", "cy", "fov_y_deg", "aspect")}
    intr["undistorted"] = False
    intr["focal_assumed"] = meta["intrinsics"].get("focal_assumed", False)
    track = solve_take(args.work_dir, intr, meta["fps"], smooth_window=args.smooth,
                       do_bundle=not args.no_bundle, do_check=args.check)
    out = args.work_dir / "depth" / "track.json"
    out.write_text(json.dumps(track, separators=(",", ":")))
    print(f"[track] wrote {out}")


if __name__ == "__main__":
    main()
