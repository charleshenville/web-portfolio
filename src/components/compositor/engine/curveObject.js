// Equations and splines in a scene: a curve worked out every frame (its
// expressions read variables a controller can be driving) and drawn as a
// line or as points, once or as a series of copies.
//
//   solid   a ribbon facing the camera, mitred at its joins, its width in
//           the curve's own units (so it scales with it and with distance)
//           or in pixels; width and opacity can taper along it
//   points  instanced dots of any shape (flat squares and discs face the
//           camera; the solids can spin), flowing along it, jittered and
//           pulsed by the bass as the old Curve's were; solid, or drawn by
//           their edges alone (a cube's twelve, not its triangles')
//   tube    (Solid, Round tube) a lit or glass tube round it, Sides round,
//           its rings turned along it by parallel transport (no twist)
//   wire    that tube's edges: rings and the lines along it, in wide lines
//           of a fixed width, with arrowheads at its ends if asked
//   voxels  the curve, Thickness across, made of voxels on the scene's grid
//           or along it (turned with it), filled through or one across, some
//           missing, some scattered off it
//
// The tube and the voxels take the look the glyphs and the Fractalizer's
// branches have (engine/surfaceLook.js: lit, flat, normals or glass; glow);
// all of the line's kinds share its samples (reveal, growth, series, taper,
// colour and fade along it).
//
// Everything is a function of the timeline's time, so a paused frame holds
// still and an export matches the preview.

import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { bassLevel } from '../../../lib/audioScene';
import { isSeries, curveDraws } from '../model/schema';
import { splineAt } from '../model/spline';
import { solveLoose, isSplineObject } from '../model/globals';
import { spinAt } from '../model/spin';
import { gradientT, schemeAt, stopCount } from '../model/gradient';
import GlyphAtlas from './glyphAtlas';
import { byGlow, glowLevel } from './emission';
import {
    LookMaterials, VoxelMesh, applySurface, FACING_SHAPES, FLAT_SHAPES as FLAT_VOXELS,
} from './surfaceLook';

const D2R = Math.PI / 180;

const EASE = {
    linear: (x) => x,
    in: (x) => x * x,
    out: (x) => 1 - (1 - x) * (1 - x),
    inOut: (x) => x * x * (3 - 2 * x),
};

/** A repeatable random number in [0, 1) for point `i` of copy `k`, stream `s`. */
function hash3(i, k, s) {
    let h = (Math.imul(i + 1, 374761393) + Math.imul(k + 1, 668265263) + Math.imul(s + 1, 2246822519)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

// ---- The line ----------------------------------------------------------------------

const RIBBON_VERT = /* glsl */`
uniform vec2 uRes;
uniform float uPixels;
uniform float uScale;
#ifdef SHADOW_DEPTH
uniform float uMinWidth;
#endif
attribute vec3 aPrev;
attribute vec3 aNext;
attribute float aSide;
attribute float aWidth;
attribute vec4 aColor;
varying vec4 vColor;
varying float vSide;
void main() {
    mat4 mvp = projectionMatrix * modelViewMatrix;
    vec4 c = mvp * vec4(position, 1.0);
    vec4 p = mvp * vec4(aPrev, 1.0);
    vec4 n = mvp * vec4(aNext, 1.0);
    float aspect = uRes.x / max(1.0, uRes.y);
    vec2 sc = c.xy / c.w * vec2(aspect, 1.0);
    vec2 sp = p.xy / p.w * vec2(aspect, 1.0);
    vec2 sn = n.xy / n.w * vec2(aspect, 1.0);
    vec2 d1 = sc - sp;
    vec2 d2 = sn - sc;
    float l1 = length(d1);
    float l2 = length(d2);
    vec2 dir = vec2(1.0, 0.0);
    float miter = 1.0;
    if (l1 > 1e-9 && l2 > 1e-9) {
        vec2 a = d1 / l1;
        vec2 b = d2 / l2;
        vec2 s = a + b;
        dir = length(s) > 1e-6 ? normalize(s) : a;
        miter = 1.0 / max(0.35, dot(vec2(-dir.y, dir.x), vec2(-a.y, a.x)));
    } else if (l1 > 1e-9) {
        dir = d1 / l1;
    } else if (l2 > 1e-9) {
        dir = d2 / l2;
    }
    vec2 nrm = vec2(-dir.y, dir.x);
    // Half the width, in the frame's height units (the frame is 2 tall).
#ifdef SHADOW_DEPTH
    // From the sun: always a width in the scene (uScale turns aWidth into scene units),
    // and never thinner than the shadow map can hold (uMinWidth), or it falls
    // between its texels and the shadow breaks up and pales.
    float ww = aWidth * uScale;
    if (ww > 0.0) ww = max(ww, uMinWidth);
    float hw = 0.5 * ww * projectionMatrix[1][1] / max(1e-6, abs(c.w));
#else
    float hw = uPixels > 0.5 ? aWidth / 1080.0 : 0.5 * aWidth * uScale * projectionMatrix[1][1] / max(1e-6, abs(c.w));
#endif
    vec2 off = nrm * aSide * hw * miter;
    off.x /= aspect;
    c.xy += off * c.w;
    vColor = aColor;
    vSide = aSide;
    gl_Position = c;
}`;

const RIBBON_FRAG = /* glsl */`
uniform float uOpacity;
varying vec4 vColor;
varying float vSide;
void main() {
    float a = vColor.a * uOpacity;
    float fw = fwidth(vSide);
    a *= 1.0 - smoothstep(1.0 - fw * 1.5, 1.0, abs(vSide));
    if (a <= 0.002) discard;
    gl_FragColor = vec4(vColor.rgb, a);
    #include <encodings_fragment>
}`;

// The ribbon as the sun sees it, for its shadow: the same strip, facing the
// light, written as depth. Faint parts (below a third opacity) cast nothing.
const RIBBON_DEPTH_FRAG = /* glsl */`
#include <packing>
uniform float uOpacity;
varying vec4 vColor;
void main() {
    if (vColor.a * uOpacity < 0.35) discard;
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
}`;

class Ribbon {
    constructor() {
        this.material = new THREE.ShaderMaterial({
            uniforms: {
                uRes: { value: new THREE.Vector2(1, 1) },
                uPixels: { value: 0 },
                uScale: { value: 1 },
                uOpacity: { value: 1 },
            },
            vertexShader: RIBBON_VERT,
            fragmentShader: RIBBON_FRAG,
            transparent: true,
            side: THREE.DoubleSide,
            extensions: { derivatives: true },
        });
        this.geometry = new THREE.BufferGeometry();
        this.mesh = new THREE.Mesh(this.geometry, this.material);
        this.mesh.frustumCulled = false;
        this.depth = new THREE.ShaderMaterial({
            uniforms: {
                uRes: { value: new THREE.Vector2(1, 1) },
                uPixels: { value: 0 },
                uScale: { value: 1 },
                uMinWidth: { value: 0 },
                uOpacity: this.material.uniforms.uOpacity,
            },
            defines: { SHADOW_DEPTH: '' },
            vertexShader: RIBBON_VERT,
            fragmentShader: RIBBON_DEPTH_FRAG,
            side: THREE.DoubleSide,
        });
        this.mesh.customDepthMaterial = this.depth;
        this.capacity = 0;
    }

    ensure(points) {
        if (points <= this.capacity) return;
        const cap = Math.max(64, Math.ceil(points * 1.25));
        this.capacity = cap;
        const V = cap * 2;
        const g = this.geometry;
        this.pos = new Float32Array(V * 3);
        this.prev = new Float32Array(V * 3);
        this.next = new Float32Array(V * 3);
        this.side = new Float32Array(V);
        this.width = new Float32Array(V);
        this.color = new Float32Array(V * 4);
        this.index = new Uint32Array(cap * 6);
        for (let i = 0; i < cap; i++) { this.side[i * 2] = -1; this.side[i * 2 + 1] = 1; }
        g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('aPrev', new THREE.BufferAttribute(this.prev, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('aNext', new THREE.BufferAttribute(this.next, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('aSide', new THREE.BufferAttribute(this.side, 1));
        g.setAttribute('aWidth', new THREE.BufferAttribute(this.width, 1).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('aColor', new THREE.BufferAttribute(this.color, 4).setUsage(THREE.DynamicDrawUsage));
        g.setIndex(new THREE.BufferAttribute(this.index, 1).setUsage(THREE.DynamicDrawUsage));
    }

    /**
     * Lay out `strips`: each `{ n, xyz: Float32Array(n*3), ok: Uint8Array(n),
     * width: Float32Array(n), rgba: Float32Array(n*4) }`. A sample that isn't
     * a number breaks the line there.
     */
    write(strips) {
        const total = strips.reduce((a, s) => a + s.n, 0);
        this.ensure(total);
        const { pos, prev, next, width, color, index } = this;
        let v = 0;
        let ix = 0;
        strips.forEach((s) => {
            const start = v;
            for (let i = 0; i < s.n; i++) {
                const ok = s.ok[i];
                const pi = ok && i > 0 && s.ok[i - 1] ? i - 1 : i;
                const ni = ok && i < s.n - 1 && s.ok[i + 1] ? i + 1 : i;
                for (let side = 0; side < 2; side++) {
                    const o = (v * 2 + side) * 3;
                    for (let d = 0; d < 3; d++) {
                        pos[o + d] = ok ? s.xyz[i * 3 + d] : 0;
                        prev[o + d] = ok ? s.xyz[pi * 3 + d] : 0;
                        next[o + d] = ok ? s.xyz[ni * 3 + d] : 0;
                    }
                    width[v * 2 + side] = ok ? s.width[i] : 0;
                    const c = (v * 2 + side) * 4;
                    for (let d = 0; d < 4; d++) color[c + d] = s.rgba[i * 4 + d];
                }
                v++;
            }
            for (let i = 0; i < s.n - 1; i++) {
                if (!s.ok[i] || !s.ok[i + 1]) continue;
                const a = (start + i) * 2;
                const b = a + 2;
                index[ix++] = a; index[ix++] = a + 1; index[ix++] = b;
                index[ix++] = a + 1; index[ix++] = b + 1; index[ix++] = b;
            }
        });
        const g = this.geometry;
        ['position', 'aPrev', 'aNext', 'aWidth', 'aColor'].forEach((k) => {
            const a = g.getAttribute(k);
            a.needsUpdate = true;
            a.updateRange.count = -1;
        });
        g.index.needsUpdate = true;
        g.setDrawRange(0, ix);
        this.mesh.visible = ix > 0;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
        this.depth.dispose();
        this.mesh.removeFromParent();
    }
}

// ---- Tubes, wireframes and voxels: frames along the curve -------------------------------

/**
 * A frame at each sample of strip `s` (tangent T, normal N, binormal B, each
 * n*3), carried along it by parallel transport so it doesn't twist; each
 * unbroken run of samples starts afresh. Samples that aren't numbers are left.
 */
function curveFrames(s, F) {
    const { n, xyz, ok } = s;
    if (!F.T || F.T.length < n * 3) {
        F.T = new Float32Array(n * 3);
        F.N = new Float32Array(n * 3);
        F.B = new Float32Array(n * 3);
    }
    const { T, N, B } = F;
    let have = false;
    for (let i = 0; i < n; i++) {
        if (!ok[i]) { have = false; continue; }
        const pi = i > 0 && ok[i - 1] ? i - 1 : i;
        const ni = i < n - 1 && ok[i + 1] ? i + 1 : i;
        let tx = xyz[ni * 3] - xyz[pi * 3];
        let ty = xyz[ni * 3 + 1] - xyz[pi * 3 + 1];
        let tz = xyz[ni * 3 + 2] - xyz[pi * 3 + 2];
        let l = Math.hypot(tx, ty, tz);
        if (l < 1e-12) {
            if (have) { tx = T[(i - 1) * 3]; ty = T[(i - 1) * 3 + 1]; tz = T[(i - 1) * 3 + 2]; } else { tx = 1; ty = 0; tz = 0; }
            l = 1;
        }
        tx /= l; ty /= l; tz /= l;
        let nx;
        let ny;
        let nz;
        if (have) {
            // The last normal, less its part along the new tangent.
            const px = N[(i - 1) * 3];
            const py = N[(i - 1) * 3 + 1];
            const pz = N[(i - 1) * 3 + 2];
            const d = px * tx + py * ty + pz * tz;
            nx = px - tx * d; ny = py - ty * d; nz = pz - tz * d;
        }
        let nl = have ? Math.hypot(nx, ny, nz) : 0;
        if (nl < 1e-6) {
            // A run's start: square to the tangent, from the axis least along it.
            const ax = Math.abs(tx) <= Math.abs(ty) && Math.abs(tx) <= Math.abs(tz) ? 1 : 0;
            const ay = !ax && Math.abs(ty) <= Math.abs(tz) ? 1 : 0;
            const az = !ax && !ay ? 1 : 0;
            const d = ax * tx + ay * ty + az * tz;
            nx = ax - tx * d; ny = ay - ty * d; nz = az - tz * d;
            nl = Math.hypot(nx, ny, nz) || 1;
        }
        nx /= nl; ny /= nl; nz /= nl;
        const o = i * 3;
        T[o] = tx; T[o + 1] = ty; T[o + 2] = tz;
        N[o] = nx; N[o + 1] = ny; N[o + 2] = nz;
        B[o] = ty * nz - tz * ny;
        B[o + 1] = tz * nx - tx * nz;
        B[o + 2] = tx * ny - ty * nx;
        have = true;
    }
    return F;
}

/** A round tube about each strip: rings of `sides` about every sample, closed at its ends if asked. */
class Tube {
    constructor() {
        this.looks = new LookMaterials({ instanced: false });
        this.geometry = new THREE.BufferGeometry();
        this.mesh = new THREE.Mesh(this.geometry, this.looks.get('lit'));
        this.mesh.frustumCulled = false;
        this.mesh.userData.solid = true;
        this.mesh.visible = false;
        this.vcap = 0;
        this.icap = 0;
        this.frames = {};
    }

    ensure(nv, ni) {
        const g = this.geometry;
        if (nv > this.vcap) {
            this.vcap = Math.ceil(nv * 1.25);
            this.pos = new Float32Array(this.vcap * 3);
            this.nor = new Float32Array(this.vcap * 3);
            this.col = new Float32Array(this.vcap * 4);
            this.glw = new Float32Array(this.vcap);
            g.setAttribute('aGlow', new THREE.BufferAttribute(this.glw, 1).setUsage(THREE.DynamicDrawUsage));
            g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
            g.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
            g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
        }
        if (ni > this.icap) {
            this.icap = Math.ceil(ni * 1.25);
            this.idx = new Uint32Array(this.icap);
            g.setIndex(new THREE.BufferAttribute(this.idx, 1).setUsage(THREE.DynamicDrawUsage));
        }
    }

    /**
     * The strips as tubes: each sample's radius its width times `k` / 2,
     * `sides` round. Returns whether any of it is see-through (a fade).
     */
    write(strips, k, sides, caps, glowOf = null) {
        let nv = 0;
        let ni = 0;
        strips.forEach((s) => {
            for (let i = 0; i < s.n; i++) {
                if (!s.ok[i]) continue;
                nv += sides;
                const start = i === 0 || !s.ok[i - 1];
                const end = i === s.n - 1 || !s.ok[i + 1];
                if (!end) ni += sides * 6;
                if (caps && start) { nv += sides + 1; ni += sides * 3; }
                if (caps && end) { nv += sides + 1; ni += sides * 3; }
            }
        });
        this.ensure(Math.max(1, nv), Math.max(1, ni));
        const { pos, nor, col, idx, glw } = this;
        let v = 0;
        let x = 0;
        let faded = false;
        const ring = (s, F, i, r, cap) => {
            // A ring of `sides` about sample i: its normals out (or, for a cap, along the tangent).
            const at = v;
            const o = i * 3;
            for (let j = 0; j < sides; j++) {
                const a = (j / sides) * Math.PI * 2;
                const ca = Math.cos(a);
                const sa = Math.sin(a);
                const dx = F.N[o] * ca + F.B[o] * sa;
                const dy = F.N[o + 1] * ca + F.B[o + 1] * sa;
                const dz = F.N[o + 2] * ca + F.B[o + 2] * sa;
                pos[v * 3] = s.xyz[o] + dx * r;
                pos[v * 3 + 1] = s.xyz[o + 1] + dy * r;
                pos[v * 3 + 2] = s.xyz[o + 2] + dz * r;
                nor[v * 3] = cap ? F.T[o] * cap : dx;
                nor[v * 3 + 1] = cap ? F.T[o + 1] * cap : dy;
                nor[v * 3 + 2] = cap ? F.T[o + 2] * cap : dz;
                col.set(s.rgba.subarray(i * 4, i * 4 + 4), v * 4);
                glw[v] = glowOf ? glowOf(s.u[i]) : 1;
                v++;
            }
            return at;
        };
        const capAt = (s, F, i, r, dir) => {
            const rim = ring(s, F, i, r, dir);
            const c = v;
            const o = i * 3;
            pos[v * 3] = s.xyz[o]; pos[v * 3 + 1] = s.xyz[o + 1]; pos[v * 3 + 2] = s.xyz[o + 2];
            nor[v * 3] = F.T[o] * dir; nor[v * 3 + 1] = F.T[o + 1] * dir; nor[v * 3 + 2] = F.T[o + 2] * dir;
            col.set(s.rgba.subarray(i * 4, i * 4 + 4), v * 4);
            glw[v] = glowOf ? glowOf(s.u[i]) : 1;
            v++;
            for (let j = 0; j < sides; j++) {
                const a = rim + j;
                const b = rim + ((j + 1) % sides);
                if (dir > 0) { idx[x++] = c; idx[x++] = a; idx[x++] = b; } else { idx[x++] = c; idx[x++] = b; idx[x++] = a; }
            }
        };
        strips.forEach((s) => {
            const F = curveFrames(s, this.frames);
            let last = -1;
            for (let i = 0; i < s.n; i++) {
                if (!s.ok[i]) { last = -1; continue; }
                if (s.rgba[i * 4 + 3] < 0.999) faded = true;
                const r = Math.max(0, s.width[i] * k * 0.5);
                const start = i === 0 || !s.ok[i - 1];
                const end = i === s.n - 1 || !s.ok[i + 1];
                if (caps && start) capAt(s, F, i, r, -1);
                const here = ring(s, F, i, r, 0);
                if (last >= 0) {
                    for (let j = 0; j < sides; j++) {
                        const j1 = (j + 1) % sides;
                        const a0 = last + j;
                        const a1 = last + j1;
                        const b0 = here + j;
                        const b1 = here + j1;
                        idx[x++] = a0; idx[x++] = a1; idx[x++] = b0;
                        idx[x++] = a1; idx[x++] = b1; idx[x++] = b0;
                    }
                }
                last = here;
                if (caps && end) capAt(s, F, i, r, 1);
            }
        });
        const g = this.geometry;
        ['position', 'normal', 'color', 'aGlow'].forEach((key) => {
            const a = g.getAttribute(key);
            if (!a) return;
            a.needsUpdate = true;
            a.updateRange.count = -1;
        });
        if (g.index) g.index.needsUpdate = true;
        g.setDrawRange(0, x);
        this.mesh.visible = x > 0;
        return faded;
    }

    dispose() {
        this.geometry.dispose();
        this.looks.dispose();
        this.mesh.removeFromParent();
    }
}

// ---- Points ------------------------------------------------------------------------------

export const SHAPES = {
    square: () => new THREE.PlaneGeometry(2, 2),
    disc: () => new THREE.CircleGeometry(1, 24),
    tetra: () => new THREE.TetrahedronGeometry(1, 0),
    cube: () => new THREE.BoxGeometry(1.15, 1.15, 1.15),
    octa: () => new THREE.OctahedronGeometry(1, 0),
    dodeca: () => new THREE.DodecahedronGeometry(1, 0),
    icosa: () => new THREE.IcosahedronGeometry(1, 0),
    sphere: () => new THREE.SphereGeometry(1, 16, 12),
};
export const FLAT_SHAPES = new Set(['square', 'disc']);
// Characters: flat squares facing the camera, each showing a glyph of a
// character set (glyphAtlas.js).
const GLYPHS = 'glyphs';
const isFlat = (shape) => shape === GLYPHS || FLAT_SHAPES.has(shape);
const geometryOf = (shape) => (shape === GLYPHS ? SHAPES.square() : (SHAPES[shape] || SHAPES.tetra)());

// Each glyph's cell of the atlas, from its uv and the instance's glyph index.
const GLYPH_UV = /* glsl */`
    float gCell = instanceGlyph;
    vec2 gAt = vec2(mod(gCell, glyphCols), floor(gCell / glyphCols));
    vec2 gUv = vec2((gAt.x + uv.x) / glyphCols, 1.0 - (gAt.y + 1.0 - uv.y) / glyphCols);`;

// A shape's own edges, as segment end points: where its faces meet at an
// angle, so the diagonals splitting a cube's faces aren't among them.
const edgeCache = new Map();
function shapeEdges(shape) {
    let e = edgeCache.get(shape);
    if (!e) {
        const geo = (SHAPES[shape] || SHAPES.tetra)();
        const edges = new THREE.EdgesGeometry(geo, 1);
        e = Float32Array.from(edges.getAttribute('position').array);
        geo.dispose();
        edges.dispose();
        edgeCache.set(shape, e);
    }
    return e;
}

/** Instanced dots of one shape, each with its own colour and opacity. */
export class Dots {
    constructor() {
        this.object = new THREE.Group();
        this.mesh = null;
        this.key = null;
        this.capacity = 0;
        this.m = new THREE.Matrix4();
        this.q = new THREE.Quaternion();
        this.s = new THREE.Vector3();
        this.v = new THREE.Vector3();
        this.axis = new THREE.Vector3();
        this.tmpQ = new THREE.Quaternion();
        this.wire = null;
        // The least radius a dot casts its shadow at, in the scene (see shadowDepth).
        this.shadowMin = { value: 0 };
        // Characters: the atlas the glyphs are read from, and its grid's width in cells.
        this.glyphMap = { value: null };
        this.glyphCols = { value: 1 };
    }

    /**
     * What the dots draw into the sun's shadow map with: their depth, each
     * dot at least shadowMin across (in the scene), or one smaller than a
     * texel of the map falls between them and its shadow breaks up and
     * pales. Flat dots face the camera, so the sun would see them edge on
     * and they would cast slivers; in the shadow they face the sun instead.
     */
    shadowDepth(flat, glyph = false) {
        const defines = flat ? { FLAT: '' } : {};
        if (glyph) defines.GLYPH = '';
        return new THREE.ShaderMaterial({
            uniforms: { uMinR: this.shadowMin, glyphMap: this.glyphMap, glyphCols: this.glyphCols },
            defines,
            vertexShader: /* glsl */`
uniform float uMinR;
#ifdef GLYPH
attribute float instanceGlyph;
uniform float glyphCols;
varying vec2 vGlyphUv;
#endif
void main() {
#ifdef GLYPH
${GLYPH_UV}
    vGlyphUv = gUv;
#endif
#ifdef USE_INSTANCING
    mat4 m = modelMatrix * instanceMatrix;
#else
    mat4 m = modelMatrix;
#endif
    vec3 c = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float r = length((m * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
    float k = max(r, uMinR);
#ifdef FLAT
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 wp = c + (right * position.x + up * position.y) * k;
#else
    vec3 wp = c + (m * vec4(position, 0.0)).xyz * (k / max(1e-9, r));
#endif
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`,
            fragmentShader: /* glsl */`
#include <packing>
#ifdef GLYPH
uniform sampler2D glyphMap;
varying vec2 vGlyphUv;
#endif
void main() {
#ifdef GLYPH
    // The glyph's own shape casts, not its square.
    if (texture2D(glyphMap, vGlyphUv).a < 0.5) discard;
#endif
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
}`,
            side: THREE.DoubleSide,
        });
    }

    /** The wide lines a wireframe is drawn with, made on first use. */
    ensureWire() {
        if (this.wire) return this.wire;
        const mat = new LineMaterial({
            color: 0xffffff, vertexColors: true, linewidth: 1.5, transparent: true, worldUnits: false,
        });
        const line = new LineSegments2(new LineSegmentsGeometry(), mat);
        line.frustumCulled = false;
        this.object.add(line);
        this.wire = line;
        return line;
    }

    material(lit, flat, glyph = false) {
        const opts = { color: 0xffffff, transparent: true, side: flat ? THREE.DoubleSide : THREE.FrontSide };
        // Characters read their glyph's cell of the atlas (its colour white, so the dot's colour shows).
        if (glyph) Object.assign(opts, { map: this.glyphMap.value, alphaTest: 0.02 });
        const m = lit ? new THREE.MeshPhysicalMaterial({ ...opts, flatShading: !glyph }) : new THREE.MeshBasicMaterial(opts);
        m.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstAlpha;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstAlpha = instanceAlpha;');
            if (glyph) {
                shader.uniforms.glyphCols = this.glyphCols;
                shader.vertexShader = shader.vertexShader
                    .replace('#include <common>', '#include <common>\nattribute float instanceGlyph;\nuniform float glyphCols;')
                    .replace('#include <uv_vertex>', `#include <uv_vertex>\n${GLYPH_UV}\n    vMapUv = gUv;`);
            }
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
                .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;\nif (diffuseColor.a <= 0.002) discard;');
        };
        m.customProgramCacheKey = () => `curve-dots-${lit ? 'lit' : 'flat'}${glyph ? '-glyph' : ''}`;
        return m;
    }

    ensure(shape, lit, count) {
        const key = `${shape}|${lit ? 1 : 0}`;
        if (this.mesh && key === this.key && count <= this.capacity) return;
        const cap = Math.max(16, Math.ceil(count * (this.key === key ? 1.25 : 1)));
        this.dispose(true);
        this.key = key;
        this.capacity = cap;
        const glyph = shape === GLYPHS;
        const geo = geometryOf(shape);
        this.mesh = new THREE.InstancedMesh(geo, this.material(lit, isFlat(shape), glyph), cap);
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('instanceAlpha', this.alpha);
        this.glyph = glyph ? new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage) : null;
        if (glyph) geo.setAttribute('instanceGlyph', this.glyph);
        this.mesh.frustumCulled = false;
        this.mesh.customDepthMaterial = this.shadowDepth(isFlat(shape), glyph);
        this.mesh.count = 0;
        this.object.add(this.mesh);
    }

    /**
     * Place `n` dots: positions xyz (n*3), sizes, rgba (n*4), optional
     * per-dot spin (radians, n), facing `face` (a quaternion, for flat shapes).
     * Characters (shape 'glyphs') also take `atlas` (a GlyphAtlas) and
     * `glyphs`, each dot's cell of it (n).
     */
    write(n, xyz, size, rgba, opts) {
        if (opts.wire && opts.shape !== GLYPHS) { this.writeWire(n, xyz, size, rgba, opts); return; }
        if (this.wire) this.wire.visible = false;
        const { shape, lit, face, spin, opacity } = opts;
        this.spinAxis = opts.spinAxis || 'random';
        this.seed = opts.seed || 0;
        if (shape === GLYPHS) {
            this.glyphMap.value = opts.atlas?.texture || null;
            this.glyphCols.value = opts.atlas?.cols || 1;
        }
        this.ensure(shape, lit, n);
        const mesh = this.mesh;
        if (this.glyph && mesh.material.map !== this.glyphMap.value) mesh.material.map = this.glyphMap.value;
        mesh.castShadow = !!opts.castShadow;
        if (lit && opts.look) applySurface(mesh.material, opts.look, opts.frame, { glows: false });
        const flat = isFlat(shape);
        const col = mesh.instanceColor.array;
        const al = this.alpha.array;
        const gl = this.glyph ? this.glyph.array : null;
        const glyphs = opts.glyphs || null;
        let j = 0;
        for (let i = 0; i < n; i++) {
            const s = size[i];
            if (!(s > 0) || !Number.isFinite(xyz[i * 3]) || !Number.isFinite(xyz[i * 3 + 1]) || !Number.isFinite(xyz[i * 3 + 2])) continue;
            this.turn(i, flat, face, spin);
            this.v.set(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]);
            this.s.setScalar(s);
            this.m.compose(this.v, this.q, this.s);
            mesh.setMatrixAt(j, this.m);
            col[j * 3] = rgba[i * 4];
            col[j * 3 + 1] = rgba[i * 4 + 1];
            col[j * 3 + 2] = rgba[i * 4 + 2];
            al[j] = rgba[i * 4 + 3];
            if (gl) gl[j] = glyphs ? glyphs[i] : 0;
            j++;
        }
        mesh.count = j;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
        this.alpha.needsUpdate = true;
        if (this.glyph) this.glyph.needsUpdate = true;
        mesh.material.opacity = Math.max(0, Math.min(1, opacity));
        mesh.visible = j > 0;
    }

    /**
     * Each dot's rotation into this.q, as write() turns them: about an axis
     * of its own (this.spinAxis 'random', seeded by its index plus
     * this.seed) or x, y or z. Flat ones face `face` and spin in its plane.
     */
    turn(i, flat, face, spin) {
        const a = spin ? spin[i] : 0;
        if (flat) {
            this.q.copy(face);
            if (a) this.q.multiply(this.tmpQ.setFromAxisAngle(this.axis.set(0, 0, 1), a));
        } else if (a) {
            const mode = this.spinAxis || 'random';
            if (mode === 'x') this.axis.set(1, 0, 0);
            else if (mode === 'y') this.axis.set(0, 1, 0);
            else if (mode === 'z') this.axis.set(0, 0, 1);
            else {
                const j = i + (this.seed || 0);
                this.axis.set(hash3(j, 0, 7) - 0.5, hash3(j, 0, 8) - 0.5, hash3(j, 0, 9) - 0.5).normalize();
            }
            this.q.setFromAxisAngle(this.axis, a);
        } else this.q.identity();
    }

    /**
     * The dots as wireframes: each shape's edges, placed and turned as the
     * solid would be, all in one set of wide lines `wireWidth` pixels (of a
     * 1080-tall frame) across.
     */
    writeWire(n, xyz, size, rgba, {
        shape, face, spin, opacity, wireWidth = 1.5, resolution, spinAxis = 'random', seed = 0,
    }) {
        if (this.mesh) this.mesh.visible = false;
        this.spinAxis = spinAxis;
        this.seed = seed;
        const E = shapeEdges(shape);
        const per = E.length / 3;
        const flat = FLAT_SHAPES.has(shape);
        const pos = new Float32Array(n * per * 3);
        const col = new Float32Array(n * per * 3);
        let o = 0;
        for (let i = 0; i < n; i++) {
            const s = size[i];
            if (!(s > 0) || !Number.isFinite(xyz[i * 3]) || !Number.isFinite(xyz[i * 3 + 1]) || !Number.isFinite(xyz[i * 3 + 2])) continue;
            this.turn(i, flat, face, spin);
            this.v.set(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]);
            this.s.setScalar(s);
            this.m.compose(this.v, this.q, this.s);
            const a = rgba[i * 4 + 3];
            for (let e = 0; e < per; e++) {
                this.axis.fromArray(E, e * 3).applyMatrix4(this.m);
                pos[o] = this.axis.x;
                pos[o + 1] = this.axis.y;
                pos[o + 2] = this.axis.z;
                // Wide lines have no alpha of their own per vertex: a faded dot is a darker one.
                col[o] = rgba[i * 4] * a;
                col[o + 1] = rgba[i * 4 + 1] * a;
                col[o + 2] = rgba[i * 4 + 2] * a;
                o += 3;
            }
        }
        const line = this.ensureWire();
        line.visible = o > 0;
        if (!o) return;
        const geo = new LineSegmentsGeometry();
        geo.setPositions(o === pos.length ? pos : pos.subarray(0, o));
        geo.setColors(o === col.length ? col : col.subarray(0, o));
        line.geometry.dispose();
        line.geometry = geo;
        const m = line.material;
        const h = resolution ? resolution.y : 1080;
        if (resolution) m.resolution.copy(resolution);
        m.linewidth = Math.max(0.25, wireWidth) * (h / 1080);
        m.opacity = Math.max(0, Math.min(1, opacity));
    }

    hide() {
        if (this.mesh) this.mesh.visible = false;
        if (this.wire) this.wire.visible = false;
    }

    dispose(keepGroup = false) {
        if (this.mesh) {
            this.mesh.removeFromParent();
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
            this.mesh.customDepthMaterial?.dispose();
            this.mesh.dispose?.();
            this.mesh = null;
        }
        if (!keepGroup) {
            if (this.wire) {
                this.wire.geometry.dispose();
                this.wire.material.dispose();
                this.wire.removeFromParent();
                this.wire = null;
            }
            this.object.removeFromParent();
        }
    }
}

// ---- The curve ------------------------------------------------------------------------------

/** How much of copy `k`'s range is drawn now, 0..1. */
function drawnFraction(p, k, time) {
    let f = Math.max(0, Math.min(1, p.reveal ?? 1));
    if (p.growOn) {
        const dur = Math.max(1e-3, p.growDur || 0);
        const x = Math.max(0, Math.min(1, (time - (p.growStart || 0) - k * (p.seriesStagger || 0)) / dur));
        f *= (EASE[p.growEase] || EASE.linear)(x);
    }
    return f;
}

/** Copy k's whole range, with its length change. */
function copyRange(p, k) {
    let a = Number.isFinite(p.rangeFrom) ? p.rangeFrom : 0;
    let b = Number.isFinite(p.rangeTo) ? p.rangeTo : 1;
    const L = k * (p.seriesLen || 0);
    if (L) {
        if (p.seriesLenAt === 'start') a -= L;
        else if (p.seriesLenAt === 'both') { a -= L / 2; b += L / 2; } else b += L;
    }
    return [a, b];
}

/** The drawn part of [a, b], grown by fraction f from where it grows from. */
function drawnRange(p, a, b, f) {
    const span = (b - a) * f;
    if (p.revealFrom === 'end') return [b - span, b];
    if (p.revealFrom === 'centre') { const m = (a + b) / 2; return [m - span / 2, m + span / 2]; }
    return [a, a + span];
}

/**
 * How far defining point `i` of a spline with settings `p` has turned at
 * `time` (radians): the spline's spin rate, each point from an angle of
 * its own unless they spin together.
 */
export function knotAngle(p, i, time) {
    const rate = (p.knotSpin || 0) * D2R;
    if (!rate) return 0;
    const start = p.knotSpinTogether ? 0 : hash3(i, 3, 11) * Math.PI * 2;
    return rate * (time || 0) + start;
}

/** The u span the curve's first copy draws now ([lo, hi]), or null while none of it is. */
export function drawnSpan(p, time) {
    const [a, b] = copyRange(p, 0);
    const frac = drawnFraction(p, 0, time || 0);
    if (frac <= 0 || a === b) return null;
    return drawnRange(p, a, b, frac);
}

/** Where each defining point sits along a solved spline, in u (0..1). */
export function knotU(sol) {
    if (!sol) return [];
    if (sol.single) return [0];
    if (!sol.N) return [];
    const total = sol.knots[sol.N] || 1;
    const n = sol.closed ? sol.N : sol.N + 1;
    return Array.from({ length: n }, (_, i) => sol.knots[i] / total);
}

/**
 * The u span a Sound spline coming in with the music draws at timeline `time`:
 * up to where the sound is now, from where it was `trail` seconds ago (or
 * the start). `{ lo, hi, started }`, started once the sound has reached its
 * first keypoint; null for a static one, all of which is drawn.
 */
export function musicSpan(p, sol, time) {
    const g = p.gen;
    if (p.timing === 'static' || !g || !(g.to > g.from)) return null;
    const us = knotU(sol);
    const n = us.length;
    if (n < 2) return null;
    const toU = (s) => {
        const x = ((s - g.from) / (g.to - g.from)) * (n - 1);
        if (x <= 0) return 0;
        if (x >= n - 1) return sol.closed ? us[n - 1] : 1;
        const i = Math.floor(x);
        return us[i] + (us[i + 1] - us[i]) * (x - i);
    };
    const s = (time || 0) - (p.timeOffset || 0);
    return { lo: p.trail > 0 ? toU(s - p.trail) : 0, hi: toU(s), started: s >= g.from };
}

/** [lo, hi] cut to a music span (null when nothing of it is left). */
function withinMusic(lo, hi, ms) {
    if (!ms) return [lo, hi];
    if (!ms.started) return null;
    const a = Math.max(lo, ms.lo);
    const b = Math.min(hi, ms.hi);
    return b > a ? [a, b] : null;
}

export default class CurveAdapter {
    constructor(obj, parent) {
        // The spin turns this about the defining points' middle; inside it,
        // the group carries the object's own position, rotation and scale,
        // and is what the gizmo holds, so dragging never writes the spin in.
        this.spinNode = new THREE.Group();
        this.object = this.spinNode;
        parent.add(this.spinNode);
        this.group = new THREE.Group();
        this.spinNode.add(this.group);
        // What the gizmo holds: the object's own position, rotation and scale
        // in the scene's frame, beside the spin rather than inside it, so a
        // drag moves it along the scene's axes however it is spinning (the
        // spin turns about the points' centre, which the drag moves with it).
        this.handle = new THREE.Object3D();
        this.gizmoTarget = this.handle;
        this.moveQ = new THREE.Quaternion();
        this.moveE = new THREE.Euler();
        this.spinQ = new THREE.Quaternion();
        this.spinC = new THREE.Vector3();
        this.ribbon = new Ribbon();
        this.group.add(this.ribbon.mesh);
        // Solid as a round tube, its wireframe, and voxels (made when first drawn).
        this.tube = null;
        this.wire = null;
        this.vox = null;
        this.dots = new Dots();
        this.group.add(this.dots.object);
        this.knots = new Dots();
        this.group.add(this.knots.object);
        // A Sound spline's marker at where the music is.
        this.head = new Dots();
        this.group.add(this.head.object);
        this.span = null;
        // Where it was drawn this frame, in its own frame, for the sun to aim its shadow at.
        this.bounds = new THREE.Box3();
        this.worldBounds = new THREE.Box3();
        // What the sun reads to decide whether this casts a shadow.
        this.model = { op: {} };
        this.ca = new THREE.Color();
        this.cb = new THREE.Color();
        this.cc = new THREE.Color();
        this.wq = new THREE.Quaternion();
        this.cq = new THREE.Quaternion();
        this.ws = new THREE.Vector3();
        this.size = new THREE.Vector2();
        this.error = null;
    }

    /** A function putting the curve at parameter x for copy k into out, or null (with this.error). */
    sampler(obj, p, g) {
        if (isSplineObject(obj)) {
            const st = g.spline(obj.id) || solveLoose(obj, g);
            this.splineState = st;
            if (!st?.sol || (!st.sol.N && !st.sol.single)) { this.error = st?.sol?.error || 'No points'; return null; }
            return (x, k, out) => splineAt(st.sol, x, out);
        }
        const fns = ['fx', 'fy', 'fz'].map((key) => g.compile(p[key] ?? '0'));
        const bad = fns.find((c) => !c.fn || c.type !== 'num');
        if (bad) { this.error = bad.error || 'Pick a coordinate (.x .y .z) of a spline point'; return null; }
        const ctx = g.context();
        const [fx, fy, fz] = fns.map((c) => c.fn);
        return (x, k, out) => {
            ctx.t = x;
            ctx.k = k;
            out[0] = fx(ctx);
            out[1] = fy(ctx);
            out[2] = fz(ctx);
            return out;
        };
    }

    sync(obj, p, f) {
        this.op = p;
        this.model.op = p;
        this.object.userData.objectId = obj.id;
        const g = this.group;
        // Where its Transform puts it (what the gizmo holds), then its Move on
        // top (what a controller animates): moved along the scene's axes,
        // turned about its origin in its own axes, scaled.
        const h = this.handle;
        if (this.spinNode.parent && h.parent !== this.spinNode.parent) this.spinNode.parent.add(h);
        if (!h.userData.dragging) {
            h.position.set(p.posX || 0, p.posY || 0, p.posZ || 0);
            h.rotation.set((p.rotX || 0) * D2R, (p.rotY || 0) * D2R, (p.rotZ || 0) * D2R);
            h.scale.setScalar(p.scale ?? 1);
        }
        const mv = (k, d) => (Number.isFinite(p[k]) ? p[k] : d);
        g.position.set((p.posX || 0) + mv('xfMoveX', 0), (p.posY || 0) + mv('xfMoveY', 0), (p.posZ || 0) + mv('xfMoveZ', 0));
        g.rotation.set((p.rotX || 0) * D2R, (p.rotY || 0) * D2R, (p.rotZ || 0) * D2R);
        const turn = mv('xfTilt', 0) || mv('xfTurn', 0) || mv('xfSpin', 0);
        if (turn) g.quaternion.multiply(this.moveQ.setFromEuler(this.moveE.set(mv('xfTilt', 0) * D2R, mv('xfTurn', 0) * D2R, mv('xfSpin', 0) * D2R, 'YXZ')));
        g.scale.setScalar((p.scale ?? 1) * Math.max(1e-3, mv('xfScale', 1)));
        this.bounds.makeEmpty();
        this.emitCount = 0; // what it drew this frame, for Emission (emitPoints)
        this.emitRuns = [];
        this.emitDrawn = 0;
        this.ribbon.mesh.castShadow = !!p.castShadow;
        // Hidden, its children (a spline's points) go too; faded out, only the curve does.
        g.visible = p.visible !== false;
        this.object.visible = g.visible;
        if (!g.visible || !f?.globals) return;
        if ((p.opacity ?? 1) <= 0.002) { this.hideLine(); this.dots.hide(); this.knots.hide(); this.head.hide(); return; }
        this.error = null;
        f.renderer?.getDrawingBufferSize(this.size);
        const fn = this.sampler(obj, p, f.globals);
        if (!fn) { this.hideLine(); this.dots.hide(); this.knots.hide(); this.head.hide(); this.applySpin(null); return; }
        // (Held as it is while its points are dragged.)
        if (f.holdSpin !== obj.id) {
            const q = f.frame ? spinAt(obj, f.time, f.frame.project, f.frame.analysis) : null;
            this.applySpin(q, q && !isSplineObject(obj) ? this.curveMiddle(p, fn) : null);
        }
        this.span = obj.type === 'soundSpline' ? musicSpan(p, this.splineState?.sol, f.time) : null;
        this.object.updateMatrixWorld(true);
        if (curveDraws(p) === 'points') {
            this.hideLine();
            this.drawDots(p, f, fn);
        } else {
            this.dots.hide();
            this.drawLine(p, f, fn);
        }
        this.drawKnots(obj, p, f);
        this.drawHead(obj, p, f);
    }

    copies(p) { return isSeries(p) ? Math.max(1, Math.min(64, Math.round(p.seriesCount || 1))) : 1; }

    /** Buffers (xyz, rgb) for at least `n` emitting points, kept between frames. */
    emitBuf(n) {
        if (!this.emit || this.emit.cap < n) {
            const cap = Math.max(n, 64);
            this.emit = { cap, pos: new Float32Array(cap * 3), col: new Float32Array(cap * 3), weight: new Float32Array(cap) };
        }
        return this.emit;
    }

    /**
     * What it drew this frame as an emitter (engine/emission.js): the line
     * itself, as runs of samples (or its dots) in order along it, in the frame
     * of this.group, each as bright as it is there (its fade, its Glow toward
     * the end). It lights as much as is drawn of it.
     */
    emitPoints() {
        if (!this.emitCount || !this.emit || !this.group.visible) return null;
        return {
            pos: this.emit.pos,
            col: this.emit.col,
            weight: this.emit.weight,
            strips: this.emitRuns,
            count: this.emitCount,
            matrixWorld: this.group.matrixWorld,
            level: (this.glows(this.op) ? glowLevel(this.op) : 1) * Math.min(1, this.emitDrawn),
        };
    }

    /**
     * The middle of an equation's curve now, in its own frame: the mean of
     * points along each copy's whole range (however much of it is drawn yet,
     * so it doesn't wander as the curve grows), each copy where it is put.
     */
    curveMiddle(p, fn) {
        const C = Math.min(16, this.copies(p));
        const N = 48;
        const out = [0, 0, 0];
        const m = [0, 0, 0];
        let n = 0;
        for (let k = 0; k < C; k++) {
            const [a, b] = copyRange(p, k);
            const { off } = this.copyLook(p, k, this.copies(p));
            for (let i = 0; i < N; i++) {
                fn(a + ((b - a) * (i + 0.5)) / N, k, out);
                if (!(Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]))) continue;
                m[0] += out[0] + off[0]; m[1] += out[1] + off[1]; m[2] += out[2] + off[2];
                n++;
            }
        }
        return n ? [[m[0] / n, m[1] / n, m[2] / n]] : [];
    }

    /**
     * Turned by `q` ([x, y, z, w], in the scene's frame, or null for not at
     * all) about the middle of `pts` (its own frame), or of its defining
     * points where they are now.
     */
    applySpin(q, pts = null) {
        const sn = this.spinNode;
        if (!q) { sn.position.set(0, 0, 0); sn.quaternion.identity(); return; }
        pts = pts || this.splineState?.points || [];
        const c = this.spinC.set(0, 0, 0);
        let n = 0;
        pts.forEach((pt) => {
            if (!pt.every(Number.isFinite)) return;
            c.x += pt[0]; c.y += pt[1]; c.z += pt[2];
            n++;
        });
        if (n) c.divideScalar(n);
        // The middle in the scene's frame, held still while the rest turns about it.
        this.group.updateMatrix();
        c.applyMatrix4(this.group.matrix);
        const R = this.spinQ.set(q[0], q[1], q[2], q[3]);
        sn.quaternion.copy(R);
        sn.position.copy(c).sub(c.clone().applyQuaternion(R));
    }

    /** Grow this frame's bounds by the point at xyz[o..o+2], r around it. */
    grow(xyz, o, r) {
        const b = this.bounds;
        for (let d = 0; d < 3; d++) {
            const v = xyz[o + d];
            if (!Number.isFinite(v)) return;
            const lo = d === 0 ? 'x' : d === 1 ? 'y' : 'z';
            if (v - r < b.min[lo]) b.min[lo] = v - r;
            if (v + r > b.max[lo]) b.max[lo] = v + r;
        }
    }

    /**
     * The size of a texel of the shadow map it casts into, in the scene: its
     * lines and dots cast at least about that wide (1.5 texels), so however
     * coarse the map gets they keep a solid shadow rather than breaking up.
     */
    setShadowTexel(texel) {
        this.ribbon.depth.uniforms.uMinWidth.value = 1.5 * texel;
        [this.dots, this.knots, this.head].forEach((d) => { d.shadowMin.value = 0.75 * texel; });
    }

    /** Where it was drawn this frame, in the world, or null if nothing was (what the sun aims its shadow at). */
    shadowBox() {
        if (this.bounds.isEmpty()) return null;
        this.object.updateMatrixWorld(true);
        return this.worldBounds.copy(this.bounds).applyMatrix4(this.group.matrixWorld);
    }

    /** Scene units per pixel of a 1080-tall frame where the curve is, as `camera` sees it. */
    worldPerPixel(camera) {
        if (!camera) return 0.002;
        if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / (camera.zoom || 1) / 1080;
        const at = this.group.getWorldPosition(this.v1 || (this.v1 = new THREE.Vector3()));
        const eye = camera.getWorldPosition(this.v2 || (this.v2 = new THREE.Vector3()));
        const fwd = camera.getWorldDirection(this.v3 || (this.v3 = new THREE.Vector3()));
        const depth = Math.max(0.01, at.sub(eye).dot(fwd));
        return (2 * depth * Math.tan(((camera.fov || 50) * D2R) / 2)) / 1080;
    }

    /** Copy k's offset, and its colour (or null to colour along the curve). */
    copyLook(p, k, C) {
        const m = p.seriesCentre ? k - (C - 1) / 2 : k;
        const off = [m * (p.seriesDX || 0), m * (p.seriesDY || 0), m * (p.seriesDZ || 0)];
        let solid = null;
        if (isSeries(p) && p.seriesColors !== false) {
            solid = this.cc.set(p.seriesColorA || '#ffffff').lerp(this.cb.set(p.seriesColorB || '#ffffff'), C > 1 ? k / (C - 1) : 0).clone();
        }
        return { off, solid };
    }

    /** Its colour scheme's colours (start, the middle ones, end), kept and set afresh. */
    schemeOf(p) {
        const n = stopCount(p);
        const sc = this.scheme || (this.scheme = [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()]);
        const hex = [p.colorStart, ...(n >= 3 ? [p.colorMidA] : []), ...(n >= 4 ? [p.colorMidB] : []), p.colorEnd];
        const out = this.schemeList || (this.schemeList = []);
        out.length = 0;
        hex.forEach((h, i) => out.push(sc[i].set(h || '#ffffff')));
        return out;
    }

    /** Whether what it is drawn as has a Glow (a ribbon, dots and normals don't: they light by Intensity alone). */
    glows(p) {
        const draws = curveDraws(p);
        return byGlow(p) && (draws === 'wire' || ((draws === 'voxels' || p.solidShape === 'tube') && draws !== 'points' && p.shading !== 'normal'));
    }

    /** How much of its Glow a point u (0..1) along it has: Glow toward the end ramps it, as a tree's to its tips. */
    glowAt(p, u) {
        const r = Math.max(-1, Math.min(1, p.glowRamp || 0));
        return r ? Math.max(0, Math.min(2, 1 + r * (2 * u - 1))) : 1;
    }

    /** Colour and alpha at u (0..1 along the copy's whole range) into rgba at o. */
    shade(p, u, solid, rgba, o) {
        // Along it as its gradient runs (model/gradient.js: its 2 to 4 colours, there and back, where it changes, biased, eased, repeated, shifted).
        const c = solid || schemeAt(this.schemeOf(p), gradientT(p, u), this.ca);
        rgba[o] = c.r;
        rgba[o + 1] = c.g;
        rgba[o + 2] = c.b;
        const fs = p.fadeStart ?? 1;
        rgba[o + 3] = Math.max(0, fs + ((p.fadeEnd ?? 1) - fs) * u);
    }

    drawLine(p, f, fn) {
        const C = this.copies(p);
        const S = Math.max(2, Math.min(8000, Math.round(p.samples || 400)));
        const strips = this.strips || (this.strips = []);
        strips.length = 0;
        const out = [0, 0, 0];
        const ws = p.widthStart ?? 1;
        const we = p.widthEnd ?? 1;
        const pixels = p.thicknessUnits === 'pixels';
        for (let k = 0; k < C; k++) {
            const [a, b] = copyRange(p, k);
            const frac = drawnFraction(p, k, f.time || 0);
            if (frac <= 0 || a === b) continue;
            const cut = withinMusic(...drawnRange(p, a, b, frac), this.span);
            if (!cut) continue;
            const [lo, hi] = cut;
            const { off, solid } = this.copyLook(p, k, C);
            const n = S + 1;
            const s = this.strip(k, n);
            for (let i = 0; i < n; i++) {
                const x = lo + ((hi - lo) * i) / S;
                fn(x, k, out);
                const ok = Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]);
                s.ok[i] = ok ? 1 : 0;
                s.xyz[i * 3] = out[0] + off[0];
                s.xyz[i * 3 + 1] = out[1] + off[1];
                s.xyz[i * 3 + 2] = out[2] + off[2];
                const u = (x - a) / (b - a);
                s.u[i] = u;
                s.width[i] = Math.max(0, (p.thickness ?? 0.02) * (ws + (we - ws) * u));
                if (ok) this.grow(s.xyz, i * 3, pixels ? 0 : s.width[i] / 2);
                this.shade(p, u, solid, s.rgba, i * 4);
            }
            strips.push(s);
        }
        if (p.emitOn) {
            let n = 0;
            strips.forEach((s) => { for (let i = 0; i < s.n; i++) if (s.ok[i]) n++; });
            const E = this.emitBuf(n);
            const ramp = this.glows(p);
            strips.forEach((s) => {
                let run = null;
                for (let i = 0; i < s.n; i++) {
                    if (!s.ok[i]) { run = null; continue; }
                    if (!run) { run = [this.emitCount, 0]; this.emitRuns.push(run); }
                    run[1]++;
                    E.pos.set(s.xyz.subarray(i * 3, i * 3 + 3), this.emitCount * 3);
                    E.col.set(s.rgba.subarray(i * 4, i * 4 + 3), this.emitCount * 3);
                    E.weight[this.emitCount] = s.rgba[i * 4 + 3] * (ramp ? this.glowAt(p, s.u[i]) : 1);
                    this.emitCount++;
                }
                this.emitDrawn += Math.abs(s.u[s.n - 1] - s.u[0]) / C;
            });
        }
        // A tube, its wireframe or voxels instead of the ribbon.
        const draws = curveDraws(p);
        const kind = draws === 'solid' ? (p.solidShape === 'tube' ? 'tube' : 'ribbon') : draws;
        this.hideLine(kind);
        if (kind !== 'ribbon') {
            // Their widths in the curve's own units (pixels made into them where it is).
            const k = pixels ? this.worldPerPixel(f.camera) / Math.max(1e-9, this.group.getWorldScale(this.ws).x) : 1;
            if (kind === 'tube') this.drawTube(p, f, strips, k);
            else if (kind === 'wire') this.drawWire(p, f, strips, k);
            else this.drawVoxels(p, f, strips, k);
            return;
        }
        const r = this.ribbon;
        r.write(strips);
        const u = r.material.uniforms;
        u.uRes.value.copy(this.size);
        u.uPixels.value = p.thicknessUnits === 'pixels' ? 1 : 0;
        // Widths in pixels are of a 1080-tall frame; scene widths scale with the curve.
        if (p.thicknessUnits === 'pixels') u.uScale.value = 1;
        else u.uScale.value = this.group.getWorldScale(this.ws).x;
        u.uOpacity.value = Math.max(0, Math.min(1, p.opacity ?? 1));
        // From the sun the ribbon is as wide in the scene as it looks: pixels become scene units where it is.
        r.depth.uniforms.uScale.value = pixels ? this.worldPerPixel(f.camera) : u.uScale.value;
        if (pixels && p.castShadow) this.bounds.expandByScalar(((p.thickness ?? 0.02) * Math.max(ws, we) * r.depth.uniforms.uScale.value) / Math.max(1e-6, u.uScale.value || 1));
        r.material.depthWrite = (p.opacity ?? 1) >= 0.999 && (p.fadeStart ?? 1) >= 0.999 && (p.fadeEnd ?? 1) >= 0.999;
    }

    /** A strip's buffers for copy k, kept between frames. */
    strip(k, n) {
        const pool = this.pool || (this.pool = []);
        let s = pool[k];
        if (!s || s.cap < n) {
            s = {
                cap: n, xyz: new Float32Array(n * 3), ok: new Uint8Array(n), width: new Float32Array(n), rgba: new Float32Array(n * 4), u: new Float32Array(n),
            };
            pool[k] = s;
        }
        s.n = n;
        return s;
    }

    /** Hides every way of drawing the line but `keep` (ribbon, tube, wire, voxels). */
    hideLine(keep = null) {
        if (keep !== 'ribbon') this.ribbon.mesh.visible = false;
        if (keep !== 'tube' && this.tube) this.tube.mesh.visible = false;
        if (keep !== 'wire' && this.wire) this.wire.visible = false;
        if (keep !== 'voxels' && this.vox) this.vox.hide();
    }

    /** Solid as a round tube, in the shared look (lit, flat, normals or glass). */
    drawTube(p, f, strips, k) {
        if (!this.tube) {
            this.tube = new Tube();
            this.tube.mesh.userData.objectId = this.object.userData.objectId;
            this.group.add(this.tube.mesh);
        }
        const sides = Math.max(3, Math.min(32, Math.round(p.tubeSides || 8)));
        const caps = p.tubeCaps !== false;
        const faded = this.tube.write(strips, k, sides, caps, (u) => this.glowAt(p, u));
        this.tube.looks.apply(this.tube.mesh, p, f, { doubleSided: !caps, faded });
        this.growTo(strips, k);
    }

    /** This frame's bounds: every sample, as wide as it is drawn. */
    growTo(strips, k) {
        strips.forEach((s) => { for (let i = 0; i < s.n; i++) if (s.ok[i]) this.grow(s.xyz, i * 3, s.width[i] * k * 0.5); });
    }

    /**
     * The tube's edges: a ring every so often (Rings along each copy) and
     * `sides` lines along it, in wide lines Line width pixels across (of a
     * 1080-tall frame), each in the curve's colour there (a fade darkens it;
     * Glow brightens it past white for a Glow effect). Arrowheads at the ends.
     */
    drawWire(p, f, strips, k) {
        if (!this.wire) {
            const mat = new LineMaterial({
                color: 0xffffff, vertexColors: true, linewidth: 1.5, transparent: true, worldUnits: false,
            });
            this.wire = new LineSegments2(new LineSegmentsGeometry(), mat);
            this.wire.frustumCulled = false;
            this.wire.userData.objectId = this.object.userData.objectId;
            this.group.add(this.wire);
        }
        const sides = Math.max(3, Math.min(32, Math.round(p.tubeSides || 8)));
        const rings = Math.max(0, Math.round(p.wireRings ?? 48));
        const along = p.wireAlong !== false;
        const glow = 1 + Math.max(0, p.glow || 0);
        const arrow = p.arrows ? Math.max(0, p.arrowSize ?? 0.06) : 0;
        const F = this.wireFrames || (this.wireFrames = {});
        const pos = [];
        const col = [];
        const ringPt = (s, i, j, r, out) => {
            const o = i * 3;
            const a = (j / sides) * Math.PI * 2;
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            out[0] = s.xyz[o] + (F.N[o] * ca + F.B[o] * sa) * r;
            out[1] = s.xyz[o + 1] + (F.N[o + 1] * ca + F.B[o + 1] * sa) * r;
            out[2] = s.xyz[o + 2] + (F.N[o + 2] * ca + F.B[o + 2] * sa) * r;
            return out;
        };
        const P = [0, 0, 0];
        const Q = [0, 0, 0];
        const seg = (a, b, s, ia, ib) => {
            pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
            [ia, ib].forEach((i) => {
                const al = s.rgba[i * 4 + 3];
                const g = 1 + (glow - 1) * this.glowAt(p, s.u[i]);
                col.push(s.rgba[i * 4] * al * g, s.rgba[i * 4 + 1] * al * g, s.rgba[i * 4 + 2] * al * g);
            });
        };
        strips.forEach((s) => {
            curveFrames(s, F);
            let valid = 0;
            for (let i = 0; i < s.n; i++) if (s.ok[i]) valid++;
            const every = rings > 0 ? Math.max(1, Math.round(Math.max(1, valid - 1) / rings)) : Infinity;
            let at = 0;
            for (let i = 0; i < s.n; i++) {
                if (!s.ok[i]) continue;
                const r = Math.max(0, s.width[i] * k * 0.5);
                const end = i === s.n - 1 || !s.ok[i + 1];
                const start = i === 0 || !s.ok[i - 1];
                if (rings > 0 && (at % every === 0 || end || start)) {
                    for (let j = 0; j < sides; j++) seg(ringPt(s, i, j, r, P), ringPt(s, i, j + 1, r, Q), s, i, i);
                }
                if (along && !end) {
                    const r1 = Math.max(0, s.width[i + 1] * k * 0.5);
                    for (let j = 0; j < sides; j++) seg(ringPt(s, i, j, r, P), ringPt(s, i + 1, j, r1, Q), s, i, i + 1);
                }
                if (arrow && end && !start) {
                    // An arrowhead at the end, pointing on along it (four barbs, square to each other).
                    const o = i * 3;
                    const tip = [s.xyz[o], s.xyz[o + 1], s.xyz[o + 2]];
                    for (const [u, w] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        const b = [0, 1, 2].map((d) => tip[d] - F.T[o + d] * arrow + (F.N[o + d] * u + F.B[o + d] * w) * arrow * 0.5);
                        seg(b, tip, s, i, i);
                    }
                }
                at++;
            }
        });
        const line = this.wire;
        line.visible = pos.length > 0;
        if (!pos.length) return;
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pos);
        geo.setColors(col);
        line.geometry.dispose();
        line.geometry = geo;
        const m = line.material;
        m.resolution.copy(this.size);
        m.linewidth = Math.max(0.25, p.wireWidth ?? 1.5) * (this.size.y / 1080);
        m.opacity = Math.max(0, Math.min(1, p.opacity ?? 1));
        line.castShadow = false;
        this.growTo(strips, k);
    }

    /**
     * The curve as voxels (Voxel size apart): on the scene's grid, each
     * sample's cell and, with Fill the thickness, every cell within its
     * radius; or along it, a cross-section of them every Voxel size,
     * turned with the curve's frame. Missing leaves cells out (the same
     * ones while they stay where they are), Scatter throws extra ones off
     * it. Each in the curve's colour and fade there, in the shared look.
     */
    drawVoxels(p, f, strips, k) {
        if (!this.vox) this.vox = new VoxelMesh(this.group, this.object.userData.objectId);
        const vs = Math.max(0.0005, p.voxelSize ?? 0.02);
        const grid = p.voxelGrid !== 'along';
        const fillIn = p.voxelSolid !== false;
        const drop = Math.max(0, Math.min(0.95, p.dropout || 0));
        const scat = Math.max(0, Math.min(1, p.scatter || 0));
        const reach = Math.max(0, p.scatterReach ?? 0.1);
        const MAX = 300000;
        const V = this.voxBuf || (this.voxBuf = {
            n: 0, cap: 0, xyz: null, q: null, rgba: null, id: null, u: null,
        });
        V.n = 0;
        const room = (n) => {
            if (V.cap >= n) return;
            const cap = Math.max(1024, Math.ceil(n * 1.5));
            const grow = (a, w) => { const b = new Float32Array(cap * w); if (a) b.set(a); return b; };
            V.xyz = grow(V.xyz, 3); V.q = grow(V.q, 4); V.rgba = grow(V.rgba, 4); V.id = grow(V.id, 1); V.u = grow(V.u, 1);
            V.cap = cap;
        };
        let capped = false;
        const add = (x, y, z, q, rgba, ro, id) => {
            if (V.n >= MAX) { capped = true; return; }
            room(V.n + 1);
            const n = V.n++;
            V.xyz[n * 3] = x; V.xyz[n * 3 + 1] = y; V.xyz[n * 3 + 2] = z;
            if (q) { V.q[n * 4] = q[0]; V.q[n * 4 + 1] = q[1]; V.q[n * 4 + 2] = q[2]; V.q[n * 4 + 3] = q[3]; } else { V.q[n * 4] = 0; V.q[n * 4 + 1] = 0; V.q[n * 4 + 2] = 0; V.q[n * 4 + 3] = 1; }
            V.rgba[n * 4] = rgba[ro]; V.rgba[n * 4 + 1] = rgba[ro + 1]; V.rgba[n * 4 + 2] = rgba[ro + 2]; V.rgba[n * 4 + 3] = rgba[ro + 3];
            V.id[n] = id;
            V.u[n] = curU;
        };
        const seen = this.voxSeen || (this.voxSeen = new Set());
        seen.clear();
        // A cell's number (17 bits an axis: ±65536 cells).
        const cellKey = (ix, iy, iz) => ((ix + 65536) * 131072 + (iy + 65536)) * 131072 + (iz + 65536);
        const C = [0, 0, 0];
        const col = new Float32Array(4);
        let curU = 0; // where along it the voxels being placed are (for their glow)
        const putCell = (x, y, z) => {
            const ix = Math.round(x / vs);
            const iy = Math.round(y / vs);
            const iz = Math.round(z / vs);
            if (Math.abs(ix) > 65535 || Math.abs(iy) > 65535 || Math.abs(iz) > 65535) return;
            const key = cellKey(ix, iy, iz);
            if (seen.has(key)) return;
            seen.add(key);
            if (drop > 0 && hash3(ix, iy, iz + 101) < drop) return;
            add(ix * vs, iy * vs, iz * vs, null, col, 0, hash3(ix, iy, iz + 211));
        };
        const F = this.voxFrames || (this.voxFrames = {});
        const q = [0, 0, 0, 1];
        const m3 = new THREE.Matrix4();
        const qq = new THREE.Quaternion();
        const tN = [0, 0, 0];
        const tB = [0, 0, 0];
        const tT = [0, 0, 0];
        let stepNo = 0;
        strips.forEach((s, si) => {
            if (!grid) curveFrames(s, F);
            let carry = 0; // along: how far past the last voxel the run has come
            for (let i = 0; i < s.n - 1; i++) {
                if (!s.ok[i] || !s.ok[i + 1]) continue;
                const a = i * 3;
                const b = (i + 1) * 3;
                const len = Math.hypot(s.xyz[b] - s.xyz[a], s.xyz[b + 1] - s.xyz[a + 1], s.xyz[b + 2] - s.xyz[a + 2]);
                // On the grid: every half cell (so none is skipped), the run's last point too;
                // along: every Voxel size, the distance carried on across samples.
                const runStart = i === 0 || !s.ok[i - 1];
                const runEnd = i === s.n - 2 || !s.ok[i + 2];
                const at = this.voxAt || (this.voxAt = []);
                at.length = 0;
                if (grid) {
                    const steps = Math.max(1, Math.ceil(len / (vs * 0.5)));
                    for (let q = 0; q < steps; q++) at.push((q / steps) * len);
                    if (runEnd) at.push(len);
                } else {
                    if (runStart) carry = vs;
                    let d = vs - carry;
                    for (; d <= len + 1e-12; d += vs) at.push(Math.min(len, d));
                    carry = at.length ? len - at[at.length - 1] : carry + len;
                }
                for (let ai = 0; ai < at.length; ai++) {
                    const d = at[ai];
                    const t = len > 0 ? Math.min(1, d / len) : 0;
                    for (let e = 0; e < 3; e++) C[e] = s.xyz[a + e] + (s.xyz[b + e] - s.xyz[a + e]) * t;
                    for (let e = 0; e < 4; e++) col[e] = s.rgba[i * 4 + e] + (s.rgba[(i + 1) * 4 + e] - s.rgba[i * 4 + e]) * t;
                    curU = s.u[i] + (s.u[i + 1] - s.u[i]) * t;
                    const r = Math.max(0, (s.width[i] + (s.width[i + 1] - s.width[i]) * t) * k * 0.5);
                    const n = fillIn && r > vs * 0.6 ? Math.ceil(r / vs) : 0;
                    if (grid) {
                        if (n) {
                            for (let dx = -n; dx <= n; dx++) {
                                for (let dy = -n; dy <= n; dy++) {
                                    for (let dz = -n; dz <= n; dz++) {
                                        if ((dx * dx + dy * dy + dz * dz) * vs * vs <= r * r) putCell(C[0] + dx * vs, C[1] + dy * vs, C[2] + dz * vs);
                                    }
                                }
                            }
                        } else putCell(C[0], C[1], C[2]);
                    } else {
                        // The frame here (between the samples'), and a cross-section of voxels square to it.
                        for (let e = 0; e < 3; e++) {
                            tT[e] = F.T[a + e] + (F.T[b + e] - F.T[a + e]) * t;
                            tN[e] = F.N[a + e] + (F.N[b + e] - F.N[a + e]) * t;
                        }
                        const lt = Math.hypot(tT[0], tT[1], tT[2]) || 1;
                        for (let e = 0; e < 3; e++) tT[e] /= lt;
                        const dn = tN[0] * tT[0] + tN[1] * tT[1] + tN[2] * tT[2];
                        for (let e = 0; e < 3; e++) tN[e] -= tT[e] * dn;
                        const ln = Math.hypot(tN[0], tN[1], tN[2]) || 1;
                        for (let e = 0; e < 3; e++) tN[e] /= ln;
                        tB[0] = tT[1] * tN[2] - tT[2] * tN[1];
                        tB[1] = tT[2] * tN[0] - tT[0] * tN[2];
                        tB[2] = tT[0] * tN[1] - tT[1] * tN[0];
                        m3.set(tT[0], tN[0], tB[0], 0, tT[1], tN[1], tB[1], 0, tT[2], tN[2], tB[2], 0, 0, 0, 0, 1);
                        qq.setFromRotationMatrix(m3);
                        q[0] = qq.x; q[1] = qq.y; q[2] = qq.z; q[3] = qq.w;
                        for (let u = -n; u <= n; u++) {
                            for (let w = -n; w <= n; w++) {
                                if (n && (u * u + w * w) * vs * vs > r * r) continue;
                                const id = hash3(stepNo * 97 + (u + 64) * 131 + (w + 64), si, 307);
                                if (drop > 0 && hash3(stepNo, (u + 64) * 131 + (w + 64), si + 401) < drop) continue;
                                add(
                                    C[0] + (tN[0] * u + tB[0] * w) * vs,
                                    C[1] + (tN[1] * u + tB[1] * w) * vs,
                                    C[2] + (tN[2] * u + tB[2] * w) * vs,
                                    q, col, 0, id,
                                );
                            }
                        }
                    }
                    // Scatter: now and then one thrown off it, within Scatter reach.
                    if (scat > 0 && hash3(stepNo, si, 503) < scat * 0.35) {
                        const z = hash3(stepNo, si, 509) * 2 - 1;
                        const ang = hash3(stepNo, si, 521) * Math.PI * 2;
                        const rr = Math.sqrt(Math.max(0, 1 - z * z));
                        const dist = reach * Math.cbrt(hash3(stepNo, si, 523));
                        const x = C[0] + rr * Math.cos(ang) * dist;
                        const y = C[1] + rr * Math.sin(ang) * dist;
                        const zz = C[2] + z * dist;
                        if (grid) putCell(x, y, zz);
                        else add(x, y, zz, q, col, 0, hash3(stepNo, si, 541));
                    }
                    stepNo++;
                }
            }
        });
        this.voxelsCapped = capped;
        // Into the instanced voxels: Fill of a cell each, turned (the frame's; the camera's for
        // squares and discs that face it), Voxel spin on top.
        const vox = this.vox;
        const geo = vox.geometryFor(p, V.n);
        vox.ensure(V.n, geo);
        const mesh = vox.mesh;
        const M = mesh.instanceMatrix.array;
        const IC = mesh.instanceColor.array;
        const IA = vox.alpha.array;
        const IG = vox.glow.array;
        const shape = p.voxelShape || 'cube';
        const facing = FACING_SHAPES.has(shape);
        const face = facing ? this.facing(f) : null;
        const fill = Math.max(0, p.fill ?? 0.9);
        const size = vs * fill;
        const spin = (p.voxelSpin || 0) * D2R;
        const axis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[p.voxelSpinAxis] || null;
        const together = !!p.voxelSpinTogether;
        const time = f.time || 0;
        const tq = new THREE.Quaternion();
        const sq = new THREE.Quaternion();
        const av = new THREE.Vector3();
        const pv = new THREE.Vector3();
        const sv = new THREE.Vector3(size, size, size);
        let faded = false;
        for (let n = 0; n < V.n; n++) {
            if (face) tq.copy(face);
            else tq.set(V.q[n * 4], V.q[n * 4 + 1], V.q[n * 4 + 2], V.q[n * 4 + 3]);
            if (spin && !facing) {
                const id = V.id[n];
                if (axis) av.fromArray(axis);
                else av.set(hash3(Math.floor(id * 1e6), 0, 7) - 0.5, hash3(Math.floor(id * 1e6), 0, 8) - 0.5, hash3(Math.floor(id * 1e6), 0, 9) - 0.5).normalize();
                tq.multiply(sq.setFromAxisAngle(av, spin * time + (together ? 0 : id * Math.PI * 2)));
            }
            pv.set(V.xyz[n * 3], V.xyz[n * 3 + 1], V.xyz[n * 3 + 2]);
            m3.compose(pv, tq, sv);
            m3.toArray(M, n * 16);
            IC[n * 3] = V.rgba[n * 4]; IC[n * 3 + 1] = V.rgba[n * 4 + 1]; IC[n * 3 + 2] = V.rgba[n * 4 + 2];
            IA[n] = V.rgba[n * 4 + 3];
            IG[n] = this.glowAt(p, V.u[n]);
            if (IA[n] < 0.999) faded = true;
            this.grow(V.xyz, n * 3, size);
        }
        vox.finish(V.n);
        vox.looks.apply(mesh, p, f, { doubleSided: FLAT_VOXELS.has(shape), faded });
    }

    /** Which way flat dots face: the camera, in the curve's own frame. */
    facing(f) {
        const q = this.cq.identity();
        if (f.camera) {
            this.group.getWorldQuaternion(this.wq).invert();
            f.camera.getWorldQuaternion(q);
            q.premultiply(this.wq);
        }
        return q;
    }

    drawDots(p, f, fn) {
        const C = this.copies(p);
        const N = Math.max(1, Math.min(20000, Math.round(p.dotCount || 1)));
        const total = C * N;
        if (!this.dotBuf || this.dotBuf.cap < total) {
            this.dotBuf = {
                cap: total, xyz: new Float32Array(total * 3), size: new Float32Array(total), rgba: new Float32Array(total * 4), spin: new Float32Array(total), glyph: new Float32Array(total),
            };
        }
        const B = this.dotBuf;
        const time = f.time || 0;
        // Characters: each point a glyph of the set, picked evenly at random
        // (each as likely, seeded by the point) or in turn along the curve,
        // and changed to another `glyphRate` times a second if asked.
        const glyphs = p.pointShape === 'glyphs';
        if (glyphs) (this.atlas || (this.atlas = new GlyphAtlas())).update(p);
        const G = glyphs ? this.atlas.glyphs.length : 1;
        const inOrder = p.glyphOrder === 'order';
        const glyphRate = Math.max(0, p.glyphRate || 0);
        const bass = f.live && f.freq ? bassLevel(f.freq) : 0;
        const jitter = (p.jitter || 0) * (1 + 4 * (p.reactivity || 0) * bass);
        const flow = p.flowSpeed || 0;
        const ws = p.widthStart ?? 1;
        const we = p.widthEnd ?? 1;
        const spinRate = (p.spin || 0) * D2R;
        const out = [0, 0, 0];
        let j = 0;
        let drawn = 0;
        const runs = [];
        for (let k = 0; k < C; k++) {
            const [a, b] = copyRange(p, k);
            const frac = drawnFraction(p, k, time);
            if (frac <= 0) continue;
            const cut = withinMusic(...drawnRange(p, a, b, frac), this.span);
            if (!cut) continue;
            const [lo, hi] = cut;
            const { off, solid } = this.copyLook(p, k, C);
            drawn += (b !== a ? Math.abs((hi - lo) / (b - a)) : 1) / C;
            let last = Infinity;
            for (let i = 0; i < N; i++) {
                // Still, the dots span the drawn range end to end; flowing,
                // they move along it and wrap.
                let v = flow ? i / N + flow * time : (N > 1 ? i / (N - 1) : 0);
                if (flow) v -= Math.floor(v);
                // (A run of them in order: a new one for each copy, and where flowing ones wrap.)
                if (v < last) runs.push([j, 0]);
                runs[runs.length - 1][1]++;
                last = v;
                const x = lo + (hi - lo) * v;
                fn(x, k, out);
                const o = j * 3;
                B.xyz[o] = out[0] + off[0] + (hash3(i, k, 0) * 2 - 1) * jitter;
                B.xyz[o + 1] = out[1] + off[1] + (hash3(i, k, 1) * 2 - 1) * jitter;
                B.xyz[o + 2] = out[2] + off[2] + (hash3(i, k, 2) * 2 - 1) * jitter;
                const u = b !== a ? (x - a) / (b - a) : 0;
                B.size[j] = Math.max(0, (p.dotSize ?? 0.04) * (ws + (we - ws) * u));
                this.grow(B.xyz, o, B.size[j]);
                B.spin[j] = spinRate * time + hash3(i, k, 3) * Math.PI * 2;
                if (glyphs) {
                    // Each point changes at its own moments, so they don't all flip at once.
                    const step = glyphRate ? Math.floor(glyphRate * time + hash3(i, k, 6)) : 0;
                    B.glyph[j] = inOrder
                        ? (i + k * N + step) % G
                        : Math.min(G - 1, Math.floor(hash3(i + step * 7919, k, 5 + (p.glyphSeed || 0)) * G));
                }
                this.shade(p, u, solid, B.rgba, j * 4);
                j++;
            }
        }
        if (p.emitOn) {
            const E = this.emitBuf(j);
            E.pos.set(B.xyz.subarray(0, j * 3));
            for (let i = 0; i < j; i++) {
                E.col.set(B.rgba.subarray(i * 4, i * 4 + 3), i * 3);
                E.weight[i] = B.rgba[i * 4 + 3];
            }
            this.emitRuns = runs;
            this.emitDrawn = drawn;
            this.emitCount = j;
        }
        this.dots.write(j, B.xyz, B.size, B.rgba, {
            glyphs: glyphs ? B.glyph : null,
            atlas: glyphs ? this.atlas : null,
            shape: p.pointShape || 'tetra',
            lit: !!p.lit,
            look: p,
            frame: f,
            face: this.facing(f),
            spin: spinRate ? B.spin : null,
            opacity: p.opacity ?? 1,
            wire: p.pointStyle === 'wire',
            wireWidth: p.pointWire,
            resolution: this.size,
            castShadow: !!p.castShadow,
        });
    }

    /** A spline's defining points, where they are now. */
    drawKnots(obj, p, f) {
        const st = isSplineObject(obj) ? this.splineState : null;
        if (!st || !p.showKnots || !st.points.length) { this.knots.hide(); return; }
        // Points that are objects of their own (the spline's children) draw their own markers.
        let idx = st.points.map((pt, i) => i).filter((i) => !this.knotOwners?.has(i));
        // A Sound spline's keypoints: once the music (or the drawn u) has reached them.
        const grow = new Map();
        if (obj.type === 'soundSpline' && (this.span || p.pointsByU)) {
            const span = drawnSpan(p, f.time);
            const cut = span && withinMusic(span[0], span[1], this.span);
            const us = knotU(st.sol);
            const over = Math.max(0, p.pointsAppear || 0);
            const eps = 1e-6;
            idx = cut ? idx.filter((i) => {
                const u = us[i];
                if (!(u >= cut[0] - eps && u <= cut[1] + eps)) return false;
                if (over > 0) {
                    const lead = !this.span && p.revealFrom === 'end' ? u - cut[0]
                        : !this.span && p.revealFrom === 'centre' ? Math.min(u - cut[0], cut[1] - u) : cut[1] - u;
                    const x = Math.max(0, Math.min(1, lead / over));
                    grow.set(i, x * x * (3 - 2 * x));
                }
                return true;
            }) : [];
        }
        if (!idx.length) { this.knots.hide(); return; }
        const n = idx.length;
        const xyz = new Float32Array(n * 3);
        const size = new Float32Array(n);
        const rgba = new Float32Array(n * 4);
        const spin = p.knotSpin ? new Float32Array(n) : null;
        const c = this.ca.set(p.knotColor || '#ffffff');
        idx.forEach((k, i) => {
            xyz.set(st.points[k], i * 3);
            size[i] = (p.knotSize ?? 0.035) * (grow.has(k) ? grow.get(k) : 1);
            this.grow(xyz, i * 3, size[i]);
            rgba.set([c.r, c.g, c.b, 1], i * 4);
            if (spin) spin[i] = knotAngle(p, k, f.time);
        });
        this.knots.write(n, xyz, size, rgba, {
            shape: p.knotShape || 'octa',
            lit: false,
            face: this.facing(f),
            spin,
            spinAxis: p.knotSpinAxis,
            opacity: p.opacity ?? 1,
            wire: p.knotStyle === 'wire',
            wireWidth: p.knotWire,
            resolution: this.size,
            castShadow: !!p.castShadow,
        });
    }

    /** A Sound spline coming in with the music: a marker where the sound is now. */
    drawHead(obj, p, f) {
        const ms = this.span;
        const sol = this.splineState?.sol;
        const span = ms && p.headOn ? drawnSpan(p, f.time) : null;
        const cut = span && withinMusic(span[0], span[1], ms);
        if (!cut || !sol) { this.head.hide(); return; }
        const at = splineAt(sol, cut[1], [0, 0, 0]);
        if (!at.every(Number.isFinite)) { this.head.hide(); return; }
        const c = this.ca.set(p.headColor || '#ffffff');
        const xyz = Float32Array.from(at);
        this.grow(xyz, 0, p.headSize ?? 0.05);
        this.head.write(1, xyz, Float32Array.of(p.headSize ?? 0.05), Float32Array.of(c.r, c.g, c.b, 1), {
            shape: p.headShape || 'sphere',
            lit: false,
            face: this.facing(f),
            spin: null,
            opacity: p.opacity ?? 1,
            wire: false,
            resolution: this.size,
            castShadow: !!p.castShadow,
        });
    }

    update() {}

    dispose() {
        this.ribbon.dispose();
        this.tube?.dispose();
        if (this.wire) { this.wire.geometry.dispose(); this.wire.material.dispose(); this.wire.removeFromParent(); }
        this.vox?.dispose();
        this.dots.dispose();
        this.atlas?.dispose();
        this.knots.dispose();
        this.head.dispose();
        this.spinNode.removeFromParent();
        this.handle.removeFromParent();
    }
}
