// Bloom: whatever is brighter than the threshold, spread by a chain of half-
// size targets (a 13-tap downsample each step, then tent-filtered back up,
// each level added onto the one above), the dual-filter way. Linear HDR in,
// linear HDR out; the display pass adds it before the tone map.

import * as THREE from 'three';
import { QUAD_VERT } from './glsl';

const LEVELS = 6;

const DOWN_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;       // the source's texel
uniform int uPrefilter;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
vec3 prefilter(vec3 c) {
    float br = max(c.r, max(c.g, c.b));
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    float w = max(soft, br - uThreshold) / max(br, 1e-4);
    return c * w;
}
void main() {
    vec3 a = tap(vec2(-2.0, -2.0)), b = tap(vec2(0.0, -2.0)), c = tap(vec2(2.0, -2.0));
    vec3 d = tap(vec2(-2.0, 0.0)), e = tap(vec2(0.0, 0.0)), f = tap(vec2(2.0, 0.0));
    vec3 g = tap(vec2(-2.0, 2.0)), h = tap(vec2(0.0, 2.0)), i = tap(vec2(2.0, 2.0));
    vec3 j = tap(vec2(-1.0, -1.0)), k = tap(vec2(1.0, -1.0)), l = tap(vec2(-1.0, 1.0)), m = tap(vec2(1.0, 1.0));
    vec3 o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
    if (uPrefilter == 1) o = prefilter(min(o, vec3(64.0)));
    gl_FragColor = vec4(o, 1.0);
}`;

const UP_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uScatter;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
void main() {
    vec3 s = tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0));
    s += 2.0 * (tap(vec2(0.0, -1.0)) + tap(vec2(0.0, 1.0)) + tap(vec2(-1.0, 0.0)) + tap(vec2(1.0, 0.0)));
    s += 4.0 * tap(vec2(0.0));
    gl_FragColor = vec4(s / 16.0 * uScatter, 1.0);
}`;

export default class Bloom {
    constructor(renderer) {
        this.renderer = renderer;
        this.targets = [];
        for (let i = 0; i < LEVELS; i++) {
            this.targets.push(new THREE.WebGLRenderTarget(2, 2, {
                type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
            }));
        }
        this.down = new THREE.ShaderMaterial({
            vertexShader: QUAD_VERT,
            fragmentShader: DOWN_FRAG,
            depthTest: false,
            depthWrite: false,
            uniforms: {
                tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uPrefilter: { value: 0 }, uThreshold: { value: 1 }, uKnee: { value: 0.5 },
            },
        });
        this.up = new THREE.ShaderMaterial({
            vertexShader: QUAD_VERT,
            fragmentShader: UP_FRAG,
            depthTest: false,
            depthWrite: false,
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneFactor,
            blendEquation: THREE.AddEquation,
            uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uScatter: { value: 0.7 } },
        });
        this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.down);
        this.quad.frustumCulled = false;
        this.scene = new THREE.Scene();
        this.scene.add(this.quad);
        this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.width = 0;
        this.height = 0;
    }

    setSize(w, h) {
        if (w === this.width && h === this.height) return;
        this.width = w;
        this.height = h;
        let tw = Math.max(1, Math.round(w / 2));
        let th = Math.max(1, Math.round(h / 2));
        this.targets.forEach((t) => {
            t.setSize(tw, th);
            tw = Math.max(1, Math.round(tw / 2));
            th = Math.max(1, Math.round(th / 2));
        });
    }

    pass(material, target) {
        this.quad.material = material;
        this.renderer.setRenderTarget(target);
        this.renderer.render(this.scene, this.cam);
    }

    /** Bloom of `src` (a w×h linear texture); returns the result's texture. */
    render(src, w, h, p) {
        this.setSize(w, h);
        const r = this.renderer;
        const prevAuto = r.autoClear;
        r.autoClear = false;
        const d = this.down.uniforms;
        d.uThreshold.value = p.bloomThreshold;
        d.uKnee.value = Math.max(0.05, p.bloomThreshold * 0.5);
        // Down: the first with the threshold.
        let srcTex = src;
        let sw = w;
        let sh = h;
        for (let i = 0; i < LEVELS; i++) {
            d.tSrc.value = srcTex;
            d.uTexel.value.set(1 / sw, 1 / sh);
            d.uPrefilter.value = i === 0 ? 1 : 0;
            this.pass(this.down, this.targets[i]);
            srcTex = this.targets[i].texture;
            sw = this.targets[i].width;
            sh = this.targets[i].height;
        }
        // Up: each level added onto the one above.
        const u = this.up.uniforms;
        u.uScatter.value = 0.35 + 0.65 * p.bloomRadius;
        for (let i = LEVELS - 1; i > 0; i--) {
            const t = this.targets[i];
            u.tSrc.value = t.texture;
            u.uTexel.value.set(1 / t.width, 1 / t.height);
            this.pass(this.up, this.targets[i - 1]);
        }
        r.autoClear = prevAuto;
        return this.targets[0].texture;
    }

    dispose() {
        this.targets.forEach((t) => t.dispose());
        this.down.dispose();
        this.up.dispose();
        this.quad.geometry.dispose();
    }
}
