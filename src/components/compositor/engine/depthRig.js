// A depth take in the compositor: footage with depth for every frame
// (backend/vidtrack/depth_take.py) instead of a scan. Stands in for a
// TakeRig - the engine asks the same things of it (its track, its parts,
// which layer they are on, a bounding sphere to frame) - and draws:
//
//   points    each pixel of the depth grid at its depth, coloured from the
//             footage under it, so from the take's own camera they are the
//             picture, and from anywhere else the scene in 3D. Unprojected
//             on the CPU each frame into a plain array, the way a scan's
//             cloud rests, so everything a scan's points do works on them
//             unchanged: the spectrum pulse, flow, wisps, emission, windows
//             punching them out, the points-only glow.
//   surface   the depth as a mesh (every second pixel, torn where depth
//             jumps): what hides things placed behind the real scene (the
//             Take's "Hide behind scan"), catches the sun's shadows and the
//             glow of emissive points (as a scan's surface does: unless the
//             Take says not), what windows and text that hide behind the
//             scan test against, and what geometry is fitted to (fitGrid,
//             engine/sceneFit.js: stand-ins on the real ground and walls).
//   map       the frame's depth as a float texture, for the Depth map layer
//             (depthMapLayer.js).
//
// Each frame's depth is in that frame's camera; the track (solved from the
// footage and the depth, backend/vidtrack/depth_track.py) says where that
// camera was in the take's world. The points are put there - unprojected
// through the frame's camera into the world - so the scene stays put and
// the camera moves through it, and from the camera they still sit exactly
// on the footage. A take solved still (depth_take.py --still) has its
// camera at the origin throughout. The camera is held at each depth frame's
// pose, not eased between them, as the footage is held at each frame: the
// two step together. The lens is the track's, times the Take's focal
// scale; the engine gives the camera the same.
//
// One frame's points are what that camera saw: a cone in front of it,
// which sweeps round as the camera turns, so in edit mode (a free camera,
// placing things) the points are the whole take instead (worldCloud): a
// frame every half second, each through its own camera, as one still cloud
// the solved camera moves through.

import * as THREE from 'three';
import { LAYER, punchByWindows } from '../../../lib/scanAssets/windows';
import { applyCloudReactivity } from '../../../lib/audioScene';
import { takeBase } from './media';
import {
    gradeUniforms, hookGrade, setGradeUniforms, disposeGrade,
} from '../../../lib/pictureGrade';
import { catchOnce, CATCH_BIT, CATCH_ORDER, makeGlowCatcher } from './glowCatcher';
import Wisps from './wisps';
import ParticleFlow from './particleFlow';
import DepthPack from './depthPack';
import { medianDepth } from './depthCodec';
import { DEPTH_SCALE_GLSL, paletteTexture } from './depthPalettes';
import { strandCentres } from './flowField';

const D2R = Math.PI / 180;
const SURF_STEP = 2; // the surface takes every second pixel each way
const SURF_TEAR = 0.08; // a quad whose corners differ by more than this (relative) is a jump in depth, not a surface

const WORLD_POINTS = 1200000; // edit mode's whole-take cloud, at most
const WORLD_STEP_S = 0.5; // a frame of it every half second of the take
const WORLD_EDGE = 0.06; // points whose neighbours' depths jump more than this (relative) are left out of it
const SKY = 0.97; // and so are those at the depth's ceiling (sky): no surface there
const WORLD_REACH = 4; // and those past this many times the take's typical depth: mostly sky, and far too uncertain to hold still

const PULSE_DIRS = {
    up: [0, 1, 0], down: [0, -1, 0], right: [1, 0, 0], left: [-1, 0, 0], toward: [0, 0, 1], away: [0, 0, -1],
};

/** A seeded shuffle of 0..n-1, so any first k points are a fair sample of the frame. */
function permutation(n, seed = 0x2545f491) {
    let a = seed >>> 0;
    const rand = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const p = new Uint32Array(n);
    for (let i = 0; i < n; i++) p[i] = i;
    for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    return p;
}

// sRGB byte -> linear, for colours read off the footage on the CPU.
const SRGB_LINEAR = new Float32Array(256).map((_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

const POINT_HEAD = /* glsl */ `
${DEPTH_SCALE_GLSL}
attribute vec2 aUv;
attribute float aCut;
uniform sampler2D uFootage;
uniform float uHasFootage;
uniform float uColorMode;
uniform vec3 uSolid;
uniform sampler2D uPalette;
uniform vec3 uRange;
uniform vec2 uCut;
uniform mat4 uToCam;
`;

export class DepthRig {
    constructor(take, root, onChange) {
        this.take = take;
        this.root = root;
        this.onChange = onChange;
        this.isDepth = true;
        this.pointsType = 'depthPoints';
        this.track = null;
        this.status = 'loading';
        this.disposed = false;
        this.mesh = null; // no scan mesh: the engine's mesh paths leave a depth take alone

        // The camera of the depth frame shown, where the track puts it: the
        // surface (built in the camera's frame) hangs off it.
        this.camGroup = new THREE.Group();
        root.add(this.camGroup);
        // The points and wisps, in the take's world, moved by the Points' offset.
        this.overlay = new THREE.Group();
        root.add(this.overlay);
        this.toWorld = new THREE.Matrix4(); // the points' camera (swollen) -> the take's world
        this._swell = new THREE.Vector3(1, 1, 1);

        this.frame = -1; // the depth frame the arrays below hold
        this.codes = null;
        this.lens = 1;
        this.palette = {};
        // The Depth points' own grade (the video's, on what they draw).
        this.pointGrade = gradeUniforms();
        this.pointUniforms = {
            uFootage: { value: null },
            uHasFootage: { value: 0 },
            uColorMode: { value: 0 },
            uSolid: { value: new THREE.Color() },
            uPalette: { value: null },
            uRange: { value: new THREE.Vector3(1, 100, 0) },
            uCut: { value: new THREE.Vector2(0, 0) },
            uToCam: { value: new THREE.Matrix4() }, // the take's world -> the points' camera, for their depth
        };
        this.load();
    }

    async load() {
        const dir = takeBase(this.take).replace(/[^/]+$/, '');
        try {
            this.pack = new DepthPack(dir, () => { if (!this.disposed) this.onChange?.(); });
            const [track] = await Promise.all([
                fetch(`${dir}track.json`).then((r) => (r.ok ? r.json() : null)),
                this.pack.loaded,
            ]);
            if (this.disposed) return;
            const meta = this.pack.meta;
            this.meta = meta;
            this.W = meta.width;
            this.H = meta.height;
            this.N = this.W * this.H;
            this.zMed = medianDepth(meta);
            this.ceiling = this.pack.table.reduce((a, b) => (b > a ? b : a), 0);
            this.zRange = this.autoRange();
            // A track always comes with a depth take; without one, a still camera with the pack's lens.
            this.track = track || {
                fps: meta.fps, frame_count: meta.frame_count, solved_count: meta.frame_count,
                intrinsics: meta.intrinsics,
                frames: Array.from({ length: meta.frame_count }, (_, i) => ({
                    i, t: i / meta.fps, p: [0, 0, 0], q: [0, 0, 0, 1], solved: true,
                })),
            };
            this.build();
            this.status = 'ready';
        } catch (e) {
            this.status = `failed: ${e.message}`;
        }
        this.onChange?.();
    }

    /**
     * Near and far for colouring depth when nothing says otherwise: the
     * take's typical nearest and farthest (the median over its frames of
     * each frame's own), so one odd frame doesn't squash the rest.
     */
    autoRange() {
        const f = this.meta.frames || [];
        const med = (k) => {
            const v = f.map((x) => x[k]).filter(Number.isFinite).sort((a, b) => a - b);
            return v.length ? v[v.length >> 1] : null;
        };
        if (this.meta.quantity !== 'depth') {
            // Disparity: the table's depth runs the other way.
            const t = this.pack.table;
            return [t[t.length - 1], this.zMed * 20];
        }
        const near = med(0) ?? this.meta.range.min;
        const far = Math.max(near * 1.5, med(2) ?? this.meta.range.max);
        return [near, far];
    }

    build() {
        const { N, W, H } = this;
        this.perm = permutation(N);
        // Where each point (in shuffled order) is in the frame: the
        // footage's uv (flipY, as VideoTexture uploads it), and its grid pixel.
        const uv = new Float32Array(N * 2);
        for (let k = 0; k < N; k++) {
            const g = this.perm[k];
            const gx = g % W;
            const gy = (g / W) | 0;
            uv[k * 2] = (gx + 0.5) / W;
            uv[k * 2 + 1] = 1 - (gy + 0.5) / H;
        }
        this.rays = new Float32Array(N * 2);
        this.base = new Float32Array(N * 3); // points at rest, this frame
        this.colors = null; // linear rgb read off the footage, when wisps or emission want them
        this.cut = new Float32Array(N);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('aUv', new THREE.BufferAttribute(uv, 2));
        geo.setAttribute('aCut', new THREE.BufferAttribute(this.cut, 1).setUsage(THREE.DynamicDrawUsage));
        geo.setDrawRange(0, 0);
        const mat = new THREE.PointsMaterial({ transparent: true, vertexColors: true });
        const uniforms = this.pointUniforms;
        mat.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, uniforms);
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', `#include <common>\n${POINT_HEAD}`)
                .replace('#include <color_vertex>', `
                    if (uColorMode < 0.5) vColor = uHasFootage > 0.5 ? texture2D(uFootage, aUv).rgb : vec3(0.85);
                    else if (uColorMode < 1.5) vColor = uSolid;
                    else {
                        float dd = depthAlong(-(uToCam * vec4(position, 1.0)).z, uRange.x, uRange.y, uRange.z);
                        vColor = texture2D(uPalette, vec2(clamp(1.0 - dd, 0.0, 1.0), 0.5)).rgb;
                    }`)
                // Points cut by edge or distance: off screen and of no size.
                .replace('#include <fog_vertex>', `#include <fog_vertex>
                    {
                        float zz = -(uToCam * vec4(position, 1.0)).z;
                        if (aCut > 0.5 || (uCut.x > 0.0 && zz < uCut.x) || (uCut.y > 0.0 && zz > uCut.y)) {
                            gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
                            gl_PointSize = 0.0;
                        }
                    }`);
        };
        mat.customProgramCacheKey = () => 'depthPoints';
        this.cloud = new THREE.Points(geo, mat);
        this.cloud.frustumCulled = false;
        this.cloud.visible = false;
        this.overlay.add(this.cloud);
        this.cloudReact = {
            base: this.base, dirs: null, dists: null, freqIndex: null, key: null, dirty: false,
        };
        this.flow = new ParticleFlow();
        this.flow.attach(geo, this.base, N, false);
        this.flow.hook(mat, false);
        punchByWindows(mat);
        hookGrade(mat, this.pointGrade);
        this.wisps = new Wisps();
        this.overlay.add(this.wisps.object);

        this.buildSurface();
    }

    buildSurface() {
        const { W, H } = this;
        const sw = Math.ceil(W / SURF_STEP);
        const sh = Math.ceil(H / SURF_STEP);
        this.surf = {
            sw, sh,
            frame: -1, key: null,
            pos: new Float32Array(sw * sh * 3),
            nrm: new Float32Array(sw * sh * 3),
            index: new Uint32Array((sw - 1) * (sh - 1) * 6),
            z: new Float32Array(sw * sh),
        };
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(this.surf.pos, 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('normal', new THREE.BufferAttribute(this.surf.nrm, 3).setUsage(THREE.DynamicDrawUsage));
        geo.setIndex(new THREE.BufferAttribute(this.surf.index, 1).setUsage(THREE.DynamicDrawUsage));
        geo.setDrawRange(0, 0);
        this.surfGeo = geo;
        this.occluder = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
        this.occluder.frustumCulled = false;
        this.occluder.renderOrder = -1;
        this.occluder.visible = false;
        this.camGroup.add(this.occluder);
        // The same surface, never torn: what hides objects drawn at depth
        // (Engine.drawAtDepth). Where depth jumps it bridges the near thing to
        // what is behind, so nothing at a middle depth shows through the gap
        // around a branch or an edge. Its quads are all of them, made once;
        // only the positions it shares change.
        const all = new Uint32Array((sw - 1) * (sh - 1) * 6);
        let m = 0;
        for (let j = 0; j < sh - 1; j++) {
            for (let i = 0; i < sw - 1; i++) {
                const a = j * sw + i;
                all[m++] = a; all[m++] = a + sw; all[m++] = a + 1;
                all[m++] = a + 1; all[m++] = a + sw; all[m++] = a + sw + 1;
            }
        }
        const solidGeo = new THREE.BufferGeometry();
        solidGeo.setAttribute('position', geo.getAttribute('position'));
        solidGeo.setIndex(new THREE.BufferAttribute(all, 1));
        this.solidOccluder = new THREE.Mesh(solidGeo, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
        this.solidOccluder.frustumCulled = false;
        this.solidOccluder.renderOrder = -1;
        this.solidOccluder.visible = false;
        this.camGroup.add(this.solidOccluder);
        this.catcher = new THREE.Mesh(geo, catchOnce(new THREE.ShadowMaterial({
            transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, side: THREE.DoubleSide,
        }), CATCH_BIT.shadow));
        this.catcher.receiveShadow = true;
        this.catcher.frustumCulled = false;
        this.catcher.visible = false;
        // After stand-ins' catchers: where geometry has
        // been fitted to the scene, its clean surface takes the shadow and
        // glow, and the depth's noisy one only catches what it doesn't cover.
        this.catcher.renderOrder = CATCH_ORDER.shadowUnder;
        this.camGroup.add(this.catcher);
        // The scene's light on the real scene (engine/glowCatcher.js).
        this.glowCatcher = makeGlowCatcher(geo, { under: true });
        this.camGroup.add(this.glowCatcher);
    }

    get duration() { return this.track ? this.track.frame_count / this.track.fps : 0; }

    /** Where the depth is, roughly: in front of the camera, as it is now, at the take's typical distance. */
    get sphere() {
        if (!this.meta) return null;
        if (!this._sphere) this._sphere = new THREE.Sphere(new THREE.Vector3(), this.zMed * 0.6);
        this._sphere.center.set(0, 0, -this.zMed).applyQuaternion(this.camGroup.quaternion).add(this.camGroup.position);
        return this._sphere;
    }

    /**
     * Roughly where the ground is in this frame (for standing a model on
     * it): low among a fair sample of the depth's points, in the points' frame.
     */
    get floorY() {
        if (!this.codes || !this.rays) return null;
        const m = Math.min(this.N, 6000);
        const ys = new Float32Array(m);
        const table = this.pack.table;
        const e = this.toWorld.elements;
        for (let k = 0; k < m; k++) {
            const z = this.shaped(table[this.codes[this.perm[k]]], this.amount ?? 1);
            ys[k] = e[1] * this.rays[k * 2] * z + e[5] * this.rays[k * 2 + 1] * z - e[9] * z + e[13];
        }
        ys.sort();
        return ys[Math.floor(m * 0.03)] + this.overlay.position.y;
    }

    /** The lens the camera and the points share: the track's, focal times `k`. */
    intrinsics(k = this.lens) {
        const i = this.track?.intrinsics;
        if (!i) return null;
        if (k === 1) return i;
        return {
            ...i, fx: i.fx * k, fy: i.fy * k, fov_y_deg: 2 * Math.atan(i.height / (2 * i.fy * k)) / D2R,
        };
    }

    /** The camera that saw depth frame `f`, as the track has it. */
    poseOf(f) {
        const fr = this.track?.frames?.[f];
        if (!fr) return null;
        return {
            pos: new THREE.Vector3(fr.p[0], fr.p[1], fr.p[2]),
            quat: new THREE.Quaternion(fr.q[0], fr.q[1], fr.q[2], fr.q[3]),
            solved: fr.solved !== false,
        };
    }

    /** The camera at `time` seconds into the take: held at each frame's, as the footage is. */
    poseAt(time) {
        return this.track ? this.poseOf(this.frameAt(time)) : null;
    }

    /** The depth frame shown at `time` seconds into the take. */
    frameAt(time) {
        if (!this.track) return 0;
        const n = this.track.frame_count;
        return Math.max(0, Math.min(n - 1, Math.floor((time || 0) * this.track.fps + 1e-3)));
    }

    /** Wait for the frame shown at `time` (an export, before it draws). */
    async ready(time) {
        await this.pack?.loaded.catch(() => null);
        if (!this.track) return;
        await this.pack.ensure(this.frameAt(time));
    }

    /** Each point's ray through the lens (z = 1), in shuffled order. */
    makeRays() {
        const { W, H, N } = this;
        const I = this.intrinsics();
        const { rays, perm } = this;
        for (let k = 0; k < N; k++) {
            const g = perm[k];
            const u = (((g % W) + 0.5) / W) * I.width;
            const v = ((((g / W) | 0) + 0.5) / H) * I.height;
            rays[k * 2] = (u - I.cx) / I.fx;
            rays[k * 2 + 1] = -(v - I.cy) / I.fy;
        }
        this.raysLens = this.lens;
    }

    /** Depth amount: 1 is as measured; below flattens toward the take's typical depth, above deepens. */
    shaped(z, amount) {
        return amount === 1 ? z : this.zMed * (z / this.zMed) ** amount;
    }

    /** The first n points (shuffled order) at their depth in this frame. */
    unproject(n, P) {
        const {
            codes, rays, base, perm, cut, W, H,
        } = this;
        const table = this.pack.table;
        const amount = Number.isFinite(P.depthAmount) ? Math.max(0, P.depthAmount) : 1;
        const edge = P.edgeCutOn ? Math.max(0.001, P.edgeTolerance || 0.06) : 0;
        // Through this frame's camera (swollen about it) into the world.
        const e = this.toWorld.elements;
        let lo = Infinity;
        let hi = -Infinity;
        for (let k = 0; k < n; k++) {
            const g = perm[k];
            const z = this.shaped(table[codes[g]], amount);
            const x = rays[k * 2] * z;
            const y = rays[k * 2 + 1] * z;
            const wy = e[1] * x + e[5] * y - e[9] * z + e[13];
            base[k * 3] = e[0] * x + e[4] * y - e[8] * z + e[12];
            base[k * 3 + 1] = wy;
            base[k * 3 + 2] = e[2] * x + e[6] * y - e[10] * z + e[14];
            if (wy < lo) lo = wy;
            if (wy > hi) hi = wy;
            if (edge > 0) {
                // A point whose neighbours' depths jump is smeared across an
                // edge (a "flying pixel"): neither the thing in front nor behind.
                const gx = g % W;
                const gy = (g / W) | 0;
                const z0 = table[codes[g]];
                let mx = z0;
                let mn = z0;
                if (gx > 0) { const q = table[codes[g - 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gx < W - 1) { const q = table[codes[g + 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy > 0) { const q = table[codes[g - W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy < H - 1) { const q = table[codes[g + W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                cut[k] = mx / mn - 1 > edge ? 1 : 0;
            }
        }
        const geo = this.cloud.geometry;
        const cutAttr = geo.getAttribute('aCut');
        if (edge > 0 || this.edgeWas > 0) {
            if (edge <= 0) cut.fill(0, 0, n);
            cutAttr.needsUpdate = true;
        }
        this.edgeWas = edge;
        if (Number.isFinite(lo)) this.flow.uniforms.uSimY.value.set(lo, hi);
    }

    /**
     * The footage's colour under each of the first n points, linear, off a
     * small copy of the frame: for wisps and emission, which colour from
     * arrays (the points themselves sample the footage on the GPU).
     */
    readColors(n, tex) {
        const img = tex?.image;
        if (!img) return false;
        const tw = 192;
        const th = Math.max(1, Math.round((tw * this.H) / this.W));
        if (!this.thumb) {
            this.thumb = document.createElement('canvas');
            this.thumb.width = tw;
            this.thumb.height = th;
            this.thumbCtx = this.thumb.getContext('2d', { willReadFrequently: true });
        }
        try {
            this.thumbCtx.drawImage(img, 0, 0, tw, th);
        } catch (e) {
            return false;
        }
        const px = this.thumbCtx.getImageData(0, 0, tw, th).data;
        if (!this.colors) this.colors = new Float32Array(this.N * 3);
        const { colors, perm, W, H } = this;
        for (let k = 0; k < n; k++) {
            const g = perm[k];
            const tx = Math.min(tw - 1, Math.floor((((g % W) + 0.5) / W) * tw));
            const ty = Math.min(th - 1, Math.floor(((((g / W) | 0) + 0.5) / H) * th));
            const o = (ty * tw + tx) * 4;
            colors[k * 3] = SRGB_LINEAR[px[o]];
            colors[k * 3 + 1] = SRGB_LINEAR[px[o + 1]];
            colors[k * 3 + 2] = SRGB_LINEAR[px[o + 2]];
        }
        return true;
    }

    /**
     * The depth as a mesh, for this frame and lens (made once a frame, when
     * something asks: the occluder, the shadow catcher, windows). Quads that
     * straddle a jump in depth are left out, so the surface tears at edges
     * instead of stretching a sheet from the thing in front to what's behind.
     */
    ensureSurface() {
        if (!this.codes || !this.surf) return null;
        const S = this.surf;
        const amount = this.amount ?? 1;
        const key = `${this.frame}|${this.lens}|${amount}`;
        if (S.key === key) return this.surfGeo;
        S.key = key;
        const { W, H } = this;
        const I = this.intrinsics();
        const table = this.pack.table;
        const { sw, sh, pos, nrm, index, z } = S;
        for (let j = 0; j < sh; j++) {
            const gy = Math.min(H - 1, j * SURF_STEP);
            const ry = -(((gy + 0.5) / H) * I.height - I.cy) / I.fy;
            for (let i = 0; i < sw; i++) {
                const gx = Math.min(W - 1, i * SURF_STEP);
                const rx = (((gx + 0.5) / W) * I.width - I.cx) / I.fx;
                const d = this.shaped(table[this.codes[gy * W + gx]], amount);
                const v = j * sw + i;
                z[v] = d;
                pos[v * 3] = rx * d;
                pos[v * 3 + 1] = ry * d;
                pos[v * 3 + 2] = -d;
            }
        }
        // Normals across the grid's neighbours (the sun's shadows want them).
        for (let j = 0; j < sh; j++) {
            for (let i = 0; i < sw; i++) {
                const v = j * sw + i;
                const a = (j * sw + Math.max(0, i - 1)) * 3;
                const b = (j * sw + Math.min(sw - 1, i + 1)) * 3;
                const c = (Math.max(0, j - 1) * sw + i) * 3;
                const e = (Math.min(sh - 1, j + 1) * sw + i) * 3;
                const ux = pos[b] - pos[a]; const uy = pos[b + 1] - pos[a + 1]; const uz = pos[b + 2] - pos[a + 2];
                const vx = pos[c] - pos[e]; const vy = pos[c + 1] - pos[e + 1]; const vz = pos[c + 2] - pos[e + 2];
                let nx = uy * vz - uz * vy;
                let ny = uz * vx - ux * vz;
                let nz = ux * vy - uy * vx;
                const l = Math.hypot(nx, ny, nz) || 1;
                nx /= l; ny /= l; nz /= l;
                nrm[v * 3] = nx; nrm[v * 3 + 1] = ny; nrm[v * 3 + 2] = nz;
            }
        }
        let m = 0;
        for (let j = 0; j < sh - 1; j++) {
            for (let i = 0; i < sw - 1; i++) {
                const a = j * sw + i;
                const b = a + 1;
                const c = a + sw;
                const d = c + 1;
                const mx = Math.max(z[a], z[b], z[c], z[d]);
                const mn = Math.min(z[a], z[b], z[c], z[d]);
                if (mx / mn - 1 > SURF_TEAR) continue;
                index[m++] = a; index[m++] = c; index[m++] = b;
                index[m++] = b; index[m++] = c; index[m++] = d;
            }
        }
        const geo = this.surfGeo;
        geo.getAttribute('position').needsUpdate = true;
        geo.getAttribute('normal').needsUpdate = true;
        geo.index.needsUpdate = true;
        geo.setDrawRange(0, m);
        return geo;
    }

    /** How far off reads as sky (no surface there), at the depth amount now. */
    skyDepth() { return this.shaped(this.ceiling * SKY, this.amount ?? 1); }

    /** This frame's depth as a map (its rows bottom-up), as deep as it is drawn: what a stand-in tells what is in front of it by. */
    footDepth() {
        const { W, H } = this;
        const amount = this.amount ?? 1;
        if (!this.footTex) {
            this.footTex = new THREE.DataTexture(new Float32Array(W * H), W, H, THREE.RedFormat, THREE.FloatType);
            this.footTex.minFilter = THREE.NearestFilter;
            this.footTex.magFilter = THREE.NearestFilter;
        }
        const key = `${this.frame}|${amount}`;
        if (this.footKey !== key) {
            this.footKey = key;
            const table = amount === 1 ? this.pack.table : Float32Array.from(this.pack.table, (z) => this.shaped(z, amount));
            const out = this.footTex.image.data;
            const { codes } = this;
            for (let y = 0; y < H; y++) {
                const src = y * W;
                const dst = (H - 1 - y) * W;
                for (let x = 0; x < W; x++) out[dst + x] = table[codes[src + x]];
            }
            this.footTex.needsUpdate = true;
        }
        return this.footTex;
    }

    /** The surface and where it is, for depth passes (Engine.renderScanDepth). */
    depthSurface() {
        const geo = this.ensureSurface();
        if (!geo) return null;
        this.root.updateMatrixWorld(true);
        return { geometry: geo, matrixWorld: this.camGroup.matrixWorld };
    }

    /**
     * This frame's depth surface for fitting geometry to (engine/sceneFit.js):
     * its grid of vertices in the take's world (the scene root's frame), each
     * one's depth from the camera, which have a surface (not sky), and where
     * that camera was. Null until the depth is in.
     */
    fitGrid() {
        if (!this.ensureSurface()) return null;
        const S = this.surf;
        const n = S.sw * S.sh;
        this.camGroup.updateMatrix();
        const e = this.camGroup.matrix.elements;
        const P = new Float32Array(n * 3);
        const ok = new Uint8Array(n);
        const sky = this.ceiling * SKY;
        for (let i = 0; i < n; i++) {
            const x = S.pos[i * 3];
            const y = S.pos[i * 3 + 1];
            const z = S.pos[i * 3 + 2];
            P[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
            P[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
            P[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
            ok[i] = S.z[i] > 0 && S.z[i] < sky && Number.isFinite(S.z[i]) ? 1 : 0;
        }
        return {
            sw: S.sw, sh: S.sh, P, z: Float32Array.from(S.z), ok,
            eye: [e[12], e[13], e[14]],
            frame: this.frame,
        };
    }

    /**
     * Points from across the whole take, each where its frame's camera puts
     * it in the take's world (as edit mode's whole-take cloud, without the
     * colours): a frame every `stepS` seconds, `per` points from each, never
     * sky nor an edge in the depth. { P, z, camY (the height of the camera
     * that saw each), count, frames, zMed, still }, for fitting what the
     * camera sees all along (the ground of a walk).
     */
    async sampleTake({ stepS = 0.5, per = 3000, maxFrames = 40 } = {}) {
        if (!this.track || !this.pack || !this.rays) return null;
        const n = this.track.frame_count;
        const every = Math.max(1, Math.round(stepS * this.track.fps));
        let keys = [];
        for (let f = 0; f < n; f += every) keys.push(f);
        if (keys.length > maxFrames) keys = Array.from({ length: maxFrames }, (_, i) => keys[Math.round((i * (keys.length - 1)) / (maxFrames - 1))]);
        const m = Math.min(per, this.N);
        const P = new Float32Array(keys.length * m * 3);
        const Z = new Float32Array(keys.length * m);
        const camY = new Float32Array(keys.length * m);
        const table = this.pack.table;
        const sky = this.ceiling * SKY;
        const amount = this.amount ?? 1;
        const { W, H, perm, rays } = this;
        const toWorld = new THREE.Matrix4();
        const one = new THREE.Vector3(1, 1, 1);
        let o = 0;
        for (const f of keys) {
            // eslint-disable-next-line no-await-in-loop
            const codes = await this.pack.ensure(f);
            if (this.disposed) return null;
            const pose = this.poseOf(f);
            if (!codes || !pose) continue;
            const e = toWorld.compose(pose.pos, pose.quat, one).elements;
            for (let k = 0; k < m; k++) {
                const g = perm[k];
                const z0 = table[codes[g]];
                if (!(z0 > 0) || z0 >= sky) continue;
                const gx = g % W;
                const gy = (g / W) | 0;
                let mx = z0;
                let mn = z0;
                if (gx > 0) { const q = table[codes[g - 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gx < W - 1) { const q = table[codes[g + 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy > 0) { const q = table[codes[g - W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy < H - 1) { const q = table[codes[g + W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (mx / mn - 1 > WORLD_EDGE) continue;
                const z = this.shaped(z0, amount);
                const x = rays[k * 2] * z;
                const y = rays[k * 2 + 1] * z;
                P[o * 3] = e[0] * x + e[4] * y - e[8] * z + e[12];
                P[o * 3 + 1] = e[1] * x + e[5] * y - e[9] * z + e[13];
                P[o * 3 + 2] = e[2] * x + e[6] * y - e[10] * z + e[14];
                Z[o] = z;
                camY[o] = e[13];
                o++;
            }
            // A breath between frames, so the editor keeps drawing.
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 0));
        }
        return {
            P: P.subarray(0, o * 3), z: Z.subarray(0, o), camY: camY.subarray(0, o), count: o, frames: keys.length,
            zMed: this.zMed, still: this.track.solver === 'static',
        };
    }

    /** This frame's depth, in metres, as a float texture (for the Depth map layer). */
    mapTexture(linear) {
        if (!this.codes) return null;
        const { W, H } = this;
        if (!this.mapTex) {
            this.mapData = new Float32Array(W * H);
            this.mapTex = new THREE.DataTexture(this.mapData, W, H, THREE.RedFormat, THREE.FloatType);
            this.mapTex.flipY = false;
            this.mapTex.wrapS = THREE.ClampToEdgeWrapping;
            this.mapTex.wrapT = THREE.ClampToEdgeWrapping;
            this.mapFrame = -1;
        }
        const filter = linear ? THREE.LinearFilter : THREE.NearestFilter;
        if (this.mapTex.magFilter !== filter) {
            this.mapTex.magFilter = filter;
            this.mapTex.minFilter = filter;
            this.mapTex.needsUpdate = true;
        }
        if (this.mapFrame !== this.frame) {
            const table = this.pack.table;
            const { codes, mapData } = this;
            // Rows bottom-up, as GL samples a texture.
            for (let y = 0; y < H; y++) {
                const src = y * W;
                const dst = (H - 1 - y) * W;
                for (let x = 0; x < W; x++) mapData[dst + x] = table[codes[src + x]];
            }
            this.mapTex.needsUpdate = true;
            this.mapFrame = this.frame;
        }
        return this.mapTex;
    }

    pulseOf(P) {
        return {
            mode: P.pulseMode || 'radial',
            ox: P.pulseX || 0, oy: P.pulseY || 0, oz: P.pulseZ || 0,
            dir: PULSE_DIRS[P.pulseDir] || PULSE_DIRS.up,
            plane: P.pulsePlane,
            line: P.pulseLine,
        };
    }

    /**
     * This frame. `p` holds the take's and the points' resolved parameters
     * ({ take, points }); `c` the frame: the take's time and which way it
     * runs, the footage texture (null when there's no clip), the timeline's
     * time, the spectrum, the drawing size and the export's supersample.
     */
    update(p, c) {
        if (!this.cloud) return;
        const T = p.take || {};
        const P = p.points;
        this.root.position.set(T.offsetX || 0, T.offsetY || 0, T.offsetZ || 0);
        this.root.rotation.set((T.rotX || 0) * D2R, (T.rotY || 0) * D2R, (T.rotZ || 0) * D2R);
        this.root.scale.setScalar(T.scale || 1);

        this.overlay.position.set(P?.overlayX || 0, P?.overlayY || 0, P?.overlayZ || 0);
        setGradeUniforms(this.pointGrade, P);

        // This frame's depth, or the last one decoded until it comes.
        const f = this.frameAt(c.takeTime ?? 0);
        const codes = this.pack.get(f, c.dir);
        const fresh = !!codes && codes !== this.codes;
        if (fresh) { this.codes = codes; this.frame = f; }

        // The camera that saw the depth on hand (so a frame still decoding
        // never puts the last one's depth where this one's camera is).
        const pose = this.poseOf(Math.max(0, this.frame));
        if (pose) { this.camGroup.position.copy(pose.pos); this.camGroup.quaternion.copy(pose.quat); }
        const swell = Number.isFinite(P?.overscale) && P.overscale > 0 ? P.overscale : 1;
        this.toWorld.compose(this.camGroup.position, this.camGroup.quaternion, this._swell.setScalar(swell));
        this.pointUniforms.uToCam.value.copy(this.toWorld).invert();
        const lens = Math.max(0.05, Number.isFinite(T.focalScale) ? T.focalScale : 1);
        this.lens = lens;
        if (this.raysLens !== lens) this.makeRays();
        this.amount = Number.isFinite(P?.depthAmount) ? Math.max(0, P.depthAmount) : 1;

        // Hiding what's behind the real scene: everything (the Take's), or
        // the objects drawn at depth (c.atDepth; the engine shows it for them).
        this.occluder.visible = !!T.occlude && !!this.codes;
        if (this.occluder.visible || (c.atDepth && this.codes)) this.ensureSurface();

        const cloud = this.cloud;
        const geo = cloud.geometry;
        const shown = !!P && P.visible !== false && (P.opacity ?? 1) > 0.002 && !!this.codes;
        // Emission and wisps read the points even where they aren't drawn.
        const wanted = shown || (!!P && P.visible !== false && (P.emitOn || P.wispOn) && !!this.codes);
        // Edit mode: the whole take, still, in place of this frame's.
        const world = !!c.world && shown;
        cloud.visible = shown && !world;
        if (!world && this.world) this.world.points.visible = false;
        if (!wanted) {
            this.count = 0;
            this.wisps.update(P, c.time, c.drawSize, c.ss, false);
            this.flow.update(null, c.time);
            return;
        }

        const density = Math.max(0, Math.min(1, Number(P.density) || 0));
        const n = Math.max(1, Math.floor(this.N * density));
        const key = `${this.frame}|${lens}|${this.amount}|${P.edgeCutOn ? P.edgeTolerance : 0}|${n}|${swell}`;
        const moved = key !== this.pointsKey;
        if (moved) {
            this.pointsKey = key;
            this.unproject(n, P);
            geo.setDrawRange(0, n);
            this.count = n;
            // The flow's homes are the points at rest; strands are worked
            // out again for each frame, but only while gathering.
            const home = geo.getAttribute('aHome');
            home.updateRange.offset = 0;
            home.updateRange.count = n * 3;
            home.needsUpdate = true;
            if (P.simOn && P.simGather > 0) {
                const cell = Math.max(1e-3, P.simGatherSize || 0.15);
                geo.setAttribute('aGuide', new THREE.BufferAttribute(strandCentres(this.base, n, cell), 3));
                this.flow.cell = cell;
            } else if (geo.getAttribute('aGuide').array !== this.base) {
                geo.setAttribute('aGuide', new THREE.BufferAttribute(this.base, 3));
                this.flow.cell = null;
            } else {
                geo.getAttribute('aGuide').needsUpdate = true;
            }
        }

        // Look.
        const m = cloud.material;
        const U = this.pointUniforms;
        const mode = P.colorMode === 'solid' ? 1 : P.colorMode === 'depth' ? 2 : 0;
        U.uColorMode.value = mode;
        U.uSolid.value.set(P.color || '#ffffff');
        U.uFootage.value = c.footage || null;
        U.uHasFootage.value = c.footage ? 1 : 0;
        if (mode === 2) {
            U.uPalette.value = paletteTexture(this.palette, P.palette || 'turbo', [P.paletteFar, P.paletteMid, P.paletteNear]);
            U.uRange.value.set(this.shaped(this.zRange[0], this.amount), this.shaped(this.zRange[1], this.amount), 0);
        }
        U.uCut.value.set(Math.max(0, P.nearCut || 0), Math.max(0, P.farCut || 0));
        if (m.sizeAttenuation !== !!P.attenuate) { m.sizeAttenuation = !!P.attenuate; m.needsUpdate = true; }
        m.size = P.attenuate ? (P.size / 1000) * 4 * (c.zoom || 1) : P.size * 1.5 * (c.ss || 1);
        m.opacity = Math.max(0, Math.min(1, P.opacity ?? 1));
        const tr = m.opacity < 1;
        if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
        m.depthWrite = !tr;

        // Colours on the CPU only for what reads them as arrays.
        const wantColors = (P.wispOn && P.wispColorMode !== 'solid') || (P.emitOn && P.emitColorMode !== 'solid');
        const colored = wantColors && mode === 0 && (moved || this.colorsFrame !== this.frame) ? this.readColors(this.count, c.footage) : false;
        if (colored) this.colorsFrame = this.frame;

        // The spectrum pulse moves the points from where they rest this frame.
        const attr = geo.getAttribute('position');
        const R = this.cloudReact;
        const live = !!c.live && !!c.freq && (P.react || 0) > 0;
        // It reads exactly the live points (a view, so it sees each frame's).
        if (R.base.length !== this.count * 3) R.base = this.base.subarray(0, this.count * 3);
        if (live) {
            if (moved) R.key = null; // directions from the pulse's origin, again for new homes
            applyCloudReactivity(R, attr, {
                reactivity: P.react, scatter: P.scatter, freqLow: P.freqLow, freqHigh: P.freqHigh, ...this.pulseOf(P),
            }, c.freq, true, this.count);
        } else if (moved || R.dirty) {
            attr.array.set(this.base.subarray(0, this.count * 3));
            attr.needsUpdate = true;
            R.dirty = false;
        }
        attr.updateRange.offset = 0;
        attr.updateRange.count = this.count * 3;

        this.flow.update(P, c.time);
        const useColors = wantColors && mode === 0 && this.colors ? this.colors : null;
        this.wisps.setSource(this.base, useColors, this.count);
        // Same seeds; the colours can come and go (setSource keys on the positions).
        if (this.wisps.source) this.wisps.source.colors = useColors;
        const wispsOn = shown && !!P.wispOn;
        this.wisps.update(P, c.time, c.drawSize, c.ss, wispsOn && !world);
        if (wispsOn && !world && (moved || colored)) this.wisps.follow();
        if (world) this.showWorld();
    }

    /** Where the whole take is, roughly: around what its cameras look at. Still, for edit mode's grid. */
    get worldSphere() {
        if (!this.meta || !this.track) return null;
        if (this._worldSphere) return this._worldSphere;
        const fr = this.track.frames;
        const at = [];
        const fwd = new THREE.Vector3();
        for (let f = 0; f < fr.length; f += Math.max(1, Math.round(this.track.fps * WORLD_STEP_S))) {
            const pose = this.poseOf(f);
            fwd.set(0, 0, -this.zMed).applyQuaternion(pose.quat);
            at.push(pose.pos.clone().add(fwd));
        }
        const centre = at.reduce((a, v) => a.add(v), new THREE.Vector3()).multiplyScalar(1 / Math.max(1, at.length));
        const spread = at.reduce((m, v) => Math.max(m, v.distanceTo(centre)), 0);
        this._worldSphere = new THREE.Sphere(centre, Math.max(this.zMed * 0.6, spread + this.zMed * 0.3));
        return this._worldSphere;
    }

    /** Edit mode's whole-take cloud, made (in the background) if it isn't, in the Depth points' look. */
    showWorld() {
        const key = `${this.lens}|${this.amount}`;
        if (!this.world || this.world.key !== key) this.makeWorld(key);
        const w = this.world;
        w.points.visible = w.count > 0;
        // The same look as this frame's points (which share the colour uniforms).
        const src = this.cloud.material;
        const m = w.points.material;
        if (m.sizeAttenuation !== src.sizeAttenuation || m.transparent !== src.transparent) {
            m.sizeAttenuation = src.sizeAttenuation;
            m.transparent = src.transparent;
            m.needsUpdate = true;
        }
        m.size = src.size;
        m.opacity = src.opacity;
        m.depthWrite = src.depthWrite;
    }

    /**
     * The whole take as one still cloud: a frame every WORLD_STEP_S of the
     * take, each one's points (a fair sample, less the sky and the pixels
     * smeared across depth edges) put in the world through its own camera,
     * coloured from the footage at that frame. Filled a frame at a time,
     * between draws; made again if the lens or depth amount changes.
     */
    makeWorld(key) {
        this.dropWorld();
        const n = this.track.frame_count;
        const step = Math.max(1, Math.round(this.track.fps * WORLD_STEP_S));
        const keys = [];
        for (let f = 0; f < n; f += step) keys.push(f);
        if (keys[keys.length - 1] !== n - 1) keys.push(n - 1);
        const per = Math.min(this.N, Math.floor(WORLD_POINTS / keys.length));
        const total = per * keys.length;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 3), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(total * 3).fill(0.85), 3));
        geo.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(total), 1));
        geo.setDrawRange(0, 0);
        const mat = new THREE.PointsMaterial({ vertexColors: true });
        const U = this.pointUniforms;
        const uniforms = {
            uColorMode: U.uColorMode, uSolid: U.uSolid, uPalette: U.uPalette, uRange: U.uRange, uCut: U.uCut,
        };
        mat.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, uniforms);
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', `#include <common>
                    ${DEPTH_SCALE_GLSL}
                    attribute float aDepth;
                    uniform float uColorMode;
                    uniform vec3 uSolid;
                    uniform sampler2D uPalette;
                    uniform vec3 uRange;
                    uniform vec2 uCut;`)
                .replace('#include <color_vertex>', `#include <color_vertex>
                    if (uColorMode > 0.5 && uColorMode < 1.5) vColor = uSolid;
                    else if (uColorMode > 1.5) {
                        float dd = depthAlong(aDepth, uRange.x, uRange.y, uRange.z);
                        vColor = texture2D(uPalette, vec2(clamp(1.0 - dd, 0.0, 1.0), 0.5)).rgb;
                    }`)
                .replace('#include <fog_vertex>', `#include <fog_vertex>
                    if ((uCut.x > 0.0 && aDepth < uCut.x) || (uCut.y > 0.0 && aDepth > uCut.y)) {
                        gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
                        gl_PointSize = 0.0;
                    }`);
        };
        mat.customProgramCacheKey = () => 'depthWorld';
        hookGrade(mat, this.pointGrade);
        const points = new THREE.Points(geo, mat);
        points.frustumCulled = false;
        points.visible = false;
        points.layers.mask = this.cloud.layers.mask;
        this.overlay.add(points);
        this.world = {
            key, keys, per, count: 0, points, token: {},
        };
        this.fillWorld(this.world);
    }

    async fillWorld(w) {
        const { token } = w;
        const live = () => !this.disposed && this.world?.token === token;
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = `${takeBase(this.take)}.mp4`;
        w.video = video;
        const once = (el, ev, ms) => new Promise((resolve) => {
            const t = setTimeout(() => resolve(false), ms);
            el.addEventListener(ev, () => { clearTimeout(t); resolve(true); }, { once: true });
        });
        const hasVideo = video.readyState >= 1 || await once(video, 'loadeddata', 15000);
        const tw = 320;
        const th = Math.max(1, Math.round((tw * this.H) / this.W));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const geo = w.points.geometry;
        const pos = geo.getAttribute('position');
        const col = geo.getAttribute('color');
        const dep = geo.getAttribute('aDepth');
        const table = this.pack.table;
        const sky = Math.min(this.ceiling * SKY, this.zMed * WORLD_REACH);
        const amount = this.amount ?? 1;
        const toWorld = new THREE.Matrix4();
        const one = new THREE.Vector3(1, 1, 1);
        const { W, H, perm, rays } = this;
        for (const f of w.keys) {
            // eslint-disable-next-line no-await-in-loop
            const codes = await this.pack.ensure(f);
            if (!live()) return;
            let px = null;
            if (hasVideo) {
                video.currentTime = (f + 0.5) / this.track.fps;
                // eslint-disable-next-line no-await-in-loop
                if (await once(video, 'seeked', 5000)) {
                    try {
                        ctx.drawImage(video, 0, 0, tw, th);
                        px = ctx.getImageData(0, 0, tw, th).data;
                    } catch (e) {
                        px = null;
                    }
                }
                if (!live()) return;
            }
            const pose = this.poseOf(f);
            const e = toWorld.compose(pose.pos, pose.quat, one).elements;
            let o = w.count;
            for (let k = 0; k < w.per; k++) {
                const g = perm[k];
                const z0 = table[codes[g]];
                if (z0 >= sky) continue;
                const gx = g % W;
                const gy = (g / W) | 0;
                let mx = z0;
                let mn = z0;
                if (gx > 0) { const q = table[codes[g - 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gx < W - 1) { const q = table[codes[g + 1]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy > 0) { const q = table[codes[g - W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (gy < H - 1) { const q = table[codes[g + W]]; if (q > mx) mx = q; if (q < mn) mn = q; }
                if (mx / mn - 1 > WORLD_EDGE) continue;
                const z = this.shaped(z0, amount);
                const x = rays[k * 2] * z;
                const y = rays[k * 2 + 1] * z;
                pos.array[o * 3] = e[0] * x + e[4] * y - e[8] * z + e[12];
                pos.array[o * 3 + 1] = e[1] * x + e[5] * y - e[9] * z + e[13];
                pos.array[o * 3 + 2] = e[2] * x + e[6] * y - e[10] * z + e[14];
                dep.array[o] = z;
                if (px) {
                    const tx = Math.min(tw - 1, Math.floor(((gx + 0.5) / W) * tw));
                    const ty = Math.min(th - 1, Math.floor(((gy + 0.5) / H) * th));
                    const i = (ty * tw + tx) * 4;
                    col.array[o * 3] = SRGB_LINEAR[px[i]];
                    col.array[o * 3 + 1] = SRGB_LINEAR[px[i + 1]];
                    col.array[o * 3 + 2] = SRGB_LINEAR[px[i + 2]];
                }
                o++;
            }
            w.count = o;
            geo.setDrawRange(0, o);
            [pos, col, dep].forEach((a) => { a.needsUpdate = true; });
            w.points.visible = o > 0 && w.points.visible;
            this.onChange?.();
            // A breath between frames, so the editor keeps drawing.
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 0));
        }
        w.done = true;
        video.removeAttribute('src');
        video.load();
    }

    dropWorld() {
        const w = this.world;
        if (!w) return;
        this.world = null;
        w.points.removeFromParent();
        w.points.geometry.dispose();
        w.points.material.dispose();
        if (w.video) { w.video.removeAttribute('src'); w.video.load(); }
    }

    /** What a points-coloured light reads (null: not this frame). */
    get pointColors() {
        return this.colors && this.colorsFrame === this.frame ? this.colors : null;
    }

    /** The take's own parts, drawn first where stand-in shapes are (Engine.renderLayer). */
    get parts() {
        return [this.cloud, this.wisps?.object, this.occluder, this.catcher, this.glowCatcher].filter(Boolean);
    }

    /** Put the points in front of the footage or behind it, and mark what the mattes do to them (`matte`). Returns how many are behind. */
    assignLayers(behind, matte = {}) {
        let n = 0;
        [this.cloud, this.wisps?.object, this.world?.points].forEach((o) => {
            if (!o) return;
            o.layers.set(behind.points ? LAYER.BEHIND : LAYER.FRONT);
            o.layers.enable(behind.points ? LAYER.SCAN_BEHIND : LAYER.SCAN_FRONT);
            if (matte.points === 'over') o.layers.enable(LAYER.OVER_MATTE);
            if (matte.points === 'hidden') o.layers.enable(LAYER.UNDER_MATTE);
            if (behind.points && o.visible) n++;
        });
        [this.occluder, this.solidOccluder].forEach((o) => {
            if (!o) return;
            o.layers.set(LAYER.FRONT);
            o.layers.enable(LAYER.BEHIND);
            o.layers.enable(LAYER.SCAN_FRONT);
            o.layers.enable(LAYER.SCAN_BEHIND);
        });
        [this.catcher, this.glowCatcher].forEach((o) => {
            if (!o) return;
            o.layers.set(LAYER.FRONT);
            o.layers.enable(LAYER.SCAN_FRONT);
        });
        return n;
    }

    // What a scan take has and a depth take has nothing of.
    applyLook() {}

    dispose() {
        this.disposed = true;
        this.dropWorld();
        this.pack?.dispose();
        this.wisps?.dispose();
        [this.cloud, this.occluder, this.solidOccluder, this.catcher, this.glowCatcher].forEach((o) => {
            if (!o) return;
            o.removeFromParent();
            o.material?.dispose();
        });
        this.cloud?.geometry.dispose();
        this.surfGeo?.dispose();
        this.solidOccluder?.geometry.dispose();
        this.mapTex?.dispose();
        this.footTex?.dispose();
        this.palette.tex?.dispose();
        this.camGroup.removeFromParent();
        disposeGrade(this.pointGrade);
    }
}

export default DepthRig;
