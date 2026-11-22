# vda — Video Depth Anything, vendored

The model and offline inference from
[DepthAnything/Video-Depth-Anything](https://github.com/DepthAnything/Video-Depth-Anything)
(ByteDance, Apache-2.0, `LICENSE` here), at commit `4f5ae23` (2025-10-07).
Used by `depth.py` for depth takes.

Upstream pins torch 2.1, numpy 1.24, xFormers and decord, none of which run
in `backend/venv` (Python 3.13, torch 2.15, Apple silicon). Only the inference
path is kept, trimmed to what the released checkpoints use:

| here | upstream |
| --- | --- |
| `dinov2.py` | `dinov2.py`, `dinov2_layers/` |
| `dpt.py` | `dpt.py`, `dpt_temporal.py`, `util/blocks.py` |
| `motion.py` | `motion_module/` |
| `model.py` | `video_depth.py`, `util/transform.py`, `utils/util.py` |

What changed:

- Attention runs on `F.scaled_dot_product_attention` instead of xFormers
  (CUDA only), so it uses MPS. einops and easydict are replaced with plain
  reshapes. Training paths, streaming caches, rotary embeddings, the
  class-token readout and ViT-giant are gone.
- Parameter and module names are unchanged: the checkpoints load with
  `strict=True`.
- The inference loop streams. Frames are read as each 32-frame window needs
  them and depth comes out in order, so a long take never sits in memory.
  Depth stays at the network's resolution (~518 on the short side) rather
  than being resized up to the footage's. The windows, keyframes, alignment
  and cross-fade are upstream's, step for step.
- Frames are shrunk to the network size with area resampling rather than
  cubic (a phone frame is ~2x the network's size, and cubic aliases there).

Checked against upstream's own code with the same weights and frames (CPU,
fp32, a 60-frame clip of three windows): the outputs agree to 2e-6 relative,
for both the metric and the relative model. On MPS, fp16 differs from fp32 by
0.03% (median), and the Small model runs at about 3.7 frames a second on an
M1 Pro, stitching overhead included.

Weights are fetched into `../checkpoints/` (gitignored) on first use:

| model | weights licence |
| --- | --- |
| `vits` (Small), metric or relative | Apache-2.0 |
| `vitb` (Base), `vitl` (Large) | CC-BY-NC-4.0, non-commercial only |

To update from upstream, diff its `video_depth_anything/` against the table
above; the checkpoints only change with the architecture.
