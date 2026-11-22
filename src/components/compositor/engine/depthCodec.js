// A depth take's depth pack (backend/vidtrack/depth.py): depth.json says
// how, depth.bin holds every frame, each its own zlib stream. Pure functions,
// shared by the main thread and the decoding worker (depthPack.worker.js).
//
// A frame inflates to two byte planes (every high byte, then every low byte)
// of zigzagged residuals from JPEG-LS's median predictor; undone row by row,
// they are the frame's 16-bit codes, W x H, rows top-down. A code c is
//
//   log:     depth = exp(ln(min) + c / levels * (ln(max) - ln(min)))   metres
//   linear:  value = min + c / levels * (max - min)                    disparity
//
// Bit-exact with depth.py's decoder (checked on real packs).

import { unzlibSync } from 'three/examples/jsm/libs/fflate.module.js';

/** Frame i's zlib stream, inflated: the two byte planes. */
export function inflateFrame(bin, offsets, i) {
    return unzlibSync(bin.subarray(offsets[i], offsets[i + 1]));
}

/** Byte planes -> 16-bit codes (W x H), into `out` if given. */
export function unpredict(planes, w, h, out = new Uint16Array(w * h)) {
    const n = w * h;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
            const k = row + x;
            const z = (planes[k] << 8) | planes[n + k];
            const r = (z >>> 1) ^ -(z & 1); // un-zigzag
            let p;
            if (y === 0) p = x ? out[k - 1] : 0;
            else if (x === 0) p = out[k - w];
            else {
                const L = out[k - 1];
                const U = out[k - w];
                const UL = out[k - w - 1];
                const hi = L > U ? L : U;
                const lo = L > U ? U : L;
                p = UL >= hi ? lo : UL <= lo ? hi : L + U - UL;
            }
            out[k] = (p + r) & 0xffff;
        }
    }
    return out;
}

/** Frame i of a pack as 16-bit codes. */
export function decodeFrame(bin, meta, i, out) {
    return unpredict(inflateFrame(bin, meta.offsets, i), meta.width, meta.height, out);
}

/**
 * Relative (disparity) takes have no scale. They are drawn as if their
 * median were this many metres away, depth taken as inverse disparity.
 */
export const RELATIVE_MEDIAN_M = 3;

/**
 * Every code's depth in metres, as a table (levels + 1 entries), so a frame
 * turns into depth by lookup rather than an exp a pixel. For a relative take,
 * depth is inverse disparity scaled so the take's median is
 * RELATIVE_MEDIAN_M, and disparity 0 (sky) is held to 1000 times that.
 */
export function depthTable(meta) {
    const enc = meta.encoding;
    const n = enc.levels + 1;
    const t = new Float32Array(n);
    if (enc.type === 'log') {
        const lo = Math.log(enc.min);
        const span = Math.log(enc.max) - lo;
        for (let c = 0; c < n; c++) t[c] = Math.exp(lo + (c / enc.levels) * span);
        return t;
    }
    const med = meta.range?.median || (enc.min + enc.max) / 2 || 1;
    const k = RELATIVE_MEDIAN_M * med;
    const floor = med / 1000;
    for (let c = 0; c < n; c++) {
        const d = enc.min + (c / enc.levels) * (enc.max - enc.min);
        t[c] = k / Math.max(d, floor);
    }
    return t;
}

/** The take's typical depth in metres (what the table makes of its median). */
export function medianDepth(meta) {
    if (meta.encoding.type === 'log') return meta.range?.median || 3;
    return RELATIVE_MEDIAN_M;
}

/** The take's whole range in metres, [near, far], as the table has it. */
export function depthRange(meta) {
    const t = depthTable(meta);
    const a = t[0];
    const b = t[t.length - 1];
    return [Math.min(a, b), Math.max(a, b)];
}
