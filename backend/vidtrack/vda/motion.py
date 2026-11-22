# Copyright (2025) Bytedance Ltd. and/or its affiliates; originally from
# AnimateDiff (guoyww/AnimateDiff) and HuggingFace diffusers' attention.
# Licensed under the Apache License, Version 2.0 (see LICENSE beside this file).
#
# The temporal attention that makes Video Depth Anything consistent from frame
# to frame: at four levels of the DPT head, every spatial position attends
# across the 32 frames of its window. Trimmed from
# video_depth_anything/motion_module/ upstream: offline inference only (no
# streaming caches, rotary embedding or cross-attention), einops replaced with
# reshapes, attention on scaled_dot_product_attention instead of xFormers.
# Parameter names are unchanged so the checkpoints load strictly.

import math

import torch
import torch.nn.functional as F
from torch import nn


class PositionalEncoding(nn.Module):
    """Sinusoidal position along the window's time axis."""

    def __init__(self, d_model, max_len=32):
        super().__init__()
        position = torch.arange(max_len).unsqueeze(1)
        div_term = torch.exp(torch.arange(0, d_model, 2) * (-math.log(10000.0) / d_model))
        pe = torch.zeros(1, max_len, d_model)
        pe[0, :, 0::2] = torch.sin(position * div_term)
        pe[0, :, 1::2] = torch.cos(position * div_term)
        self.register_buffer("pe", pe)  # persistent: it is in the checkpoint

    def forward(self, x):
        return x + self.pe[:, : x.size(1)].to(x.dtype)


class TemporalAttention(nn.Module):
    """Self-attention over frames, one sequence per spatial position."""

    def __init__(self, query_dim, heads=8, dim_head=64, temporal_max_len=32):
        super().__init__()
        inner_dim = dim_head * heads
        self.heads = heads
        self.to_q = nn.Linear(query_dim, inner_dim, bias=False)
        self.to_k = nn.Linear(query_dim, inner_dim, bias=False)
        self.to_v = nn.Linear(query_dim, inner_dim, bias=False)
        self.to_out = nn.ModuleList([nn.Linear(inner_dim, query_dim), nn.Dropout(0.0)])
        self.pos_encoder = PositionalEncoding(query_dim, max_len=temporal_max_len)

    def forward(self, x, frames):
        # (b f) d c -> (b d) f c: a sequence of `frames` per spatial position d.
        bf, d, c = x.shape
        b = bf // frames
        x = x.view(b, frames, d, c).permute(0, 2, 1, 3).reshape(b * d, frames, c)
        x = self.pos_encoder(x)

        def heads(t):
            n, f, k = t.shape
            return t.view(n, f, self.heads, k // self.heads).transpose(1, 2)

        out = F.scaled_dot_product_attention(heads(self.to_q(x)), heads(self.to_k(x)), heads(self.to_v(x)))
        out = out.transpose(1, 2).reshape(b * d, frames, -1)
        out = self.to_out[1](self.to_out[0](out))
        # (b d) f c -> (b f) d c
        return out.view(b, d, frames, c).permute(0, 2, 1, 3).reshape(bf, d, c)


class GEGLU(nn.Module):
    def __init__(self, dim_in, dim_out):
        super().__init__()
        self.proj = nn.Linear(dim_in, dim_out * 2)

    def forward(self, x):
        x, gate = self.proj(x).chunk(2, dim=-1)
        if gate.device.type == "mps":  # older MPS builds lack a float16 gelu
            return x * F.gelu(gate.float()).to(gate.dtype)
        return x * F.gelu(gate)


class FeedForward(nn.Module):
    def __init__(self, dim, mult=4):
        super().__init__()
        inner_dim = int(dim * mult)
        self.net = nn.ModuleList([GEGLU(dim, inner_dim), nn.Dropout(0.0), nn.Linear(inner_dim, dim)])

    def forward(self, x):
        for module in self.net:
            x = module(x)
        return x


class TemporalTransformerBlock(nn.Module):
    def __init__(self, dim, num_attention_heads, attention_head_dim, num_attention_blocks=2, temporal_max_len=32):
        super().__init__()
        self.attention_blocks = nn.ModuleList([
            TemporalAttention(dim, heads=num_attention_heads, dim_head=attention_head_dim,
                              temporal_max_len=temporal_max_len)
            for _ in range(num_attention_blocks)
        ])
        self.norms = nn.ModuleList([nn.LayerNorm(dim) for _ in range(num_attention_blocks)])
        self.ff = FeedForward(dim)
        self.ff_norm = nn.LayerNorm(dim)

    def forward(self, x, frames):
        for attention, norm in zip(self.attention_blocks, self.norms):
            x = attention(norm(x), frames) + x
        return self.ff(self.ff_norm(x)) + x


class TemporalTransformer3DModel(nn.Module):
    def __init__(self, in_channels, num_attention_heads, attention_head_dim, num_layers,
                 num_attention_blocks=2, norm_num_groups=32, temporal_max_len=32):
        super().__init__()
        inner_dim = num_attention_heads * attention_head_dim
        self.norm = nn.GroupNorm(num_groups=norm_num_groups, num_channels=in_channels, eps=1e-6, affine=True)
        self.proj_in = nn.Linear(in_channels, inner_dim)
        self.transformer_blocks = nn.ModuleList([
            TemporalTransformerBlock(inner_dim, num_attention_heads, attention_head_dim,
                                     num_attention_blocks=num_attention_blocks,
                                     temporal_max_len=temporal_max_len)
            for _ in range(num_layers)
        ])
        self.proj_out = nn.Linear(inner_dim, in_channels)

    def forward(self, x, frames):
        """x: (B*T, C, H, W) with the T frames of each clip adjacent."""
        bf, c, h, w = x.shape
        residual = x
        x = self.norm(x).permute(0, 2, 3, 1).reshape(bf, h * w, c)
        x = self.proj_in(x)
        for block in self.transformer_blocks:
            x = block(x, frames)
        x = self.proj_out(x)
        return x.reshape(bf, h, w, c).permute(0, 3, 1, 2).contiguous() + residual


class TemporalModule(nn.Module):
    def __init__(self, in_channels, num_attention_heads=8, num_transformer_block=1,
                 num_attention_blocks=2, norm_num_groups=32, temporal_max_len=32):
        super().__init__()
        self.temporal_transformer = TemporalTransformer3DModel(
            in_channels=in_channels,
            num_attention_heads=num_attention_heads,
            attention_head_dim=in_channels // num_attention_heads,
            num_layers=num_transformer_block,
            num_attention_blocks=num_attention_blocks,
            norm_num_groups=norm_num_groups,
            temporal_max_len=temporal_max_len,
        )

    def forward(self, x, frames):
        return self.temporal_transformer(x, frames)
