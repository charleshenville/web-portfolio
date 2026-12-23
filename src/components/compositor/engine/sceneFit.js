// Geometry fitted to the real scene of a depth take: the maths.
//
// A depth take has no scan, so nothing stands where its real surfaces are
// for light and shadow to land on but the depth itself, a noisy sheet torn
// at every edge. This fits clean shapes to it: a plane to a surface picked
// in the frame (grown out from a click over the depth that lies in it, or
// the largest plane in a dragged box), the ground across the whole take, a
// box behind a picked face. The engine makes them invisible stand-in shapes
// (shapeObject.js), which hide what is behind them and catch shadows and
// glow as the scan's surface does; they are in the take's world, so they
// stay on the footage as the camera moves, as the depth does.
//
// Pure: plain arrays in, plain numbers out, no three.js or DOM (the picking
// and the depth it picks from are engine/sceneFitTool.js's).
//
// A grid, as depthRig.fitGrid() hands it over: the depth surface's vertices
// `sw` x `sh`, row by row, with
//   P   Float32Array, each vertex in the take's world (the scene root's frame)
//   z   Float32Array, its depth from the camera that saw it (what the
//       tolerances scale with: depth is good to a percent or two of itself)
//   ok  Uint8Array, 1 where there is a surface (not sky, not off the depth)

const EPS = 1e-12;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > EPS ? [a[0] / l, a[1] / l, a[2] / l] : null;
};
const at = (P, i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];

/**
 * How far a point may sit off a surface and still be on it: a share of its
 * depth, and a little, up to `cap` (far points are too loose to let any
 * plane through them count: a tree line forty metres off is a metre deep
 * at two percent).
 */
export const DEFAULT_TOL = { rel: 0.02, abs: 0.01, cap: Infinity };
const tolOf = (z, i, t) => Math.min(t.rel * z[i] + t.abs, t.cap ?? Infinity);

/**
 * Eigen-decomposition of a symmetric 3x3 (Jacobi): `m` as
 * [xx, xy, xz, yy, yz, zz]. Eigenvalues ascending, each with its unit vector.
 */
export function eigenSym3(m) {
    const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 32; sweep++) {
        const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
        if (off < 1e-30) break;
        for (let p = 0; p < 2; p++) {
            for (let q = p + 1; q < 3; q++) {
                if (Math.abs(a[p][q]) < 1e-300) continue;
                const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
                const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
                const c = 1 / Math.sqrt(t * t + 1);
                const s = t * c;
                for (let k = 0; k < 3; k++) {
                    const akp = a[k][p];
                    const akq = a[k][q];
                    a[k][p] = c * akp - s * akq;
                    a[k][q] = s * akp + c * akq;
                }
                for (let k = 0; k < 3; k++) {
                    const apk = a[p][k];
                    const aqk = a[q][k];
                    a[p][k] = c * apk - s * aqk;
                    a[q][k] = s * apk + c * aqk;
                }
                for (let k = 0; k < 3; k++) {
                    const vkp = v[k][p];
                    const vkq = v[k][q];
                    v[k][p] = c * vkp - s * vkq;
                    v[k][q] = s * vkp + c * vkq;
                }
            }
        }
    }
    return [0, 1, 2]
        .map((i) => ({ value: a[i][i], vector: [v[0][i], v[1][i], v[2][i]] }))
        .sort((x, y) => x.value - y.value);
}

/**
 * The plane through points `idx` of `P` by least squares: their centroid
 * and the direction they spread least in. `stride` thins a big set.
 */
export function fitPlane(P, idx, stride = 1) {
    let n = 0;
    const c = [0, 0, 0];
    for (let k = 0; k < idx.length; k += stride) {
        const i = idx[k] * 3;
        c[0] += P[i]; c[1] += P[i + 1]; c[2] += P[i + 2];
        n++;
    }
    if (n < 3) return null;
    c[0] /= n; c[1] /= n; c[2] /= n;
    const m = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k < idx.length; k += stride) {
        const i = idx[k] * 3;
        const x = P[i] - c[0];
        const y = P[i + 1] - c[1];
        const z = P[i + 2] - c[2];
        m[0] += x * x; m[1] += x * y; m[2] += x * z; m[3] += y * y; m[4] += y * z; m[5] += z * z;
    }
    const e = eigenSym3(m.map((x) => x / n));
    return { c, n: norm(e[0].vector), spread: e.map((x) => Math.sqrt(Math.max(0, x.value))) };
}

const off = (P, i, pl) => (P[i * 3] - pl.c[0]) * pl.n[0] + (P[i * 3 + 1] - pl.c[1]) * pl.n[1] + (P[i * 3 + 2] - pl.c[2]) * pl.n[2];

/**
 * The surface's facing at grid vertex `i`, across its neighbours `r` cells
 * away each way (wider than one cell, so the depth's grain doesn't swing
 * it), or null at an edge of the depth.
 */
export function normalAt(grid, i, r = 2, tear = 0.08) {
    const { sw, sh, P, z, ok } = grid;
    const x = i % sw;
    const y = (i / sw) | 0;
    const pick = (dx, dy) => {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= sw || yy >= sh) return -1;
        const j = yy * sw + xx;
        return ok[j] && Math.abs(z[j] / z[i] - 1) < tear ? j : -1;
    };
    let a = pick(r, 0); let b = pick(-r, 0);
    if (a < 0) a = i; if (b < 0) b = i;
    let c = pick(0, r); let d = pick(0, -r);
    if (c < 0) c = i; if (d < 0) d = i;
    if (a === b || c === d) return null;
    return norm(cross(sub(at(P, a), at(P, b)), sub(at(P, c), at(P, d))));
}

/**
 * A surface grown out from grid vertex `seed`: out to each neighbour of what
 * is in that does not cross a tear in the depth, faces within `maxTurn` of
 * the surface so far, and lies within a loose band of its plane. Bounded so
 * by where the surface turns or breaks off (a sign's edge, a kerb, the foot
 * of a wall), not by how flat the depth is across it: depth from one camera
 * bends flat things that have little texture or glow (a lit sign comes out
 * twisted), and a strict plane would take only a strip of them. The plane
 * is then fitted to all of it. Returns { idx, plane } or null.
 */
export function growPlane(grid, seed, opts = {}) {
    const { sw, sh, P, z, ok } = grid;
    const tol = { ...DEFAULT_TOL, ...opts.tol };
    const band = opts.band ?? 6; // times the tolerance, either side of the plane
    const tear = opts.tear ?? 0.04;
    const cosTurn = Math.cos(opts.maxTurn ?? (35 * Math.PI) / 180);
    const max = opts.max ?? sw * sh;
    if (!ok[seed]) return null;
    const sx = seed % sw;
    const sy = (seed / sw) | 0;
    // A start: the plane of what is near the seed, close in depth to it.
    const start = [];
    for (let r = 4; r <= 10 && start.length < 40; r += 2) {
        start.length = 0;
        for (let y = Math.max(0, sy - r); y <= Math.min(sh - 1, sy + r); y++) {
            for (let x = Math.max(0, sx - r); x <= Math.min(sw - 1, sx + r); x++) {
                const i = y * sw + x;
                if (ok[i] && Math.abs(z[i] / z[seed] - 1) < tear * 2) start.push(i);
            }
        }
    }
    let plane = fitPlane(P, start);
    if (!plane?.n) return null;
    // Turns are judged once the region is big enough for its plane to say which way it faces.
    const turnFrom = opts.turnFrom ?? 150;
    const seen = new Uint8Array(sw * sh);
    const queue = new Int32Array(sw * sh);
    let head = 0;
    let tail = 0;
    const take = [];
    seen[seed] = 1;
    queue[tail++] = seed;
    let refitAt = 32;
    while (head < tail && take.length < max) {
        const p = queue[head++];
        take.push(p);
        if (take.length >= refitAt) {
            const next = fitPlane(P, take, Math.max(1, Math.floor(take.length / 4000)));
            if (next?.n) plane = next;
            refitAt = Math.ceil(take.length * 1.6);
        }
        const px = p % sw;
        const py = (p / sw) | 0;
        for (let d = 0; d < 4; d++) {
            const qx = px + (d === 0 ? 1 : d === 1 ? -1 : 0);
            const qy = py + (d === 2 ? 1 : d === 3 ? -1 : 0);
            if (qx < 0 || qy < 0 || qx >= sw || qy >= sh) continue;
            const q = qy * sw + qx;
            if (seen[q] || !ok[q]) continue;
            if (Math.abs(z[q] / z[p] - 1) > tear) continue;
            if (Math.abs(off(P, q, plane)) > band * tolOf(z, q, tol)) continue;
            if (take.length >= turnFrom) {
                const nq = normalAt(grid, q, 3, tear);
                if (nq && Math.abs(dot(nq, plane.n)) < cosTurn) continue;
            }
            seen[q] = 1;
            queue[tail++] = q;
        }
    }
    if (take.length < 12) return null;
    plane = fitPlane(P, take, Math.max(1, Math.floor(take.length / 20000))) || plane;
    return { idx: Int32Array.from(take), plane };
}

/** A small seeded random generator, so a fit is the same every time it's asked. */
function rng(seed = 0x2f6b9a1d) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The plane most of points `idx` lie in (RANSAC), refitted to all that do.
 * `opts.up` with `opts.maxTilt` (radians) takes only planes facing within
 * that of up (the ground); `opts.accept(plane)` can turn others away (one
 * above the camera); `opts.prefer` (a function of the plane) breaks near
 * ties. Returns { idx, plane } or null.
 */
export function ransacPlane(P, z, idx, opts = {}) {
    const tol = { ...DEFAULT_TOL, ...opts.tol };
    const iters = opts.iters ?? 300;
    if (idx.length < 3) return null;
    const rand = rng(opts.seed);
    // Scored on a sample, so a million points cost what four thousand do.
    const S = idx.length > 4000 ? Array.from({ length: 4000 }, () => idx[Math.floor(rand() * idx.length)]) : Array.from(idx);
    const cosTilt = opts.up ? Math.cos(opts.maxTilt ?? 0.6) : -1;
    let best = null;
    for (let it = 0; it < iters; it++) {
        const a = S[Math.floor(rand() * S.length)];
        const b = S[Math.floor(rand() * S.length)];
        const c = S[Math.floor(rand() * S.length)];
        const A = at(P, a);
        const n = norm(cross(sub(at(P, b), A), sub(at(P, c), A)));
        if (!n) continue;
        if (opts.up && Math.abs(dot(n, opts.up)) < cosTilt) continue;
        const pl = { c: A, n };
        if (opts.accept && !opts.accept(pl)) continue;
        let count = 0;
        for (let k = 0; k < S.length; k++) if (Math.abs(off(P, S[k], pl)) <= tolOf(z, S[k], tol)) count++;
        const score = count * (opts.prefer ? opts.prefer(pl) : 1);
        if (!best || score > best.score) best = { score, pl };
    }
    if (!best) return null;
    const holds = (pl) => Int32Array.from(Array.prototype.filter.call(idx, (i) => Math.abs(off(P, i, pl)) <= tolOf(z, i, tol)));
    let plane = best.pl;
    // Two rounds of refitting to the points it holds.
    for (let round = 0; round < 2; round++) {
        const inl = holds(plane);
        if (inl.length < 3) return null;
        const next = fitPlane(P, inl, Math.max(1, Math.floor(inl.length / 20000)));
        if (!next?.n) break;
        plane = next;
    }
    return { idx: holds(plane), plane };
}

/**
 * The biggest piece of grid vertices `idx` joined edge to edge: a plane
 * found in a dragged box holds whatever else in it happens to lie in the
 * same plane, and only the piece the box was drawn round is wanted.
 */
export function largestPiece(grid, idx) {
    const { sw, sh } = grid;
    const inSet = new Uint8Array(sw * sh);
    idx.forEach((i) => { inSet[i] = 1; });
    const seen = new Uint8Array(sw * sh);
    const queue = new Int32Array(idx.length);
    let best = [];
    for (const s of idx) {
        if (seen[s]) continue;
        let head = 0;
        let tail = 0;
        const piece = [];
        seen[s] = 1;
        queue[tail++] = s;
        while (head < tail) {
            const p = queue[head++];
            piece.push(p);
            const px = p % sw;
            const py = (p / sw) | 0;
            const nb = [px + 1 < sw ? p + 1 : -1, px > 0 ? p - 1 : -1, py + 1 < sh ? p + sw : -1, py > 0 ? p - sw : -1];
            for (const q of nb) {
                if (q >= 0 && inSet[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
            }
        }
        if (piece.length > best.length) best = piece;
    }
    return Int32Array.from(best);
}

const percentile = (arr, p) => {
    if (!arr.length) return 0;
    const s = Float64Array.from(arr).sort();
    return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
};

/**
 * A rectangle in `plane` covering points `idx` (the 2nd to 98th percentile
 * each way, widened by `margin` of itself): { c, u, v, n, w, h }. The normal
 * faces `eye` (the camera that picked it).
 */
export function rectOnPlane(P, idx, plane, opts = {}) {
    const up = opts.up || [0, 1, 0];
    let n = plane.n;
    if (opts.eye && dot(n, sub(opts.eye, plane.c)) < 0) n = scale(n, -1);
    // Its sides: the turn in the plane that covers the points in the least
    // area (a sign's own edges, a path's own sides), but level, `v` up the
    // slope, when the surface is upright and that is nearly as small: walls
    // and signs stand straight unless their depth says otherwise.
    const a = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 0, 1]));
    const b = cross(n, a);
    const step = Math.max(1, Math.floor(idx.length / 20000));
    const xs = [];
    const ys = [];
    for (let k = 0; k < idx.length; k += step) {
        const d = sub(at(P, idx[k]), plane.c);
        xs.push(dot(d, a));
        ys.push(dot(d, b));
    }
    const lo = opts.lo ?? 0.02;
    const spanAt = (ang) => {
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const us = new Float64Array(xs.length);
        const vs = new Float64Array(xs.length);
        for (let k = 0; k < xs.length; k++) {
            us[k] = xs[k] * ca + ys[k] * sa;
            vs[k] = -xs[k] * sa + ys[k] * ca;
        }
        us.sort();
        vs.sort();
        const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))))];
        return { area: (q(us, 1 - lo) - q(us, lo)) * (q(vs, 1 - lo) - q(vs, lo)), ang };
    };
    let best = null;
    for (let i = 0; i < 90; i++) {
        const t = spanAt((i * Math.PI) / 180);
        if (!best || t.area < best.area) best = t;
    }
    const vAt = (ang) => norm([
        -a[0] * Math.sin(ang) + b[0] * Math.cos(ang),
        -a[1] * Math.sin(ang) + b[1] * Math.cos(ang),
        -a[2] * Math.sin(ang) + b[2] * Math.cos(ang),
    ]);
    let v = vAt(best.ang);
    const tilt = Math.abs(dot(n, up));
    if (tilt < 0.85) {
        const level = norm(sub(up, scale(n, dot(up, n))));
        const la = Math.atan2(-dot(level, a), dot(level, b));
        if (spanAt(la).area <= best.area * (opts.levelSlack ?? 1.08)) v = level;
        // Of the two ways along the least-area side, the one nearer up.
        else if (dot(v, up) < 0) v = scale(v, -1);
        // A side nearer across than up: turn a quarter, so v is the one going up.
        if (Math.abs(dot(v, level)) < Math.SQRT1_2) {
            const w = cross(n, v);
            v = dot(w, up) >= 0 ? w : scale(w, -1);
        }
    } else if (opts.eye && dot(v, sub(plane.c, opts.eye)) < 0) {
        // Level: its far side toward where the camera looks, so "up the picture" is away.
        v = scale(v, -1);
    }
    if (!v) return null;
    const u = cross(v, n);
    const us = [];
    const vs = [];
    for (let k = 0; k < idx.length; k += step) {
        const d = sub(at(P, idx[k]), plane.c);
        us.push(dot(d, u));
        vs.push(dot(d, v));
    }
    const u0 = percentile(us, lo); const u1 = percentile(us, 1 - lo);
    const v0 = percentile(vs, lo); const v1 = percentile(vs, 1 - lo);
    const m = opts.margin ?? 0.04;
    const w = Math.max(1e-3, (u1 - u0) * (1 + 2 * m));
    const h = Math.max(1e-3, (v1 - v0) * (1 + 2 * m));
    const cu = (u0 + u1) / 2;
    const cv = (v0 + v1) / 2;
    const c = [0, 1, 2].map((k) => plane.c[k] + u[k] * cu + v[k] * cv);
    return {
        c, u, v, n, w, h,
    };
}

/** XYZ Euler angles (degrees, as three's default order) of the rotation taking x, y, z to u, v, n. */
export function eulerOf(u, v, n) {
    const m11 = u[0]; const m12 = v[0]; const m13 = n[0];
    const m22 = v[1]; const m23 = n[1];
    const m32 = v[2]; const m33 = n[2];
    const y = Math.asin(Math.max(-1, Math.min(1, m13)));
    let x;
    let zr;
    if (Math.abs(m13) < 0.9999999) {
        x = Math.atan2(-m23, m33);
        zr = Math.atan2(-m12, m11);
    } else {
        x = Math.atan2(m32, m22);
        zr = 0;
    }
    const deg = (r) => Math.round((r * 180) / Math.PI * 100) / 100;
    return [deg(x), deg(y), deg(zr)];
}

const r4 = (x) => Math.round(x * 1e4) / 1e4;

/**
 * A fitted rectangle as a stand-in shape's parameters: a plane on it, or a
 * box with the rectangle as its front face and `depth` behind it (away from
 * the camera that picked it). Positions and sizes in the scene root's units.
 */
export function standInParams(rect, kind = 'plane', depth = null) {
    const [rotX, rotY, rotZ] = eulerOf(rect.u, rect.v, rect.n);
    const base = {
        role: 'occluder', catchShadows: true, showGuide: true, windowCut: true, rotX, rotY, rotZ,
    };
    if (kind === 'box') {
        const d = depth ?? Math.max(0.02, 0.25 * Math.min(rect.w, rect.h));
        const c = rect.c.map((x, k) => x - rect.n[k] * (d / 2));
        return {
            ...base, shape: 'box', width: r4(rect.w), height: r4(rect.h), depth: r4(d), posX: r4(c[0]), posY: r4(c[1]), posZ: r4(c[2]),
        };
    }
    return {
        ...base, shape: 'plane', width: r4(rect.w), height: r4(rect.h), divisions: 1, posX: r4(rect.c[0]), posY: r4(rect.c[1]), posZ: r4(rect.c[2]),
    };
}

/** How well a fit holds: its points' distances off the plane (RMS), in the plane's units. */
export function residual(P, idx, plane) {
    let s = 0;
    const step = Math.max(1, Math.floor(idx.length / 20000));
    let n = 0;
    for (let k = 0; k < idx.length; k += step) { const d = off(P, idx[k], plane); s += d * d; n++; }
    return n ? Math.sqrt(s / n) : 0;
}
