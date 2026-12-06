// The Visualizer's Sample breakdown (model/breakdown.js): a row per
// original sound, its whole waveform drawn dim, the stretches the beat
// samples lit in colour, and a playhead where each is being played now.
//
// The adapter (engine/adapters.js) hands it, on `p.meter.bd`, the breakdown
// and the time in what it plays (`T`, null where its clip isn't under the
// playhead). Everything else is the visualizer's parameters (bd*).

import {
    regionsOf, playingAt, heardBy, sourceDuration, usesOf, sourceOf,
} from '../model/breakdown';
import { sourceBufferNow, peaksOf } from './breakdownAudio';

const finite = (v, d) => (Number.isFinite(v) ? v : d);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** The rows shown: the sources not hidden here, narrowed as `bdRows` asks. */
export function rowsShown(bd, p, active) {
    const hide = new Set(Array.isArray(p.bdHide) ? p.bdHide : []);
    const solo = Array.isArray(p.bdSolo) ? p.bdSolo.filter((id) => bd.sources.some((s) => s.id === id)) : [];
    let rows = bd.sources.filter((s) => s.show !== false && !hide.has(s.id));
    if (solo.length) rows = bd.sources.filter((s) => solo.includes(s.id));
    if (p.bdRows === 'used') {
        const used = new Set(usesOf(bd).map((u) => u.source));
        rows = rows.filter((s) => used.has(s.id));
    } else if (p.bdRows === 'playing') {
        const on = new Set(active.map((a) => a.source));
        const playing = rows.filter((s) => on.has(s.id));
        if (playing.length) rows = playing;
        else rows = rows.slice(0, 1);
    }
    return rows;
}

/** A region's colour, as `bdColorBy` says. */
function regionColour(bd, p, region, row) {
    const by = p.bdColorBy || 'region';
    if (by === 'one') return p.bdColor || '#e9f2fb';
    if (by === 'source') return row.color || '#e9f2fb';
    const use = region.uses[0];
    if (by === 'match') return bd.matches.find((m) => m.id === use?.match)?.color || row.color || '#e9f2fb';
    const pal = ['#e9f2fb', '#4e9a6b', '#3d6fa8', '#7a4fc8', '#d0684a', '#46b5c8', '#c64f9c', '#99c64a', '#e08a3c', '#5a5fd6'];
    return pal[region.index % pal.length];
}

/**
 * The stretch of a row's original shown (seconds): all of it, from its
 * first sampled moment to its last (and a margin), or as set by hand.
 */
export function rangeOf(p, dur, regs) {
    const mode = p.bdRange || 'whole';
    if (mode === 'used' && regs?.length) {
        const pad = Math.max(0, finite(p.bdPad, 0.1));
        const a = Math.max(0, Math.min(...regs.map((r) => r.a)) - pad);
        const b = Math.min(dur, Math.max(...regs.map((r) => r.b)) + pad);
        if (b - a > 1e-3) return [a, b];
    } else if (mode === 'set') {
        const a = Math.max(0, Math.min(dur - 1e-3, finite(p.bdFrom, 0)));
        const to = finite(p.bdTo, 0);
        const b = to > 0 ? Math.min(dur, Math.max(a + 1e-3, to)) : dur;
        return [a, b];
    }
    return [0, dur];
}

/** Column amplitudes (0..1) of a row's waveform between seconds v0 and v1. */
function columns(peaks, v0, v1, cols, shape) {
    const out = new Float32Array(cols);
    const { lo, hi, rms, rate } = peaks;
    const n = lo.length;
    for (let c = 0; c < cols; c++) {
        const a = Math.max(0, Math.floor((v0 + ((v1 - v0) * c) / cols) * rate));
        const b = Math.min(n, Math.max(a + 1, Math.floor((v0 + ((v1 - v0) * (c + 1)) / cols) * rate)));
        let m = 0;
        for (let i = a; i < b; i++) {
            const v = shape === 'rms' ? rms[i] * 1.4 : Math.max(-lo[i], hi[i]);
            if (v > m) m = v;
        }
        out[c] = m;
    }
    return out;
}

/** The waveform as a path: mirrored about the row's middle, or as bars. */
function wavePath(amps, x0, w, cy, half, style, gap) {
    const path = new Path2D();
    const n = amps.length;
    const cw = w / n;
    if (style === 'bars') {
        const bw = Math.max(0.5, cw * (1 - gap));
        for (let i = 0; i < n; i++) {
            const a = Math.max(0.5, amps[i] * half);
            path.rect(x0 + i * cw + (cw - bw) / 2, cy - a, bw, a * 2);
        }
        return path;
    }
    path.moveTo(x0, cy - amps[0] * half);
    for (let i = 0; i < n; i++) path.lineTo(x0 + (i + 0.5) * cw, cy - Math.max(0.4, amps[i] * half));
    path.lineTo(x0 + w, cy - amps[n - 1] * half);
    path.lineTo(x0 + w, cy + amps[n - 1] * half);
    for (let i = n - 1; i >= 0; i--) path.lineTo(x0 + (i + 0.5) * cw, cy + Math.max(0.4, amps[i] * half));
    path.lineTo(x0, cy + amps[0] * half);
    path.closePath();
    return path;
}

export function drawBreakdown(g, p, R, k, h, font) {
    const info = p.meter?.bd;
    const bd = info?.bd;
    if (!bd || !bd.sources.length) {
        g.globalAlpha = 0.35;
        g.fillStyle = p.bdBase || '#5a5a5a';
        g.fillRect(R.x, R.y + R.h / 2 - k, R.w, 2 * k);
        g.globalAlpha = 1;
        return;
    }
    const T = info.T;
    const sourceMode = bd.play === 'source';
    // What is playing now: in a song, the uses under T; playing a source straight, it alone.
    let active = [];
    if (T != null) {
        if (sourceMode) {
            const id = bd.playSource || bd.sources[0]?.id;
            if (id) active = [{ source: id, pos: T }];
        } else {
            active = playingAt(bd, T).map(({ use, pos }) => ({ source: use.source, pos, use }));
        }
    }
    const rows = rowsShown(bd, p, active);
    if (!rows.length) return;
    const regions = regionsOf(bd, Math.max(0, finite(p.bdJoin, 0.05)));
    const lit = p.bdLit || 'all';
    // Heard so far: in a song, what its uses have played by T; a source played
    // straight has been heard up to where it is.
    let heard = null;
    if (lit === 'heard') {
        if (sourceMode) {
            heard = new Map();
            const id = bd.playSource || bd.sources[0]?.id;
            if (T != null) heard.set(id, [[0, T]]);
        } else {
            heard = T != null ? heardBy(bd, T) : new Map();
        }
    }
    const n = rows.length;
    const gapF = Math.max(0, finite(p.bdRowGap, 0.6));
    const rowH = R.h / (n + (n - 1) * gapF);
    const labels = !!p.bdLabels;
    const labelH = labels ? Math.max(6, finite(p.bdLabelSize, 0.035) * h) : 0;
    const waveH = Math.max(2, rowH - (labels ? labelH * 1.4 : 0));
    const half = (waveH / 2) * clamp01(finite(p.bdHeight, 0.9)) * Math.max(0, finite(p.bdGain, 1));
    const cols = Math.max(16, Math.min(4000, Math.round(R.w / Math.max(0.5, finite(p.bdColumn, 2) * k))));
    const dim = clamp01(finite(p.bdDim, 0.35));
    const baseA = clamp01(finite(p.bdBaseOpacity, 1));
    const span = Math.max(0, finite(p.bdSpan, 0));
    rows.forEach((row, ri) => {
        const top = R.y + ri * rowH * (1 + gapF);
        const cy = top + (labels ? labelH * 1.4 : 0) + waveH / 2;
        const dur = sourceDuration(bd, row) || 1;
        const here = active.filter((a) => a.source === row.id);
        // What it shows of the source (rangeOf), or `span` seconds of that about where it is playing.
        const [lo, hi] = rangeOf(p, dur, regions.get(row.id));
        let v0 = lo;
        let v1 = hi;
        if (span > 0 && span < hi - lo) {
            const at = here.length ? here[0].pos : (regions.get(row.id)?.[0]?.a ?? lo);
            v0 = Math.max(lo, Math.min(hi - span, at - span / 2));
            v1 = v0 + span;
        }
        const xOf = (sec) => R.x + ((sec - v0) / (v1 - v0)) * R.w;
        if (labels) {
            g.font = `${p.weight || 500} ${labelH}px ${font}`;
            g.textBaseline = 'top';
            g.fillStyle = p.bdLabelColor || '#ffffff';
            g.globalAlpha = clamp01(finite(p.bdLabelOpacity, 0.7));
            const src = sourceOf(bd, row.id);
            g.fillText(src?.name || '', R.x, top);
            g.globalAlpha = 1;
        }
        const buf = sourceBufferNow(bd, row);
        let path;
        if (buf) {
            const amps = columns(peaksOf(buf), v0, v1, cols, p.bdShape || 'peak');
            path = wavePath(amps, R.x, R.w, cy, half, p.bdWave || 'mirror', clamp01(finite(p.bdBarGap, 0.3)));
        } else {
            // Not decoded yet (or missing): a line where it will be.
            path = new Path2D();
            path.rect(R.x, cy - Math.max(0.5, k), R.w, Math.max(1, 2 * k));
        }
        g.globalAlpha = baseA;
        g.fillStyle = p.bdBase || '#4a4a4a';
        g.fill(path);
        // The lit stretches, each in its colour.
        (regions.get(row.id) || []).forEach((reg) => {
            if (reg.b < v0 || reg.a > v1) return;
            const col = regionColour(bd, p, reg, row);
            const playingHere = here.some((a) => a.pos >= reg.a - 1e-3 && a.pos <= reg.b + 1e-3);
            const xa = xOf(reg.a);
            const xb = xOf(reg.b);
            const draw = (a, b, alpha) => {
                if (b <= a || alpha <= 0) return;
                g.save();
                g.beginPath();
                g.rect(a, top - 1, b - a, rowH + 2);
                g.clip();
                g.globalAlpha = alpha;
                g.fillStyle = col;
                g.fill(path);
                g.restore();
            };
            if (lit === 'all') draw(xa, xb, 1);
            else if (lit === 'playing') draw(xa, xb, playingHere ? 1 : dim);
            else {
                draw(xa, xb, dim);
                (heard?.get(row.id) || []).forEach(([a, b]) => {
                    const ha = Math.max(reg.a, a);
                    const hb = Math.min(reg.b, b);
                    if (hb > ha) draw(xOf(ha), xOf(hb), 1);
                });
            }
            // What is playing now, brighter.
            const glow = clamp01(finite(p.bdGlow, 0));
            if (playingHere && glow > 0) {
                g.save();
                g.globalCompositeOperation = 'lighter';
                draw(xa, xb, glow * 0.5);
                g.restore();
            }
        });
        g.globalAlpha = 1;
        // Playheads.
        if (p.bdPlayhead !== false) {
            const hw = Math.max(1, finite(p.bdHeadWidth, 5) * k);
            const hh = (waveH / 2) * clamp01(finite(p.bdHeadHeight, 0.7));
            g.fillStyle = p.bdHeadColor || '#ffffff';
            here.forEach((a) => {
                if (a.pos < v0 || a.pos > v1) return;
                const x = xOf(a.pos);
                g.fillRect(x - hw / 2, cy - hh, hw, hh * 2);
            });
        }
    });
    g.globalAlpha = 1;
}
