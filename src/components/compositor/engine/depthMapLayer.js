// A depth take's Depth map: the frame's depth through a colour map, laid
// over the footage like a second picture (in the footage's own scene, so it
// covers the frame as the footage does, under the 3D in front of it).
//
// Everything about it is a plain parameter, so any of it can follow a
// controller: the range sliding with an LFO, the map's offset cycling, a
// band of light travelling out through the depth on every kick.
//
// Depth is placed between near and far on a scale (inverse, as disparity
// spaces it, by default: detail where things are close), 0 at near and 1 at
// far. The colour map runs the other way (its bright end near) unless
// inverted, can repeat as contour bands, and be posterised. A pulse is a
// band at a depth position (0 near, 1 far), moving on its own at a speed
// or wherever a controller puts it: it lights the depth it passes, shows
// only it, or darkens it. Edges light where depth jumps; detail lets the
// footage's light and shade through the colour.

import * as THREE from 'three';
import { DEPTH_SCALE_GLSL, DEPTH_SCALES, paletteTexture } from './depthPalettes';
import { setDifference } from './textObject';

const BLENDS = {
    normal: 0, add: 1, screen: 2, multiply: 3, difference: 4,
};

const HEAD = /* glsl */ `
${DEPTH_SCALE_GLSL}
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform sampler2D uPalette;
uniform sampler2D uFootage;
uniform float uHasFootage;
uniform float uNear, uFar, uScale, uCurve, uInvert, uRepeat, uOffset, uWrap, uMirror, uSteps, uClearFar;
uniform float uPulseOn, uPulseMode, uPulsePos, uPulseWidth, uPulseGain, uPulseCount;
uniform vec3 uPulseColor;
uniform float uEdge;
uniform vec3 uEdgeColor;
uniform float uDetail;
uniform float uBlend;
varying vec2 vDUv;
`;

const BODY = /* glsl */ `
float z = max(texture2D(uDepth, vDUv).r, 1e-4);
float d = depthAlong(z, uNear, uFar, uScale);
float a = (uClearFar > 0.5 && d > 1.0) ? 0.0 : 1.0;
float c = pow(clamp(1.0 - d, 0.0, 1.0), max(uCurve, 0.01));
if (uInvert > 0.5) c = 1.0 - c;
c = c * uRepeat + uOffset;
if (uWrap > 0.5) c = uMirror > 0.5 ? 1.0 - abs(mod(c, 2.0) - 1.0) : fract(c);
c = clamp(c, 0.0, 1.0);
if (uSteps > 1.5) c = min(floor(c * uSteps) / (uSteps - 1.0), 1.0);
vec3 col = texture2D(uPalette, vec2(c * (255.0 / 256.0) + 0.5 / 256.0, 0.5)).rgb;
if (uPulseOn > 0.5) {
    float w = max(uPulseWidth, 1e-4);
    float pd = d - uPulsePos;
    if (uPulseCount > 1.5) {
        float per = 1.0 / uPulseCount;
        pd = mod(pd + 0.5 * per, per) - 0.5 * per;
    }
    float g = exp(-(pd * pd) / (w * w));
    if (uPulseMode < 0.5) col += uPulseColor * g * uPulseGain;
    else if (uPulseMode < 1.5) a *= clamp(g * uPulseGain, 0.0, 1.0);
    else col *= 1.0 - clamp(g * uPulseGain, 0.0, 1.0);
}
if (uEdge > 0.0) {
    float l = log(z);
    float e = max(
        max(abs(log(max(texture2D(uDepth, vDUv + vec2(uTexel.x, 0.0)).r, 1e-4)) - l),
            abs(log(max(texture2D(uDepth, vDUv - vec2(uTexel.x, 0.0)).r, 1e-4)) - l)),
        max(abs(log(max(texture2D(uDepth, vDUv + vec2(0.0, uTexel.y)).r, 1e-4)) - l),
            abs(log(max(texture2D(uDepth, vDUv - vec2(0.0, uTexel.y)).r, 1e-4)) - l)));
    col = mix(col, uEdgeColor * max(1.0, uEdge), clamp(smoothstep(0.02, 0.2, e) * uEdge, 0.0, 1.0));
}
if (uDetail > 0.0 && uHasFootage > 0.5) {
    vec3 f = texture2D(uFootage, vDUv).rgb;
    float lum = sqrt(max(dot(f, vec3(0.2126, 0.7152, 0.0722)), 0.0));
    col = mix(col, col * lum * 2.0, uDetail);
}
diffuseColor.rgb *= col;
diffuseColor.a *= a;
`;

export default class DepthMapLayer {
    constructor() {
        this.palette = {};
        this.uniforms = {
            uDepth: { value: null },
            uTexel: { value: new THREE.Vector2(1, 1) },
            uPalette: { value: null },
            uFootage: { value: null },
            uHasFootage: { value: 0 },
            uNear: { value: 1 },
            uFar: { value: 100 },
            uScale: { value: 0 },
            uCurve: { value: 1 },
            uInvert: { value: 0 },
            uRepeat: { value: 1 },
            uOffset: { value: 0 },
            uWrap: { value: 0 },
            uMirror: { value: 0 },
            uSteps: { value: 0 },
            uClearFar: { value: 0 },
            uPulseOn: { value: 0 },
            uPulseMode: { value: 0 },
            uPulsePos: { value: 0 },
            uPulseWidth: { value: 0.05 },
            uPulseGain: { value: 1 },
            uPulseCount: { value: 1 },
            uPulseColor: { value: new THREE.Color() },
            uEdge: { value: 0 },
            uEdgeColor: { value: new THREE.Color() },
            uDetail: { value: 0 },
            uBlend: { value: 0 },
        };
        const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false });
        const uniforms = this.uniforms;
        m.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, uniforms);
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec2 vDUv;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDUv = uv;');
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>\n${HEAD}`)
                .replace('#include <map_fragment>', BODY)
                // Screen and difference take the colour premultiplied;
                // multiply takes a white where the layer is see-through.
                .replace('#include <dithering_fragment>', `#include <dithering_fragment>
                    if (uBlend > 3.5) gl_FragColor = vec4(gl_FragColor.rgb * gl_FragColor.a, gl_FragColor.a);
                    else if (uBlend > 2.5) gl_FragColor = vec4(mix(vec3(1.0), gl_FragColor.rgb, gl_FragColor.a), 1.0);
                    else if (uBlend > 1.5) gl_FragColor = vec4(gl_FragColor.rgb * gl_FragColor.a, gl_FragColor.a);`);
        };
        m.customProgramCacheKey = () => 'compositor-depth-map';
        this.material = m;
        this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
        this.mesh.renderOrder = 1; // over the footage
        this.mesh.visible = false;
        this.blend = null;
    }

    setBlend(name) {
        if (name === this.blend) return;
        this.blend = name;
        const m = this.material;
        const b = BLENDS[name] ?? 0;
        this.uniforms.uBlend.value = b;
        if (b === 1) {
            m.blending = THREE.AdditiveBlending;
        } else if (b === 2) {
            m.blending = THREE.CustomBlending;
            m.blendEquation = THREE.AddEquation;
            m.blendSrc = THREE.OneFactor;
            m.blendDst = THREE.OneMinusSrcColorFactor;
        } else if (b === 4) {
            setDifference(m);
        } else if (b === 3) {
            m.blending = THREE.CustomBlending;
            m.blendEquation = THREE.AddEquation;
            m.blendSrc = THREE.DstColorFactor;
            m.blendDst = THREE.ZeroFactor;
        } else {
            m.blending = THREE.NormalBlending;
        }
        m.needsUpdate = true;
    }

    /**
     * Set this frame. `P` is the Depth map's resolved parameters, or null
     * for none; `rig` the take's DepthRig; `footage` its texture (for
     * detail); `time` the timeline's (for a pulse that moves on its own);
     * `linear` whether float textures filter. Returns whether it shows.
     */
    apply(P, rig, footage, time, linear) {
        const on = !!P && P.visible !== false && (P.opacity ?? 1) > 0.002 && !!rig?.isDepth;
        const tex = on ? rig.mapTexture(linear) : null;
        this.mesh.visible = !!tex;
        if (!tex) return false;
        const U = this.uniforms;
        const fin = (v, d) => (Number.isFinite(v) ? v : d);
        U.uDepth.value = tex;
        U.uTexel.value.set(1 / rig.W, 1 / rig.H);
        U.uPalette.value = paletteTexture(this.palette, P.palette || 'turbo', [P.paletteFar, P.paletteMid, P.paletteNear]);
        U.uFootage.value = footage || null;
        U.uHasFootage.value = footage ? 1 : 0;
        const [aNear, aFar] = rig.zRange;
        const near = P.rangeAuto !== false ? aNear : Math.max(1e-3, fin(P.near, aNear));
        const far = P.rangeAuto !== false ? aFar : Math.max(near * 1.0001, fin(P.far, aFar));
        U.uNear.value = near;
        U.uFar.value = far;
        U.uScale.value = DEPTH_SCALES[P.scale] ?? 0;
        U.uCurve.value = Math.max(0.01, fin(P.curve, 1));
        U.uInvert.value = P.invert ? 1 : 0;
        const repeat = Math.max(0.01, fin(P.repeat, 1));
        const offset = fin(P.offset, 0) + fin(P.cycle, 0) * fin(time, 0);
        U.uRepeat.value = repeat;
        U.uOffset.value = offset;
        U.uWrap.value = Math.abs(repeat - 1) > 1e-6 || Math.abs(offset) > 1e-6 ? 1 : 0;
        U.uMirror.value = P.mirror ? 1 : 0;
        U.uSteps.value = Math.max(0, Math.round(fin(P.steps, 0)));
        U.uClearFar.value = P.clearFar ? 1 : 0;
        U.uPulseOn.value = P.bandOn ? 1 : 0;
        if (P.bandOn) {
            const speed = fin(P.bandSpeed, 0);
            const pos = fin(P.bandPos, 0) + speed * fin(time, 0);
            // A pulse that moves on its own loops through the range; one a controller places stays where it's put.
            U.uPulsePos.value = speed !== 0 ? pos - Math.floor(pos) : pos;
            U.uPulseMode.value = { glow: 0, reveal: 1, shadow: 2 }[P.bandKind] ?? 0;
            U.uPulseWidth.value = Math.max(1e-4, fin(P.bandWidth, 0.05));
            U.uPulseGain.value = Math.max(0, fin(P.bandGain, 1));
            U.uPulseCount.value = Math.max(1, Math.round(fin(P.bandCount, 1)));
            U.uPulseColor.value.set(P.bandColor || '#ffffff');
        }
        U.uEdge.value = Math.max(0, fin(P.edgeGlow, 0));
        U.uEdgeColor.value.set(P.edgeColor || '#ffffff');
        U.uDetail.value = Math.max(0, Math.min(1, fin(P.detail, 0)));
        this.material.opacity = Math.max(0, Math.min(1, fin(P.opacity, 1)));
        this.setBlend(P.blend || 'normal');
        return true;
    }

    dispose() {
        this.mesh.geometry.dispose();
        this.material.dispose();
        this.palette.tex?.dispose();
    }
}
