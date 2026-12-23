// A Lit area (schema 'area'): a real surface in a depth take's footage that
// takes the scene's light. Clicked once in the picture (engine/sceneFitTool.js,
// kind 'area'); what of the picture is that surface, and where it is, comes
// from each frame's depth (engine/litRegion.js), so there is no plane to line
// up and nothing of it depends on the camera's solve.
//
// Each frame it is a sheet over the surface: its patch, smoothed over a few
// frames, as a mesh in that frame's camera, and its region as a soft mask over
// it. The light on it is a glow catcher's (engine/glowCatcher.js, its AREA),
// matte, water, wet or metal as its Surface says. It hides nothing.
//
// The clicked frame is found at once; the rest of the take in the background,
// out from there both ways (a few seconds, once; again when what finds it
// changes). An export waits for it.

import * as THREE from 'three';
import { makeGlowCatcher } from './glowCatcher';
import {
    growRegion, nextRegion, patchAt, pack, addBits,
} from './litRegion';

const STEP = 2; // the depth's pixels a cell, each way
const NX = 40; // the sheet's squares
const NY = 24;
const SOFT = 2; // frames either way its edge is averaged over
const EASE = 6; // and its patch (one sigma)

const fin = (v, d) => (Number.isFinite(v) ? v : d);

export default class LitAreaAdapter {
    constructor(obj, parent, ctx = {}) {
        this.isArea = true;
        this.ctx = ctx;
        this.group = new THREE.Group();
        this.object = this.group;
        this.group.userData.objectId = obj.id;
        parent.add(this.group);
        this.model = { op: { castShadow: false } };
        this.op = {};
        const n = (NX + 1) * (NY + 1);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage));
        const idx = [];
        for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i; idx.push(a, a + 1, a + NX + 1, a + 1, a + NX + 2, a + NX + 1); }
        geo.setIndex(idx);
        this.geo = geo;
        this.glow = makeGlowCatcher(geo, { area: true });
        this.group.add(this.glow);
        // Where it is, while it is selected (never in a render).
        this.edge = new THREE.Mesh(geo, new THREE.ShaderMaterial({
            uniforms: { ...this.glow.areaUniforms },
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
            fragmentShader: `uniform sampler2D tMask; uniform float uEdge; varying vec2 vUv;
                void main() {
                    float m = texture2D(tMask, vUv).r - uEdge;
                    float w = max(fwidth(m), 1e-4) * 1.4;
                    float line = 1.0 - smoothstep(0.0, w, abs(m - 0.5));
                    float a = max(line * 0.95, step(0.5, m) * 0.1);
                    if (a < 0.01) discard;
                    gl_FragColor = vec4(0.5, 0.89, 1.0, a);
                }`,
            transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, extensions: { derivatives: true },
        }));
        this.edge.userData.handle = true;
        this.edge.renderOrder = 998;
        this.edge.frustumCulled = false;
        this.edge.raycast = () => {};
        this.edge.visible = false;
        this.group.add(this.edge);
        this.frames = null; // by depth frame: { bits, m } (null: not there)
        this.key = null;
        this.shown = null;
        this.now = null;
        this.state = 'none'; // none | finding | ready | lost
        this.done = 0;
    }

    sync(obj, p) {
        this.op = p;
        this.group.userData.objectId = obj.id;
        const rig = this.ctx.rig?.();
        this.group.visible = p.visible !== false && !!rig?.isDepth;
        this.now = null;
        if (!this.group.visible || !rig.codes || !rig.pack?.table) { this.hide(); return; }
        const key = [rig.take, rig.lens, rig.amount ?? 1, p.areaU, p.areaV, p.areaF, fin(p.areaBand, 0.14), fin(p.areaFar, 0)].join('|');
        if (key !== this.key) { this.key = key; this.find(rig, key); }
        this.place(rig, p);
    }

    hide() { this.glow.visible = false; this.edge.visible = false; }

    // ---- Finding it ------------------------------------------------------------------

    gridFor(rig, codes) {
        const { W, H } = rig;
        const gw = Math.ceil(W / STEP);
        const gh = Math.ceil(H / STEP);
        const table = rig.pack.table;
        // (Past its "Stop at" nothing is it.)
        const far = fin(this.op.areaFar, 0);
        const sky = far > 0 ? Math.min(far, rig.skyDepth()) : rig.skyDepth();
        const amount = rig.amount ?? 1;
        const d = new Float32Array(gw * gh);
        for (let y = 0; y < gh; y++) {
            const row = Math.min(H - 1, y * STEP) * W;
            for (let x = 0; x < gw; x++) {
                const z = rig.shaped(table[codes[row + Math.min(W - 1, x * STEP)]], amount);
                d[y * gw + x] = z > 0 && z < sky ? 1 / z : 0;
            }
        }
        return { d, gw, gh };
    }

    /** A cell's ray through the lens (row 0 the top). */
    rayOf(rig) {
        const I = rig.intrinsics();
        const { W, H } = rig;
        return {
            x0: ((0.5 / W) * I.width - I.cx) / I.fx, dx: ((STEP / W) * I.width) / I.fx,
            y0: -((0.5 / H) * I.height - I.cy) / I.fy, dy: -((STEP / H) * I.height) / I.fy,
        };
    }

    find(rig, key) {
        const p = this.op;
        const n = rig.track?.frame_count || rig.pack.frameCount;
        const from = Math.max(0, Math.min(n - 1, Math.round(fin(p.areaF, 0))));
        const band = Math.max(0.005, fin(p.areaBand, 0.14));
        const ray = this.rayOf(rig);
        this.ray = ray;
        const frames = new Array(n);
        this.gw = Math.ceil(rig.W / STEP);
        this.gh = Math.ceil(rig.H / STEP);
        this.state = 'finding';
        this.done = 0;
        this.shown = null;
        const stale = () => this.disposed || this.key !== key || rig.disposed;
        this.busy = (async () => {
            const first = await rig.pack.ensure(from);
            if (stale() || !first) return;
            const g = this.gridFor(rig, first);
            const cx = Math.max(0, Math.min(g.gw - 1, Math.floor(fin(p.areaU, 0.5) * g.gw)));
            const cy = Math.max(0, Math.min(g.gh - 1, Math.floor(fin(p.areaV, 0.5) * g.gh)));
            const start = growRegion(g, ray, [cy * g.gw + cx], { band });
            if (!start) { this.frames = null; this.state = 'lost'; this.ctx.changed?.(); return; }
            frames[from] = { bits: pack(start.mask), m: start.m, n: start.idx.length };
            this.frames = frames;
            this.ctx.changed?.();
            for (const way of [1, -1]) {
                let was = start;
                for (let f = from + way; f >= 0 && f < n; f += way) {
                    // eslint-disable-next-line no-await-in-loop
                    const codes = await rig.pack.ensure(f);
                    if (stale()) return;
                    if (codes) {
                        const next = nextRegion(this.gridFor(rig, codes), ray, was, band);
                        if (!next) break;
                        frames[f] = { bits: pack(next.mask), m: next.m, n: next.idx.length };
                        was = next;
                    }
                    this.done++;
                    // A breath between frames, so the editor keeps drawing.
                    // eslint-disable-next-line no-await-in-loop
                    if (this.done % 3 === 0) await new Promise((r) => setTimeout(r, 0));
                }
            }
            this.state = 'ready';
            this.shown = null;
            this.ctx.changed?.();
        })().catch(() => { if (!stale()) this.state = 'lost'; });
    }

    /**
     * How bright the footage is where it is, now: { lo, hi }, the darkest and
     * brightest of nearly all of it (0..1, as the eye takes it), or null. For
     * leaving out what is much brighter than it (a lit beam its depth runs into).
     */
    brightness(footage) {
        const rig = this.ctx.rig?.();
        const q = this.frames?.[rig?.frame];
        const img = footage?.image;
        if (!q || !img) return null;
        const w = 160;
        const h = 90;
        const c = this.canvas || (this.canvas = document.createElement('canvas'));
        c.width = w;
        c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true });
        try { g.drawImage(img, 0, 0, w, h); } catch (e) { return null; }
        const px = g.getImageData(0, 0, w, h).data;
        const mask = new Uint8Array(this.gw * this.gh);
        addBits(q.bits, mask, 1);
        const ys = [];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (!mask[Math.floor(((y + 0.5) / h) * this.gh) * this.gw + Math.floor(((x + 0.5) / w) * this.gw)]) continue;
                const o = (y * w + x) * 4;
                const lin = (v) => (v / 255) ** 2.2;
                ys.push(Math.sqrt(0.2126 * lin(px[o]) + 0.7152 * lin(px[o + 1]) + 0.0722 * lin(px[o + 2])));
            }
        }
        if (ys.length < 20) return null;
        ys.sort((a, b) => a - b);
        const at = (k) => ys[Math.floor(k * (ys.length - 1))];
        return { lo: at(0.02), mid: at(0.5), hi: at(0.75) };
    }

    /** Once it is found through the take (an export, before it draws). */
    ready() { return this.busy || Promise.resolve(); }

    // ---- Each frame ------------------------------------------------------------------

    /** Its patch at frame `f`: a line through those about it, near ones counting most. */
    patchNow(f) {
        const F = this.frames;
        let s0 = 0; let s1 = 0; let s2 = 0;
        const a = [0, 0, 0, 0, 0, 0];
        const b = [0, 0, 0, 0, 0, 0];
        for (let k = -3 * EASE; k <= 3 * EASE; k++) {
            const q = F[f + k];
            if (!q) continue;
            const w = Math.exp((-k * k) / (2 * EASE * EASE));
            s0 += w; s1 += w * k; s2 += w * k * k;
            for (let i = 0; i < 6; i++) { a[i] += w * q.m[i]; b[i] += w * k * q.m[i]; }
        }
        if (!s0) return null;
        const det = s0 * s2 - s1 * s1;
        return a.map((x, i) => (det > 1e-6 ? (x * s2 - b[i] * s1) / det : x / s0));
    }

    place(rig, p) {
        const F = this.frames;
        const f = rig.frame;
        if (!F || !F[f]) { this.hide(); return; }
        const cg = rig.camGroup;
        this.group.position.copy(cg.position);
        this.group.quaternion.copy(cg.quaternion);
        const id = `${this.key}|${f}|${this.state}`;
        if (this.shown !== id) {
            this.shown = id;
            const { gw, gh, ray } = this;
            const n = gw * gh;
            if (!this.sum || this.sum.length !== n) {
                this.sum = new Float32Array(n);
                this.pix = new Uint8Array(n);
                this.tex?.dispose();
                this.tex = new THREE.DataTexture(this.pix, gw, gh, THREE.RedFormat, THREE.UnsignedByteType);
                this.tex.minFilter = THREE.LinearFilter;
                this.tex.magFilter = THREE.LinearFilter;
                this.tex.unpackAlignment = 1;
            }
            const { sum, pix } = this;
            sum.fill(0);
            let all = 0;
            for (let k = -SOFT; k <= SOFT; k++) { const q = F[f + k]; if (q) { const w = SOFT + 1 - Math.abs(k); addBits(q.bits, sum, w); all += w; } }
            // Averaged across its neighbours too (a cell is a few pixels of the picture), and where it reaches noted.
            let x0 = gw; let x1 = -1; let y0 = gh; let y1 = -1;
            for (let y = 0; y < gh; y++) {
                const up = y > 0 ? -gw : 0;
                const dn = y + 1 < gh ? gw : 0;
                for (let x = 0; x < gw; x++) {
                    const i = y * gw + x;
                    const l = x > 0 ? -1 : 0;
                    const r = x + 1 < gw ? 1 : 0;
                    const v = (4 * sum[i] + 2 * (sum[i + l] + sum[i + r] + sum[i + up] + sum[i + dn]) + sum[i + up + l] + sum[i + up + r] + sum[i + dn + l] + sum[i + dn + r]) / (16 * all);
                    pix[i] = Math.round(v * 255);
                    if (v > 0.02) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
                }
            }
            this.tex.needsUpdate = true;
            const m = this.patchNow(f);
            this.m = m;
            if (!m || x1 < 0) { this.hide(); this.shown = null; return; }
            x0 = Math.max(0, x0 - 3); y0 = Math.max(0, y0 - 3); x1 = Math.min(gw - 1, x1 + 3); y1 = Math.min(gh - 1, y1 + 3);
            const pos = this.geo.getAttribute('position');
            const nor = this.geo.getAttribute('normal');
            const uv = this.geo.getAttribute('uv');
            // Past its own edge the patch may run off to nowhere: held between what it is where the surface is.
            let lo = Infinity; let hi = 0;
            for (let i = 0; i < n; i += 7) if (pix[i] > 128) { const d = patchAt(m, ray.x0 + ray.dx * (i % gw), ray.y0 + ray.dy * ((i / gw) | 0)); if (d < lo) lo = d; if (d > hi) hi = d; }
            lo = Math.max(1e-5, lo * 0.8); hi = Math.max(lo * 1.0001, hi * 1.25);
            for (let j = 0, o = 0; j <= NY; j++) {
                for (let i = 0; i <= NX; i++, o++) {
                    const cx = x0 + ((x1 - x0) * i) / NX;
                    const cy = y0 + ((y1 - y0) * j) / NY;
                    const x = ray.x0 + ray.dx * cx;
                    const y = ray.y0 + ray.dy * cy;
                    const d = Math.max(lo, Math.min(hi, patchAt(m, x, y)));
                    pos.setXYZ(o, x / d, y / d, -1 / d);
                    // The plane it lies along there: v . p = 1 (surfaceFit.js), v its facing.
                    const gx = m[1] + 2 * m[3] * x + m[4] * y;
                    const gy = m[2] + m[4] * x + 2 * m[5] * y;
                    const vz = -(patchAt(m, x, y) - x * gx - y * gy);
                    const l = Math.hypot(gx, gy, vz) || 1;
                    nor.setXYZ(o, gx / l, gy / l, vz / l);
                    uv.setXY(o, (cx + 0.5) / gw, (cy + 0.5) / gh);
                }
            }
            pos.needsUpdate = true; nor.needsUpdate = true; uv.needsUpdate = true;
        }
        const u = this.glow.areaUniforms;
        u.tMask.value = this.tex;
        // Let out or drawn in, as a shift of where in its soft edge it is cut.
        u.uEdge.value = Math.max(-0.45, Math.min(0.45, -fin(p.areaGrow, 0) * 0.09));
        u.uSoft.value = Math.max(0.02, fin(p.areaSoft, 0.35));
        u.uDark.value = Math.max(0, fin(p.areaDark, 0));
        u.uBright.value = fin(p.areaBright, 1);
        this.now = this.m;
    }

    /** It, as what keeps in front of real surfaces reads one (surfaceFit.js seenOver): only once placed this frame. */
    surfaceNow(rig) {
        if (!this.now) return null;
        const { m, ray, gw, gh, pix } = this;
        const cam = rig.camGroup.matrixWorld;
        return {
            cam,
            inv: cam.clone().invert(),
            over: (q) => {
                if (q.z >= -1e-3) return null;
                const x = q.x / -q.z;
                const y = q.y / -q.z;
                const cx = Math.round((x - ray.x0) / ray.dx);
                const cy = Math.round((y - ray.y0) / ray.dy);
                if (cx < 0 || cy < 0 || cx >= gw || cy >= gh || pix[cy * gw + cx] < 100) return null;
                const d = patchAt(m, x, y);
                if (!(d > 0)) return null;
                const gx = m[1] + 2 * m[3] * x + m[4] * y;
                const gy = m[2] + m[4] * x + 2 * m[5] * y;
                return { L: -q.z * d, slope: Math.hypot(gx, gy, d - x * gx - y * gy) };
            },
        };
    }

    /** From the engine each frame: whether any light lands on footage now, and (then) `ctx` { time, unit, footage }. */
    setGlowCatch(on, ctx = null) {
        this.glow.visible = !!on && this.group.visible && !!this.now && this.op.catchGlow !== false;
        if (!this.glow.visible || !ctx) return;
        this.glow.answer(this.op, ctx);
        this.glow.areaUniforms.tFootage.value = ctx.footage || null;
    }

    update(dt, f) { this.edge.visible = !!this.selected && !f.exporting && !!this.now && this.group.visible && this.op.showGuide !== false; }

    /** What the inspector says about it. */
    status() {
        const rig = this.ctx.rig?.();
        const n = rig?.track?.frame_count || 0;
        const here = this.frames?.[rig?.frame];
        return { state: this.state, done: n > 1 ? this.done / (n - 1) : 0, here: !!here, share: here ? here.n / (this.gw * this.gh) : 0 };
    }

    dispose() {
        this.disposed = true;
        this.glow.material.dispose();
        this.edge.material.dispose();
        this.geo.dispose();
        this.tex?.dispose();
        this.group.removeFromParent();
    }
}
