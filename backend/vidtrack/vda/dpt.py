# Copyright (2025) Bytedance Ltd. and/or its affiliates.
# Licensed under the Apache License, Version 2.0 (see LICENSE beside this file).
#
# The DPT decoder with Video Depth Anything's temporal modules, merged from
# video_depth_anything/dpt.py, dpt_temporal.py and util/blocks.py upstream.
# Inference only, without the class-token readout (no released checkpoint
# uses it) or streaming caches. Parameter names are unchanged.

import torch
import torch.nn.functional as F
from torch import nn

from .motion import TemporalModule


class ResidualConvUnit(nn.Module):
    def __init__(self, features, activation):
        super().__init__()
        self.conv1 = nn.Conv2d(features, features, kernel_size=3, stride=1, padding=1, bias=True)
        self.conv2 = nn.Conv2d(features, features, kernel_size=3, stride=1, padding=1, bias=True)
        self.activation = activation

    def forward(self, x):
        out = self.conv1(self.activation(x))
        out = self.conv2(self.activation(out))
        return out + x


class FeatureFusionBlock(nn.Module):
    def __init__(self, features, activation):
        super().__init__()
        self.out_conv = nn.Conv2d(features, features, kernel_size=1, stride=1, padding=0, bias=True)
        self.resConfUnit1 = ResidualConvUnit(features, activation)
        self.resConfUnit2 = ResidualConvUnit(features, activation)

    def forward(self, *xs, size=None):
        output = xs[0]
        if len(xs) == 2:
            output = output + self.resConfUnit1(xs[1])
        output = self.resConfUnit2(output)
        modifier = {"scale_factor": 2} if size is None else {"size": size}
        output = F.interpolate(output.contiguous(), **modifier, mode="bilinear", align_corners=True)
        return self.out_conv(output)


def _make_scratch(in_shape, out_shape):
    scratch = nn.Module()
    for i, c in enumerate(in_shape, start=1):
        setattr(scratch, f"layer{i}_rn", nn.Conv2d(c, out_shape, kernel_size=3, stride=1, padding=1, bias=False))
    return scratch


class DPTHeadTemporal(nn.Module):
    def __init__(self, in_channels, features=256, out_channels=(256, 512, 1024, 1024), num_frames=32):
        super().__init__()
        self.projects = nn.ModuleList([
            nn.Conv2d(in_channels, c, kernel_size=1, stride=1, padding=0) for c in out_channels
        ])
        self.resize_layers = nn.ModuleList([
            nn.ConvTranspose2d(out_channels[0], out_channels[0], kernel_size=4, stride=4, padding=0),
            nn.ConvTranspose2d(out_channels[1], out_channels[1], kernel_size=2, stride=2, padding=0),
            nn.Identity(),
            nn.Conv2d(out_channels[3], out_channels[3], kernel_size=3, stride=2, padding=1),
        ])
        self.scratch = _make_scratch(out_channels, features)
        self.scratch.stem_transpose = None
        relu = nn.ReLU(False)
        self.scratch.refinenet1 = FeatureFusionBlock(features, relu)
        self.scratch.refinenet2 = FeatureFusionBlock(features, relu)
        self.scratch.refinenet3 = FeatureFusionBlock(features, relu)
        self.scratch.refinenet4 = FeatureFusionBlock(features, relu)
        self.scratch.output_conv1 = nn.Conv2d(features, features // 2, kernel_size=3, stride=1, padding=1)
        self.scratch.output_conv2 = nn.Sequential(
            nn.Conv2d(features // 2, 32, kernel_size=3, stride=1, padding=1),
            nn.ReLU(True),
            nn.Conv2d(32, 1, kernel_size=1, stride=1, padding=0),
            nn.ReLU(True),
            nn.Identity(),
        )
        self.motion_modules = nn.ModuleList([
            TemporalModule(out_channels[2], temporal_max_len=num_frames),
            TemporalModule(out_channels[3], temporal_max_len=num_frames),
            TemporalModule(features, temporal_max_len=num_frames),
            TemporalModule(features, temporal_max_len=num_frames),
        ])

    def _output(self, path_3, layer_2_rn, layer_1_rn, patch_h, patch_w):
        path_2 = self.scratch.refinenet2(path_3, layer_2_rn, size=layer_1_rn.shape[2:])
        path_1 = self.scratch.refinenet1(path_2, layer_1_rn)
        out = self.scratch.output_conv1(path_1)
        out = F.interpolate(out, (int(patch_h * 14), int(patch_w * 14)), mode="bilinear", align_corners=True)
        # The last convolutions run in float32 whatever autocast says, as upstream.
        with torch.autocast(device_type=out.device.type, enabled=False):
            return self.scratch.output_conv2(out.float()).to(out.dtype)

    def forward(self, out_features, patch_h, patch_w, frames, micro_batch_size=4):
        out = []
        for i, (x, _cls) in enumerate(out_features):
            x = x.permute(0, 2, 1).reshape((x.shape[0], x.shape[-1], patch_h, patch_w)).contiguous()
            out.append(self.resize_layers[i](self.projects[i](x)))
        layer_1, layer_2, layer_3, layer_4 = out

        layer_3 = self.motion_modules[0](layer_3, frames)
        layer_4 = self.motion_modules[1](layer_4, frames)

        layer_1_rn = self.scratch.layer1_rn(layer_1)
        layer_2_rn = self.scratch.layer2_rn(layer_2)
        layer_3_rn = self.scratch.layer3_rn(layer_3)
        layer_4_rn = self.scratch.layer4_rn(layer_4)

        path_4 = self.scratch.refinenet4(layer_4_rn, size=layer_3_rn.shape[2:])
        path_4 = self.motion_modules[2](path_4, frames)
        path_3 = self.scratch.refinenet3(path_4, layer_3_rn, size=layer_2_rn.shape[2:])
        path_3 = self.motion_modules[3](path_3, frames)

        # The two highest-resolution stages are per frame; run them a few
        # frames at a time to bound memory, as upstream does.
        n = layer_1_rn.shape[0]
        if n <= micro_batch_size or n % micro_batch_size != 0:
            return self._output(path_3, layer_2_rn, layer_1_rn, patch_h, patch_w)
        return torch.cat([
            self._output(path_3[i:i + micro_batch_size], layer_2_rn[i:i + micro_batch_size],
                         layer_1_rn[i:i + micro_batch_size], patch_h, patch_w)
            for i in range(0, n, micro_batch_size)
        ], dim=0)
