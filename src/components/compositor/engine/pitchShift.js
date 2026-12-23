// Pitch without tempo: a sound moved by some cents and kept the same
// length. Pure (no Web Audio), so it runs in a worker (pitchShift.worker.js)
// or anywhere else.
//
// A phase vocoder stretches the sound by the pitch ratio (longer to go up,
// shorter to go down), then it is resampled back to its own length, which
// moves every frequency by that ratio. Phases are locked to the spectrum's
// peaks (Laroche & Dolson's identity locking), so a note's partials stay
// together rather than going phasey; and both channels of a pair turn by
// the same phases (worked out on their sum), so the stereo image holds.
// Going up, what would land above the Nyquist frequency is cut first.

const N = 4096; // frame (about 93 ms at 44.1 kHz)
const HS = N / 4; // synthesis hop
const HALF = N / 2;
const TWO_PI = 2 * Math.PI;

// ---- FFT (radix 2, in place) ----------------------------------------------------------

const REV = new Uint32Array(N);
const COS = new Float64Array(HALF);
const SIN = new Float64Array(HALF);
(() => {
    const bits = Math.log2(N);
    for (let i = 0; i < N; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
        REV[i] = r;
    }
    for (let i = 0; i < HALF; i++) {
        COS[i] = Math.cos((TWO_PI * i) / N);
        SIN[i] = Math.sin((TWO_PI * i) / N);
    }
})();

/** In place; `inverse` is unscaled (divide by N after). */
function fft(re, im, inverse) {
    for (let i = 0; i < N; i++) {
        const j = REV[i];
        if (j > i) {
            let t = re[i]; re[i] = re[j]; re[j] = t;
            t = im[i]; im[i] = im[j]; im[j] = t;
        }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1;
        const step = N / size;
        for (let start = 0; start < N; start += size) {
            for (let k = 0; k < half; k++) {
                const wr = COS[k * step];
                const wi = sign * SIN[k * step];
                const a = start + k;
                const b = a + half;
                const xr = re[b] * wr - im[b] * wi;
                const xi = re[b] * wi + im[b] * wr;
                re[b] = re[a] - xr;
                im[b] = im[a] - xi;
                re[a] += xr;
                im[a] += xi;
            }
        }
    }
}

const WIN = new Float64Array(N);
for (let i = 0; i < N; i++) WIN[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / N);
// Hann in and out at a quarter-frame hop overlaps to 1.5.
const OLA = 1.5;

const wrap = (p) => p - TWO_PI * Math.round(p / TWO_PI);

/**
 * Two channels (`b` may be null: mono) stretched by `alpha` in time, pitch
 * kept: the vocoder. Returns their stretched copies, `HALF` samples of
 * lead-in first (output sample j is at time j - HALF).
 */
function stretchPair(a, b, alpha, bandTop, onFrame) {
    const n = a.length;
    const ha = HS / alpha;
    const frames = Math.ceil(n / ha) + 2;
    const outLen = Math.ceil(frames * HS) + N;
    const ya = new Float32Array(outLen);
    const yb = b ? new Float32Array(outLen) : null;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    const aR = new Float64Array(HALF + 1); const aI = new Float64Array(HALF + 1);
    const bR = new Float64Array(HALF + 1); const bI = new Float64Array(HALF + 1);
    const mag = new Float64Array(HALF + 1);
    const phase = new Float64Array(HALF + 1);
    const prevPhase = new Float64Array(HALF + 1);
    const synth = new Float64Array(HALF + 1);
    const rot = new Float64Array(HALF + 1);
    const peaks = new Int32Array(HALF + 1);
    let prevPos = 0;

    for (let m = 0; m < frames; m++) {
        const pos = Math.round(m * ha);
        const start = pos - HALF;
        // Both channels in one transform: a + i b.
        for (let i = 0; i < N; i++) {
            const idx = start + i;
            const inside = idx >= 0 && idx < n;
            re[i] = inside ? a[idx] * WIN[i] : 0;
            im[i] = inside && b ? b[idx] * WIN[i] : 0;
        }
        fft(re, im, false);
        for (let k = 0; k <= HALF; k++) {
            const nk = (N - k) % N;
            const zr = re[k]; const zi = im[k];
            const cr = re[nk]; const ci = -im[nk];
            aR[k] = (zr + cr) / 2; aI[k] = (zi + ci) / 2;
            bR[k] = (zi - ci) / 2; bI[k] = -(zr - cr) / 2;
            const sr = aR[k] + bR[k]; const si = aI[k] + bI[k];
            mag[k] = sr * sr + si * si;
            phase[k] = Math.atan2(si, sr);
        }
        if (m === 0) {
            for (let k = 0; k <= HALF; k++) { synth[k] = phase[k]; rot[k] = 0; }
        } else {
            const hopA = pos - prevPos;
            let np = 0;
            for (let k = 1; k < HALF; k++) if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) peaks[np++] = k;
            if (np === 0) peaks[np++] = 1;
            for (let i = 0; i < np; i++) {
                const k = peaks[i];
                const omega = (TWO_PI * k) / N;
                const inst = omega + wrap(phase[k] - prevPhase[k] - omega * hopA) / hopA;
                synth[k] = wrap(synth[k] + inst * HS);
                rot[k] = synth[k] - phase[k];
            }
            // Every other bin turns with the peak whose region it is in (halfway to the next).
            let p = 0;
            for (let k = 0; k <= HALF; k++) {
                while (p + 1 < np && k > (peaks[p] + peaks[p + 1]) / 2) p++;
                if (k !== peaks[p]) {
                    rot[k] = rot[peaks[p]];
                    synth[k] = phase[k] + rot[k];
                }
            }
            rot[0] = 0;
            rot[HALF] = 0;
        }
        for (let k = 0; k <= HALF; k++) prevPhase[k] = phase[k];
        prevPos = pos;

        // Turned, band-limited, and back to one transform.
        for (let k = 0; k <= HALF; k++) {
            let ar = 0; let ai = 0; let br = 0; let bi = 0;
            if (k <= bandTop) {
                const c = Math.cos(rot[k]); const s = Math.sin(rot[k]);
                ar = aR[k] * c - aI[k] * s; ai = aR[k] * s + aI[k] * c;
                br = bR[k] * c - bI[k] * s; bi = bR[k] * s + bI[k] * c;
            }
            if (k === 0 || k === HALF) { ai = 0; bi = 0; }
            re[k] = ar - bi; im[k] = ai + br;
            if (k > 0 && k < HALF) {
                re[N - k] = ar + bi; im[N - k] = -ai + br;
            }
        }
        fft(re, im, true);
        const at = m * HS; // frame start, in lead-in samples
        for (let i = 0; i < N; i++) {
            const w = WIN[i] / (N * OLA);
            ya[at + i] += re[i] * w;
            if (yb) yb[at + i] += im[i] * w;
        }
        if (onFrame && (m & 255) === 0) onFrame(m / frames);
    }
    return [ya, yb];
}

/** `y` read at `n` evenly spaced points `alpha` apart from `HALF` (4-point Hermite). */
function resample(y, n, alpha) {
    const out = new Float32Array(n);
    const last = y.length - 1;
    const at = (i) => y[i < 0 ? 0 : (i > last ? last : i)];
    for (let i = 0; i < n; i++) {
        const x = HALF + i * alpha;
        const j = Math.floor(x);
        const f = x - j;
        const y0 = at(j - 1); const y1 = at(j); const y2 = at(j + 1); const y3 = at(j + 2);
        const c1 = 0.5 * (y2 - y0);
        const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
        const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        out[i] = ((c3 * f + c2) * f + c1) * f + y1;
    }
    return out;
}

/**
 * `channels` (Float32Arrays, one length) moved `cents` in pitch, each the
 * same length as before. `onProgress(0..1)` now and then.
 */
export function pitchShift(channels, cents, onProgress = null) {
    const c = Math.max(-2400, Math.min(2400, Number(cents) || 0));
    if (!channels.length || Math.abs(c) < 0.5) return channels.map((x) => x.slice());
    const alpha = 2 ** (c / 1200);
    const n = channels[0].length;
    // Going up by alpha, what is above Nyquist / alpha would fold back: cut there.
    const bandTop = alpha > 1 ? Math.floor(HALF / alpha) : HALF;
    const out = [];
    const pairs = Math.ceil(channels.length / 2);
    for (let p = 0; p < pairs; p++) {
        const a = channels[2 * p];
        const b = channels[2 * p + 1] || null;
        const [ya, yb] = stretchPair(a, b, alpha, bandTop, onProgress && ((f) => onProgress((p + f) / pairs)));
        out.push(resample(ya, n, alpha));
        if (b) out.push(resample(yb, n, alpha));
    }
    onProgress?.(1);
    return out;
}

export default pitchShift;
