// What stands in front of the points, for their glow (lib/pointGlow.js).
//
// A points-only glow blooms the points on their own and lays the halo and
// its light over the frame. A point hidden behind something is left out of
// what blooms, but the halo of the points beside it still spread over
// whatever was in front of them: through a word in the scene, a model, the
// real scene in front of points at depth, or 2D text over the frame. This
// works out, per pixel, how much of the glow is stopped there:
//
//   - the depth of the nearest points around each pixel (the points drawn
//     on their own into a depth texture, then spread with a min pyramid, a
//     few levels so the reach follows the halo's), for the points in front
//     of the footage and for those at its depth (Layer: At depth), apart;
//   - the depth of what hides points: the solid 3D (cut-out text and
//     pictures only where they draw), and for the points at depth the real
//     scene's (a depth take's surface, a scan's depth-only copy);
//   - stopped where that is nearer than the points around it. Where no point
//     is near, nothing is stopped (the halo there is faint, and a surface far
//     behind them still catches their light);
//   - and, over it all, the 2D already laid over the frame (its coverage).
//
// Drawn at half the frame's size; the result is linear filtered.

import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

const NONE = 60000; // no point (or surface) here: farther than anything
const LEVELS = 6; // the pyramid's levels after the first (half, quarter...)
const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const LINEAR_FRAG = /* glsl */`
uniform sampler2D tA;
uniform sampler2D tB;
uniform float hasB;
uniform float near;
uniform float far;
uniform float ortho;
varying vec2 vUv;
float lin(float d) {
    if (d >= 0.99999) return ${NONE.toFixed(1)};
    if (ortho > 0.5) return near + d * (far - near);
    return (near * far) / (far - d * (far - near));
}
void main() {
    float b = hasB > 0.5 ? lin(texture2D(tB, vUv).r) : ${NONE.toFixed(1)};
    gl_FragColor = vec4(lin(texture2D(tA, vUv).r), b, 0.0, 1.0);
}`;

const MIN_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 texel;
varying vec2 vUv;
void main() {
    vec2 a = texture2D(tSrc, vUv + texel * vec2(-0.5, -0.5)).rg;
    vec2 b = texture2D(tSrc, vUv + texel * vec2(0.5, -0.5)).rg;
    vec2 c = texture2D(tSrc, vUv + texel * vec2(-0.5, 0.5)).rg;
    vec2 d = texture2D(tSrc, vUv + texel * vec2(0.5, 0.5)).rg;
    gl_FragColor = vec4(min(min(a, b), min(c, d)), 0.0, 1.0);
}`;

const COVER_FRAG = /* glsl */`
uniform sampler2D tL2;
uniform sampler2D tL3;
uniform sampler2D tL4;
uniform sampler2D tL5;
uniform vec2 t2;
uniform vec2 t3;
uniform vec2 t4;
uniform vec2 t5;
uniform sampler2D tSolid;
uniform sampler2D tReal;
uniform float hasReal;
uniform sampler2D tFlat;
uniform float hasFlat;
uniform float near;
uniform float far;
uniform float ortho;
varying vec2 vUv;
float lin(float d) {
    if (d >= 0.99999) return ${NONE.toFixed(1)};
    if (ortho > 0.5) return near + d * (far - near);
    return (near * far) / (far - d * (far - near));
}
// The nearest points (front, at depth) within a few texels of a level.
vec2 nearest(sampler2D t, vec2 texel) {
    vec2 m = vec2(${NONE.toFixed(1)});
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) m = min(m, texture2D(t, vUv + texel * vec2(float(x), float(y))).rg);
    return m;
}
float stopped(vec2 p, float solid, float real) {
    float P = min(p.x, p.y);
    if (P >= ${(NONE * 0.5).toFixed(1)}) return 0.0;
    // Points at depth are behind the real scene too; the others are only behind the 3D.
    float O = p.y < p.x ? min(solid, real) : solid;
    return O < P * 0.97 ? 1.0 : 0.0;
}
void main() {
    float solid = lin(texture2D(tSolid, vUv).r);
    float real = hasReal > 0.5 ? lin(texture2D(tReal, vUv).r) : ${NONE.toFixed(1)};
    float s = 0.25 * (stopped(nearest(tL2, t2), solid, real) + stopped(nearest(tL3, t3), solid, real)
        + stopped(nearest(tL4, t4), solid, real) + stopped(nearest(tL5, t5), solid, real));
    float f = hasFlat > 0.5 ? texture2D(tFlat, vUv).a : 0.0;
    gl_FragColor = vec4(vec3(max(s, f)), 1.0);
}`;

const FLAT_FRAG = /* glsl */`
uniform sampler2D tFlat;
uniform float hasFlat;
varying vec2 vUv;
void main() { gl_FragColor = vec4(vec3(hasFlat > 0.5 ? texture2D(tFlat, vUv).a : 0.0), 1.0); }`;

const depthTarget = () => {
    const rt = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
    rt.depthTexture = new THREE.DepthTexture(1, 1);
    return rt;
};
const floatTarget = () => new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
});
const quad = (fragmentShader, uniforms) => new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false,
}));

export default class PointCover {
    constructor(renderer) {
        this.renderer = renderer;
        this.depth = { a: depthTarget(), b: depthTarget(), solid: depthTarget(), real: depthTarget() };
        this.levels = Array.from({ length: LEVELS }, floatTarget);
        this.out = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
        const lens = () => ({ near: { value: 0.01 }, far: { value: 100 }, ortho: { value: 0 } });
        this.linear = quad(LINEAR_FRAG, {
            tA: { value: null }, tB: { value: null }, hasB: { value: 0 }, ...lens(),
        });
        this.min = quad(MIN_FRAG, { tSrc: { value: null }, texel: { value: new THREE.Vector2() } });
        this.cover = quad(COVER_FRAG, {
            ...Object.fromEntries([2, 3, 4, 5].flatMap((k) => [[`tL${k}`, { value: null }], [`t${k}`, { value: new THREE.Vector2() }]])),
            tSolid: { value: null },
            tReal: { value: null },
            hasReal: { value: 0 },
            tFlat: { value: null },
            hasFlat: { value: 0 },
            ...lens(),
        });
        this.flatOnly = quad(FLAT_FRAG, { tFlat: { value: null }, hasFlat: { value: 0 } });
    }

    /** Size everything for a frame of `w` x `h` (drawn at half that). */
    setSize(w, h) {
        const hw = Math.max(1, Math.round(w / 2));
        const hh = Math.max(1, Math.round(h / 2));
        if (this.out.width === hw && this.out.height === hh) return;
        Object.values(this.depth).forEach((rt) => rt.setSize(hw, hh));
        this.levels.forEach((rt, i) => rt.setSize(Math.max(1, hw >> i), Math.max(1, hh >> i)));
        this.out.setSize(hw, hh);
    }

    /** The target the depth of `which` ('a' front points, 'b' points at depth, 'solid', 'real') is drawn into. */
    target(which) { return this.depth[which]; }

    /**
     * The cover from what was drawn into the targets (`hasB`: points at
     * depth were drawn; `hasReal`: the real scene was), with `flat` (the 2D
     * laid so far, its alpha) over it. `cam` is the camera they were drawn
     * through. Returns the texture (red: how much of the glow is stopped).
     */
    finish(cam, { hasB = false, hasReal = false, flat = null }) {
        const r = this.renderer;
        const setLens = (u) => {
            u.near.value = cam.near;
            u.far.value = cam.far;
            u.ortho.value = cam.isOrthographicCamera ? 1 : 0;
        };
        let u = this.linear.material.uniforms;
        u.tA.value = this.depth.a.depthTexture;
        u.tB.value = this.depth.b.depthTexture;
        u.hasB.value = hasB ? 1 : 0;
        setLens(u);
        r.setRenderTarget(this.levels[0]);
        this.linear.render(r);
        for (let i = 1; i < LEVELS; i++) {
            u = this.min.material.uniforms;
            u.tSrc.value = this.levels[i - 1].texture;
            u.texel.value.set(1 / this.levels[i - 1].width, 1 / this.levels[i - 1].height);
            r.setRenderTarget(this.levels[i]);
            this.min.render(r);
        }
        u = this.cover.material.uniforms;
        [2, 3, 4, 5].forEach((k) => {
            const L = this.levels[Math.min(LEVELS - 1, k)];
            u[`tL${k}`].value = L.texture;
            u[`t${k}`].value.set(1 / L.width, 1 / L.height);
        });
        u.tSolid.value = this.depth.solid.depthTexture;
        u.tReal.value = this.depth.real.depthTexture;
        u.hasReal.value = hasReal ? 1 : 0;
        u.tFlat.value = flat;
        u.hasFlat.value = flat ? 1 : 0;
        setLens(u);
        r.setRenderTarget(this.out);
        this.cover.render(r);
        return this.out.texture;
    }

    /** Only the 2D laid so far (a glow of the 3D objects: they are in its source, in front or not). */
    flatCover(flat) {
        const r = this.renderer;
        const u = this.flatOnly.material.uniforms;
        u.tFlat.value = flat;
        u.hasFlat.value = flat ? 1 : 0;
        r.setRenderTarget(this.out);
        this.flatOnly.render(r);
        return this.out.texture;
    }

    dispose() {
        Object.values(this.depth).forEach((rt) => { rt.depthTexture.dispose(); rt.dispose(); });
        this.levels.forEach((rt) => rt.dispose());
        this.out.dispose();
        [this.linear, this.min, this.cover, this.flatOnly].forEach((q) => { q.material.dispose(); q.dispose(); });
    }
}
