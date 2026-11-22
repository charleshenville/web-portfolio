"""
Video Depth Anything (ByteDance, Apache-2.0), vendored: just the model and
its offline inference. See README.md beside this file for what was taken
from upstream and what changed.

    from vda import load_model, infer_video, network_size
    model, device = load_model("vits", metric=True)
    for i, depth in infer_video(model, read_frame, n, network_size(w, h), device):
        ...
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import torch

from .model import VideoDepthAnything, infer_video, network_size  # noqa: F401

CHECKPOINTS = Path(__file__).resolve().parent.parent / "checkpoints"
HF = "https://huggingface.co/depth-anything"

# (encoder, metric) -> (Hugging Face repo, file, licence of the weights).
# The code is Apache-2.0 throughout; only the Small weights are too.
WEIGHTS = {
    ("vits", False): ("Video-Depth-Anything-Small", "video_depth_anything_vits.pth", "Apache-2.0"),
    ("vitb", False): ("Video-Depth-Anything-Base", "video_depth_anything_vitb.pth", "CC-BY-NC-4.0"),
    ("vitl", False): ("Video-Depth-Anything-Large", "video_depth_anything_vitl.pth", "CC-BY-NC-4.0"),
    ("vits", True): ("Metric-Video-Depth-Anything-Small", "metric_video_depth_anything_vits.pth", "Apache-2.0"),
    ("vitb", True): ("Metric-Video-Depth-Anything-Base", "metric_video_depth_anything_vitb.pth", "CC-BY-NC-4.0"),
    ("vitl", True): ("Metric-Video-Depth-Anything-Large", "metric_video_depth_anything_vitl.pth", "CC-BY-NC-4.0"),
}


def ensure_checkpoint(encoder: str, metric: bool) -> Path:
    """The checkpoint's path in vidtrack/checkpoints/, fetched on first use."""
    repo, name, licence = WEIGHTS[(encoder, metric)]
    path = CHECKPOINTS / name
    if path.exists():
        return path
    CHECKPOINTS.mkdir(parents=True, exist_ok=True)
    print(f"[vda] fetching {repo}/{name} ({licence}) ...", flush=True)
    tmp = path.with_suffix(".part")
    subprocess.run(["curl", "-fSL", "-o", str(tmp), f"{HF}/{repo}/resolve/main/{name}"], check=True)
    os.replace(tmp, path)
    return path


def pick_device(name: str | None = None) -> torch.device:
    if name:
        return torch.device(name)
    if torch.backends.mps.is_available():
        return torch.device("mps")
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def load_model(encoder: str = "vits", metric: bool = True, device: str | None = None):
    """The model with its weights, on `device` (MPS, then CUDA, then CPU)."""
    dev = pick_device(device)
    model = VideoDepthAnything(encoder=encoder, metric=metric)
    state = torch.load(ensure_checkpoint(encoder, metric), map_location="cpu", weights_only=True)
    model.load_state_dict(state, strict=True)
    return model.to(dev).eval(), dev


def licence_of(encoder: str, metric: bool) -> str:
    return WEIGHTS[(encoder, metric)][2]
