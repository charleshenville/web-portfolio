// A stand-in's plane, kept on the real surface it stands in for (depth takes).
//
// A plane is laid once and stays put in the take's world, but the footage's
// depth and the camera's solve never agree exactly, and drift apart along a
// take: a plane right on a wall at one moment is a fifth nearer or farther,
// and tilted, at another. What lands on it (light, shadow) then lands in the
// wrong place. So the plane is only where to look: at each frame the surface
// inside its outline is found in that frame's own depth (fitDisparity: a flat
// surface's disparity is linear across the picture, so a robust linear fit
// finds it whatever else is in the outline), and the plane is moved onto it,
// its outline in the picture as it was laid (toSurface).
//
// One frame's fit jitters by a few percent, which would shimmer, so the whole
// take's are found (every few frames, in the background), turned into the
// world's axes, where the camera's shake is gone from them, and smoothed over
// about half a second either way. A frame is then the same however it is
// reached. Until they are in, the frame's own fit does.
//
// A surface is a vector v in the frame camera's space: v . p = 1 for points p
// on it (so v . p is how far along its ray p is, against the surface: under 1
// in front of it, over 1 behind).

import * as THREE from 'three';

const EVERY = 3; // depth frames between fits
const SIGMA = 8; // frames the smoothing is wide (one sigma)
const KEEP = 24; // surfaces' whole-take fits kept

/**
 * The robust linear fit w0 + w1 x + w2 y to rows [x, y, d] (iteratively
 * reweighted, what is far off counting for little), or null: { f, share },
 * `share` how much of the rows lie on it (within a tenth).
 */
export function fitDisparity(rows, rounds = 7) {
    if (rows.length < 24) return null;
    let w = null;
    let f = null;
    let share = 0;
    for (let it = 0; it < rounds; it++) {
        let a = 0; let b = 0; let c = 0; let d = 0; let e = 0; let g = 0; let p = 0; let q = 0; let r = 0;
        for (let i = 0; i < rows.length; i++) {
            const k = w ? w[i] : 1;
            const [x, y, z] = rows[i];
            a += k; b += k * x; c += k * y; d += k * x * x; e += k * x * y; g += k * y * y; p += k * z; q += k * x * z; r += k * y * z;
        }
        const det = a * (d * g - e * e) - b * (b * g - e * c) + c * (b * e - d * c);
        if (!(Math.abs(det) > 1e-18)) break;
        f = [
            (p * (d * g - e * e) - b * (q * g - e * r) + c * (q * e - d * r)) / det,
            (a * (q * g - e * r) - p * (b * g - e * c) + c * (b * r - q * c)) / det,
            (a * (d * r - q * e) - b * (b * r - q * c) + p * (b * e - d * c)) / det,
        ];
        const [f0, f1, f2] = f;
        const res = rows.map(([x, y, z]) => z / Math.max(1e-5, f0 + f1 * x + f2 * y) - 1);
        const mid = res.map(Math.abs).sort((x, y) => x - y)[res.length >> 1];
        const s = Math.max(0.01, 3 * mid);
        // What is nearer than the surface (something in front) is trusted less than what is behind it.
        w = res.map((x) => { const k = x / (x > 0 ? s * 0.7 : s); return 1 / (1 + k * k); });
        share = res.reduce((n, x) => n + (Math.abs(x) < 0.1 ? 1 : 0), 0) / res.length;
    }
    return f ? { f, share } : null;
}

const _o = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _n = new THREE.Vector3();
const _q = new THREE.Vector3();

/** The surface inside plane `M` (its own frame to the camera's), `w` by `h`, in the depth `depthAt(px, py)` of a W x H frame through lens I. */
function fitInside(M, w, h, I, W, H, depthAt, ceil) {
    _o.set(0, 0, 0).applyMatrix4(M);
    _x.set(1, 0, 0).applyMatrix4(M).sub(_o);
    _y.set(0, 1, 0).applyMatrix4(M).sub(_o);
    _n.crossVectors(_x, _y);
    const lx = _x.lengthSq();
    const ly = _y.lengthSq();
    const on = _n.dot(_o);
    const rows = [];
    const step = Math.max(1, Math.round(Math.sqrt((W * H) / 4500)));
    for (let j = step >> 1; j < H; j += step) {
        const y = -(((j + 0.5) / H) * I.height - I.cy) / I.fy;
        for (let i = step >> 1; i < W; i += step) {
            const x = (((i + 0.5) / W) * I.width - I.cx) / I.fx;
            const t = on / (_n.x * x + _n.y * y - _n.z);
            if (!(t > 0)) continue;
            _q.set(x * t, y * t, -t).sub(_o);
            if (Math.abs(_q.dot(_x) / lx) > w / 2 || Math.abs(_q.dot(_y) / ly) > h / 2) continue;
            const z = depthAt(i, j);
            if (z > 0 && z < ceil) rows.push([x, y, 1 / z]);
        }
    }
    return fitDisparity(rows);
}

/** Smooth `keys` ({ at, v: [x, y, z], w }) at `t`: a line through them, near ones counting most (so it doesn't lag a drift). */
export function smoothAt(keys, t, sigma) {
    let s0 = 0; let s1 = 0; let s2 = 0;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    keys.forEach((k) => {
        const d = k.at - t;
        if (Math.abs(d) > 4 * sigma) return;
        const w = k.w * Math.exp((-d * d) / (2 * sigma * sigma));
        s0 += w; s1 += w * d; s2 += w * d * d;
        for (let i = 0; i < 3; i++) { a[i] += w * k.v[i]; b[i] += w * d * k.v[i]; }
    });
    if (!(s0 > 0)) return null;
    const det = s0 * s2 - s1 * s1;
    return a.map((x, i) => (det > 1e-9 * s0 * s0 * sigma * sigma ? (x * s2 - b[i] * s1) / det : x / s0));
}

export class SurfaceFits {
    /** `changed` runs when a whole take's fit is in. */
    constructor(changed) {
        this.changed = changed;
        this.tracks = new Map(); // key -> { keys, done (a promise), ready }
        this.now = new WeakMap(); // stand-in -> its last single-frame fit
    }

    /**
     * The surface that stand-in `mesh` (world placed, its plane `w` by `h`) is
     * on at `rig`'s frame: a vector (above) in the frame camera's space, or
     * null (not a depth take, no depth yet, or no surface found). `still`: it
     * is not being moved by anything, so the whole take can be fitted.
     */
    at(rig, mesh, w, h, still) {
        if (!rig?.isDepth || !rig.codes || !rig.track || rig.track.unsolved) return null;
        // Its place in the take's world.
        const local = new THREE.Matrix4().copy(rig.root.matrixWorld).invert().multiply(mesh.matrixWorld);
        const key = this.key(rig, local, w, h);
        this.last = key;
        const tr = still ? this.track(rig, key, local, w, h) : null;
        const pose = rig.poseOf(rig.frame);
        if (!pose) return null;
        if (tr?.ready) {
            if (!tr.keys.length) return null;
            const v = smoothAt(tr.keys, rig.frame, SIGMA);
            return v ? new THREE.Vector3(v[0], v[1], v[2]).applyQuaternion(pose.quat.clone().invert()) : null;
        }
        const id = `${key}|${rig.frame}`;
        const was = this.now.get(mesh);
        if (was?.id === id) return was.v;
        const got = this.one(rig, rig.codes, pose, local, w, h);
        const v = got ? got.v : null;
        this.now.set(mesh, { id, v });
        return v;
    }

    key(rig, local, w, h) {
        return `${rig.take}|${rig.lens}|${rig.amount ?? 1}|${w.toFixed(3)}|${h.toFixed(3)}|${local.elements.map((x) => x.toFixed(4)).join()}`;
    }

    /** One frame's: { v (camera space), share }, or null. */
    one(rig, codes, pose, local, w, h) {
        const M = new THREE.Matrix4().compose(pose.pos, pose.quat, new THREE.Vector3(1, 1, 1)).invert().multiply(local);
        const { table } = rig.pack;
        const { W, H } = rig;
        const amount = rig.amount ?? 1;
        const got = fitInside(M, w, h, rig.intrinsics(), W, H, (i, j) => rig.shaped(table[codes[j * W + i]], amount), rig.skyDepth());
        // d = a + b x + c y at ray (x, y, -1): v = (b, c, -a).
        return got && got.share > 0.2 ? { v: new THREE.Vector3(got.f[1], got.f[2], -got.f[0]), share: got.share } : null;
    }

    /** The whole take's, begun if it isn't. */
    track(rig, key, local, w, h) {
        let tr = this.tracks.get(key);
        if (tr) { this.tracks.delete(key); this.tracks.set(key, tr); return tr; }
        tr = { keys: [], ready: false, off: false };
        this.tracks.set(key, tr);
        while (this.tracks.size > KEEP) { const old = this.tracks.keys().next().value; this.tracks.get(old).off = true; this.tracks.delete(old); }
        const M = local.clone();
        tr.done = (async () => {
            // (Not while it is being dragged about: only once it has stayed put.)
            await new Promise((r) => setTimeout(r, 250));
            const n = rig.track.frame_count;
            const keys = [];
            for (let f = 0; f < n; f += EVERY) {
                if (tr.off || rig.disposed || (this.latest(rig, key) === false)) { this.tracks.delete(key); return; }
                // eslint-disable-next-line no-await-in-loop
                const codes = await rig.pack.ensure(f);
                const pose = rig.poseOf(f);
                const got = codes && pose ? this.one(rig, codes, pose, M, w, h) : null;
                if (got) { const v = got.v.applyQuaternion(pose.quat); keys.push({ at: f, v: [v.x, v.y, v.z], w: got.share * got.share }); }
                // A breath between frames, so the editor keeps drawing.
                // eslint-disable-next-line no-await-in-loop
                if (f % (EVERY * 2) === 0) await new Promise((r) => setTimeout(r, 0));
            }
            // A frame that went elsewhere (something filling the outline for a moment) counts for little.
            for (let round = 0; round < 2; round++) {
                const off = keys.map((k) => { const s = smoothAt(keys, k.at, SIGMA * 1.5); return Math.hypot(...k.v.map((x, i) => x - s[i])) / Math.max(1e-6, Math.hypot(...s)); });
                const mid = Math.max(0.01, 3 * [...off].sort((a, b) => a - b)[off.length >> 1]);
                keys.forEach((k, i) => { k.w0 = k.w0 ?? k.w; k.w = k.w0 / (1 + (off[i] / mid) ** 2); });
            }
            tr.keys = keys;
            tr.ready = true;
            this.changed?.();
        })().catch(() => { this.tracks.delete(key); });
        return tr;
    }

    /** Whether `key` is still asked for: false once its rig has been asked for others since and not for it. */
    latest(rig, key) { return this.asked?.get(rig)?.has(key) ?? null; }

    /** What was asked for in a frame of `rig` (from the engine, after each): fits under way for anything else stop. */
    keepOnly(rig, keys) {
        if (!this.asked) this.asked = new WeakMap();
        this.asked.set(rig, new Set(keys));
    }

    /** Once every fit under way is in (an export, before it draws). */
    async ready() {
        for (;;) {
            const busy = [...this.tracks.values()].filter((t) => !t.ready && t.done);
            if (!busy.length) return;
            // eslint-disable-next-line no-await-in-loop
            await Promise.all(busy.map((t) => t.done));
        }
    }
}

/** A flat (or nearly) outline `pts` as `geometry`: a fan, room kept for the most corners two cuts can leave (six). */
function writeFan(geometry, pts) {
    const n = new THREE.Vector3().crossVectors(pts[1].clone().sub(pts[0]), pts[2].clone().sub(pts[0])).normalize();
    const pos = new Float32Array(6 * 3);
    const nor = new Float32Array(6 * 3);
    for (let i = 0; i < 6; i++) { const p = pts[Math.min(i, pts.length - 1)]; pos.set([p.x, p.y, p.z], i * 3); nor.set([n.x, n.y, n.z], i * 3); }
    if (!geometry.getAttribute('position')) {
        geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]);
    } else {
        geometry.getAttribute('position').array.set(pos);
        geometry.getAttribute('normal').array.set(nor);
        geometry.getAttribute('position').needsUpdate = true;
        geometry.getAttribute('normal').needsUpdate = true;
    }
    geometry.userData.outline = pts;
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
}

/**
 * How point `q` (the frame camera's space) stands to surface `s` it is seen over in the picture: { L, slope }, L how
 * far along its ray it is against the surface (over 1 behind it), slope how fast that falls off square to it; or null.
 */
export function seenOver(s, q) {
    if (s.over) return s.over(q);
    const L = s.v.dot(q);
    return L > 0 && overSurface(s, q) ? { L, slope: s.v.length() } : null;
}

/** Whether point `q` (the frame camera's space) is, in the picture, inside surface `s`'s outline as it was laid (s: Engine.placeOnSurface's). */
export function overSurface(s, q) {
    if (q.z >= -1e-3) return false;
    const e = s.plane.elements;
    const dz = e[2] * q.x + e[6] * q.y + e[10] * q.z;
    const t = -e[14] / dz;
    if (!(t > 0)) return false;
    return Math.abs(e[12] + t * (e[0] * q.x + e[4] * q.y + e[8] * q.z)) <= s.w / 2
        && Math.abs(e[13] + t * (e[1] * q.x + e[5] * q.y + e[9] * q.z)) <= s.h / 2;
}

/**
 * World point `p`, brought just in front of whichever of `surfaces` it is
 * seen over but behind, along the camera's ray: something that shines is
 * drawn there whatever its depth, so that is where its light should be from.
 */
export function inFront(surfaces, p) {
    surfaces.forEach((s) => {
        const q = _q.copy(p).applyMatrix4(s.inv);
        const at = seenOver(s, q);
        if (at && at.L > 0.95) p.copy(q.multiplyScalar(0.95 / at.L).applyMatrix4(s.cam));
    });
    return p;
}

/**
 * Plane `w` by `h`, in frame `M` (its own to the camera's), moved along the
 * camera's rays onto surface `v`: its outline as seen stays, what of it can't
 * be on the surface (behind the camera, past the horizon) is cut off. Written
 * to `geometry` in the frame `back` takes the camera's to, and what it hides
 * things with to `hide`. False: none is left.
 */
export function toSurface(geometry, hide, M, w, h, v, back) {
    let poly = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector3((x * w) / 2, (y * h) / 2, 0).applyMatrix4(M));
    const cut = (f) => {
        const out = [];
        poly.forEach((p, i) => {
            const q = poly[(i + 1) % poly.length];
            const a = f(p);
            const b = f(q);
            if (a >= 0) out.push(p);
            if ((a >= 0) !== (b >= 0)) out.push(p.clone().lerp(q, a / (a - b)));
        });
        poly = out;
    };
    // In front of the camera, and where the surface is no farther than a few hundred times what is nearest on it.
    cut((p) => -p.z - 0.05);
    const most = v.length();
    cut((p) => v.dot(p) - (most * p.length()) / 400);
    if (poly.length < 3) return false;
    // What hides things: no nearer than the plane as it was laid either, so moving onto the surface never hides
    // what was in front of it before. (The nearer of two planes' disparities, corner by corner, is nearer than neither.)
    const o = new THREE.Vector3().applyMatrix4(M);
    const laid = new THREE.Vector3(0, 0, 1).transformDirection(M);
    laid.multiplyScalar(1 / (laid.dot(o) || 1e-9));
    const far = poly.map((p) => p.clone().multiplyScalar(1 / Math.max((most * p.length()) / 400, Math.min(v.dot(p), laid.dot(p)))).applyMatrix4(back));
    const pts = poly.map((p) => p.multiplyScalar(1 / v.dot(p)).applyMatrix4(back));
    writeFan(geometry, pts);
    writeFan(hide, far);
    return true;
}

