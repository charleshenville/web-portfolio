// Glows that look the same at any drawing size.
//
// A blur measured in pixels spreads over more of a small frame than a large
// one: three's UnrealBloomPass blurs a chain of targets sized from the frame
// it is given, so a glow tuned in a small preview came out tighter in a
// larger export. Here the chain is sized from a reference width instead
// (the output's), whatever size the frame is drawn at, and the frame is
// box-filtered down into it rather than read one texel in four, so a small
// bright point counts the same whether it is one pixel or four. The preview
// and the export then blur the same picture at the same size.

import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/** The most taps a side `boxed` averages (6 x 6 bilinear reads, about 12 x 12 pixels). */
export const MAX_BOX_TAPS = 6;

/**
 * GLSL for `vec3 boxed(vec2 uv)`: the mean of `fn(uv)` over the target
 * texel at `uv`, as `taps` x `taps` bilinear reads (each the mean of about
 * four source pixels). Needs `uniform vec2 dstTexel; uniform float taps;`
 * and `vec3 fn(vec2)` above it.
 */
export const boxGLSL = (fn) => /* glsl */`
vec3 boxed(vec2 uv) {
    int n = int(taps);
    vec3 s = vec3(0.0);
    for (int j = 0; j < ${MAX_BOX_TAPS}; j++) {
        if (j >= n) break;
        for (int i = 0; i < ${MAX_BOX_TAPS}; i++) {
            if (i >= n) break;
            vec2 o = (vec2(float(i), float(j)) + 0.5) / taps - 0.5;
            s += ${fn}(uv + o * dstTexel);
        }
    }
    return s / (taps * taps);
}`;

/** Taps a side to average a `src`-sized picture down into a `dst`-sized target. */
export function boxTaps(srcW, srcH, dstW, dstH) {
    const ratio = Math.max(srcW / Math.max(1, dstW), srcH / Math.max(1, dstH));
    return Math.max(1, Math.min(MAX_BOX_TAPS, Math.ceil(ratio / 2 - 1e-6)));
}

/** The working size for a frame `w` x `h` at reference width `refW` (null: the frame's own). */
export function refSize(w, h, refW) {
    if (!refW) return [w, h];
    const W = Math.max(2, Math.round(refW));
    return [W, Math.max(2, Math.round((W * h) / Math.max(1, w)))];
}

const HIGH_PASS_FRAG = /* glsl */`
uniform sampler2D tDiffuse;
uniform float luminosityThreshold, smoothWidth, taps;
uniform vec2 dstTexel;
varying vec2 vUv;
vec3 bright(vec2 uv) {
    vec3 c = texture2D(tDiffuse, uv).rgb;
    float v = dot(c, vec3(0.299, 0.587, 0.114));
    return c * smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v);
}
${boxGLSL('bright')}
void main() { gl_FragColor = vec4(boxed(vUv), 1.0); }`;

/**
 * UnrealBloomPass with its blur chain sized from `refWidth` (set it before
 * the pass is sized; null keeps three's behaviour) and its bright pass
 * box-filtered down from the frame.
 */
export class RefBloomPass extends UnrealBloomPass {
    constructor(...args) {
        super(...args);
        this.refWidth = null;
        const u = this.highPassUniforms;
        u.dstTexel = { value: new THREE.Vector2(1, 1) };
        u.taps = { value: 1 };
        const old = this.materialHighPassFilter;
        this.materialHighPassFilter = new THREE.ShaderMaterial({
            uniforms: u,
            vertexShader: old.vertexShader,
            fragmentShader: HIGH_PASS_FRAG,
        });
        old.dispose();
    }

    setSize(width, height) {
        const [w, h] = refSize(width, height, this.refWidth);
        super.setSize(w, h);
    }

    render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
        const rt = this.renderTargetBright;
        const u = this.highPassUniforms;
        u.dstTexel.value.set(1 / rt.width, 1 / rt.height);
        u.taps.value = boxTaps(readBuffer.width, readBuffer.height, rt.width, rt.height);
        super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    }
}
