// The part of a frame that is one real surface, found from a click on it and
// followed through the take: what a Lit area (engine/litArea.js) lights.
//
// All in the picture, from each frame's own depth: the camera's solve isn't
// used, so where it drifts off the footage the region doesn't. A surface is a
// region of the depth, joined edge to edge, whose disparity (1 / depth) lies
// near one smooth patch: a quadratic across the picture, which holds a flat
// surface exactly and a gently bowed one (the underside of a bridge) well.
//
// A region is found (growRegion) by going out from the seeds over neighbours
// with no jump in depth between them, within `band` of the patch so far, and
// fitting the patch to what was taken, till it stops growing. In the next
// frame it starts from where it was (nextRegion): seeded by its inside, kept
// to within a few cells of its old edge, so it can follow the surface and take
// in more of it as that comes into frame, but not leap onto something else.
//
// Pure: plain arrays in and out. A grid is { d (Float32, disparity, 0 for
// none), gw, gh }; a patch six numbers [1, x, y, xx, xy, yy] in the lens's
// rays (x right, y up, at depth 1), which `ray` { x0, dx, y0, dy } gives cells.

const TEAR = 0.035; // neighbours whose disparity differs by more than this (relative) are not joined
const MOST = 3000; // cells a patch is fitted to
const LET = 10; // cells its edge may go on, near its patch however it lies there
const SPAN = 8; // cells over which a surface has to lie along its patch
const ALONG = 0.6; // and how much it may stray over them (of what it may be off at all)

/** Solve the 6 x 6 (or 3 x 3) normal equations `A` x = `b` in place, or null. */
function solve(A, b, n) {
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(A[r * n + i]) > Math.abs(A[p * n + i])) p = r;
        if (!(Math.abs(A[p * n + i]) > 1e-14)) return null;
        if (p !== i) {
            for (let c = 0; c < n; c++) { const t = A[i * n + c]; A[i * n + c] = A[p * n + c]; A[p * n + c] = t; }
            const t = b[i]; b[i] = b[p]; b[p] = t;
        }
        for (let r = 0; r < n; r++) {
            if (r === i) continue;
            const k = A[r * n + i] / A[i * n + i];
            if (!k) continue;
            for (let c = i; c < n; c++) A[r * n + c] -= k * A[i * n + c];
            b[r] -= k * b[i];
        }
    }
    return Array.from({ length: n }, (_, i) => b[i] / A[i * n + i]);
}

/** Patch `m` at ray x, y. */
export const patchAt = (m, x, y) => m[0] + m[1] * x + m[2] * y + m[3] * x * x + m[4] * x * y + m[5] * y * y;

/** The patch through cells `idx` (robust: what is off it counts for little). `flat`: a plane's only. */
export function fitPatch(g, ray, idx, flat = false) {
    const step = Math.max(1, Math.floor(idx.length / MOST));
    const n = flat ? 3 : 6;
    let m = null;
    for (let round = 0; round < 3; round++) {
        const A = new Float64Array(n * n);
        const b = new Float64Array(n);
        const v = new Float64Array(6);
        for (let k = 0; k < idx.length; k += step) {
            const i = idx[k];
            const x = ray.x0 + ray.dx * (i % g.gw);
            const y = ray.y0 + ray.dy * ((i / g.gw) | 0);
            v[0] = 1; v[1] = x; v[2] = y; v[3] = x * x; v[4] = x * y; v[5] = y * y;
            let w = 1;
            if (m) { const r = (g.d[i] / Math.max(1e-6, patchAt(m, x, y)) - 1) / 0.03; w = 1 / (1 + r * r); }
            for (let a = 0; a < n; a++) {
                b[a] += w * v[a] * g.d[i];
                for (let c = a; c < n; c++) A[a * n + c] += w * v[a] * v[c];
            }
        }
        for (let a = 0; a < n; a++) for (let c = 0; c < a; c++) A[a * n + c] = A[c * n + a];
        // Its bow is held back a little, so what is seen of it only narrowly stays near flat.
        if (!flat) for (let a = 3; a < 6; a++) A[a * n + a] *= 1.002;
        const s = solve(A, b, n);
        if (!s) return m;
        m = flat ? [s[0], s[1], s[2], 0, 0, 0] : s;
    }
    return m;
}

/**
 * The region from cells `seeds`, on patch `m` to start with (or none: found
 * from what is about them), `band` how far off its patch it may lie (a share),
 * kept inside `within` (a mask) if given. { mask, idx, m }, or null.
 */
export function growRegion(g, ray, seeds, { m = null, band = 0.14, within = null, rounds = 7 } = {}) {
    const { d, gw, gh } = g;
    const n = gw * gh;
    const queue = new Int32Array(n);
    let patch = m;
    if (!patch) {
        const s = seeds.find((i) => d[i] > 0);
        if (s === undefined) return null;
        const about = [];
        const sx = s % gw;
        const sy = (s / gw) | 0;
        for (let y = Math.max(0, sy - 8); y <= Math.min(gh - 1, sy + 8); y++) {
            for (let x = Math.max(0, sx - 8); x <= Math.min(gw - 1, sx + 8); x++) { const i = y * gw + x; if (d[i] > 0 && Math.abs(d[i] / d[s] - 1) < 0.06) about.push(i); }
        }
        if (about.length < 12) return null;
        patch = fitPatch(g, ray, about, true);
        if (!patch) return null;
    }
    let mask = null;
    let idx = null;
    let was = 0;
    let offNow = null;
    for (let round = 0; round < rounds; round++) {
        mask = new Uint8Array(n);
        let head = 0;
        let tail = 0;
        // While it is small its patch says little of what is far off: how far it goes at once is held.
        const reach = round === 0 && !m ? 40 * 40 : n;
        // How far off the patch each cell is, as a share of what is let (a small slip of the depth far off
        // is a large share of it: some of the band whatever the distance).
        const off = new Float32Array(n);
        offNow = off;
        for (let y = 0, i = 0; y < gh; y++) {
            const ry = ray.y0 + ray.dy * y;
            for (let x = 0; x < gw; x++, i++) {
                const e = d[i] > 0 && (!within || within[i]) ? patchAt(patch, ray.x0 + ray.dx * x, ry) : 0;
                off[i] = e > 0 ? (d[i] - e) / (band * (e + 0.03)) : 9;
            }
        }
        // On it: near it, and lying along it. Where the depth only crosses it on its way elsewhere it slopes
        // away on both sides, one way or the other; at the surface's own edge, on one.
        const along = (i, k, a, b) => (a && Math.abs(off[i + k] - off[i]) < ALONG) || (b && Math.abs(off[i - k] - off[i]) < ALONG);
        const on = (i) => {
            if (!(Math.abs(off[i]) < 1)) return false;
            const x = i % gw;
            const y = (i / gw) | 0;
            return along(i, SPAN, x + SPAN < gw, x >= SPAN) && along(i, SPAN * gw, y + SPAN < gh, y >= SPAN);
        };
        for (let k = 0; k < seeds.length; k++) { const i = seeds[k]; if (!mask[i] && on(i)) { mask[i] = 1; queue[tail++] = i; } }
        while (head < tail && tail < reach) {
            const p = queue[head++];
            const x = p % gw;
            const y = (p / gw) | 0;
            for (let k = 0; k < 4; k++) {
                const q = k === 0 ? (x + 1 < gw ? p + 1 : -1) : k === 1 ? (x > 0 ? p - 1 : -1) : k === 2 ? (y + 1 < gh ? p + gw : -1) : (y > 0 ? p - gw : -1);
                if (q < 0 || mask[q] || Math.abs(d[q] / d[p] - 1) > TEAR || !on(q)) continue;
                mask[q] = 1;
                queue[tail++] = q;
            }
        }
        if (tail < 12) return null;
        idx = queue.slice(0, tail);
        const next = fitPatch(g, ray, idx, tail < 600);
        if (!next) break;
        patch = next;
        if (Math.abs(tail - was) < 0.004 * tail) break;
        was = tail;
    }
    // Its edge let go on a little over what is near its patch, sloping or not: the depth is loosest at a
    // surface's edges, and a crossing gets only that far.
    let edge = [];
    for (let i = 0; i < n; i++) if (mask[i]) { const x = i % gw; if ((x + 1 < gw && !mask[i + 1]) || (x > 0 && !mask[i - 1]) || (i + gw < n && !mask[i + gw]) || (i >= gw && !mask[i - gw])) edge.push(i); }
    for (let k = 0; k < LET; k++) {
        const next = [];
        edge.forEach((p) => {
            const x = p % gw;
            [x + 1 < gw ? p + 1 : -1, x > 0 ? p - 1 : -1, p + gw < n ? p + gw : -1, p >= gw ? p - gw : -1].forEach((q) => {
                if (q < 0 || mask[q] || !(Math.abs(offNow[q]) < 1) || Math.abs(d[q] / d[p] - 1) > TEAR) return;
                mask[q] = 1;
                next.push(q);
            });
        });
        edge = next;
    }
    const tidy = tidied(mask, gw, gh);
    let n1 = 0;
    for (let i = 0; i < n; i++) if (tidy[i]) queue[n1++] = i;
    return n1 < 12 ? { mask, idx, m: patch } : { mask: tidy, idx: queue.slice(0, n1), m: patch };
}

/** `mask` without its strings (what is only a few cells across) or its holes (what of the rest it goes all round). */
function tidied(mask, gw, gh) {
    // Drawn in, then let out as far (and a cell more) inside itself: what was too thin to last doesn't come back.
    const core = inset(mask, gw, gh, 3);
    const back = inset(core, gw, gh, -4);
    const n = gw * gh;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = back[i] && mask[i] ? 1 : 0;
    // Holes: what isn't reached from the picture's edge without crossing it.
    const seen = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    const put = (i) => { if (!out[i] && !seen[i]) { seen[i] = 1; queue[tail++] = i; } };
    for (let x = 0; x < gw; x++) { put(x); put((gh - 1) * gw + x); }
    for (let y = 0; y < gh; y++) { put(y * gw); put(y * gw + gw - 1); }
    while (head < tail) {
        const p = queue[head++];
        const x = p % gw;
        const y = (p / gw) | 0;
        if (x + 1 < gw) put(p + 1);
        if (x > 0) put(p - 1);
        if (y + 1 < gh) put(p + gw);
        if (y > 0) put(p - gw);
    }
    for (let i = 0; i < n; i++) if (!out[i] && !seen[i]) out[i] = 1;
    // Bits: its biggest piece, and any other of some size (a post in front can part it).
    const piece = new Int32Array(n);
    const sizes = [0];
    for (let s = 0; s < n; s++) {
        if (!out[s] || piece[s]) continue;
        const id = sizes.length;
        head = 0;
        tail = 0;
        piece[s] = id;
        queue[tail++] = s;
        while (head < tail) {
            const p = queue[head++];
            const x = p % gw;
            const y = (p / gw) | 0;
            for (let k = 0; k < 4; k++) {
                const q = k === 0 ? (x + 1 < gw ? p + 1 : -1) : k === 1 ? (x > 0 ? p - 1 : -1) : k === 2 ? (y + 1 < gh ? p + gw : -1) : (y > 0 ? p - gw : -1);
                if (q >= 0 && out[q] && !piece[q]) { piece[q] = id; queue[tail++] = q; }
            }
        }
        sizes.push(tail);
    }
    const big = Math.max(...sizes);
    for (let i = 0; i < n; i++) if (out[i] && sizes[piece[i]] < 0.12 * big) out[i] = 0;
    return out;
}

/** `mask` drawn in by `r` cells (r < 0: let out), by its distance along rows and columns. */
export function inset(mask, gw, gh, r) {
    const out = new Uint8Array(mask);
    const inn = r > 0;
    for (let k = 0; k < Math.abs(r); k++) {
        const src = Uint8Array.from(out);
        for (let y = 0; y < gh; y++) {
            for (let x = 0; x < gw; x++) {
                const i = y * gw + x;
                // (The picture's edge isn't the surface's.)
                const a = (x > 0 ? src[i - 1] : src[i]) + (x + 1 < gw ? src[i + 1] : src[i]) + (y > 0 ? src[i - gw] : src[i]) + (y + 1 < gh ? src[i + gw] : src[i]);
                if (inn ? a < 4 : a > 0) out[i] = inn ? 0 : 1;
            }
        }
    }
    return out;
}

/** The region in the frame after (or before) one where it was `was` ({ mask, m }), or null if it is gone. */
export function nextRegion(g, ray, was, band) {
    const { gw, gh } = g;
    const seedsIn = inset(was.mask, gw, gh, 2);
    const seeds = [];
    for (let i = 0; i < seedsIn.length; i++) if (seedsIn[i]) seeds.push(i);
    if (seeds.length < 12) return null;
    // The patch it is on now: its old inside, in this frame's depth.
    const m = fitPatch(g, ray, Int32Array.from(seeds.filter((i) => g.d[i] > 0)), seeds.length < 600) || was.m;
    return growRegion(g, ray, seeds, { m, band, within: inset(was.mask, gw, gh, -4), rounds: 2 });
}

/** A mask in bits, and back. */
export function pack(mask) {
    const out = new Uint8Array(Math.ceil(mask.length / 8));
    for (let i = 0; i < mask.length; i++) if (mask[i]) out[i >> 3] |= 1 << (i & 7);
    return out;
}
export function addBits(bits, into, k) {
    for (let i = 0; i < into.length; i++) if (bits[i >> 3] & (1 << (i & 7))) into[i] += k;
}
