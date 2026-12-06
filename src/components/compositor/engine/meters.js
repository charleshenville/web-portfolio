// Flat music visualizers, drawn on a Text's patch (engine/textObject.js):
// a spectrum, a spectrogram, a scrolling waveform, an oscilloscope, level
// meters, a loudness history and a stereo field. Each frame is drawn from
// the project's music buffer (the audio tracks' mix, which the controllers
// also read) at the timeline's time, so the preview and an export draw the
// same picture for the same moment: nothing is carried from one frame to
// the next. A release is worked out from the frames before, a peak hold from
// the stretch before.
//
// Per buffer, kept while the buffer lives:
//   spectra   a Hann-windowed FFT of the mono mix ending at each 1/60 s,
//             as dBFS per bin (a full-scale sine reads 0 dB), the most
//             recently used few thousand kept
//   envelope  ENV_RATE times a second: the mono mix's lowest and highest
//             sample, each channel's peak, and running sums of the squares
//             (mono, left, right, and the mono mix's lows, mids and highs,
//             split by one-pole filters at 200 Hz and 2 kHz) for windowed
//             RMS in constant time

import { fft } from '../model/acoustics';
import { paletteStops, paletteBytes, PALETTE_MENU } from './depthPalettes';
import { drawBreakdown } from './breakdownDraw';

export const METER_KINDS = [
    ['spectrum', 'Spectrum'],
    ['spectrogram', 'Spectrogram'],
    ['waveform', 'Waveform'],
    ['scope', 'Oscilloscope'],
    ['levels', 'Levels'],
    ['loudness', 'Loudness'],
    ['stereo', 'Stereo field'],
    ['breakdown', 'Sample breakdown'],
];
export const METER_PALETTES = [['duo', 'The two colours'], ...PALETTE_MENU.filter(([k]) => k !== 'custom')];

/** Every parameter a visualizer draws from (its patch's own, text's, are elsewhere). */
export const METER_DEFAULTS = {
    kind: 'spectrum',
    // Frequency and level.
    fftSize: 4096,
    fMin: 20,
    fMax: 20000,
    dbMin: -84,
    dbMax: 0,
    slope: 4.5,
    fall: 60,
    // Drawing.
    specStyle: 'line',
    barCount: 48,
    barGap: 0.25,
    lineWidth: 3,
    fillOpacity: 0.18,
    outline: 0,
    outlineColor: '#000000',
    color: '#ffffff',
    color2: '#7cc4ff',
    colorMode: 'solid',
    lowColor: '#ff5a4d',
    midColor: '#5dff8a',
    highColor: '#4db2ff',
    palette: 'duo',
    // Time and amplitude.
    gain: 1,
    span: 4,
    scroll: 'right',
    waveShape: 'signed',
    scopeMs: 20,
    trigger: true,
    channels: 'mono',
    levelWindow: 0.3,
    peakHold: 1.5,
    orient: 'vertical',
    levelGap: 0.2,
    histMode: 'loudness',
    stereoMs: 40,
    stereoStyle: 'dots',
    dotSize: 2,
    correlation: true,
    sgSize: 2048,
    // Scale.
    gridOn: true,
    gridColor: '#ffffff',
    gridOpacity: 0.12,
    labelsOn: false,
    labelSize: 0.06,
    labelColor: '#ffffff',
    labelOpacity: 0.55,
    // Sample breakdown (engine/breakdownDraw.js).
    bdMedia: '',
    bdClock: 'clip',
    bdTime: 0,
    bdOffset: 0,
    bdRows: 'shown',
    bdHide: [],
    bdSolo: [],
    bdRowGap: 0.6,
    bdHeight: 0.9,
    bdGain: 1,
    bdShape: 'peak',
    bdWave: 'mirror',
    bdColumn: 2,
    bdBarGap: 0.3,
    bdSpan: 0,
    bdRange: 'whole',
    bdPad: 0.1,
    bdFrom: 0,
    bdTo: 0,
    bdJoin: 0.05,
    bdBase: '#4a4a4a',
    bdBaseOpacity: 1,
    bdColorBy: 'region',
    bdColor: '#e2c23e',
    bdLit: 'all',
    bdDim: 0.35,
    bdGlow: 0.25,
    bdPlayhead: true,
    bdHeadColor: '#ffffff',
    bdHeadWidth: 5,
    bdHeadHeight: 0.7,
    bdLabels: false,
    bdLabelSize: 0.035,
    bdLabelColor: '#ffffff',
    bdLabelOpacity: 0.7,
    // The box.
    bgColor: '#0b0b10',
    bgOpacity: 0,
    bgRadius: 0.04,
    borderWidth: 0,
    borderColor: '#ffffff',
    borderOpacity: 0.18,
    padding: 0.06,
};
const KEYS = [...Object.keys(METER_DEFAULTS), 'fontFamily', 'fontCustom', 'weight', 'italic'];

const GRID_HZ = 60;
const ENV_RATE = 1000;
const MAX_SPECS = 2400;
const REF = 1024;

// ---- Per buffer ----------------------------------------------------------------------

const states = new WeakMap();
let nextId = 1;

function stateOf(buf) {
    let s = states.get(buf);
    if (!s) {
        const L = buf.getChannelData(0);
        const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
        s = { id: nextId++, sr: buf.sampleRate, len: buf.length, L, R, specs: new Map(), env: null };
        states.set(buf, s);
    }
    return s;
}

/** What a visualizer's drawing depends on, so it is drawn again only when that changes. */
export function meterKey(p, w, h, music, time) {
    // A breakdown's own: what it is, where it is in it, and its sounds as decoded so far.
    const bd = p.kind === 'breakdown' ? p.meter?.bd?.key || '' : '';
    return JSON.stringify([w, h, KEYS.map((k) => p[k]), music ? stateOf(music).id : 0, Math.round((time || 0) * 1e4), bd]);
}

const hanns = new Map();
function hannOf(n) {
    let w = hanns.get(n);
    if (!w) {
        w = new Float32Array(n);
        for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
        hanns.set(n, w);
    }
    return w;
}
const scratch = new Map();
function scratchOf(n) {
    let s = scratch.get(n);
    if (!s) { s = { re: new Float64Array(n), im: new Float64Array(n) }; scratch.set(n, s); }
    return s;
}

/** dBFS per bin of the n-point window ending at grid frame k. */
function spectrumFrame(s, n, k) {
    const key = `${n}:${k}`;
    const hit = s.specs.get(key);
    if (hit) {
        // Most recently used last, so the oldest go first.
        s.specs.delete(key);
        s.specs.set(key, hit);
        return hit;
    }
    const end = Math.round((k / GRID_HZ) * s.sr);
    const start = end - n;
    const { re, im } = scratchOf(n);
    const w = hannOf(n);
    const { L, R, len } = s;
    let any = false;
    for (let i = 0; i < n; i++) {
        const j = start + i;
        const x = j >= 0 && j < len ? (L[j] + R[j]) * 0.5 : 0;
        if (x !== 0) any = true;
        re[i] = x * w[i];
        im[i] = 0;
    }
    const half = n / 2;
    const out = new Float32Array(half + 1);
    if (any) {
        fft(re, im);
        const norm = 4 / n;
        for (let b = 0; b <= half; b++) {
            const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]) * norm;
            out[b] = m > 1e-10 ? 20 * Math.log10(m) : -200;
        }
    } else {
        out.fill(-200);
    }
    s.specs.set(key, out);
    if (s.specs.size > MAX_SPECS) s.specs.delete(s.specs.keys().next().value);
    return out;
}

/** The spectrum at `t`, each bin falling from its recent highs at `fall` dB a second. */
function spectrumNow(s, n, t, fall) {
    const k = Math.floor(t * GRID_HZ + 1e-6);
    const out = Float32Array.from(spectrumFrame(s, n, k));
    if (fall > 0) {
        const K = Math.min(30, Math.ceil((GRID_HZ * 96) / fall));
        for (let j = 1; j <= K; j++) {
            const f = spectrumFrame(s, n, k - j);
            const drop = (fall * j) / GRID_HZ;
            for (let b = 0; b < out.length; b++) {
                const v = f[b] - drop;
                if (v > out[b]) out[b] = v;
            }
        }
    }
    return out;
}

/** dB across [f0, f1] Hz of spectrum S: interpolated where bins are sparse, their highest where dense. */
function bandDb(S, f0, f1, binHz) {
    const last = S.length - 1;
    const b0 = f0 / binHz;
    const b1 = f1 / binHz;
    if (b1 - b0 < 1) {
        const b = Math.max(0, Math.min(last, (b0 + b1) / 2));
        const i = Math.floor(b);
        const fr = b - i;
        return S[i] + (S[Math.min(last, i + 1)] - S[i]) * fr;
    }
    let m = -200;
    const hi = Math.min(last, Math.floor(b1));
    for (let i = Math.max(0, Math.ceil(b0)); i <= hi; i++) if (S[i] > m) m = S[i];
    return m;
}

function envOf(s) {
    if (s.env) return s.env;
    const per = s.sr / ENV_RATE;
    const count = Math.max(1, Math.ceil(s.len / per));
    const mn = new Float32Array(count);
    const mx = new Float32Array(count);
    const lp = new Float32Array(count);
    const rp = new Float32Array(count);
    // Running sums of squares (each bin's mean square), from the start.
    const sums = ['m', 'l', 'r', 'lo', 'mi', 'hi'].reduce((o, k) => { o[k] = new Float64Array(count + 1); return o; }, {});
    const aLo = 1 - Math.exp((-2 * Math.PI * 200) / s.sr);
    const aHi = 1 - Math.exp((-2 * Math.PI * 2000) / s.sr);
    const { L, R } = s;
    let f1 = 0;
    let f2 = 0;
    for (let j = 0; j < count; j++) {
        const i0 = Math.floor(j * per);
        const i1 = Math.min(s.len, Math.floor((j + 1) * per));
        let a = Infinity;
        let b = -Infinity;
        let pl = 0;
        let pr = 0;
        let sm = 0;
        let sl = 0;
        let sr = 0;
        let slo = 0;
        let smi = 0;
        let shi = 0;
        for (let i = i0; i < i1; i++) {
            const l = L[i];
            const r = R[i];
            const m = (l + r) * 0.5;
            if (m < a) a = m;
            if (m > b) b = m;
            const al = l < 0 ? -l : l;
            const ar = r < 0 ? -r : r;
            if (al > pl) pl = al;
            if (ar > pr) pr = ar;
            f1 += aLo * (m - f1);
            f2 += aHi * (m - f2);
            const mid = f2 - f1;
            const high = m - f2;
            sm += m * m;
            sl += l * l;
            sr += r * r;
            slo += f1 * f1;
            smi += mid * mid;
            shi += high * high;
        }
        const n = Math.max(1, i1 - i0);
        mn[j] = Number.isFinite(a) ? a : 0;
        mx[j] = Number.isFinite(b) ? b : 0;
        lp[j] = pl;
        rp[j] = pr;
        sums.m[j + 1] = sums.m[j] + sm / n;
        sums.l[j + 1] = sums.l[j] + sl / n;
        sums.r[j + 1] = sums.r[j] + sr / n;
        sums.lo[j + 1] = sums.lo[j] + slo / n;
        sums.mi[j + 1] = sums.mi[j] + smi / n;
        sums.hi[j + 1] = sums.hi[j] + shi / n;
    }
    s.env = { count, mn, mx, lp, rp, sums };
    return s.env;
}

/** Mean square of a running sum over envelope bins [j0, j1). Outside the sound, silence. */
function meanSq(E, sum, j0, j1) {
    const a = Math.max(0, Math.min(E.count, j0));
    const b = Math.max(0, Math.min(E.count, j1));
    const n = Math.max(1, j1 - j0);
    return b > a ? (sum[b] - sum[a]) / n : 0;
}
const toDb = (x) => (x > 1e-10 ? 20 * Math.log10(x) : -200);
const powDb = (x) => (x > 1e-20 ? 10 * Math.log10(x) : -200);

// ---- Colour ---------------------------------------------------------------------------

const rgbOf = (h) => {
    const s = String(h || '#000000').replace('#', '');
    const v = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s.padEnd(6, '0').slice(0, 6), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const css = ([r, g, b]) => `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;

/** The drawing's colour across rectangle R: one colour, or the two along it or up it. */
function paintFor(g, p, R) {
    if (p.colorMode === 'across' || p.colorMode === 'up') {
        const gr = p.colorMode === 'across'
            ? g.createLinearGradient(R.x, 0, R.x + R.w, 0)
            : g.createLinearGradient(0, R.y + R.h, 0, R.y);
        gr.addColorStop(0, p.color || '#ffffff');
        gr.addColorStop(1, p.color2 || '#ffffff');
        return gr;
    }
    return p.color || '#ffffff';
}

/** The lows', mids' and highs' colours mixed by how loud each is (highs counted up, being quieter). */
function bandColour(p, lo, mi, hi) {
    const a = Math.sqrt(lo);
    const b = Math.sqrt(mi) * 1.6;
    const c = Math.sqrt(hi) * 3;
    const t = a + b + c;
    if (!(t > 0)) return p.color || '#ffffff';
    const A = rgbOf(p.lowColor);
    const B = rgbOf(p.midColor);
    const C = rgbOf(p.highColor);
    return css([0, 1, 2].map((i) => (A[i] * a + B[i] * b + C[i] * c) / t));
}

// ---- Drawing --------------------------------------------------------------------------

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const finite = (v, d) => (Number.isFinite(v) ? v : d);

function rounded(g, x, y, w, h, r) {
    g.beginPath();
    if (r > 0 && g.roundRect) g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    else g.rect(x, y, w, h);
}

/** A path through (xs, ys), smoothed through the midpoints between them. */
function smoothPath(g, xs, ys, n, move = true) {
    if (move) g.moveTo(xs[0], ys[0]);
    else g.lineTo(xs[0], ys[0]);
    for (let i = 1; i < n - 1; i++) g.quadraticCurveTo(xs[i], ys[i], (xs[i] + xs[i + 1]) / 2, (ys[i] + ys[i + 1]) / 2);
    if (n > 1) g.lineTo(xs[n - 1], ys[n - 1]);
}

/** Stroke the current path in the line's colour, its outline under it first. */
function strokeLine(g, p, k, paint) {
    const lw = Math.max(0.5, finite(p.lineWidth, 3) * k);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    const ow = Math.max(0, p.outline || 0) * k;
    if (ow > 0) {
        g.lineWidth = lw + ow * 2;
        g.strokeStyle = p.outlineColor || '#000000';
        g.stroke();
    }
    g.lineWidth = lw;
    g.strokeStyle = paint;
    g.stroke();
}

function gridStyle(g, p, k) {
    g.strokeStyle = p.gridColor || '#ffffff';
    g.globalAlpha = clamp01(finite(p.gridOpacity, 0.12));
    g.lineWidth = Math.max(1, k * 1.5);
}

function labelStyle(g, p, h, font, size = null) {
    const px = size || Math.max(6, finite(p.labelSize, 0.06) * h);
    g.font = `${p.italic ? 'italic ' : ''}${p.weight || 500} ${px}px ${font}`;
    g.fillStyle = p.labelColor || '#ffffff';
    g.globalAlpha = clamp01(finite(p.labelOpacity, 0.55));
    return px;
}

const FREQ_LINES = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const hzLabel = (f) => (f >= 1000 ? `${f / 1000}k` : String(f));

/** Lines at the frequencies above (labelled), along x in R or up y. */
function freqGrid(g, p, R, k, h, font, fx, vertical = true, what = 'grid') {
    const lines = FREQ_LINES.map((f) => [f, fx(f)]).filter(([, u]) => u > 0.001 && u < 0.999);
    if (p.gridOn && what === 'grid') {
        gridStyle(g, p, k);
        g.beginPath();
        lines.forEach(([, u]) => {
            if (vertical) { const x = R.x + u * R.w; g.moveTo(x, R.y); g.lineTo(x, R.y + R.h); } else { const y = R.y + (1 - u) * R.h; g.moveTo(R.x, y); g.lineTo(R.x + R.w, y); }
        });
        g.stroke();
        g.globalAlpha = 1;
    }
    if (p.labelsOn && what === 'labels') {
        const px = labelStyle(g, p, h, font);
        g.textBaseline = vertical ? 'bottom' : 'middle';
        g.textAlign = vertical ? 'left' : 'left';
        lines.filter(([f]) => [100, 1000, 10000].includes(f) || !vertical).forEach(([f, u]) => {
            if (vertical) g.fillText(hzLabel(f), R.x + u * R.w + px * 0.25, R.y + R.h - px * 0.15);
            else g.fillText(hzLabel(f), R.x + px * 0.25, R.y + (1 - u) * R.h);
        });
        g.globalAlpha = 1;
    }
}

/** Lines every 12 dB from the top of the range (labelled), across R (or up it, horizontal). */
function dbGrid(g, p, R, k, h, font, horizontal = true, what = 'grid') {
    const lo = finite(p.dbMin, -84);
    const hi = finite(p.dbMax, 0);
    if (!(hi > lo)) return;
    const step = hi - lo > 60 ? 12 : 6;
    const marks = [];
    for (let d = hi; d > lo + 1e-6; d -= step) marks.push(d);
    const at = (d) => (d - lo) / (hi - lo);
    if (p.gridOn && what === 'grid') {
        gridStyle(g, p, k);
        g.beginPath();
        marks.forEach((d) => {
            const u = at(d);
            if (horizontal) { const y = R.y + (1 - u) * R.h; g.moveTo(R.x, y); g.lineTo(R.x + R.w, y); } else { const x = R.x + u * R.w; g.moveTo(x, R.y); g.lineTo(x, R.y + R.h); }
        });
        g.stroke();
        g.globalAlpha = 1;
    }
    if (p.labelsOn && what === 'labels') {
        const px = labelStyle(g, p, h, font);
        marks.forEach((d) => {
            const u = at(d);
            if (horizontal) {
                g.textAlign = 'right';
                g.textBaseline = 'top';
                g.fillText(String(Math.round(d)), R.x + R.w - px * 0.25, R.y + (1 - u) * R.h + px * 0.1);
            } else {
                g.textAlign = 'right';
                g.textBaseline = 'bottom';
                g.fillText(String(Math.round(d)), R.x + u * R.w - px * 0.2, R.y + R.h - px * 0.1);
            }
        });
        g.globalAlpha = 1;
    }
}

/** Frequency to 0..1 across the range, log spaced. */
function freqAxis(p, sr) {
    const lo = Math.max(1, Math.min(finite(p.fMin, 20), sr / 2 - 1));
    const hi = Math.max(lo * 1.01, Math.min(finite(p.fMax, 20000), sr / 2));
    const span = Math.log(hi / lo);
    return { lo, hi, at: (f) => Math.log(f / lo) / span, of: (u) => lo * Math.exp(u * span) };
}
const levelOf = (p) => {
    const lo = finite(p.dbMin, -84);
    const hi = Math.max(lo + 1, finite(p.dbMax, 0));
    return (db) => clamp01((db - lo) / (hi - lo));
};
const tilt = (p, f) => finite(p.slope, 0) * Math.log2(f / 1000);
const fftN = (v, d) => {
    const n = Math.round(Number(v) || d);
    return 2 ** Math.max(9, Math.min(15, Math.round(Math.log2(n))));
};

function drawSpectrum(g, p, R, k, h, font, s, t) {
    const sr = s ? s.sr : 44100;
    const ax = freqAxis(p, sr);
    const level = levelOf(p);
    dbGrid(g, p, R, k, h, font);
    freqGrid(g, p, R, k, h, font, ax.at);
    if (!s) return;
    const n = fftN(p.fftSize, 4096);
    const S = spectrumNow(s, n, t, Math.max(0, finite(p.fall, 60)));
    const binHz = sr / n;
    const paint = paintFor(g, p, R);
    const base = R.y + R.h;
    if (p.specStyle === 'bars') {
        const nb = Math.max(2, Math.min(512, Math.round(finite(p.barCount, 48))));
        const bw = R.w / nb;
        const gap = bw * clamp01(finite(p.barGap, 0.25));
        g.beginPath();
        for (let b = 0; b < nb; b++) {
            const f0 = ax.of(b / nb);
            const f1 = ax.of((b + 1) / nb);
            const v = level(bandDb(S, f0, f1, binHz) + tilt(p, Math.sqrt(f0 * f1)));
            const y = base - v * R.h;
            if (v > 0) g.rect(R.x + b * bw + gap / 2, y, Math.max(0.5, bw - gap), base - y);
        }
        const ow = Math.max(0, p.outline || 0) * k;
        if (ow > 0) {
            g.lineWidth = ow * 2;
            g.lineJoin = 'round';
            g.strokeStyle = p.outlineColor || '#000000';
            g.stroke();
        }
        g.fillStyle = paint;
        g.fill();
        return;
    }
    const N = Math.max(16, Math.min(1024, Math.round(R.w / Math.max(1, 2 * k))));
    const xs = new Float32Array(N);
    const ys = new Float32Array(N);
    for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        const f0 = ax.of((i - 0.5) / (N - 1));
        const f1 = ax.of((i + 0.5) / (N - 1));
        const v = level(bandDb(S, f0, f1, binHz) + tilt(p, ax.of(u)));
        xs[i] = R.x + u * R.w;
        ys[i] = base - v * R.h;
    }
    const fo = clamp01(finite(p.fillOpacity, 0));
    if (fo > 0) {
        g.beginPath();
        g.moveTo(xs[0], base);
        smoothPath(g, xs, ys, N, false);
        g.lineTo(xs[N - 1], base);
        g.closePath();
        g.globalAlpha = fo;
        g.fillStyle = paint;
        g.fill();
        g.globalAlpha = 1;
    }
    if (finite(p.lineWidth, 3) > 0) {
        g.beginPath();
        smoothPath(g, xs, ys, N);
        strokeLine(g, p, k, paint);
    }
}

const sgCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
const lutCache = new Map();
function lutOf(p) {
    const key = p.palette === 'duo' || !p.palette ? `duo|${p.color}|${p.color2}` : p.palette;
    let lut = lutCache.get(key);
    if (lut) return lut;
    if (key.startsWith('duo')) {
        const a = rgbOf(p.color);
        const b = rgbOf(p.color2);
        lut = new Uint8ClampedArray(256 * 4);
        for (let i = 0; i < 256; i++) {
            const u = i / 255;
            // Quiet in the second colour, loud in the first; fading out to nothing.
            for (let c = 0; c < 3; c++) lut[i * 4 + c] = b[c] + (a[c] - b[c]) * u;
            lut[i * 4 + 3] = 255 * Math.min(1, u * 1.4);
        }
    } else {
        const bytes = paletteBytes(paletteStops(key));
        lut = new Uint8ClampedArray(bytes);
        for (let i = 0; i < 256; i++) lut[i * 4 + 3] = 255 * Math.min(1, (i / 255) * 5);
    }
    lutCache.set(key, lut);
    if (lutCache.size > 32) lutCache.delete(lutCache.keys().next().value);
    return lut;
}

/** Where a scrolling view's time runs: [start, length] of the stretch shown. */
function window_(p, t) {
    const span = Math.max(0.05, finite(p.span, 4));
    return [p.scroll === 'centre' ? t - span / 2 : t - span, span];
}

function playhead(g, p, R, k) {
    if (p.scroll !== 'centre') return;
    g.strokeStyle = p.gridColor || '#ffffff';
    g.globalAlpha = clamp01(finite(p.gridOpacity, 0.12) * 3);
    g.lineWidth = Math.max(1, k * 2);
    g.beginPath();
    g.moveTo(R.x + R.w / 2, R.y);
    g.lineTo(R.x + R.w / 2, R.y + R.h);
    g.stroke();
    g.globalAlpha = 1;
}

function drawSpectrogram(g, p, R, k, h, font, s, t) {
    const sr = s ? s.sr : 44100;
    const ax = freqAxis(p, sr);
    if (s && sgCanvas) {
        const n = fftN(p.sgSize, 2048);
        const [t0, span] = window_(p, t);
        const F = Math.max(2, Math.round(span * GRID_HZ));
        const cols = Math.max(8, Math.min(F, Math.round(R.w)));
        const rows = Math.max(16, Math.min(256, Math.round(R.h)));
        if (sgCanvas.width !== cols || sgCanvas.height !== rows) {
            sgCanvas.width = cols;
            sgCanvas.height = rows;
        }
        const sg = sgCanvas.getContext('2d');
        const img = sg.createImageData(cols, rows);
        const d = img.data;
        const lut = lutOf(p);
        const level = levelOf(p);
        const binHz = sr / n;
        const fa = new Float32Array(rows);
        const fb = new Float32Array(rows);
        const tl = new Float32Array(rows);
        for (let r = 0; r < rows; r++) {
            const u = 1 - (r + 0.5) / rows;
            fa[r] = ax.of(u - 0.5 / rows);
            fb[r] = ax.of(u + 0.5 / rows);
            tl[r] = tilt(p, ax.of(u));
        }
        const k0 = Math.floor(t0 * GRID_HZ + 1e-6);
        for (let c = 0; c < cols; c++) {
            const S = spectrumFrame(s, n, k0 + Math.floor(((c + 1) * F) / cols));
            for (let r = 0; r < rows; r++) {
                const v = level(bandDb(S, fa[r], fb[r], binHz) + tl[r]);
                const li = Math.round(v * 255) * 4;
                const o = (r * cols + c) * 4;
                d[o] = lut[li];
                d[o + 1] = lut[li + 1];
                d[o + 2] = lut[li + 2];
                d[o + 3] = lut[li + 3];
            }
        }
        sg.putImageData(img, 0, 0);
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(sgCanvas, R.x, R.y, R.w, R.h);
    }
    freqGrid(g, p, R, k, h, font, ax.at, false);
    playhead(g, p, R, k);
}

function drawWaveform(g, p, R, k, h, font, s, t) {
    const mid = R.y + R.h / 2;
    if (p.gridOn) {
        gridStyle(g, p, k);
        g.beginPath();
        g.moveTo(R.x, mid);
        g.lineTo(R.x + R.w, mid);
        g.stroke();
        g.globalAlpha = 1;
    }
    if (s) {
        const E = envOf(s);
        const [t0, span] = window_(p, t);
        const cols = Math.max(8, Math.min(2048, Math.round(R.w / Math.max(1, k * 2))));
        const cw = R.w / cols;
        const gain = Math.max(0, finite(p.gain, 1));
        const half = R.h / 2;
        const bands = p.colorMode === 'bands';
        const mirror = p.waveShape === 'mirror';
        const minH = Math.max(1, k);
        if (!bands) g.beginPath();
        for (let c = 0; c < cols; c++) {
            const j0 = Math.floor((t0 + (c * span) / cols) * ENV_RATE);
            const j1 = Math.max(j0 + 1, Math.floor((t0 + ((c + 1) * span) / cols) * ENV_RATE));
            let a = 0;
            let b = 0;
            for (let j = Math.max(0, j0); j < Math.min(E.count, j1); j++) {
                if (E.mn[j] < a) a = E.mn[j];
                if (E.mx[j] > b) b = E.mx[j];
            }
            if (mirror) { b = Math.max(-a, b); a = -b; }
            const y0 = mid - Math.min(1, b * gain) * half;
            const y1 = mid - Math.max(-1, a * gain) * half;
            const hh = Math.max(minH, y1 - y0);
            const x = R.x + c * cw;
            if (bands) {
                g.fillStyle = bandColour(p, meanSq(E, E.sums.lo, j0, j1), meanSq(E, E.sums.mi, j0, j1), meanSq(E, E.sums.hi, j0, j1));
                g.fillRect(x, (y0 + y1) / 2 - hh / 2, cw + 0.5, hh);
            } else {
                g.rect(x, (y0 + y1) / 2 - hh / 2, cw + 0.5, hh);
            }
        }
        if (!bands) {
            g.fillStyle = paintFor(g, p, R);
            g.fill();
        }
    }
    playhead(g, p, R, k);
}

function drawScope(g, p, R, k, h, font, s, t) {
    const mid = R.y + R.h / 2;
    if (p.gridOn) {
        gridStyle(g, p, k);
        g.beginPath();
        g.moveTo(R.x, mid);
        g.lineTo(R.x + R.w, mid);
        [0.25, 0.5, 0.75].forEach((u) => { g.moveTo(R.x + u * R.w, R.y); g.lineTo(R.x + u * R.w, R.y + R.h); });
        g.stroke();
        g.globalAlpha = 1;
    }
    if (!s) return;
    const { L, R: Rc, len, sr } = s;
    const n = Math.max(16, Math.round((Math.max(0.5, finite(p.scopeMs, 20)) * sr) / 1000));
    const end = Math.round(t * sr);
    let start = end - n;
    const mono = (j) => (j >= 0 && j < len ? (L[j] + Rc[j]) * 0.5 : 0);
    if (p.trigger !== false) {
        // Start on the latest rising zero crossing, so a steady tone stands still.
        for (let j = start; j > start - n && j > 0; j--) {
            if (mono(j - 1) < 0 && mono(j) >= 0) { start = j; break; }
        }
    }
    const gain = Math.max(0, finite(p.gain, 1));
    const half = R.h / 2;
    const yOf = (v) => mid - Math.max(-1, Math.min(1, v * gain)) * half;
    const trace = (get, paint) => {
        g.beginPath();
        const cols = Math.round(R.w);
        if (n <= cols * 2) {
            for (let i = 0; i < n; i++) {
                const x = R.x + (i / (n - 1)) * R.w;
                const y = yOf(get(start + i));
                if (i) g.lineTo(x, y); else g.moveTo(x, y);
            }
        } else {
            // More samples than pixels: each column's lowest and highest.
            for (let c = 0; c < cols; c++) {
                const i0 = Math.floor((c * n) / cols);
                const i1 = Math.floor(((c + 1) * n) / cols);
                let a = Infinity;
                let b = -Infinity;
                for (let i = i0; i < i1; i++) { const v = get(start + i); if (v < a) a = v; if (v > b) b = v; }
                const x = R.x + (c / Math.max(1, cols - 1)) * R.w;
                if (c) g.lineTo(x, yOf(b)); else g.moveTo(x, yOf(b));
                g.lineTo(x, yOf(a));
            }
        }
        strokeLine(g, p, k, paint);
    };
    if (p.channels === 'stereo') {
        trace((j) => (j >= 0 && j < len ? Rc[j] : 0), p.color2 || '#ffffff');
        trace((j) => (j >= 0 && j < len ? L[j] : 0), p.colorMode === 'solid' ? (p.color || '#ffffff') : paintFor(g, p, R));
    } else {
        trace(mono, paintFor(g, p, R));
    }
}

function drawLevels(g, p, box, k, h, font, s, t) {
    let R = box;
    const vertical = p.orient !== 'horizontal';
    const level = levelOf(p);
    // Labelled, the scale gets a strip of its own beside (or under) the bars.
    if (p.labelsOn) {
        // Small enough that "-48" fits in up to half the box.
        const px = Math.max(5, Math.min(finite(p.labelSize, 0.06) * h, vertical ? (R.w * 0.5) / 2.2 : (R.h * 0.5) / 1.4));
        const lo = finite(p.dbMin, -84);
        const hi = Math.max(lo + 1, finite(p.dbMax, 0));
        const step = hi - lo > 60 ? 12 : 6;
        const gut = vertical ? Math.min(R.w * 0.5, px * 2.2) : Math.min(R.h * 0.5, px * 1.4);
        const B = vertical ? { x: R.x + gut, y: R.y, w: R.w - gut, h: R.h } : { x: R.x, y: R.y, w: R.w, h: R.h - gut };
        labelStyle(g, p, h, font, px);
        g.textAlign = vertical ? 'right' : 'center';
        g.textBaseline = vertical ? 'middle' : 'top';
        for (let d = hi; d > lo + 1e-6; d -= step) {
            const u = (d - lo) / (hi - lo);
            if (vertical) g.fillText(String(Math.round(d)), B.x - px * 0.3, Math.max(R.y + px * 0.5, B.y + (1 - u) * B.h));
            else g.fillText(String(Math.round(d)), Math.min(R.x + R.w - px, B.x + u * B.w), B.y + B.h + px * 0.2);
        }
        g.globalAlpha = 1;
        R = B;
    }
    const gapF = clamp01(finite(p.levelGap, 0.2));
    const nCh = 2;
    const along = vertical ? R.w : R.h;
    const bw = along / (nCh + gapF * (nCh - 1));
    const gap = bw * gapF;
    const bars = [0, 1].map((i) => (vertical
        ? { x: R.x + i * (bw + gap), y: R.y, w: bw, h: R.h }
        : { x: R.x, y: R.y + i * (bw + gap), w: R.w, h: bw }));
    // The empty track, faint.
    g.fillStyle = p.gridColor || '#ffffff';
    g.globalAlpha = p.gridOn ? clamp01(finite(p.gridOpacity, 0.12) * 0.6) : 0;
    bars.forEach((b) => g.fillRect(b.x, b.y, b.w, b.h));
    g.globalAlpha = 1;
    dbGrid(g, p, R, k, h, font, vertical);
    if (!s) return;
    const E = envOf(s);
    const jNow = Math.floor(t * ENV_RATE);
    const win = Math.max(1, Math.round(Math.max(0.005, finite(p.levelWindow, 0.3)) * ENV_RATE));
    const fall = Math.max(0, finite(p.fall, 60));
    const holdN = Math.round(Math.max(0, finite(p.peakHold, 1.5)) * ENV_RATE);
    const look = Math.max(holdN, Math.min(3000, fall > 0 ? Math.ceil((96 / fall) * ENV_RATE) : 0), 1);
    const paint = paintFor(g, p, R);
    [[E.lp, E.sums.l], [E.rp, E.sums.r]].forEach(([pk, sum], i) => {
        const rms = level(powDb(meanSq(E, sum, jNow - win + 1, jNow + 1)));
        let peak = -200;
        let hold = -200;
        for (let a = 0; a < look; a++) {
            const j = jNow - a;
            if (j < 0) break;
            if (j >= E.count) continue;
            const db = toDb(pk[j]);
            if (a < holdN && db > hold) hold = db;
            const v = db - (fall * a) / ENV_RATE;
            if (a === 0 || fall > 0) { if (v > peak) peak = v; }
        }
        const pv = level(peak);
        const hv = level(hold);
        const b = bars[i];
        const fillTo = (u, alpha) => {
            if (u <= 0) return;
            g.globalAlpha = alpha;
            if (vertical) g.fillRect(b.x, b.y + b.h * (1 - u), b.w, b.h * u);
            else g.fillRect(b.x, b.y, b.w * u, b.h);
        };
        g.fillStyle = paint;
        fillTo(pv, 0.4);
        fillTo(rms, 1);
        g.globalAlpha = 1;
        if (holdN > 0 && hv > 0) {
            const lw = Math.max(1, finite(p.lineWidth, 3) * k);
            g.fillStyle = p.color2 || '#ffffff';
            if (vertical) g.fillRect(b.x, b.y + b.h * (1 - hv) - lw / 2, b.w, lw);
            else g.fillRect(b.x + b.w * hv - lw / 2, b.y, lw, b.h);
        }
    });
}

function drawLoudness(g, p, R, k, h, font, s, t) {
    dbGrid(g, p, R, k, h, font);
    if (s) {
        const E = envOf(s);
        const [t0, span] = window_(p, t);
        const level = levelOf(p);
        const win = Math.max(1, Math.round(Math.max(0.005, finite(p.levelWindow, 0.3)) * ENV_RATE));
        const N = Math.max(16, Math.min(1024, Math.round(R.w / Math.max(1, 2 * k))));
        const xs = new Float32Array(N);
        const base = R.y + R.h;
        const curve = (sum) => {
            const ys = new Float32Array(N);
            for (let i = 0; i < N; i++) {
                const j = Math.floor((t0 + (i / (N - 1)) * span) * ENV_RATE);
                xs[i] = R.x + (i / (N - 1)) * R.w;
                ys[i] = base - level(powDb(meanSq(E, sum, j - win + 1, j + 1))) * R.h;
            }
            return ys;
        };
        const draw = (ys, paint) => {
            const fo = clamp01(finite(p.fillOpacity, 0)) * (p.histMode === 'bands' ? 0.4 : 1);
            if (fo > 0) {
                g.beginPath();
                g.moveTo(xs[0], base);
                smoothPath(g, xs, ys, N, false);
                g.lineTo(xs[N - 1], base);
                g.closePath();
                g.globalAlpha = fo;
                g.fillStyle = paint;
                g.fill();
                g.globalAlpha = 1;
            }
            g.beginPath();
            smoothPath(g, xs, ys, N);
            strokeLine(g, p, k, paint);
        };
        if (p.histMode === 'bands') {
            draw(curve(E.sums.lo), p.lowColor);
            draw(curve(E.sums.mi), p.midColor);
            draw(curve(E.sums.hi), p.highColor);
        } else {
            draw(curve(E.sums.m), paintFor(g, p, R));
        }
    }
    playhead(g, p, R, k);
}

function drawStereo(g, p, R, k, h, font, s, t) {
    const corr = p.correlation !== false;
    const strip = corr ? Math.max(3 * k, R.h * 0.05) : 0;
    const room = corr ? strip * 2.2 : 0;
    const S = Math.max(4, Math.min(R.w, R.h - room));
    const cx = R.x + R.w / 2;
    const cy = R.y + (R.h - room) / 2;
    const rad = S / 2;
    if (p.gridOn) {
        gridStyle(g, p, k);
        g.beginPath();
        // Left and right on the diagonals, mid straight up, side across.
        const d = rad * Math.SQRT1_2;
        g.moveTo(cx - d, cy - d); g.lineTo(cx + d, cy + d);
        g.moveTo(cx + d, cy - d); g.lineTo(cx - d, cy + d);
        g.moveTo(cx, cy - rad); g.lineTo(cx, cy + rad);
        g.moveTo(cx - rad, cy); g.lineTo(cx + rad, cy);
        g.stroke();
        g.beginPath();
        g.arc(cx, cy, rad, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
    }
    if (p.labelsOn) {
        const px = labelStyle(g, p, h, font);
        const d = rad * Math.SQRT1_2;
        g.textBaseline = 'bottom';
        g.textAlign = 'right';
        g.fillText('L', cx - d - px * 0.1, cy - d);
        g.textAlign = 'left';
        g.fillText('R', cx + d + px * 0.1, cy - d);
        g.textAlign = 'center';
        g.fillText('M', cx, cy - rad - px * 0.1);
        g.globalAlpha = 1;
    }
    if (corr && p.gridOn) {
        gridStyle(g, p, k);
        g.globalAlpha *= 0.6;
        g.fillStyle = p.gridColor || '#ffffff';
        g.fillRect(R.x, R.y + R.h - strip, R.w, strip);
        g.globalAlpha = 1;
    }
    if (!s) return;
    const { L, R: Rc, len, sr } = s;
    const n = Math.max(16, Math.round((Math.max(1, finite(p.stereoMs, 40)) * sr) / 1000));
    const end = Math.min(len, Math.round(t * sr));
    const start = Math.max(0, end - n);
    const gain = Math.max(0, finite(p.gain, 1));
    const paint = paintFor(g, p, R);
    const at = (j, out) => {
        const l = L[j];
        const r = Rc[j];
        let x = (r - l) * Math.SQRT1_2 * gain;
        let y = (l + r) * Math.SQRT1_2 * gain;
        const m = Math.hypot(x, y);
        if (m > 1) { x /= m; y /= m; }
        out[0] = cx + x * rad;
        out[1] = cy - y * rad;
    };
    const q = [0, 0];
    if (end > start) {
        if (p.stereoStyle === 'lines') {
            g.beginPath();
            for (let j = start; j < end; j++) { at(j, q); if (j > start) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }
            g.globalAlpha = 0.8;
            strokeLine(g, { ...p, lineWidth: Math.max(0.5, finite(p.lineWidth, 3) * 0.5) }, k, paint);
            g.globalAlpha = 1;
        } else {
            const ds = Math.max(1, finite(p.dotSize, 2) * k);
            g.beginPath();
            for (let j = start; j < end; j++) { at(j, q); g.rect(q[0] - ds / 2, q[1] - ds / 2, ds, ds); }
            g.globalAlpha = 0.7;
            g.fillStyle = paint;
            g.fill();
            g.globalAlpha = 1;
        }
    }
    if (corr) {
        let lr = 0;
        let ll = 0;
        let rr = 0;
        for (let j = start; j < end; j++) { lr += L[j] * Rc[j]; ll += L[j] * L[j]; rr += Rc[j] * Rc[j]; }
        const c = ll > 1e-12 && rr > 1e-12 ? Math.max(-1, Math.min(1, lr / Math.sqrt(ll * rr))) : 0;
        const y = R.y + R.h - strip;
        const mx = R.x + R.w / 2;
        g.fillStyle = c < 0 ? (p.color2 || '#ffffff') : paint;
        if (c >= 0) g.fillRect(mx, y, (c * R.w) / 2, strip);
        else g.fillRect(mx + (c * R.w) / 2, y, (-c * R.w) / 2, strip);
        g.fillStyle = p.gridColor || '#ffffff';
        g.globalAlpha = 0.6;
        g.fillRect(mx - k, y - strip * 0.3, 2 * k, strip * 1.6);
        g.globalAlpha = 1;
    }
}

const LABELS = {
    spectrum: (g, p, R, k, h, font, s) => {
        dbGrid(g, p, R, k, h, font, true, 'labels');
        freqGrid(g, p, R, k, h, font, freqAxis(p, s ? s.sr : 44100).at, true, 'labels');
    },
    spectrogram: (g, p, R, k, h, font, s) => freqGrid(g, p, R, k, h, font, freqAxis(p, s ? s.sr : 44100).at, false, 'labels'),
    loudness: (g, p, R, k, h, font) => dbGrid(g, p, R, k, h, font, true, 'labels'),
};

const DRAW = {
    spectrum: drawSpectrum,
    spectrogram: drawSpectrogram,
    waveform: drawWaveform,
    scope: drawScope,
    levels: drawLevels,
    loudness: drawLoudness,
    stereo: drawStereo,
    breakdown: drawBreakdown,
};

/**
 * Draw visualizer `p` into a cleared w x h canvas `g` for the music
 * buffer `music` (or null: the box and its scale alone) at time `t`.
 * Sizes are pixels of the box drawn 1024 tall (line width, outline, dot
 * size) or fractions of its height (padding, radius, label size).
 */
export function drawMeter(g, w, h, p, music, t, font) {
    const k = h / REF;
    const bo = clamp01(finite(p.bgOpacity, 0));
    const rad = Math.max(0, finite(p.bgRadius, 0)) * h;
    if (bo > 0) {
        rounded(g, 0, 0, w, h, rad);
        g.globalAlpha = bo;
        g.fillStyle = p.bgColor || '#000000';
        g.fill();
        g.globalAlpha = 1;
    }
    const bw = Math.max(0, finite(p.borderWidth, 0)) * k;
    if (bw > 0) {
        rounded(g, bw / 2, bw / 2, w - bw, h - bw, Math.max(0, rad - bw / 2));
        g.lineWidth = bw;
        g.globalAlpha = clamp01(finite(p.borderOpacity, 1));
        g.strokeStyle = p.borderColor || '#ffffff';
        g.stroke();
        g.globalAlpha = 1;
    }
    const pad = Math.max(0, finite(p.padding, 0)) * h;
    const R = { x: pad, y: pad, w: Math.max(1, w - pad * 2), h: Math.max(1, h - pad * 2) };
    g.save();
    g.beginPath();
    g.rect(R.x, R.y, R.w, R.h);
    g.clip();
    const s = music ? stateOf(music) : null;
    const kind = DRAW[p.kind] ? p.kind : 'spectrum';
    DRAW[kind](g, p, R, k, h, font, s, Math.max(0, t || 0));
    if (p.labelsOn) LABELS[kind]?.(g, p, R, k, h, font, s);
    g.restore();
    g.globalAlpha = 1;
}
