// What emits: splines, glyphs, text, shapes, models, clouds of points, Bulbs
// and trees that light what is around them.
//
// Each frame, each of them says what it drew that shines (emitPoints), and
// this turns that into rows of the scene's light list (lighting.js), beside
// the Lights. Three ways, by what it is:
//
//   a line    (`strips`: a curve, however it is drawn) becomes a chain of
//             segments end to end along it, each in the curve's colour and
//             glow there: the light comes from the line, all of it, and no
//             place on it shows as a source. As much of it lights as is drawn.
//   a cloud   (a scan's points, a glyph's voxels, a shape's surface) is
//             gathered into clusters (k-means), each as wide as what is in it.
//             Points that move about places of their own are grouped by those
//             places, so the lights follow them without jumping.
//   sources   (`rows`: a Bulb's, a tree's) are as given.
//
// How strong it is comes from how it glows: what has a Glow of its own lights
// by it (Strength from: Its glow), so what looks brighter lights more, and one
// that doesn't glow gives none. Set apart (Strength from: Intensity alone), it
// lights whatever it looks like. Either way Intensity scales it, and faded, it
// lights less. The strength is the whole thing's, however many rows carry it.

import * as THREE from 'three';
import { writeLights, MAX_ROWS } from './lighting';

const SAMPLE = 3000; // points k-means looks at
const ITERS = 8;
const LINE_ROWS = 24; // rows a curve is worth at most (each integrated along its length, so few are enough: lineRows)
const CLOUD_ROWS = 10; // and a cloud
const BUDGET = 48; // rows in all, shared out evenly past this
const FOG_ROWS = 24; // the fog's own, fewer: it goes through them at every step

const fin = (v, d) => (Number.isFinite(v) ? v : d);

/** Whether `p`'s light follows its Glow. */
export const byGlow = (p) => p.emitFrom !== 'own' && p.glow !== undefined;

/** How strong `p` lights before its Intensity: its Glow, where it goes by that. */
export const glowLevel = (p) => (byGlow(p) ? Math.max(0, fin(p.glow, 0)) : 1);

/**
 * Gather `count` points (`pos` xyz, `col` rgb or null) into `k` sources:
 * each { at: [x, y, z], color: [r, g, b] (linear, mean of its points), share, size }.
 */
export function clusterPoints(pos, col, count, k) {
    const n = Math.min(count, SAMPLE);
    if (n < 1) return [];
    // A seeded random sample (a fixed stride can fall in step with how the points are ordered).
    let seed = 0x9e3779b9;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const idx = n === count
        ? Array.from({ length: n }, (_, i) => i * 3)
        : Array.from({ length: n }, () => Math.floor(rand() * count) * 3);
    k = Math.max(1, Math.min(k, n));
    // Seeds spread far apart: the first sample, then each the farthest from those so far.
    const cen = [[pos[idx[0]], pos[idx[0] + 1], pos[idx[0] + 2]]];
    const near = new Float64Array(n).fill(Infinity);
    const d2 = (j, c) => { const dx = pos[j] - c[0]; const dy = pos[j + 1] - c[1]; const dz = pos[j + 2] - c[2]; return dx * dx + dy * dy + dz * dz; };
    while (cen.length < k) {
        let best = 0;
        let far = -1;
        for (let i = 0; i < n; i++) {
            near[i] = Math.min(near[i], d2(idx[i], cen[cen.length - 1]));
            if (near[i] > far) { far = near[i]; best = i; }
        }
        if (far <= 0) break; // fewer places than asked for
        cen.push([pos[idx[best]], pos[idx[best] + 1], pos[idx[best] + 2]]);
    }
    const of = new Int32Array(n);
    for (let it = 0; it < ITERS; it++) {
        const sum = cen.map(() => [0, 0, 0, 0]);
        for (let i = 0; i < n; i++) {
            let b = 0;
            let bd = Infinity;
            for (let c = 0; c < cen.length; c++) { const d = d2(idx[i], cen[c]); if (d < bd) { bd = d; b = c; } }
            of[i] = b;
            const s = sum[b];
            s[0] += pos[idx[i]]; s[1] += pos[idx[i] + 1]; s[2] += pos[idx[i] + 2]; s[3]++;
        }
        sum.forEach((s, c) => { if (s[3]) cen[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
    }
    const out = cen.map((at) => ({ at, color: [0, 0, 0], share: 0, size: 0 }));
    for (let i = 0; i < n; i++) {
        const o = out[of[i]];
        o.share++;
        o.size += d2(idx[i], o.at);
        if (col) { o.color[0] += col[idx[i]]; o.color[1] += col[idx[i] + 1]; o.color[2] += col[idx[i] + 2]; }
    }
    return out.filter((o) => o.share > 0).map((o) => ({
        at: o.at,
        color: col ? o.color.map((v) => v / o.share) : [1, 1, 1],
        share: o.share / n,
        size: Math.sqrt(o.size / o.share),
    }));
}

/**
 * Points gathered into sources by where they rest: each joins the centre
 * (from k-means over the rest positions) nearest its own rest position, and
 * each source is where its points are now, in their colour. Rest positions
 * don't move with time, so neither does who is in which group: the lights
 * follow the points without jumping, and a frame is the same however it is
 * reached.
 */
export function restGroups(pos, col, rest, count, centres) {
    const k = centres.length;
    const acc = centres.map(() => [0, 0, 0, 0, 0, 0, 0, 0]);
    for (let i = 0; i < count; i++) {
        const j = i * 3;
        let b = 0;
        let bd = Infinity;
        for (let c = 0; c < k; c++) {
            const dx = rest[j] - centres[c][0];
            const dy = rest[j + 1] - centres[c][1];
            const dz = rest[j + 2] - centres[c][2];
            const d = dx * dx + dy * dy + dz * dz;
            if (d < bd) { bd = d; b = c; }
        }
        const a = acc[b];
        a[0] += pos[j]; a[1] += pos[j + 1]; a[2] += pos[j + 2];
        if (col) { a[3] += col[j]; a[4] += col[j + 1]; a[5] += col[j + 2]; }
        a[6]++;
        a[7] += pos[j] * pos[j] + pos[j + 1] * pos[j + 1] + pos[j + 2] * pos[j + 2];
    }
    return acc.filter((a) => a[6] > 0).map((a) => {
        const at = [a[0] / a[6], a[1] / a[6], a[2] / a[6]];
        return {
            at,
            color: col ? [a[3] / a[6], a[4] / a[6], a[5] / a[6]] : [1, 1, 1],
            share: a[6] / Math.max(1, count),
            size: Math.sqrt(Math.max(0, a[7] / a[6] - at[0] * at[0] - at[1] * at[1] - at[2] * at[2])),
        };
    });
}

/**
 * A line (`strips`: [first, count] runs of `pos`, in order along it) as `k`
 * segments of about the same length, end to end: each { a, b, color, share },
 * its colour the mean along it, weighted by `weight` (how bright it is there,
 * or null), its share its part of the whole length. Runs don't join up.
 */
export function chainLine(pos, col, weight, strips, k) {
    const lens = strips.map(([s, n]) => {
        let L = 0;
        for (let i = s + 1; i < s + n; i++) L += Math.hypot(pos[i * 3] - pos[i * 3 - 3], pos[i * 3 + 1] - pos[i * 3 - 2], pos[i * 3 + 2] - pos[i * 3 - 1]);
        return L;
    });
    const total = lens.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return [];
    const out = [];
    strips.forEach(([s, n], si) => {
        const L = lens[si];
        if (!(L > 0)) return;
        const parts = Math.max(1, Math.round((k * L) / total));
        const step = L / parts;
        let a = [pos[s * 3], pos[s * 3 + 1], pos[s * 3 + 2]];
        let r = 0; let g = 0; let b = 0; let len = 0; let made = 0;
        for (let i = s + 1; i < s + n; i++) {
            const p = (i - 1) * 3;
            const q = i * 3;
            const d = Math.hypot(pos[q] - pos[p], pos[q + 1] - pos[p + 1], pos[q + 2] - pos[p + 2]);
            let from = 0;
            while (d > 0) {
                // (The last piece takes all that is left, whatever rounding left it.)
                const take = made < parts - 1 ? Math.min(d - from, Math.max(1e-12, step - len)) : d - from;
                const t = (from + take * 0.5) / d;
                const w = take * (weight ? weight[i - 1] + (weight[i] - weight[i - 1]) * t : 1);
                r += w * (col ? col[p] + (col[q] - col[p]) * t : 1);
                g += w * (col ? col[p + 1] + (col[q + 1] - col[p + 1]) * t : 1);
                b += w * (col ? col[p + 2] + (col[q + 2] - col[p + 2]) * t : 1);
                len += take;
                from += take;
                if (len >= step - 1e-9 && made < parts - 1) {
                    const u = from / d;
                    const at = [pos[p] + (pos[q] - pos[p]) * u, pos[p + 1] + (pos[q + 1] - pos[p + 1]) * u, pos[p + 2] + (pos[q + 2] - pos[p + 2]) * u];
                    out.push({ a, b: at, color: [r / len, g / len, b / len], share: len / total });
                    a = at; r = 0; g = 0; b = 0; len = 0; made++;
                }
                if (from >= d - 1e-12) break;
            }
        }
        const e = (s + n - 1) * 3;
        if (len > 1e-9) out.push({ a, b: [pos[e], pos[e + 1], pos[e + 2]], color: [r / len, g / len, b / len], share: len / total });
    });
    return out;
}

/** How many rows a line of `length` in `runs` runs is worth, its light reaching `reach`: a piece about a fifth of that, and enough of them to follow each run's bends and colours. */
const lineRows = (length, reach, runs) => Math.max(16, Math.min(LINE_ROWS, Math.max(10 * runs, Math.ceil(length / Math.max(1e-6, reach * 0.2)))));

/** How long the runs `strips` of `pos` are, in all. */
function lineLength(pos, strips) {
    let L = 0;
    strips.forEach(([s, n]) => {
        const every = Math.max(1, Math.floor(n / 200));
        for (let i = s + every; i < s + n; i += every) L += Math.hypot(pos[i * 3] - pos[(i - every) * 3], pos[i * 3 + 1] - pos[(i - every) * 3 + 1], pos[i * 3 + 2] - pos[(i - every) * 3 + 2]);
    });
    return L;
}

/** A sample of points over the surface of `meshes` ({ geometry, matrix } into one frame), by area: { pos, count }, or null. */
export function surfacePoints(meshes, n = 600) {
    const tris = [];
    let area = 0;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    meshes.forEach(({ geometry, matrix }) => {
        const pos = geometry?.getAttribute('position');
        if (!pos) return;
        const idx = geometry.index;
        const count = (idx ? idx.count : pos.count) / 3;
        const every = Math.max(1, Math.floor(count / 4000));
        const at = (i, v) => v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(matrix);
        for (let t = 0; t < count; t += every) {
            at(t * 3, a); at(t * 3 + 1, b); at(t * 3 + 2, c);
            const s = b.clone().sub(a).cross(c.clone().sub(a)).length() * 0.5 * every;
            if (!(s > 0)) continue;
            area += s;
            tris.push([area, a.clone(), b.clone(), c.clone()]);
        }
    });
    if (!tris.length) return null;
    let seed = 0x51f15e;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        const want = ((i + rand()) / n) * area;
        let lo = 0;
        let hi = tris.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (tris[m][0] < want) lo = m + 1; else hi = m; }
        const [, p, q, r] = tris[lo];
        let u = rand();
        let v = rand();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        out[i * 3] = p.x + (q.x - p.x) * u + (r.x - p.x) * v;
        out[i * 3 + 1] = p.y + (q.y - p.y) * u + (r.y - p.y) * v;
        out[i * 3 + 2] = p.z + (q.z - p.z) * u + (r.z - p.z) * v;
    }
    return { pos: out, count: n };
}

export class Emission {
    constructor() {
        this.cache = new Map(); // source id -> { key, clusters }
        this.owners = new Map(); // object id -> { value } (its number in the list, and its materials' uLLSelf)
        this.c = new THREE.Color();
        this.fogRows = [];
        this.any = false; // whether anything has ever lit
    }

    /** Object `id`'s number in the list, as a uniform; 0 while it lights itself. */
    owner(id, self = false) {
        let o = this.owners.get(id);
        if (!o) { o = { n: this.owners.size + 1, value: 0 }; this.owners.set(id, o); }
        o.value = self ? 0 : o.n;
        return o;
    }

    /** One emitter's rows, in its own frame: [{ a, b, color, share, size }]. */
    gather(s, want) {
        const solid = s.p.emitColorMode === 'solid' || !s.col;
        const col = solid ? null : s.col;
        if (s.rows) return s.rows;
        if (s.strips) {
            const chain = chainLine(s.pos, col, s.weight || null, s.strips, want);
            // (A line of no length, a single dot, is a point.)
            return chain.length ? chain : clusterPoints(s.pos, col, s.count, 1);
        }
        const key = `${want}|${s.count}|${solid}`;
        let c = this.cache.get(s.id);
        if (s.rest && s.restBase) {
            // Points that move about places of their own (a glyph's voxels): grouped by those
            // places (k-means over all of them, again only when they change), each light
            // where its group is now (restGroups).
            if (!c || c.key !== key || c.base !== s.restBase) {
                c = { key, base: s.restBase, centres: clusterPoints(s.restBase, null, s.restBase.length / 3, want).map((g) => g.at) };
                this.cache.set(s.id, c);
            }
            return restGroups(s.pos, col, s.rest, s.count, c.centres);
        }
        if (!c || c.key !== key || c.pos !== s.pos || c.col !== s.col) {
            c = { key, pos: s.pos, col: s.col, clusters: clusterPoints(s.pos, col, s.count, want) };
            this.cache.set(s.id, c);
        }
        return c.clusters;
    }

    /**
     * This frame's lights: `lights`, the scene's Lights ({ at, color,
     * intensity, distance, decay, fogGlow, shadows... }), and `sources`, what
     * emits ({ id, pos, col (rgb, linear, or null), count, strips, weight,
     * rows, level, matrixWorld, unit, p, object }). Writes the list; returns
     * { rows, footage (whether any lands on footage), shadows (what casts:
     * LightShadows.place's) }. `place(point)`: puts a light's place right
     * (in front of the surface it is seen over: surfaceFit.js inFront).
     */
    update(lights, sources, slotsMax, place = null) {
        const on = sources.map((s) => ({
            ...s,
            // How strong it is: its glow (or not), its Intensity, faded as it is.
            strength: Math.max(0, fin(s.level, 1)) * Math.max(0, fin(s.p.emitIntensity, 1)) * Math.max(0, Math.min(1, fin(s.p.opacity, 1))),
        })).filter((s) => (s.rows ? s.rows.length : s.count) > 0 && s.strength > 0);
        // Shadows: the Lights' that ask, then the strongest emitters'; a line's from up to three places along it.
        const shadows = [];
        const slotOf = new Map();
        lights.forEach((l) => {
            if (!l.shadows || shadows.length >= slotsMax) return;
            slotOf.set(l, shadows.length);
            shadows.push({ at: l.at, size: l.size, softness: l.softness, bias: l.bias, dark: l.shadowOpacity, unit: l.unit });
        });
        on.forEach((s) => {
            const reach = Math.max(1e-3, fin(s.p.emitReach, 1.5)) * s.unit;
            s.want = s.rows ? s.rows.length : s.strips ? lineRows(lineLength(s.pos, s.strips) * s.matrixWorld.getMaxScaleOnAxis(), reach, s.strips.length) : CLOUD_ROWS;
        });
        const fair = on.reduce((n, s) => n + s.want, lights.length);
        const k = fair > BUDGET ? BUDGET / fair : 1;
        const rows = [];
        this.fogRows = [];
        const V = (p, m) => { const q = new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(m); return place ? place(q) : q; };
        lights.forEach((l) => {
            const color = [l.color.r, l.color.g, l.color.b];
            const row = {
                a: l.at, b: l.at, color, strength: l.intensity, reach: l.distance, falloff: l.decay, size: 0, owner: 0, footage: true, slot: slotOf.has(l) ? slotOf.get(l) : -1,
            };
            rows.push(row);
            this.fogRows.push({ ...row, strength: l.intensity * (l.fogGlow ?? 1), unit: l.unit });
        });
        const casters = on.filter((s) => s.p.emitShadows).sort((a, b) => b.strength - a.strength);
        let free = slotsMax - shadows.length;
        const share = new Map();
        casters.forEach((s) => { if (free > 0) { share.set(s, 1); free--; } });
        casters.forEach((s) => { if (free > 0 && s.strips && share.has(s)) { const more = Math.min(2, free); share.set(s, 1 + more); free -= more; } });
        on.forEach((s) => {
            const p = s.p;
            const scale = s.matrixWorld.getMaxScaleOnAxis();
            const want = Math.max(1, Math.round(s.want * k));
            const parts = this.gather(s, want);
            if (!parts.length) return;
            if (p.emitColorMode === 'solid') this.c.set(p.emitColor || '#ffd9a0');
            const reach = Math.max(1e-3, fin(p.emitReach, 1.5)) * s.unit;
            const falloff = Math.max(0, fin(p.emitFalloff, 2));
            const owner = this.owner(s.id, p.emitSelf === true).n;
            const mine = parts.map((q) => {
                // Solid: the one colour, as bright there as its glow is (a line's, weighted along it).
                const w = p.emitColorMode === 'solid' && s.strips ? q.color[0] : 1;
                const a = V(q.a || q.at, s.matrixWorld);
                return {
                    a,
                    b: q.b ? V(q.b, s.matrixWorld) : a,
                    color: p.emitColorMode === 'solid' ? [this.c.r * w, this.c.g * w, this.c.b * w] : q.color,
                    strength: s.strength * q.share,
                    reach,
                    falloff,
                    size: (q.size || 0) * scale,
                    owner,
                    footage: p.emitOnHidden !== false,
                    tint: Math.max(0, fin(p.emitTint, 1)),
                    slot: -1,
                };
            });
            // Its shadows, each from the middle of its part of it.
            const n = Math.min(share.get(s) || 0, mine.length);
            for (let j = 0; j < n; j++) {
                const from = Math.floor((j * mine.length) / n);
                const to = Math.floor(((j + 1) * mine.length) / n);
                const at = new THREE.Vector3();
                let w = 0;
                for (let i = from; i < to; i++) {
                    const g = mine[i].strength * (mine[i].color[0] + mine[i].color[1] + mine[i].color[2]) + 1e-9;
                    at.addScaledVector(mine[i].a, g * 0.5).addScaledVector(mine[i].b, g * 0.5);
                    w += g;
                }
                at.divideScalar(w);
                for (let i = from; i < to; i++) mine[i].slot = shadows.length;
                shadows.push({
                    at, size: 512, softness: Math.max(0, fin(p.emitSoft, 3)), bias: -0.0005, dark: 0, unit: s.unit, without: s.object,
                });
            }
            mine.forEach((r) => rows.push(r));
            // The fog's: the same light in fewer pieces.
            const f = Math.max(1, Math.ceil(mine.length / Math.max(1, Math.floor(FOG_ROWS / on.length))));
            for (let i = 0; i < mine.length; i += f) {
                const run = mine.slice(i, i + f);
                const sum = run.reduce((x, r) => x + r.strength, 0);
                if (!(sum > 0)) continue;
                const color = [0, 1, 2].map((q) => run.reduce((x, r) => x + r.color[q] * r.strength, 0) / sum);
                if (s.strips) this.fogRows.push({ ...run[0], b: run[run.length - 1].b, color, strength: sum, unit: s.unit });
                else run.forEach((r) => this.fogRows.push({ ...r, unit: s.unit }));
            }
        });
        writeLights(rows);
        if (rows.length) this.any = true;
        const ids = new Set(on.map((s) => s.id));
        Array.from(this.cache.keys()).forEach((id) => { if (!ids.has(id)) this.cache.delete(id); });
        return { rows: rows.length, footage: rows.some((r) => r.footage), shadows };
    }

    dispose() { writeLights([]); this.cache.clear(); this.owners.clear(); }
}

export { MAX_ROWS };
