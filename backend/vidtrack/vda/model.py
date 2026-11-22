# Copyright (2025) Bytedance Ltd. and/or its affiliates.
# Licensed under the Apache License, Version 2.0 (see LICENSE beside this file).
#
# Video Depth Anything: the model, and its offline inference over a whole clip.
# From video_depth_anything/video_depth.py and utils/util.py upstream. The
# network is unchanged; the inference loop is restructured to stream - frames
# are read as the windows need them and depth comes out in frame order - so a
# long take never sits in memory whole, and depth is kept at the network's
# own resolution rather than resized up to the footage's (it is the same
# information; upstream's resize is bilinear).

from __future__ import annotations

import math
from typing import Callable, Iterator

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

from .dinov2 import DINOv2
from .dpt import DPTHeadTemporal

# Inference settings the models were trained for; upstream says not to change them.
INFER_LEN = 32          # frames per window
OVERLAP = 10            # leading slots of a window that repeat earlier frames
KEYFRAMES = [0, 12, 24, 25, 26, 27, 28, 29, 30, 31]  # which slots of the last window fill them
INTERP_LEN = 8          # frames cross-faded between consecutive windows

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

CONFIGS = {
    "vits": {"features": 64, "out_channels": [48, 96, 192, 384]},
    "vitb": {"features": 128, "out_channels": [96, 192, 384, 768]},
    "vitl": {"features": 256, "out_channels": [256, 512, 1024, 1024]},
}
INTERMEDIATE = {"vits": [2, 5, 8, 11], "vitb": [2, 5, 8, 11], "vitl": [4, 11, 17, 23]}


class VideoDepthAnything(nn.Module):
    def __init__(self, encoder="vits", metric=False, num_frames=INFER_LEN):
        super().__init__()
        cfg = CONFIGS[encoder]
        self.encoder = encoder
        self.metric = metric
        self.pretrained = DINOv2(encoder)
        self.head = DPTHeadTemporal(self.pretrained.embed_dim, cfg["features"],
                                    out_channels=cfg["out_channels"], num_frames=num_frames)

    def forward(self, x, encoder_batch=8):
        """
        x: (B, T, 3, H, W), H and W multiples of 14. Returns (B, T, H, W):
        metric depth in metres for the metric models, affine-invariant
        disparity (inverse depth up to scale and shift) for the others.

        The encoder is per frame, so it runs `encoder_batch` frames at a time
        (bounding attention memory); the result is the same as all at once.
        """
        b, t, _, h, w = x.shape
        patch_h, patch_w = h // 14, w // 14
        flat = x.flatten(0, 1)
        chunks = [self.pretrained.get_intermediate_layers(flat[i:i + encoder_batch], INTERMEDIATE[self.encoder])
                  for i in range(0, flat.shape[0], encoder_batch)]
        features = tuple(
            (torch.cat([c[k][0] for c in chunks]), torch.cat([c[k][1] for c in chunks]))
            for k in range(len(chunks[0]))
        )
        depth = self.head(features, patch_h, patch_w, t)
        depth = F.interpolate(depth, size=(h, w), mode="bilinear", align_corners=True)
        return F.relu(depth).squeeze(1).unflatten(0, (b, t))


def network_size(width: int, height: int, input_size: int = 518) -> tuple[int, int]:
    """
    The (width, height) a frame is resized to for the network: the short side
    to `input_size`, aspect kept, both multiples of 14 (upstream's Resize with
    keep_aspect_ratio, lower_bound, ensure_multiple_of=14). Frames wider than
    16:9 get a smaller input, as upstream does, to bound memory.
    """
    ratio = max(width, height) / min(width, height)
    if ratio > 1.78:
        input_size = round(int(input_size * 1.777 / ratio) / 14) * 14
    scale = input_size / min(width, height)

    def snap(x, lo):
        y = int(round(x / 14) * 14)
        return y if y >= lo else int(math.ceil(x / 14) * 14)

    short_w = width <= height
    return (snap(width * scale, input_size if short_w else 0),
            snap(height * scale, 0 if short_w else input_size))


def prepare(rgb: np.ndarray, size: tuple[int, int]) -> torch.Tensor:
    """An RGB uint8 frame as the network's (3, H, W) normalised input."""
    h0, w0 = rgb.shape[:2]
    # Area resampling when shrinking (a phone frame is ~2x the network's
    # size, and cubic without a prefilter aliases); cubic when enlarging.
    interp = cv2.INTER_AREA if size[0] < w0 else cv2.INTER_CUBIC
    img = cv2.resize(rgb.astype(np.float32) / 255.0, size, interpolation=interp)
    img = (img - MEAN) / STD
    return torch.from_numpy(np.ascontiguousarray(img.transpose(2, 0, 1)))


def compute_scale_and_shift(prediction: np.ndarray, target: np.ndarray) -> tuple[float, float]:
    """Least-squares a, b with a * prediction + b ~ target."""
    p = prediction.astype(np.float64).ravel()
    t = target.astype(np.float64).ravel()
    a00, a01, a11 = np.dot(p, p), p.sum(), float(p.size)
    b0, b1 = np.dot(p, t), t.sum()
    det = a00 * a11 - a01 * a01
    if det == 0:
        return 1.0, 0.0
    return float((a11 * b0 - a01 * b1) / det), float((-a01 * b0 + a00 * b1) / det)


def infer_video(
    model: VideoDepthAnything,
    read_frame: Callable[[int], np.ndarray],
    n_frames: int,
    size: tuple[int, int],
    device: torch.device,
    half: bool = True,
    progress: Callable[[int, int], None] | None = None,
) -> Iterator[tuple[int, np.ndarray]]:
    """
    Depth for every frame of a clip, consistent across it, yielded in order
    as (index, float32 HxW at `size`).

    The model sees 32 frames at once and its temporal attention keeps them
    consistent with each other. Consecutive windows step 22 frames; the 10
    leading slots of each are not new frames but earlier ones, fed through
    again so the new window agrees with what came before: the clip's first
    frame (in every window, a fixed reference for the whole take), a frame
    from the middle of the last window, and the last window's final eight.
    The relative models' scale and shift are then fitted on the two
    reference frames, and the eight repeated frames are cross-faded from the
    old window's depth to the new one's.

    The metric models get no fit, as upstream. Checked against a scan, their
    scale wanders slowly (+/-4% over a few hundred frames on Kickass) but
    smoothly. Fitting a scale on the reference frames was tried: it halves
    the typical wander but drags the scale wherever the view has moved far
    from frame 0 (to 1.25x), and makes each window's correction a visible
    step at its seam (5% against 3%), so it is not done.

    read_frame(i) returns frame i as RGB uint8.
    """
    step = INFER_LEN - OVERLAP
    align_len = OVERLAP - INTERP_LEN        # reference slots fitted on (2)
    weights = np.linspace(0.0, 1.0, INTERP_LEN, dtype=np.float32)
    autocast = half and device.type in ("cuda", "mps")

    pre_input = None
    tail: list[np.ndarray] = []             # last INTERP_LEN aligned frames, not yet emitted
    tail_start = 0                          # frame index of tail[0]
    ref_align: list[np.ndarray] = []
    emitted = 0
    windows = list(range(0, n_frames, step))

    for wi, fid in enumerate(windows):
        # A clip shorter than its last window repeats its last frame, as
        # upstream pads. After the first window the leading slots are the
        # reference frames already on the device, so only the rest are read.
        first = 0 if pre_input is None else OVERLAP
        fresh_in = torch.stack([prepare(read_frame(min(fid + i, n_frames - 1)), size)
                                for i in range(first, INFER_LEN)]).unsqueeze(0).to(device)
        cur = fresh_in if pre_input is None else torch.cat([pre_input[:, KEYFRAMES], fresh_in], dim=1)
        with torch.inference_mode(), torch.autocast(device_type=device.type, dtype=torch.float16, enabled=autocast):
            depth = model(cur)[0].float().cpu().numpy()      # (32, H, W)
        pre_input = cur

        if wi == 0:
            aligned = list(depth)
            ref_align = [aligned[k] for k in KEYFRAMES[:align_len]]
            new_frames = aligned[:INFER_LEN - INTERP_LEN]
            new_start = 0
            tail = aligned[INFER_LEN - INTERP_LEN:]
            tail_start = INFER_LEN - INTERP_LEN
        else:
            if model.metric:
                scale, shift = 1.0, 0.0
            else:
                scale, shift = compute_scale_and_shift(np.stack(depth[:align_len]), np.stack(ref_align))

            def fit(d):
                return np.maximum(d * scale + shift, 0.0)

            # Slots align_len..OVERLAP-1 are the last window's final frames,
            # seen again: cross-fade the old depth into the new.
            post = [fit(depth[i]) for i in range(align_len, OVERLAP)]
            blended = [tail[i] * (1.0 - weights[i]) + post[i] * weights[i] for i in range(INTERP_LEN)]
            fresh = [fit(depth[i]) for i in range(OVERLAP, INFER_LEN)]
            new_frames = blended + fresh[:-INTERP_LEN]
            new_start = tail_start
            tail = fresh[-INTERP_LEN:]
            tail_start = fid + INFER_LEN - INTERP_LEN
            ref_align = ref_align[:1] + [fit(depth[k]) for k in KEYFRAMES[1:align_len]]

        for k, d in enumerate(new_frames):
            i = new_start + k
            if i == emitted and i < n_frames:
                yield i, d
                emitted += 1
        if progress:
            progress(min(emitted, n_frames), n_frames)

    for k, d in enumerate(tail):
        i = tail_start + k
        if i == emitted and i < n_frames:
            yield i, d
            emitted += 1
    if progress:
        progress(emitted, n_frames)
    assert emitted == n_frames, f"emitted {emitted} of {n_frames} frames"
