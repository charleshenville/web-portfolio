// Lens and film effects for the compositor's Effects: grain, a lens flare,
// lens distortion, chromatic aberration and motion blur. Each is a composer
// pass on display colour after gamma, run in the outliner's order with the
// haze and grade.
//
// Every size is a fraction of the frame (given in the inspector as pixels at
// 1280 wide), so the preview and an export at another size look alike; the
// flare's blurs run at a size set from the output's width, not the drawing's. And
// everything is a function of the frame's time but for Motion Blur's frame
// trails, which blend each frame into the last: an export renders its frames
// in order from a clean start, so it trails alike every time.

import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { boxGLSL, boxTaps, refSize } from '../../../lib/refBloom';

const REF_W = 1280;
const DEG = Math.PI / 180;

const VERT = /* glsl */`
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// A hash with no sine in it, so it is the same on every GPU (Dave Hoskins').
const HASH = /* glsl */`
vec3 hash33(vec3 p3) {
    p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.xxy + p3.yxx) * p3.zyx);
}`;

const half = () => ({ type: THREE.HalfFloatType, depthBuffer: false });
const material = (uniforms, fragmentShader) => new THREE.ShaderMaterial({
    uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false,
});
const centreOf = (p) => new THREE.Vector2(p.centreX ?? 0.5, p.centreY ?? 0.5);

/** A pass of one full-screen material, drawn to the screen when it is last. */
class OnePass extends Pass {
    constructor(mat) {
        super();
        this.material = mat;
        this.uniforms = mat.uniforms;
        this.quad = new FullScreenQuad(mat);
    }

    render(renderer, writeBuffer, readBuffer) {
        this.uniforms.tDiffuse.value = readBuffer.texture;
        renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
        this.quad.render(renderer);
    }

    dispose() { this.material.dispose(); this.quad.dispose(); }
}

// ---- Grain ------------------------------------------------------------------------
//
// Two octaves of smooth value noise per channel, new `rate` times a second
// (0 holds it still), mostly in the midtones as film's is when `response`
// is up, from grey to coloured with `chroma`.

const GRAIN_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float amount, cells, aspect, chroma, response, seed;
varying vec2 vUv;
${HASH}
vec3 cell(vec2 c) { return hash33(vec3(c, seed)) - 0.5; }
vec3 vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(cell(i), cell(i + vec2(1.0, 0.0)), u.x),
               mix(cell(i + vec2(0.0, 1.0)), cell(i + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
    vec4 src = texture2D(tDiffuse, vUv);
    vec2 p = vUv * vec2(cells, cells / aspect);
    // Smoothing narrows the noise; this brings it back to about +-1.
    vec3 g = (vnoise(p) + 0.5 * vnoise(p * 2.07 + vec2(17.3, 5.9))) * 2.6;
    g = mix(vec3(g.x), g, chroma);
    float l = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722));
    float m = 2.0 * clamp(l, 0.0, 1.0) - 1.0;
    float w = mix(1.0, 1.0 - m * m, response);
    gl_FragColor = vec4(src.rgb + g * amount * w * 0.25, src.a);
}`;

function makeGrain() {
    return new OnePass(material({
        tDiffuse: { value: null },
        amount: { value: 0 },
        cells: { value: REF_W },
        aspect: { value: 1 },
        chroma: { value: 0 },
        response: { value: 0 },
        seed: { value: 1 },
    }, GRAIN_FRAG));
}

function applyGrain(pass, p, { t, aspect }) {
    const u = pass.uniforms;
    u.amount.value = p.amount ?? 0;
    u.cells.value = REF_W / Math.max(0.25, p.grainSize ?? 1.5);
    u.aspect.value = aspect;
    u.chroma.value = p.chroma ?? 0;
    u.response.value = p.response ?? 0;
    const rate = Math.max(0, p.grainRate ?? 24);
    // A fresh field each step of the rate; kept small so the hash keeps its precision.
    u.seed.value = 1 + (rate > 0 ? Math.floor(t * rate + 1e-4) % 1021 : 0);
    return u.amount.value > 0;
}

// ---- Chromatic aberration --------------------------------------------------------
//
// The picture sampled along a short line through each point, red at one end
// and blue at the other: radially (lateral, growing to the corners by
// `falloff`) or all one way (linear). Three samples is the plain RGB split;
// more spread a spectrum.

const CA_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float spread, falloff, mode, aspect, samples;
uniform vec2 centre, dir;
varying vec2 vUv;
void main() {
    vec2 q = (vUv - centre) * vec2(1.0, 1.0 / aspect);
    vec2 o;
    if (mode < 0.5) {
        float rmax = length(vec2(0.5, 0.5 / aspect));
        float r = length(q);
        o = r > 1e-6 ? (q / r) * pow(r / rmax, falloff) * spread : vec2(0.0);
    } else {
        o = dir * spread;
    }
    vec2 ouv = o * vec2(1.0, aspect);
    int n = int(samples);
    vec3 sum = vec3(0.0);
    vec3 wsum = vec3(0.0);
    for (int i = 0; i < 32; i++) {
        if (i >= n) break;
        float s = float(i) / float(n - 1) - 0.5;
        vec3 w = max(vec3(0.0), 1.0 - abs(vec3(s) - vec3(0.5, 0.0, -0.5)) * 2.0);
        sum += texture2D(tDiffuse, vUv + ouv * s).rgb * w;
        wsum += w;
    }
    gl_FragColor = vec4(sum / max(wsum, vec3(1e-4)), texture2D(tDiffuse, vUv).a);
}`;

function makeChromatic() {
    return new OnePass(material({
        tDiffuse: { value: null },
        spread: { value: 0 },
        falloff: { value: 1 },
        mode: { value: 0 },
        aspect: { value: 1 },
        samples: { value: 3 },
        centre: { value: new THREE.Vector2(0.5, 0.5) },
        dir: { value: new THREE.Vector2(1, 0) },
    }, CA_FRAG));
}

function applyChromatic(pass, p, { aspect }) {
    const u = pass.uniforms;
    u.spread.value = (p.spread ?? 0) / REF_W;
    u.falloff.value = p.falloff ?? 1.5;
    u.mode.value = p.caMode === 'linear' ? 1 : 0;
    u.aspect.value = aspect;
    u.samples.value = Math.round(Math.min(32, Math.max(3, p.samples ?? 8)));
    u.centre.value.copy(centreOf(p));
    const a = (p.angle ?? 0) * DEG;
    u.dir.value.set(Math.cos(a), Math.sin(a));
    return Math.abs(u.spread.value) > 0;
}

// ---- Lens distortion -------------------------------------------------------------
//
// Radial: each point reads the picture at its distance from the centre
// scaled by 1 + k1 r^2 + k2 r^4 (r is 1 at the frame's corner). Positive is
// barrel, negative pincushion. Filling scales a barrel in until its corners
// reach the frame's; past the picture's edge is black, the edge stretched,
// or the picture mirrored. Fringe gives red and blue each a slightly
// different curve, as a real lens's glass does.

const DISTORT_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float k1, k2, zoom, fill, fringe, edge, aspect;
uniform vec2 centre;
varying vec2 vUv;
vec2 warp(float k) {
    vec2 d = (vUv - centre) * vec2(aspect, 1.0);
    vec2 rn = d / (0.5 * length(vec2(aspect, 1.0)));
    float r2 = dot(rn, rn);
    float f = 1.0 + k * r2 + k2 * r2 * r2;
    float s = zoom * (fill > 0.5 ? max(1.0 + k1 + k2, 1.0) : 1.0);
    return centre + (d * f / s) / vec2(aspect, 1.0);
}
vec4 look(vec2 uv) {
    if (edge > 1.5) uv = 1.0 - abs(1.0 - mod(uv, 2.0));
    else if (edge > 0.5) uv = clamp(uv, 0.0, 1.0);
    else if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
    return texture2D(tDiffuse, uv);
}
void main() {
    vec4 g = look(warp(k1));
    if (fringe > 0.0) {
        float r = look(warp(k1 + fringe * 0.08)).r;
        float b = look(warp(k1 - fringe * 0.08)).b;
        g = vec4(r, g.g, b, g.a);
    }
    gl_FragColor = g;
}`;

const EDGES = { black: 0, stretch: 1, mirror: 2 };

function makeDistortion() {
    return new OnePass(material({
        tDiffuse: { value: null },
        k1: { value: 0 },
        k2: { value: 0 },
        zoom: { value: 1 },
        fill: { value: 1 },
        fringe: { value: 0 },
        edge: { value: 0 },
        aspect: { value: 1 },
        centre: { value: new THREE.Vector2(0.5, 0.5) },
    }, DISTORT_FRAG));
}

function applyDistortion(pass, p, { aspect }) {
    const u = pass.uniforms;
    u.k1.value = p.distortion ?? 0;
    u.k2.value = p.cubic ?? 0;
    u.zoom.value = Math.max(0.05, p.zoom ?? 1);
    u.fill.value = p.fill === false ? 0 : 1;
    u.fringe.value = p.fringe ?? 0;
    u.edge.value = EDGES[p.edge] ?? 0;
    u.aspect.value = aspect;
    u.centre.value.copy(centreOf(p));
    return !!(u.k1.value || u.k2.value || u.fringe.value || u.zoom.value !== 1);
}

// ---- Lens flare ------------------------------------------------------------------
//
// John Chapman's screen-space flare, from what is bright in the picture (or
// a light of its own at a point): the bright parts at half then quarter
// size, blurred; ghosts of them mirrored through the centre, a halo ring and
// an anamorphic streak; those blurred again and added over the frame with a
// glow of the bright parts themselves. A light at a point also throws rays.

const BLUR_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform vec2 step;
varying vec2 vUv;
void main() {
    // A 9-tap Gaussian in five bilinear reads.
    vec3 c = texture2D(tDiffuse, vUv).rgb * 0.2270270270;
    c += texture2D(tDiffuse, vUv + step * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tDiffuse, vUv - step * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tDiffuse, vUv + step * 3.2307692308).rgb * 0.0702702703;
    c += texture2D(tDiffuse, vUv - step * 3.2307692308).rgb * 0.0702702703;
    gl_FragColor = vec4(c, 1.0);
}`;

const COPY_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0); }`;

const BRIGHT_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float threshold, mode, aspect, size, taps;
uniform vec2 pos, dstTexel;
uniform vec3 colour;
varying vec2 vUv;
// By luminance, so a saturated colour is not taken for a light.
vec3 bright(vec2 uv) {
    vec3 c = texture2D(tDiffuse, uv).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float k = clamp((l - threshold) / max(1e-3, 1.0 - threshold), 0.0, 1.0);
    return c * k * k;
}
${boxGLSL('bright')}
void main() {
    vec3 c;
    if (mode < 0.5) {
        c = boxed(vUv);
    } else {
        vec2 d = (vUv - pos) * vec2(aspect, 1.0);
        c = colour * exp(-dot(d, d) / max(1e-6, size * size));
    }
    gl_FragColor = vec4(c, 1.0);
}`;

const FEATURE_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float ghosts, spacing, halo, haloRadius, streak, streakLength, chroma, aspect;
uniform vec3 streakColour;
varying vec2 vUv;
vec3 chromaAt(vec2 uv, vec2 dir) {
    vec2 o = dir * chroma * 0.02;
    return vec3(texture2D(tDiffuse, uv + o).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - o).b);
}
float edgeFade(vec2 uv) {
    return 1.0 - clamp(length(vec2(0.5) - uv) / 0.7071, 0.0, 1.0);
}
void main() {
    vec2 flipped = vec2(1.0) - vUv;
    vec2 ghostVec = (vec2(0.5) - flipped) * spacing;
    vec2 gv = ghostVec * vec2(aspect, 1.0);
    vec2 dir = length(gv) > 1e-6 ? normalize(gv) / vec2(aspect, 1.0) : vec2(0.0);
    vec3 result = vec3(0.0);
    int n = int(ghosts);
    for (int i = 0; i < 12; i++) {
        if (i >= n) break;
        vec2 off = fract(flipped + ghostVec * float(i));
        float w = pow(edgeFade(off), 4.0);
        // Each ghost its own colour, as each element of a lens coats it.
        vec3 tint = mix(vec3(1.0), 0.6 + 0.4 * cos(6.2832 * (float(i) * 0.27 + vec3(0.0, 0.33, 0.67))), chroma);
        result += chromaAt(off, dir) * w * tint * 3.0;
    }
    if (halo > 0.0) {
        vec2 hv = dir * haloRadius;
        vec2 off = fract(flipped + hv);
        float w = pow(edgeFade(off), 5.0);
        result += chromaAt(off, dir) * w * halo * 3.0;
    }
    if (streak > 0.0) {
        float stepX = streakLength * 0.5 / 16.0;
        vec3 s = vec3(0.0);
        float ws = 0.0;
        for (int j = -16; j <= 16; j++) {
            float w = exp(-abs(float(j)) / 6.0);
            s += texture2D(tDiffuse, vUv + vec2(float(j) * stepX, 0.0)).rgb * w;
            ws += w;
        }
        result += s / ws * streak * 4.0 * streakColour;
    }
    gl_FragColor = vec4(result, 1.0);
}`;

const FLARE_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform sampler2D tFlare;
uniform sampler2D tBright;
uniform float intensity, glow, mode, rays, rayCount, rayAngle, size, aspect;
uniform vec2 pos;
uniform vec3 tint, colour;
varying vec2 vUv;
void main() {
    vec4 src = texture2D(tDiffuse, vUv);
    vec3 add = texture2D(tFlare, vUv).rgb * intensity + texture2D(tBright, vUv).rgb * glow;
    if (mode > 0.5 && rays > 0.0) {
        vec2 d = (vUv - pos) * vec2(aspect, 1.0);
        float r = length(d);
        float a = atan(d.y, d.x) - rayAngle;
        float ray = pow(abs(cos(a * rayCount * 0.5)), 60.0) + 0.35 * pow(abs(cos(a * rayCount * 0.5 + 1.5708)), 200.0);
        add += colour * ray * rays * exp(-r / max(1e-4, size * 8.0)) * intensity;
    }
    gl_FragColor = vec4(src.rgb + add * tint, src.a);
}`;

export class LensFlarePass extends Pass {
    constructor() {
        super();
        this.half = new THREE.WebGLRenderTarget(1, 1, half());
        this.qa = new THREE.WebGLRenderTarget(1, 1, half());
        this.qb = new THREE.WebGLRenderTarget(1, 1, half());
        this.bright = new THREE.WebGLRenderTarget(1, 1, half());
        this.brightMat = material({
            tDiffuse: { value: null },
            threshold: { value: 0.8 },
            mode: { value: 0 },
            aspect: { value: 1 },
            size: { value: 0.02 },
            pos: { value: new THREE.Vector2(0.5, 0.5) },
            colour: { value: new THREE.Color(1, 1, 1) },
            dstTexel: { value: new THREE.Vector2(1, 1) },
            taps: { value: 1 },
        }, BRIGHT_FRAG);
        // The width its blurs are measured against (the output's), or null
        // for the frame's own: set by the host before it is sized.
        this.refWidth = null;
        this.copyMat = material({ tDiffuse: { value: null } }, COPY_FRAG);
        this.blurMat = material({ tDiffuse: { value: null }, step: { value: new THREE.Vector2() } }, BLUR_FRAG);
        this.featureMat = material({
            tDiffuse: { value: null },
            ghosts: { value: 4 },
            spacing: { value: 0.35 },
            halo: { value: 0.5 },
            haloRadius: { value: 0.45 },
            streak: { value: 0 },
            streakLength: { value: 0.5 },
            chroma: { value: 0.3 },
            aspect: { value: 1 },
            streakColour: { value: new THREE.Color(1, 1, 1) },
        }, FEATURE_FRAG);
        this.flareMat = material({
            tDiffuse: { value: null },
            tFlare: { value: null },
            tBright: { value: null },
            intensity: { value: 1 },
            glow: { value: 0 },
            mode: { value: 0 },
            rays: { value: 0 },
            rayCount: { value: 6 },
            rayAngle: { value: 0 },
            size: { value: 0.02 },
            aspect: { value: 1 },
            pos: { value: new THREE.Vector2(0.5, 0.5) },
            tint: { value: new THREE.Color(1, 1, 1) },
            colour: { value: new THREE.Color(1, 1, 1) },
        }, FLARE_FRAG);
        this.quad = new FullScreenQuad(this.copyMat);
    }

    setSize(fw, fh) {
        // Its targets are sized from the reference width, not the frame's,
        // so the blurs cover the same share of the frame at any drawing size.
        const [w, h] = refSize(fw, fh, this.refWidth);
        const hw = Math.max(1, Math.round(w / 2));
        const hh = Math.max(1, Math.round(h / 2));
        const qw = Math.max(1, Math.round(w / 4));
        const qh = Math.max(1, Math.round(h / 4));
        this.half.setSize(hw, hh);
        this.qa.setSize(qw, qh);
        this.qb.setSize(qw, qh);
        this.bright.setSize(qw, qh);
    }

    draw(renderer, mat, target) {
        this.quad.material = mat;
        renderer.setRenderTarget(target);
        this.quad.render(renderer);
    }

    blur(renderer, rt, tmp) {
        const m = this.blurMat;
        m.uniforms.tDiffuse.value = rt.texture;
        m.uniforms.step.value.set(1 / rt.width, 0);
        this.draw(renderer, m, tmp);
        m.uniforms.tDiffuse.value = tmp.texture;
        m.uniforms.step.value.set(0, 1 / rt.height);
        this.draw(renderer, m, rt);
    }

    render(renderer, writeBuffer, readBuffer) {
        // The bright parts at half size (each the mean of the frame's pixels under it), then quarter, blurred.
        const bu = this.brightMat.uniforms;
        bu.tDiffuse.value = readBuffer.texture;
        bu.dstTexel.value.set(1 / this.half.width, 1 / this.half.height);
        bu.taps.value = boxTaps(readBuffer.width, readBuffer.height, this.half.width, this.half.height);
        this.draw(renderer, this.brightMat, this.half);
        this.copyMat.uniforms.tDiffuse.value = this.half.texture;
        this.draw(renderer, this.copyMat, this.bright);
        this.blur(renderer, this.bright, this.qb);
        this.blur(renderer, this.bright, this.qb);
        // Ghosts, halo and streak from them, blurred.
        this.featureMat.uniforms.tDiffuse.value = this.bright.texture;
        this.draw(renderer, this.featureMat, this.qa);
        this.blur(renderer, this.qa, this.qb);
        // Over the frame.
        const u = this.flareMat.uniforms;
        u.tDiffuse.value = readBuffer.texture;
        u.tFlare.value = this.qa.texture;
        u.tBright.value = this.bright.texture;
        this.draw(renderer, this.flareMat, this.renderToScreen ? null : writeBuffer);
    }

    dispose() {
        [this.half, this.qa, this.qb, this.bright].forEach((rt) => rt.dispose());
        [this.brightMat, this.copyMat, this.blurMat, this.featureMat, this.flareMat].forEach((m) => m.dispose());
        this.quad.dispose();
    }
}

function applyFlare(pass, p, { aspect }) {
    const point = p.flareSource === 'point';
    const b = pass.brightMat.uniforms;
    const f = pass.featureMat.uniforms;
    const c = pass.flareMat.uniforms;
    const pos = new THREE.Vector2(p.flareX ?? 0.5, p.flareY ?? 0.5);
    const size = Math.max(0.001, p.flareSize ?? 0.03);
    b.threshold.value = Math.min(0.999, p.threshold ?? 0.8);
    b.mode.value = point ? 1 : 0;
    b.aspect.value = aspect;
    b.size.value = size;
    b.pos.value.copy(pos);
    b.colour.value.set(p.flareColor || '#ffffff');
    f.ghosts.value = Math.round(Math.min(12, Math.max(0, p.ghosts ?? 4)));
    f.spacing.value = p.spacing ?? 0.35;
    f.halo.value = p.halo ?? 0;
    f.haloRadius.value = p.haloRadius ?? 0.45;
    f.streak.value = p.streak ?? 0;
    f.streakLength.value = p.streakLength ?? 0.5;
    f.chroma.value = p.chroma ?? 0;
    f.aspect.value = aspect;
    f.streakColour.value.set(p.streakColor || '#ffffff');
    c.intensity.value = p.intensity ?? 1;
    c.glow.value = p.glow ?? 0;
    c.mode.value = b.mode.value;
    c.rays.value = point ? (p.rays ?? 0) : 0;
    c.rayCount.value = Math.max(1, p.rayCount ?? 6);
    c.rayAngle.value = (p.rayAngle ?? 0) * DEG;
    c.size.value = size;
    c.aspect.value = aspect;
    c.pos.value.copy(pos);
    c.tint.value.set(p.tint || '#ffffff');
    c.colour.value.copy(b.colour.value);
    return c.intensity.value > 0 || c.glow.value > 0;
}

// ---- Motion blur -----------------------------------------------------------------
//
// Frames: each frame blended into the ones before it, fading over `trail`
// seconds, so whatever moves smears behind itself (while playing, and in
// exports; a paused frame is shown as it is). Directional, zoom and spin:
// the picture smeared along a line, out from a centre, or around it, with
// the shutter open across the middle of the move.

const STREAK_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform vec2 dir, centre;
uniform float zoom, spin, aspect, samples;
varying vec2 vUv;
${HASH}
void main() {
    int n = int(samples);
    // A different start per pixel, which turns the steps' banding into fine noise.
    float jitter = hash33(vec3(gl_FragCoord.xy, 7.0)).x - 0.5;
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 64; i++) {
        if (i >= n) break;
        float s = (float(i) + 0.5 + jitter) / float(n) - 0.5;
        vec2 d = (vUv - centre) * vec2(aspect, 1.0);
        float a = spin * s;
        d = mat2(cos(a), sin(a), -sin(a), cos(a)) * d * (1.0 + zoom * s);
        sum += texture2D(tDiffuse, centre + d / vec2(aspect, 1.0) + dir * s).rgb;
    }
    gl_FragColor = vec4(sum / float(n), texture2D(tDiffuse, vUv).a);
}`;

const MIX_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform sampler2D tOther;
uniform float k;
varying vec2 vUv;
void main() {
    vec4 a = texture2D(tDiffuse, vUv);
    gl_FragColor = vec4(mix(a.rgb, texture2D(tOther, vUv).rgb, k), a.a);
}`;

export class MotionBlurPass extends Pass {
    constructor() {
        super();
        this.streakMat = material({
            tDiffuse: { value: null },
            dir: { value: new THREE.Vector2() },
            centre: { value: new THREE.Vector2(0.5, 0.5) },
            zoom: { value: 0 },
            spin: { value: 0 },
            aspect: { value: 1 },
            samples: { value: 16 },
        }, STREAK_FRAG);
        this.mixMat = material({ tDiffuse: { value: null }, tOther: { value: null }, k: { value: 0 } }, MIX_FRAG);
        this.hist = [new THREE.WebGLRenderTarget(1, 1, half()), new THREE.WebGLRenderTarget(1, 1, half())];
        this.quad = new FullScreenQuad(this.mixMat);
        this.frames = false;
        this.keep = 0; // how much of the trail this frame keeps (0: start afresh)
        this.mix = 1;
        this.primed = false;
    }

    setSize(w, h) {
        this.hist.forEach((rt) => rt.setSize(w, h));
        this.primed = false;
    }

    draw(renderer, mat, target) {
        this.quad.material = mat;
        renderer.setRenderTarget(target);
        this.quad.render(renderer);
    }

    render(renderer, writeBuffer, readBuffer) {
        const out = this.renderToScreen ? null : writeBuffer;
        if (!this.frames) {
            this.streakMat.uniforms.tDiffuse.value = readBuffer.texture;
            this.draw(renderer, this.streakMat, out);
            return;
        }
        // The trail: this frame over the last trail, then the trail over this frame by the mix.
        const m = this.mixMat.uniforms;
        m.tDiffuse.value = readBuffer.texture;
        m.tOther.value = this.hist[0].texture;
        m.k.value = this.primed ? this.keep : 0;
        this.draw(renderer, this.mixMat, this.hist[1]);
        this.hist.reverse();
        this.primed = true;
        m.tOther.value = this.hist[0].texture;
        m.k.value = this.mix;
        this.draw(renderer, this.mixMat, out);
    }

    dispose() {
        this.hist.forEach((rt) => rt.dispose());
        this.streakMat.dispose();
        this.mixMat.dispose();
        this.quad.dispose();
    }
}

function applyMotionBlur(pass, p, { t, aspect, drawNo }) {
    const mode = p.mbMode || 'frames';
    const mix = Math.max(0, Math.min(1, p.amount ?? 1));
    pass.frames = mode === 'frames';
    pass.mix = mix;
    if (pass.frames) {
        // A trail only runs on from the frame drawn just before this one, a
        // moment earlier on the timeline: after a pause, a seek, a loop back
        // to the start, or a stretch switched off, it starts afresh.
        const dt = pass.lastT == null ? 0 : t - pass.lastT;
        const steady = dt > 0 && dt < 0.5 && pass.lastDraw === drawNo - 1;
        pass.lastDraw = drawNo;
        pass.lastT = t;
        pass.keep = steady ? Math.exp(-dt / Math.max(1e-3, p.trail ?? 0.08)) : 0;
        return mix > 0;
    }
    pass.lastDraw = null;
    pass.lastT = null;
    const u = pass.streakMat.uniforms;
    const a = (p.angle ?? 0) * DEG;
    const len = mode === 'directional' ? (p.length ?? 0) / REF_W : 0;
    u.dir.value.set(Math.cos(a) * len * mix, Math.sin(a) * len * aspect * mix);
    u.zoom.value = mode === 'zoom' ? (p.zoom ?? 0) * mix : 0;
    u.spin.value = mode === 'spin' ? (p.spin ?? 0) * DEG * mix : 0;
    u.centre.value.copy(centreOf(p));
    u.aspect.value = aspect;
    u.samples.value = Math.round(Math.min(64, Math.max(2, p.samples ?? 16)));
    return !!(len || u.zoom.value || u.spin.value) && mix > 0;
}

// ---- By type -----------------------------------------------------------------------

const LENS_FX = {
    grain: { make: makeGrain, apply: applyGrain },
    chromatic: { make: makeChromatic, apply: applyChromatic },
    distort: { make: makeDistortion, apply: applyDistortion },
    flare: { make: () => new LensFlarePass(), apply: applyFlare },
    motionblur: { make: () => new MotionBlurPass(), apply: applyMotionBlur },
};

export const isLensFx = (type) => Object.prototype.hasOwnProperty.call(LENS_FX, type);

/** A new composer pass for an effect of `type`. */
export const makeLensPass = (type) => LENS_FX[type].make();

/**
 * Push an effect's resolved parameters `p` onto its pass. `ctx` is
 * { t, aspect, drawNo }: the frame's time, the frame's width over its
 * height, and which draw this is. Returns whether the pass does anything.
 */
export const applyLensPass = (type, pass, p, ctx) => LENS_FX[type].apply(pass, p, ctx);
