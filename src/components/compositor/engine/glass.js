// Glass: a material for shapes and for text, pictures and visualizers in the
// scene (flat or extruded). It is drawn after the rest of the 3D, on a layer
// of its own (LAYER.GLASS, Engine.drawGlass), over the finished frame and
// against its depth, reading a copy of that frame (footage, scan, objects,
// windows: whatever is behind it) through itself:
//
//   Refraction  the index of refraction: the view bent through its surface
//               by Snell's law, carried Thickness into it and read off the
//               frame where it comes out (screen-space, so what bends in is
//               what is on screen)
//   Fringe      dispersion: the spectrum bent by slightly different indices
//               (six of them, laid into red, green and blue), so edges split
//               into colour
//   Frost       roughness: the frame read blurred (a mip of the copy, and a
//               ring of taps around the point), the highlight spread wider
//   Tint        absorption: the light through it coloured; a patch can take
//               its own drawing's colours too
//   Reflection  Fresnel: more of the surroundings (the frame where the
//               mirrored view lands) at grazing angles, and the sun's glint
//
// Its own colours (OWN_INST: each instance's, OWN_VTX: each vertex's) can
// tint it too, as much as Its own colours says, as a Fractal tree's glass
// takes its colour scheme; and it can Glow in them (GLOW_INST / GLOW_VTX: an
// amount each, so it can glow more toward a curve's end). The scene's
// lights (engine/lighting.js) land on it as on lit surfaces: through it,
// tinted, more where it is frosted (frost scatters it), with highlights of
// their own, so a glass thing beside a glowing one is lit as a lit one would be.
//
// A patch has no real thickness: its drawing's outline is its shape, its
// edges bevelled (the drawing's alpha as a height, its slope tilting the
// surface), so letters bend the light at their rims like moulded glass. Its
// extrusion's slices are drawn with the same, far to near.

import * as THREE from 'three';
import { LIGHT_LIST_GLSL, lightListUniforms } from './lighting';

export const GLASS_LAYER = 13;

// What every glass reads, set by the engine once a frame.
export const GLASS_SHARED = {
    tBg: { value: null },
    bgRes: { value: new THREE.Vector2(1, 1) },
    bgLod: { value: 0 },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
    sunColor: { value: new THREE.Color(1, 1, 1) },
    tHold: { value: null },
    tHide: { value: null },
};

const VERT = /* glsl */`
#include <common>
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec2 vUv;
varying float vSide;
varying vec3 vOwn;
varying float vGlowAmt;
varying vec3 vWorld;
#ifdef GLOW_INST
attribute float instanceGlow;
#endif
#ifdef GLOW_VTX
attribute float aGlow;
#endif
void main() {
    vUv = uv;
    vOwn = vec3(1.0);
#if defined(OWN_INST) && defined(USE_INSTANCING_COLOR)
    vOwn = instanceColor.rgb;
#endif
#if defined(OWN_VTX) && defined(USE_COLOR_ALPHA)
    vOwn = color.rgb;
#elif defined(OWN_VTX) && defined(USE_COLOR)
    vOwn = color;
#endif
    vGlowAmt = 1.0;
#ifdef GLOW_INST
    vGlowAmt = instanceGlow;
#endif
#ifdef GLOW_VTX
    vGlowAmt = aGlow;
#endif
    vec3 p = position;
    vec3 n = normal;
#ifdef USE_INSTANCING
    p = (instanceMatrix * vec4(p, 1.0)).xyz;
    n = mat3(instanceMatrix) * n;
#endif
#ifdef USE_INSTANCING_COLOR
    vSide = instanceColor.r;
#else
    vSide = 1.0;
#endif
    vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vViewPos = mv.xyz;
    vViewNormal = normalize(normalMatrix * n);
    gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */`
uniform mat4 projectionMatrix;
uniform sampler2D tBg;
uniform vec2 bgRes;
uniform float bgLod;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform sampler2D tHold;
uniform sampler2D tHide;
uniform float holdMode;
uniform float ior;
uniform float thick;
uniform float fringe;
uniform float frost;
uniform vec3 tint;
uniform float tintAmt;
uniform float reflectAmt;
uniform float shine;
uniform float opacity;
uniform float hasMap;
uniform sampler2D tMap;
uniform vec2 bevelUv;
uniform float ownColors;
uniform float sideTint;
uniform float glow;
${LIGHT_LIST_GLSL}
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec2 vUv;
varying float vSide;
varying vec3 vOwn;
varying float vGlowAmt;
varying vec3 vWorld;

vec2 screenOf(vec3 p) {
    vec4 c = projectionMatrix * vec4(p, 1.0);
    return c.xy / c.w * 0.5 + 0.5;
}

// The frame behind, at uv; frosted, a blurred read: a mip of it and a ring of taps.
vec3 behind(vec2 uv, float rough) {
    if (rough < 0.002) return textureLod(tBg, uv, 0.0).rgb;
    float lod = rough * bgLod * 0.8;
    float rad = rough * 0.045;
    vec2 asp = vec2(bgRes.y / bgRes.x, 1.0);
    vec3 s = textureLod(tBg, uv, lod).rgb;
    for (int i = 0; i < 8; i++) {
        float a = float(i) * 2.39996 + 0.7;
        float r = rad * sqrt((float(i) + 0.5) / 8.0);
        s += textureLod(tBg, uv + vec2(cos(a), sin(a)) * r * asp, lod).rgb;
    }
    return s / 9.0;
}

// The view through it at index n: bent in, carried Thickness, read where it comes out.
vec2 through(vec3 V, vec3 N, float n) {
    vec3 R = refract(V, N, 1.0 / n);
    if (dot(R, R) < 1e-6) R = reflect(V, N);
    return clamp(screenOf(vViewPos + R * thick), vec2(0.0), vec2(1.0));
}

void main() {
    vec3 N = normalize(vViewNormal);
    if (!gl_FrontFacing) N = -N;
    vec4 drawn = vec4(1.0);
    float cover = 1.0;
    if (hasMap > 0.5) {
        drawn = texture2D(tMap, vUv);
        if (drawn.a < 0.3) discard;
        cover = smoothstep(0.3, 0.6, drawn.a);
        // Its outline bevelled: the drawing's alpha a height, its slope tilting the face.
        vec2 d = bevelUv;
        if (d.y > 0.0) {
            float gx = texture2D(tMap, vUv + vec2(d.x, 0.0)).a - texture2D(tMap, vUv - vec2(d.x, 0.0)).a;
            float gy = texture2D(tMap, vUv + vec2(0.0, d.y)).a - texture2D(tMap, vUv - vec2(0.0, d.y)).a;
            vec3 dp1 = dFdx(vViewPos);
            vec3 dp2 = dFdy(vViewPos);
            vec2 du1 = dFdx(vUv);
            vec2 du2 = dFdy(vUv);
            vec3 p2 = cross(dp2, N);
            vec3 p1 = cross(N, dp1);
            vec3 T = p2 * du1.x + p1 * du2.x;
            vec3 B = p2 * du1.y + p1 * du2.y;
            float k = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-20));
            N = normalize(N - (gx * T * k + gy * B * k) * 1.6);
        }
    }
    vec3 V = normalize(vViewPos);

    // Through it: one index, or, for the fringe, six across the spectrum
    // (red bent least, violet most), each laid into red, green and blue by
    // how much of each it is, so the edges split into a smooth rainbow.
    vec3 col;
    float spread = fringe * 0.06;
    if (spread > 1e-4) {
        vec3 sum = vec3(0.0);
        vec3 wsum = vec3(0.0);
        for (int i = 0; i < 6; i++) {
            float t = float(i) / 5.0;
            vec3 w = max(vec3(0.0), 1.0 - abs(vec3(t) - vec3(0.0, 0.5, 1.0)) / 0.6);
            sum += behind(through(V, N, ior + spread * (t * 2.0 - 1.0)), frost) * w;
            wsum += w;
        }
        col = sum / wsum;
    } else {
        col = behind(through(V, N, ior), frost);
    }

    // Coloured by what it is made of (its sides, where it is deepest, more).
    vec3 tc = mix(vec3(1.0), tint, tintAmt);
    if (hasMap > 0.5) tc *= mix(vec3(1.0), drawn.rgb / max(drawn.a, 1e-3), ownColors);
    else tc *= mix(vec3(1.0), clamp(vOwn, 0.0, 1.0), ownColors);
    tc = pow(max(tc, vec3(0.0)), vec3(1.0 + (1.0 - vSide) * sideTint));
    col *= tc;

    // The scene's lights (lighting.js: Lights and what emits), as on lit surfaces:
    // through it and tinted, whichever side they are on, more of it the more its
    // frost scatters; and their highlights in its surface, a line's a streak.
    vec3 glints = vec3(0.0);
    float scatter = mix(0.12, 1.0, frost);
    float NoV = clamp(dot(-V, N), 0.05, 1.0);
    float ff = pow((ior - 1.0) / (ior + 1.0), 2.0);
    if (uLLN > 0) {
        vec3 Nw = normalize((vec4(N, 0.0) * viewMatrix).xyz);
        vec3 Vw = -(vec4(V, 0.0) * viewMatrix).xyz;
        llShade(vWorld, Nw);
        vec3 Lc = vec3(0.0);
        LLight l;
        for (int i = 0; i < uLLN; i++) {
            if (!llLight(i, vWorld, false, false, l)) continue;
            float nl = dot(Nw, l.dir);
            Lc += l.color * (0.35 + 0.65 * abs(nl));
            if (nl <= 0.0) continue;
            vec3 h = normalize(l.dir + Vw);
            float nh = max(dot(Nw, h), 0.0);
            float al = sqrt(pow(0.06 + 0.5 * frost, 2.0) + 0.64 * min(l.spread * l.spread, 1.0));
            float a2 = al * al;
            float dn = nh * nh * (a2 - 1.0) + 1.0;
            glints += l.color * (ff + (1.0 - ff) * pow(1.0 - max(dot(Vw, h), 0.0), 5.0)) * a2 / (dn * dn * 4.0 * max(NoV, 0.2));
        }
        if (Lc.r >= 0.0 && Lc.g >= 0.0 && Lc.b >= 0.0 && Lc.r < 1e4 && Lc.g < 1e4 && Lc.b < 1e4) col += Lc * tc * scatter;
        if (!(glints.r >= 0.0 && glints.g >= 0.0 && glints.b >= 0.0 && glints.r < 1e4 && glints.g < 1e4 && glints.b < 1e4)) glints = vec3(0.0);
    }
    // The sun scatters in it the same way once it is frosted (clear, it only glints: below).
    vec3 sunV = normalize((viewMatrix * vec4(sunDir, 0.0)).xyz);
    col += sunColor * tc * (0.35 + 0.65 * abs(dot(N, sunV))) * 0.5 * frost * frost;
    // Light of its own: in its own colours where it has them (as a lit one glows,
    // and a Fractal tree's glass in its scheme's), else in its tint.
    if (glow > 0.0) {
#if defined(OWN_INST) || defined(OWN_VTX)
        vec3 gc = vOwn;
#else
        vec3 gc = mix(vec3(1.0), tint, max(tintAmt, 0.5));
#endif
        col += gc * glow * vGlowAmt;
    }

    // Fresnel: the surroundings mirrored in it, more at grazing angles.
    float c = clamp(dot(-V, N), 0.0, 1.0);
    float F = ff + (1.0 - ff) * pow(1.0 - c, 5.0);
    vec3 Rv = reflect(V, N);
    vec3 env = behind(clamp(screenOf(vViewPos + Rv * max(thick, 0.05) * 3.0), vec2(0.0), vec2(1.0)), min(1.0, frost + 0.35));
    float fr = clamp(F * reflectAmt * 1.5, 0.0, 1.0);
    col = mix(col, env, fr);

    // The sun's glint, spread as it frosts.
    vec3 H = normalize(sunV - V);
    float gloss = mix(600.0, 10.0, frost);
    float spec = pow(max(dot(N, H), 0.0), gloss) * (gloss + 8.0) / 25.0;
    col += (sunColor * spec * (0.25 + F) + glints) * shine;

    float a = opacity * cover;
    vec2 suv = gl_FragCoord.xy / bgRes;
    if (holdMode > 0.5 && holdMode < 1.5) a *= 1.0 - smoothstep(0.02, 0.35, texture2D(tHold, suv).r);
    else if (holdMode > 1.5) a *= 1.0 - smoothstep(0.02, 0.35, texture2D(tHide, suv).r);
    gl_FragColor = vec4(col, a);
}`;

/** A glass material (`patch`: a text / picture / visualizer's, shaped by its drawing). */
export function glassMaterial(patch = false) {
    const m = new THREE.ShaderMaterial({
        uniforms: {
            ...GLASS_SHARED,
            holdMode: { value: 0 },
            ior: { value: 1.5 },
            thick: { value: 0.15 },
            fringe: { value: 0.2 },
            frost: { value: 0 },
            tint: { value: new THREE.Color(1, 1, 1) },
            tintAmt: { value: 0 },
            reflectAmt: { value: 0.4 },
            shine: { value: 1 },
            opacity: { value: 1 },
            hasMap: { value: patch ? 1 : 0 },
            tMap: { value: null },
            bevelUv: { value: new THREE.Vector2(0, 0) },
            ownColors: { value: 0 },
            sideTint: { value: patch ? 1.5 : 0 },
            glow: { value: 0 },
            ...lightListUniforms(),
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: true,
        side: THREE.DoubleSide,
    });
    m.userData.isGlass = true;
    return m;
}

const num = (v, d, lo = -Infinity, hi = Infinity) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : d));
const linear = (out, hex) => out.setStyle(hex || '#ffffff', THREE.NoColorSpace).convertSRGBToLinear();

/**
 * Set glass material `m` from params `p` (GLASS_DEFAULTS' keys and opacity).
 * A patch's: `map` its drawing, `aspect` its width to its height.
 */
export function setGlass(m, p, { map = null, aspect = 1, glow = 0 } = {}) {
    const u = m.uniforms;
    u.ior.value = num(p.glassIor, 1.5, 1, 3);
    u.thick.value = num(p.glassThickness, 0.15, 0, 10);
    u.fringe.value = num(p.glassFringe, 0.2, 0, 1);
    u.frost.value = num(p.glassFrost, 0, 0, 1);
    linear(u.tint.value, p.glassTint);
    u.tintAmt.value = num(p.glassTintAmt, 0, 0, 1);
    u.reflectAmt.value = num(p.glassReflect, 0.4, 0, 1);
    u.shine.value = num(p.glassShine, 1, 0, 4);
    u.opacity.value = num(p.opacity, 1, 0, 1);
    u.holdMode.value = 0;
    u.glow.value = Math.max(0, num(glow, 0));
    // Tinted by its own colours (a curve's along it, a voxel's): as much as asked (none unless asked).
    u.ownColors.value = num(p.glassColors, 0, 0, 1);
    if (u.hasMap.value > 0.5) {
        u.tMap.value = map;
        const b = num(p.glassBevel, 0.03, 0, 0.5);
        u.bevelUv.value.set(b / Math.max(1e-3, aspect), b);
        u.ownColors.value = num(p.glassColors, 0.5, 0, 1);
    }
}

/** Glass's parameters and their defaults (model/schema.js GLASS_PARAMS). */
export const GLASS_DEFAULTS = {
    glassIor: 1.5,
    glassThickness: 0.15,
    glassFringe: 0.2,
    glassFrost: 0,
    glassTint: '#cfe8ff',
    glassTintAmt: 0.15,
    glassReflect: 0.4,
    glassShine: 1,
    glassBevel: 0.03,
    glassColors: 0.5,
};
