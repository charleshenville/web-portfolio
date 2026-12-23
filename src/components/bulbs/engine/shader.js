// The Bulb's shader: a distance field ray-marched inside a proxy box, so it
// sits in the scene like any mesh (it writes its own depth, so the room and
// anything else cross it correctly, and it casts its shadow through the
// same march from the key light).
//
// Space: the box is the object's (its Transform and Spin are the mesh's);
// the field is in "fractal units", uScale of the object's units each, and
// bounded by a sphere of radius uBound.
//
// Defines pick the variant (a change recompiles):
//   MODE        0 noise, 1 metaballs, 2 mandelbulb, 3 julia, 4 mandelbox, 5 ifs, 6 gyroid
//   NOISE_TYPE  0 simplex, 1 value, 2 ridged, 3 billow, 4 cells; NOISE_SHAPE 0 blob, 1 islands
//   JULIA_BULB  1: the Julia is the Mandelbulb's, else quaternion
//   IFS_KIND    0 menger, 1 sierpinski, 2 octahedral
//   MATERIAL    0 surface, 1 liquid glass, 2 emissive
//   SHADOW      the shadow-map pass: depth only

import { NOISE_GLSL } from '../../studio/glsl';

export const VERT = /* glsl */`
uniform float uBoxSize;
varying vec3 vLocal;
void main() {
    vLocal = position * uBoxSize;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(vLocal, 1.0);
}`;

const FIELD = /* glsl */`
uniform mat4 projectionMatrix;
uniform mat4 modelMatrix;
uniform mat4 uInvModel;
uniform float uScale;
uniform float uBound;
uniform int uSteps;
uniform float uEps;
uniform float uStepK;

uniform float uTwist;
uniform float uBend;
uniform float uDisp;
uniform float uDispScale;
uniform float uDispW;
uniform float uSpikes;
uniform float uSpikeFreq;
uniform float uSpikeSharp;
uniform float uSpikeW;

uniform float uNScale;
uniform float uNAmp;
uniform float uNRadius;
uniform float uNThreshold;
uniform float uNLac;
uniform float uNGain;
uniform float uNW;
uniform int uNOct;
uniform vec3 uNOff;

uniform vec4 uBalls[16];
uniform int uBallN;
uniform float uBallK;

uniform float uPower;
uniform int uIters;
uniform vec2 uPhase;
uniform vec4 uC;
uniform float uSlice;

uniform float uBoxScale;
uniform float uBoxMinR2;
uniform float uBoxFixR2;
uniform float uBoxFold;
uniform float uBoxZoom;

uniform float uIfsScale;
uniform float uIfsOffset;
uniform mat3 uIfsRot;

uniform float uGyScale;
uniform float uGyThick;
uniform float uGyShell;
uniform float uGyPhase;
uniform int uGyShape;

varying vec3 vLocal;

${NOISE_GLSL}

float sdBox(vec3 p, vec3 b) {
    vec3 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

#if MODE == 0
float nz(vec4 p) {
#if NOISE_TYPE == 0
    return snoise4(p);
#elif NOISE_TYPE == 1
    return vnoise4(p);
#elif NOISE_TYPE == 2
    return 1.0 - 2.0 * abs(snoise4(p));
#elif NOISE_TYPE == 3
    return 2.0 * abs(snoise4(p)) - 1.0;
#else
    return cells4(p);
#endif
}
float fbm(vec3 p) {
    float a = 0.5, s = 0.0, f = 1.0, norm = 0.0;
    for (int i = 0; i < 6; i++) {
        if (i >= uNOct) break;
        s += a * nz(vec4(p * f + float(i) * vec3(5.2, 1.3, 7.7), uNW * (1.0 + float(i) * 0.31) + float(i) * 3.1));
        norm += a;
        f *= uNLac;
        a *= uNGain;
    }
    return s / max(norm, 1e-4);
}
vec2 mapMode(vec3 p) {
    float n = fbm(p * uNScale + uNOff);
#if NOISE_SHAPE == 0
    float d = length(p) - uNRadius - n * uNAmp * 0.5;
    return vec2(d * 0.7, n * 0.5 + 0.5);
#else
    float d = (uNThreshold - n) * 0.3 / max(uNScale, 0.1);
    d = max(d, length(p) - 1.0);
    return vec2(d, n * 0.5 + 0.5);
#endif
}

#elif MODE == 1
vec2 mapMode(vec3 p) {
    float d = 1e9;
    float tr = 0.0;
    float k = max(uBallK, 1e-4);
    float n = float(max(uBallN - 1, 1));
    for (int i = 0; i < 16; i++) {
        if (i >= uBallN) break;
        float di = length(p - uBalls[i].xyz) - uBalls[i].w;
        float hh = clamp(0.5 + 0.5 * (di - d) / k, 0.0, 1.0);
        float nd = mix(di, d, hh) - k * hh * (1.0 - hh);
        tr = mix(float(i) / n, tr, hh);
        d = nd;
    }
    return vec2(d, tr);
}

#elif MODE == 2 || (MODE == 3 && JULIA_BULB == 1)
vec2 mapMode(vec3 pin) {
    vec3 p = pin.xzy;
#if MODE == 3
    vec3 c = uC.xzy;
#else
    vec3 c = p;
#endif
    vec3 z = p;
    float dr = 1.0;
    float r = length(z);
    float trap = 1e9;
    for (int i = 0; i < 24; i++) {
        if (i >= uIters) break;
        r = length(z);
        if (r > 2.0) break;
        float th = acos(clamp(z.z / max(r, 1e-6), -1.0, 1.0)) * uPower + uPhase.x;
        float ph = atan(z.y, z.x) * uPower + uPhase.y;
#if MODE == 3
        dr = pow(max(r, 1e-6), uPower - 1.0) * uPower * dr;
#else
        dr = pow(max(r, 1e-6), uPower - 1.0) * uPower * dr + 1.0;
#endif
        float zr = pow(r, uPower);
        z = zr * vec3(sin(th) * cos(ph), sin(th) * sin(ph), cos(th)) + c;
        trap = min(trap, r);
    }
    r = length(z);
    return vec2(0.5 * log(max(r, 1e-6)) * r / max(dr, 1e-6), clamp((trap - 0.2) / 0.9, 0.0, 1.0));
}

#elif MODE == 3
vec2 mapMode(vec3 p) {
    vec4 z = vec4(p, uSlice);
    float md2 = 1.0;
    float mz2 = dot(z, z);
    float trap = 1e9;
    for (int i = 0; i < 24; i++) {
        if (i >= uIters) break;
        md2 *= 4.0 * mz2;
        z = vec4(z.x * z.x - dot(z.yzw, z.yzw), 2.0 * z.x * z.yzw) + uC;
        mz2 = dot(z, z);
        trap = min(trap, mz2);
        if (mz2 > 16.0) break;
    }
    return vec2(0.25 * sqrt(mz2 / md2) * log(max(mz2, 1e-8)), clamp(sqrt(trap), 0.0, 1.0));
}

#elif MODE == 4
vec2 mapMode(vec3 p) {
    vec3 q = p * uBoxZoom;
    vec3 z = q;
    float dr = 1.0;
    float trap = 1e9;
    for (int i = 0; i < 24; i++) {
        if (i >= uIters) break;
        z = clamp(z, -uBoxFold, uBoxFold) * 2.0 - z;
        float r2 = dot(z, z);
        trap = min(trap, r2);
        if (r2 < uBoxMinR2) {
            float t = uBoxFixR2 / uBoxMinR2;
            z *= t; dr *= t;
        } else if (r2 < uBoxFixR2) {
            float t = uBoxFixR2 / r2;
            z *= t; dr *= t;
        }
        z = z * uBoxScale + q;
        dr = dr * abs(uBoxScale) + 1.0;
    }
    return vec2(length(z) / abs(dr) / uBoxZoom, clamp(sqrt(trap) * 0.6, 0.0, 1.0));
}

#elif MODE == 5
vec2 mapMode(vec3 p) {
    float s = 1.0;
    float trap = 1e9;
    float sc = uIfsScale;
    float off = uIfsOffset * (sc - 1.0);
    for (int i = 0; i < 12; i++) {
        if (i >= uIters) break;
        p = uIfsRot * p;
#if IFS_KIND == 0
        p = abs(p);
        if (p.x < p.y) p.xy = p.yx;
        if (p.x < p.z) p.xz = p.zx;
        if (p.y < p.z) p.yz = p.zy;
        p = p * sc - off;
        if (p.z < -0.5 * off) p.z += off;
#elif IFS_KIND == 1
        if (p.x + p.y < 0.0) p.xy = -p.yx;
        if (p.x + p.z < 0.0) p.xz = -p.zx;
        if (p.y + p.z < 0.0) p.zy = -p.yz;
        p = p * sc - off;
#else
        p = abs(p);
        if (p.x < p.y) p.xy = p.yx;
        if (p.x < p.z) p.xz = p.zx;
        if (p.y < p.z) p.yz = p.zy;
        p = p * sc - vec3(off, 0.0, 0.0);
#endif
        s *= sc;
        trap = min(trap, dot(p, p));
    }
#if IFS_KIND == 0
    float d = sdBox(p, vec3(1.0)) / s;
#elif IFS_KIND == 1
    float d = (max(max(-p.x - p.y - p.z, p.x + p.y - p.z), max(-p.x + p.y + p.z, p.x - p.y + p.z)) - 1.0) * 0.57735 / s;
#else
    float d = (abs(p.x) + abs(p.y) + abs(p.z) - 1.0) * 0.57735 / s;
#endif
    return vec2(d, clamp(sqrt(trap) * 0.35, 0.0, 1.0));
}

#else
vec2 mapMode(vec3 p) {
    vec3 q = p * uGyScale;
    float g = dot(sin(q + uGyPhase), cos(q.yzx + uGyPhase));
    float dg = abs(g) / (uGyScale * 1.5) - uGyThick * 0.5;
    float ds;
    if (uGyShape == 1) ds = sdBox(p, vec3(0.78));
    else if (uGyShape == 2) ds = length(p) - 0.82 - 0.16 * snoise3(p * 2.2);
    else ds = length(p) - 1.0;
    float d = max(dg, ds);
    if (uGyShell > 0.0) d = min(d, abs(ds + uGyShell) - uGyShell);
    float sp = (cos(q.x) + cos(q.y) + cos(q.z)) / 6.0 + 0.5;
    return vec2(d, clamp(sp, 0.0, 1.0));
}
#endif

vec2 map(vec3 p) {
    vec3 q = p;
    if (uTwist != 0.0) {
        float a = uTwist * q.y * 3.14159265;
        float c = cos(a), s = sin(a);
        q.xz = mat2(c, -s, s, c) * q.xz;
    }
    if (uBend != 0.0) {
        float a = uBend * q.x;
        float c = cos(a), s = sin(a);
        q.xy = mat2(c, -s, s, c) * q.xy;
    }
    vec2 h = mapMode(q);
    if (uDisp > 0.0) h.x -= uDisp * snoise4(vec4(q * uDispScale, uDispW));
    if (uSpikes > 0.0) {
        float l = length(q);
        vec3 dir = q / max(l, 1e-4);
        float s = snoise4(vec4(dir * uSpikeFreq, uSpikeW));
        h.x -= uSpikes * pow(max(s, 0.0), uSpikeSharp) * smoothstep(0.05, 0.4, l);
    }
    return h;
}

vec3 calcNormal(vec3 p, float e) {
    const vec2 k = vec2(1.0, -1.0);
    return normalize(k.xyy * map(p + k.xyy * e).x + k.yyx * map(p + k.yyx * e).x
        + k.yxy * map(p + k.yxy * e).x + k.xxx * map(p + k.xxx * e).x);
}

// The ray through this fragment, in fractal units; false where it misses the bounds.
bool setupRay(out vec3 ro, out vec3 rd, out float t0, out float t1) {
    vec3 wp = (modelMatrix * vec4(vLocal, 1.0)).xyz;
    vec3 roW, rdW;
    if (isOrthographic) {
        rdW = normalize(-vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
        roW = wp - rdW * 100.0;
    } else {
        roW = cameraPosition;
        rdW = normalize(wp - cameraPosition);
    }
    ro = (uInvModel * vec4(roW, 1.0)).xyz / uScale;
    rd = normalize(mat3(uInvModel) * rdW);
    float b = dot(ro, rd);
    float c = dot(ro, ro) - uBound * uBound;
    float h = b * b - c;
    if (h < 0.0) return false;
    h = sqrt(h);
    t0 = max(-b - h, 0.0);
    t1 = -b + h;
    return t1 > 0.0;
}

vec3 toWorld(vec3 pF) { return (modelMatrix * vec4(pF * uScale, 1.0)).xyz; }
float depthOf(vec3 w) {
    vec4 clip = projectionMatrix * viewMatrix * vec4(w, 1.0);
    return clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
}
`;

const MARCH = /* glsl */`
    vec3 ro, rd;
    float t0, t1;
    if (!setupRay(ro, rd, t0, t1)) discard;
    float t = t0;
    float minD = 1e9;
    float tMin = t0;
    vec2 h = vec2(1e9, 0.0);
    bool hit = false;
    for (int i = 0; i < 512; i++) {
        if (i >= uSteps || t > t1) break;
        h = map(ro + rd * t);
        if (h.x < minD) { minD = h.x; tMin = t; }
        if (h.x < uEps * (t + 0.5)) { hit = true; break; }
        t += h.x * uStepK;
    }
`;

export const SHADOW_FRAG = /* glsl */`
#include <packing>
${FIELD}
void main() {
${MARCH}
    if (!hit) discard;
    float z = depthOf(toWorld(ro + rd * t));
    gl_FragDepth = z;
    gl_FragColor = packDepthToRGBA(z);
}`;

/**
 * For a host's own passes (the compositor's Lines effect and depth-only
 * draws): the view normal's x and y, the view depth and coverage, as its
 * G-buffer wants them (COVER 0: depth only, hiding what is behind).
 */
export const GBUFFER_FRAG = /* glsl */`
${FIELD}
void main() {
${MARCH}
    if (!hit) discard;
    vec3 pF = ro + rd * t;
    vec3 nW = normalize(mat3(modelMatrix) * calcNormal(pF, uEps * (t + 0.5)));
    vec3 hitW = toWorld(pF);
    vec3 nV = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
    vec4 mv = viewMatrix * vec4(hitW, 1.0);
    gl_FragDepth = depthOf(hitW);
    gl_FragColor = vec4(nV.xy, -mv.z, COVER);
}`;

/** `lights`: a host's light list (the compositor's: { glsl }), whose lights it takes as its key's; none in the tool itself. */
export const FRAG = (lights = null) => /* glsl */`
${FIELD}
${lights ? `#define LIGHTS\n${lights.glsl}` : ''}
uniform sampler2D tBg;
uniform vec2 uBgRes;
uniform vec3 uKeyDir;
uniform vec3 uKeyCol;
uniform vec3 uFillCol;
uniform float uEnvInt;
uniform sampler2D envMap;

uniform int uColorMode;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uColScale;
uniform float uColShift;
uniform float uMetal;
uniform float uRough;
uniform float uClear;
uniform float uIrid;
uniform float uIor;
uniform float uFringe;
uniform float uRefractDepth;
uniform float uAbsorb;
uniform vec3 uTint;
uniform float uFrost;
uniform float uEmit;
uniform vec3 uEmitCol;
uniform float uEmitPal;
uniform float uReflect;
uniform float uAO;
uniform float uSelfShadow;
uniform float uShadowSoft;
uniform float uHalo;
uniform vec3 uHaloCol;
uniform float uHaloFall;

#include <cube_uv_reflection_fragment>

vec3 envAt(vec3 d, float r) {
#ifdef ENVMAP_TYPE_CUBE_UV
    return textureCubeUV(envMap, d, r).rgb;
#else
    return vec3(0.25);
#endif
}

vec3 palette(float s) {
    s = s * uColScale + uColShift;
    s = 1.0 - abs(1.0 - mod(s, 2.0));
    return s < 0.5 ? mix(uColA, uColB, s * 2.0) : mix(uColB, uColC, s * 2.0 - 1.0);
}

float calcAO(vec3 p, vec3 n) {
    float occ = 0.0;
    float sca = 1.0;
    for (int i = 0; i < 5; i++) {
        float hh = 0.01 + 0.13 * float(i) / 4.0;
        float d = map(p + hh * n).x;
        occ += (hh - d) * sca;
        sca *= 0.92;
    }
    return clamp(1.0 - 3.0 * occ, 0.0, 1.0);
}

float softShadow(vec3 o, vec3 d, float k) {
    float res = 1.0;
    float tt = 0.012;
    for (int i = 0; i < 56; i++) {
        float hh = map(o + d * tt).x;
        res = min(res, k * hh / tt);
        tt += clamp(hh * uStepK, 0.008, 0.2);
        if (res < 0.003 || tt > uBound * 2.0) break;
    }
    return clamp(res, 0.0, 1.0);
}

vec2 envBRDF(float NoV, float r) {
    const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
    const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
    vec4 r4 = r * c0 + c1;
    float a004 = min(r4.x * r4.x, exp2(-9.28 * NoV)) * r4.x + r4.y;
    return vec2(-1.04, 1.04) * a004 + r4.zw;
}

vec3 thinFilm(float c) {
    return 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + 2.4 * c + 0.2));
}

vec3 keySpec(vec3 n, vec3 v, vec3 l, vec3 F0, float rough) {
    vec3 hv = normalize(l + v);
    float NdL = max(dot(n, l), 0.0);
    float NdV = max(dot(n, v), 1e-4);
    float NdH = max(dot(n, hv), 0.0);
    float VdH = max(dot(v, hv), 0.0);
    float a = rough * rough;
    float a2 = a * a;
    float dd = NdH * NdH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * dd * dd);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float G = NdL / (NdL * (1.0 - k) + k) * NdV / (NdV * (1.0 - k) + k);
    vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdH, 5.0);
    return D * G * F / max(4.0 * NdL * NdV, 1e-4) * 3.14159265 * NdL;
}

vec3 baseColour(float trap, vec3 pF, vec3 nW, float ao) {
    if (uColorMode == 0) return uColA;
    if (uColorMode == 1) return palette(trap);
    if (uColorMode == 2) return palette(pF.y / uBound * 0.5 + 0.5);
    if (uColorMode == 3) return palette(1.0 - ao);
    return pow(nW * 0.5 + 0.5, vec3(2.2));
}

vec3 emission(vec3 albedo) {
    if (uEmit <= 0.0) return vec3(0.0);
    return uEmit * (uEmitPal > 0.5 && uColorMode != 0 ? albedo : uEmitCol);
}

// What is behind the glass along D from P: the frame where that lands on screen, else the environment.
vec3 behind(vec3 P, vec3 D, float ws) {
    vec3 e = envAt(D, uFrost) * uEnvInt;
    vec4 clip = projectionMatrix * viewMatrix * vec4(P + D * uRefractDepth * ws, 1.0);
    if (clip.w <= 0.0) return e;
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    vec2 edge = smoothstep(0.0, 0.05, uv) * smoothstep(0.0, 0.05, 1.0 - uv);
    vec3 s = textureLod(tBg, clamp(uv, 0.001, 0.999), uFrost * 6.0).rgb;
    return mix(e, s, edge.x * edge.y);
}

void main() {
${MARCH}
    if (!hit) {
        if (uHalo <= 0.0) discard;
        // A halo where it passes close: added, nothing written but its depth there.
        vec3 g = uHaloCol * uHalo * exp(-max(minD, 0.0) * uHaloFall);
        gl_FragDepth = depthOf(toWorld(ro + rd * tMin));
        gl_FragColor = vec4(g, 0.0);
        #include <encodings_fragment>
        return;
    }
    vec3 pF = ro + rd * t;
    float e = uEps * (t + 0.5);
    vec3 nF = calcNormal(pF, e);
    vec3 hitW = toWorld(pF);
    vec3 nW = normalize(mat3(modelMatrix) * nF);
    vec3 vW = isOrthographic ? -normalize(mat3(modelMatrix) * rd) : normalize(cameraPosition - hitW);
    float NdV = max(dot(nW, vW), 1e-4);
    float aoRaw = calcAO(pF, nF);
    float ao = mix(1.0, aoRaw, uAO);
    vec3 albedo = baseColour(h.y, pF, nW, aoRaw);
    vec3 L = normalize(uKeyDir);
    vec3 Rw = reflect(-vW, nW);
    vec3 col;

#if MATERIAL == 1
    // Liquid glass: in at the surface, through the field, out the far side split three ways.
    float ws = length(modelMatrix[0].xyz) * uScale;
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    F = max(F, pow((uIor - 1.0) / (uIor + 1.0), 2.0));
    vec3 refl = envAt(Rw, uFrost * 0.6) * uEnvInt * uReflect;
    if (uIrid > 0.0) refl *= mix(vec3(1.0), thinFilm(NdV), uIrid);
    vec3 rdIn = refract(rd, nF, 1.0 / uIor);
    if (dot(rdIn, rdIn) < 1e-4) rdIn = reflect(rd, nF);
    vec3 q = pF - nF * e * 4.0;
    float travel = 0.0;
    for (int i = 0; i < 72; i++) {
        float d = -map(q).x;
        if (d < e) break;
        float stp = max(d * uStepK, e * 2.0);
        q += rdIn * stp;
        travel += stp;
        if (travel > uBound * 2.5) break;
    }
    vec3 ne = calcNormal(q, e * 2.0);
    vec3 qW = toWorld(q);
    vec3 trans;
    for (int c = 0; c < 3; c++) {
        float eta = uIor * (1.0 + (float(c) - 1.0) * uFringe);
        vec3 ro2 = refract(rdIn, -ne, eta);
        if (dot(ro2, ro2) < 1e-4) ro2 = reflect(rdIn, -ne);
        vec3 dW = normalize(mat3(modelMatrix) * ro2);
        vec3 s = behind(qW, dW, ws);
        if (c == 0) trans.r = s.r; else if (c == 1) trans.g = s.g; else trans.b = s.b;
    }
    vec3 tintC = uColorMode == 0 ? uTint : uTint * albedo * 1.6;
    trans *= exp(-travel * uAbsorb * (1.0 - clamp(tintC, 0.0, 1.0)));
    col = mix(trans, refl, F);
    col += keySpec(nW, vW, L, vec3(0.04), max(0.04, uFrost * 0.6)) * uKeyCol;
#ifdef LIGHTS
    if (uLLN > 0) {
        llShade(hitW, nW);
        LLight l;
        for (int i = 0; i < uLLN; i++) {
            if (!llLight(i, hitW, false, false, l)) continue;
            col += l.color * clamp(tintC, 0.0, 1.0) * (0.35 + 0.65 * abs(dot(nW, l.dir))) * mix(0.12, 1.0, uFrost);
            col += l.color * keySpec(nW, vW, l.dir, vec3(0.04), clamp(sqrt(uFrost * uFrost * 0.36 + 0.8 * min(l.spread, 1.0)), 0.12, 1.0));
        }
    }
#endif
    col += emission(albedo);
#elif MATERIAL == 2
    // Emissive: its own light, brighter at the rims.
    vec3 glowC = uColorMode == 0 ? uEmitCol : albedo;
    col = glowC * (0.15 + uEmit) * (0.55 + 0.9 * pow(1.0 - NdV, 2.0)) * mix(0.6, 1.0, ao);
    col += envAt(Rw, 0.2) * uEnvInt * uReflect * 0.08;
#else
    // Surface: metal to matte, lit by the key (with its own soft shadow), the fill and the environment.
    float rough = clamp(uRough, 0.03, 1.0);
    vec3 F0 = mix(vec3(0.04), albedo, uMetal);
    if (uIrid > 0.0) F0 = mix(F0, thinFilm(NdV), uIrid);
    vec3 diff = albedo * (1.0 - uMetal);
    float NdL = max(dot(nW, L), 0.0);
    float sh = 1.0;
    if (uSelfShadow > 0.5 && NdL > 0.0) {
        vec3 Lf = normalize(mat3(uInvModel) * L);
        sh = softShadow(pF + nF * e * 3.0, Lf, uShadowSoft);
    }
    col = uKeyCol * sh * (diff * NdL + keySpec(nW, vW, L, F0, max(rough, 0.2)));
#ifdef LIGHTS
    if (uLLN > 0) {
        llShade(hitW, nW);
        LLight l;
        for (int i = 0; i < uLLN; i++) {
            if (!llLight(i, hitW, false, false, l)) continue;
            col += l.color * (diff * max(dot(nW, l.dir), 0.0) + keySpec(nW, vW, l.dir, F0, clamp(sqrt(rough * rough + 0.8 * min(l.spread, 1.0)), 0.2, 1.0)));
        }
    }
#endif
    vec2 ab = envBRDF(NdV, rough);
    col += diff * envAt(nW, 1.0) * uEnvInt * ao;
    col += diff * uFillCol * ao * (0.55 + 0.45 * nW.y);
    col += envAt(Rw, rough) * (F0 * ab.x + ab.y) * uEnvInt * uReflect * ao;
    if (uClear > 0.0) {
        float Fc = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
        col = col * (1.0 - uClear * Fc) + uClear * (envAt(Rw, 0.04) * Fc * uEnvInt * uReflect + uKeyCol * sh * keySpec(nW, vW, L, vec3(0.04), 0.06));
    }
    col += emission(albedo);
#endif

    gl_FragDepth = depthOf(hitW);
    gl_FragColor = vec4(col, 1.0);
    #include <encodings_fragment>
}`;
