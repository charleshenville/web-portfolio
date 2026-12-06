// The one colour grade. The compositor's Grade effect (over the frame), the
// footage, each video track and every screen (a prop's, a window's) grade
// with it: the same parameters, the same shader, the same panel
// (compositor/ui/GradePanel.js). Each shows what makes sense there (only the
// effect has a vignette: it is of the frame, not of a picture).
//
// On a display-referred colour, in this order:
//
//   the key        colour isolation picks its colour from the picture as it
//                  comes in (before any of the grade), so grading it doesn't
//                  move the selection;
//   basic          invert; exposure, temperature, tint (in linear light);
//                  shadows and highlights (the dark and the bright parts,
//                  black and white left where they are); lift;
//   wheels         lift, gamma and gain, each a colour and a level: the
//                  shadows, midtones and highlights pushed toward a hue;
//                  then contrast and gamma;
//   curves         a master curve, then red, green and blue;
//   colour         saturation, vibrance (the dull colours more than the
//                  vivid), hue;
//   isolation      inside the key and outside it each their own saturation
//                  and exposure (and inside, a hue turn): a colour splash is
//                  the outside at no saturation.

import * as THREE from 'three';

import {
    GRADE_DEFAULTS, CURVE_CHANNELS, curvePoints, curveFn, curvesStraight,
} from './gradeParams';

export * from './gradeParams';

const fin = (v, d) => (Number.isFinite(v) ? v : d);

const LUT = 256;

/** The curves baked into a row of LUT texels: red, green, blue, each after the master. */
function bakeCurves(curves, data) {
    const [m, r, g, bl] = CURVE_CHANNELS.map((c) => curveFn(curvePoints(curves, c)));
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    for (let i = 0; i < LUT; i++) {
        const v = clamp01(m(i / (LUT - 1)));
        data[i * 4] = Math.round(clamp01(r(v)) * 255);
        data[i * 4 + 1] = Math.round(clamp01(g(v)) * 255);
        data[i * 4 + 2] = Math.round(clamp01(bl(v)) * 255);
        data[i * 4 + 3] = 255;
    }
}

function lutTexture() {
    const data = new Uint8Array(LUT * 4);
    bakeCurves(null, data);
    const tex = new THREE.DataTexture(data, LUT, 1, THREE.RGBAFormat);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
}

// ---- Wheels ----------------------------------------------------------------------

const LUMA = [0.2126, 0.7152, 0.0722];

/** A push toward a hue (degrees) of no brightness of its own, `amt` long at its strongest channel. */
function hueVector(hue, amt) {
    const h = ((((hue % 360) + 360) % 360) / 60);
    const x = 1 - Math.abs((h % 2) - 1);
    const rgb = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
    const y = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
    const v = rgb.map((c) => c - y);
    const big = Math.max(...v.map(Math.abs)) || 1;
    return v.map((c) => (c / big) * amt);
}

// ---- The shader ------------------------------------------------------------------

/** The grade's uniforms (set by setGrade, or setGradeUniforms for a picture's own). */
export function gradeUniforms() {
    return {
        gOn: { value: 0 },
        gA: { value: new THREE.Vector4(0, 1, 1, 1) },
        gB: { value: new THREE.Vector4(0, 0, 0, 0) },
        gC: { value: new THREE.Vector4(0, 0, 0, 0) },
        gLift: { value: new THREE.Vector3(0, 0, 0) },
        gGamma: { value: new THREE.Vector3(1, 1, 1) },
        gGain: { value: new THREE.Vector3(1, 1, 1) },
        gCurveOn: { value: 0 },
        gCurve: { value: null, key: '' },
        gIsoA: { value: new THREE.Vector4(0, 0, 0.05, 0.05) },
        gIsoB: { value: new THREE.Vector4(0.15, 0, 1, 0) },
        gIsoC: { value: new THREE.Vector4(0, 1, 0, 0) },
        gIsoD: { value: new THREE.Vector4(0, 0, 0, 0) },
    };
}

/**
 * The grade's GLSL: its uniforms and `vec3 gradeColor(vec3 c)`, on a
 * display-referred colour.
 */
export const GRADE_GLSL = /* glsl */`
uniform vec4 gA;      // exposure, contrast, gamma, saturation
uniform vec4 gB;      // temperature, tint, hue (radians), lift
uniform vec4 gC;      // vibrance, shadows, highlights, invert
uniform vec3 gLift;   // the wheels: added in the shadows,
uniform vec3 gGamma;  // the midtones' power,
uniform vec3 gGain;   // and the highlights' scale
uniform float gCurveOn;
uniform sampler2D gCurve;
uniform vec4 gIsoA;   // on, hue (turns), half its range, softness (turns)
uniform vec4 gIsoB;   // least saturation, darkest, brightest, everything but it
uniform vec4 gIsoC;   // inside: hue turn (radians), saturation, exposure; show the selection
uniform vec4 gIsoD;   // outside: saturation, exposure
const vec3 gradeY = vec3(0.2126, 0.7152, 0.0722);
vec3 gradeHueRotate(vec3 c, float a) {
    const vec3 k = vec3(0.57735027);
    float ca = cos(a);
    return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
vec3 gradeHsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 gradeSat(vec3 c, float s) { return mix(vec3(dot(c, gradeY)), c, s); }
vec3 gradeExpose(vec3 c, float e) {
    if (e == 0.0) return c;
    return pow(pow(max(c, 0.0), vec3(2.2)) * exp2(e), vec3(1.0 / 2.2));
}
// How much of a colour isolation's selection a colour is.
float gradeKey(vec3 c) {
    vec3 hsv = gradeHsv(c);
    float d = abs(fract(hsv.x - gIsoA.y + 0.5) - 0.5);
    float k = 1.0 - smoothstep(gIsoA.z, gIsoA.z + max(gIsoA.w, 1e-4), d);
    // Greys have no hue to speak of: only colours this saturated count.
    k *= smoothstep(gIsoB.x * 0.6, gIsoB.x + 0.02, hsv.y);
    float y = dot(c, gradeY);
    if (gIsoB.y > 0.001) k *= smoothstep(gIsoB.y - 0.04, gIsoB.y + 0.04, y);
    if (gIsoB.z < 0.999) k *= 1.0 - smoothstep(gIsoB.z - 0.04, gIsoB.z + 0.04, y);
    return gIsoB.w > 0.5 ? 1.0 - k : k;
}
vec3 gradeCurve(vec3 c) {
    vec3 u = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
    return vec3(texture2D(gCurve, vec2(u.r, 0.5)).r, texture2D(gCurve, vec2(u.g, 0.5)).g, texture2D(gCurve, vec2(u.b, 0.5)).b);
}
vec3 gradeColor(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    float key = gIsoA.x > 0.5 ? gradeKey(c) : 0.0;
    // Inverted first, so the rest of the grade works on the negative.
    if (gC.w > 0.5) c = 1.0 - c;
    vec3 l = pow(c, vec3(2.2));
    l *= exp2(gA.x);
    l *= vec3(1.0 + 0.25 * gB.x, 1.0 - 0.2 * gB.y, 1.0 - 0.25 * gB.x);
    c = clamp(pow(max(l, 0.0), vec3(1.0 / 2.2)), 0.0, 1.0);
    // Shadows and highlights: scaled by how dark (bright) it is, black and white kept.
    float y = dot(c, gradeY);
    float iy = 1.0 - y;
    c *= max(0.0, 1.0 + 1.2 * (gC.y * iy * iy + gC.z * y * iy));
    c = clamp(c, 0.0, 1.0);
    c = c + gB.w * (1.0 - c);
    c = c + gLift * (1.0 - c);
    c = max(c * gGain, 0.0);
    c = pow(c, 1.0 / max(gGamma, vec3(0.05)));
    c = (c - 0.5) * gA.y + 0.5;
    c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / max(gA.z, 0.05)));
    if (gCurveOn > 0.5) c = gradeCurve(c);
    c = gradeSat(c, gA.w);
    if (gC.x != 0.0) {
        float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
        c = gradeSat(c, max(0.0, 1.0 + gC.x * (1.0 - s)));
    }
    c = clamp(gradeHueRotate(c, gB.z), 0.0, 1.0);
    if (gIsoA.x > 0.5) {
        if (gIsoC.w > 0.5) return vec3(key);
        vec3 inside = gradeExpose(clamp(gradeHueRotate(gradeSat(c, gIsoC.y), gIsoC.x), 0.0, 1.0), gIsoC.z);
        vec3 outside = gradeExpose(gradeSat(c, gIsoD.x), gIsoD.y);
        c = mix(outside, inside, key);
    }
    return clamp(c, 0.0, 1.0);
}`;

/** Declarations for a shader that grades a picture: GRADE_GLSL, and `gradePicture` on linear light. */
export const GRADE_PICTURE_DECL = /* glsl */`
uniform float gOn;
${GRADE_GLSL}
// A linear-light picture colour, graded as it is seen.
vec3 gradePicture(vec3 c) {
    if (gOn < 0.5) return c;
    vec3 seen = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
    return pow(gradeColor(seen), vec3(2.2));
}`;

/** Set gradeUniforms `u` from grade params p (whether p has the grade on or not). */
export function setGrade(u, p = {}) {
    if (!u) return;
    const v = (k) => fin(p[k], GRADE_DEFAULTS[k]);
    u.gA.value.set(v('exposure'), v('contrast'), v('gamma'), v('saturation'));
    u.gB.value.set(v('temperature'), v('tint'), (v('hue') * Math.PI) / 180, v('lift'));
    u.gC.value.set(v('vibrance'), v('shadows'), v('highlights'), p.invert ? 1 : 0);
    const sh = hueVector(v('shHue'), v('shAmt'));
    const md = hueVector(v('mdHue'), v('mdAmt'));
    const hl = hueVector(v('hlHue'), v('hlAmt'));
    u.gLift.value.set(...sh.map((c) => v('shLum') * 0.5 + c * 0.25));
    u.gGamma.value.set(...md.map((c) => 2 ** (v('mdLum') + c * 0.5)));
    u.gGain.value.set(...hl.map((c) => 1 + v('hlLum') + c * 0.4));
    // Curves: baked into this grade's own row of texels when they change.
    const straight = curvesStraight(p.curves);
    u.gCurveOn.value = straight ? 0 : 1;
    if (!straight) {
        const key = JSON.stringify(p.curves);
        if (!u.gCurve.value || u.gCurve.key !== key) {
            if (!u.gCurve.value || !u.gCurve.own) { u.gCurve.value = lutTexture(); u.gCurve.own = true; }
            bakeCurves(p.curves, u.gCurve.value.image.data);
            u.gCurve.value.needsUpdate = true;
            u.gCurve.key = key;
        }
    }
    u.gIsoA.value.set(
        p.isoOn ? 1 : 0,
        v('isoHue') / 360,
        Math.max(0, v('isoRange')) / 720,
        Math.max(0, v('isoSoft')) / 360,
    );
    u.gIsoB.value.set(v('isoSatMin'), v('isoLumLo'), v('isoLumHi'), p.isoInvert ? 1 : 0);
    u.gIsoC.value.set((v('isoInHue') * Math.PI) / 180, v('isoInSat'), v('isoInExposure'), p.isoShow ? 1 : 0);
    u.gIsoD.value.set(v('isoOutSat'), v('isoOutExposure'), 0, 0);
}

/** Set gradeUniforms `u` from params p (gradeOn and the grade's), or turn the grade off when p is null. */
export function setGradeUniforms(u, p) {
    if (!u) return;
    u.gOn.value = p?.gradeOn ? 1 : 0;
    if (p?.gradeOn) setGrade(u, p);
}

/** Free a grade's own curve texture. */
export function disposeGrade(u) {
    if (u?.gCurve?.own) { u.gCurve.value?.dispose(); u.gCurve.value = null; u.gCurve.own = false; u.gCurve.key = ''; }
}

// ---- A graded picture ------------------------------------------------------------
//
// A picture's own grade (its gradeOn and grade params), applied to its
// texels as they are read, before anything else in the material (a screen's
// brightness) or over it.

/** A MeshBasicMaterial that grades its map; setPictureGrade sets the grade. */
export function gradeMaterial(opts) {
    const m = new THREE.MeshBasicMaterial(opts);
    const u = gradeUniforms();
    m.userData.grade = u;
    m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, u);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
${GRADE_PICTURE_DECL}`)
            // The map is decoded to linear light; the grade works on what is
            // seen, and on the picture alone, before the colour scales it.
            .replace('#include <map_fragment>', `#ifdef USE_MAP
vec4 gradeTexel = texture2D(map, vMapUv);
gradeTexel.rgb = gradePicture(gradeTexel.rgb);
diffuseColor *= gradeTexel;
#endif`);
    };
    m.customProgramCacheKey = () => 'compositor-graded-picture-2';
    return m;
}

/**
 * Grade what any material draws (a mesh, lit or not, or points) with
 * gradeUniforms `u`: its final colour, after its lighting, as the video's
 * picture is graded. Keeps the hooks it already has (and they keep it).
 */
export function hookGrade(material, u) {
    if (!material || material.userData.gradeHooked) return;
    material.userData.gradeHooked = true;
    const prev = material.onBeforeCompile;
    const prevKey = material.customProgramCacheKey;
    material.onBeforeCompile = (shader, renderer) => {
        prev?.call(material, shader, renderer);
        Object.assign(shader.uniforms, u);
        let fs = shader.fragmentShader.replace('#include <common>', `#include <common>\n${GRADE_PICTURE_DECL}`);
        const LINE = 'gl_FragColor.rgb = gradePicture(gl_FragColor.rgb);';
        if (fs.includes('#include <output_fragment>')) {
            fs = fs.replace('#include <output_fragment>', `#include <output_fragment>\n${LINE}`);
        } else {
            // (The normal material writes its colour itself: graded at its end.)
            const end = fs.lastIndexOf('}');
            fs = `${fs.slice(0, end)}${LINE}\n${fs.slice(end)}`;
        }
        shader.fragmentShader = fs;
    };
    material.customProgramCacheKey = () => `${prevKey ? prevKey.call(material) : ''}|graded`;
    material.needsUpdate = true;
}

/** Grade `m` (a gradeMaterial) by params p (gradeOn and the grade's), or not at all when p is null. */
export function setPictureGrade(m, p) {
    setGradeUniforms(m.userData.grade, p);
}
