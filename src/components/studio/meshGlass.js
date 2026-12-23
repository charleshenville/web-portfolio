// Glass for ordinary meshes (a Bulb's glass is its own: it marches through
// the whole field). Drawn on GLASS_LAYER after the rest of the frame, it
// reads a copy of that frame (the stage's tBg) through itself:
//
//   bend     the view refracted at its surface, by slightly different
//            indices for red, green and blue (Fringe), read off the frame
//            that much aside (Bend: how deep the glass reads as)
//   frost    the copy's mips: the frame read blurred
//   tint     the light through it coloured (the mesh's own colours too:
//            per instance, or a tree's colour scheme)
//   reflect  Fresnel: the environment at grazing angles, and the key's glint
//
// `head` / `body` put code into the vertex shader (a tree's growth and sway:
// body sets `transformed`); `fragHead` / `fragBody` into the fragment (body
// may discard, and sets `vec3 glassTint`, and `vec3 glassGlow`: light of its
// own, added over the glass).

import * as THREE from 'three';
import { setEnvMap } from './glsl';

/** The stencil bit glass marks where it is drawn, so what must stay in front of it (text) can be drawn again there. */
export const GLASS_STENCIL = 0x80;

const VERT = (head, body) => /* glsl */`
#include <common>
${head}
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec3 vInstTint;
void main() {
    vec3 transformed = position;
    vec3 objectNormal = normal;
    ${body}
    vInstTint = vec3(1.0);
#ifdef USE_INSTANCING_COLOR
    vInstTint = instanceColor;
#endif
#ifdef USE_INSTANCING
    transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;
    objectNormal = mat3(instanceMatrix) * objectNormal;
#endif
    vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
    vViewPos = mv.xyz;
    vViewNormal = normalize(normalMatrix * objectNormal);
    gl_Position = projectionMatrix * mv;
}`;

// What a host's lights do to it (`shared.lightList`: the compositor's, its own
// GLSL and uniforms): through it and tinted, more the more its frost scatters,
// and their highlights in its surface.
const LIGHTS_BODY = /* glsl */`
    if (uLLN > 0) {
        vec3 llP = (vViewPos - viewMatrix[3].xyz) * mat3(viewMatrix);
        vec3 llNw = n * mat3(viewMatrix);
        vec3 llVw = v * mat3(viewMatrix);
        llShade(llP, llNw);
        LLight l;
        for (int i = 0; i < uLLN; i++) {
            if (!llLight(i, llP, false, false, l)) continue;
            float nl = dot(llNw, l.dir);
            col += l.color * (0.35 + 0.65 * abs(nl)) * clamp(tint, 0.0, 1.0) * mix(0.12, 1.0, uFrost);
            if (nl <= 0.0) continue;
            vec3 hh = normalize(l.dir + llVw);
            float nh = max(dot(llNw, hh), 0.0);
            float a2 = pow(0.06 + 0.5 * uFrost, 2.0) + 0.64 * min(l.spread * l.spread, 1.0);
            float dn = nh * nh * (a2 - 1.0) + 1.0;
            glints += l.color * (F0 + (1.0 - F0) * pow(1.0 - max(dot(llVw, hh), 0.0), 5.0)) * a2 / (dn * dn * 4.0 * max(NdV, 0.2));
        }
    }`;

const FRAG = (head, body, lights) => /* glsl */`
#include <common>
uniform sampler2D tBg;
uniform vec2 uBgRes;
uniform sampler2D envMap;
uniform float uEnvInt;
uniform vec3 uKeyDir;
uniform vec3 uKeyCol;
uniform float uIor;
uniform float uFringe;
uniform float uBend;
uniform float uFrost;
uniform float uAbsorb;
uniform vec3 uTint;
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec3 vInstTint;
${head}
${lights ? lights.glsl : ''}
#include <cube_uv_reflection_fragment>
vec3 envAt(vec3 d, float r) {
#ifdef ENVMAP_TYPE_CUBE_UV
    return textureCubeUV(envMap, d, r).rgb;
#else
    return vec3(0.25);
#endif
}
void main() {
    vec3 glassTint = vec3(1.0);
    vec3 glassGlow = vec3(0.0);
    ${body}
    vec3 n = normalize(vViewNormal);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(-vViewPos);
    vec2 uv = gl_FragCoord.xy / uBgRes;
    float NdV = clamp(dot(n, v), 0.0, 1.0);
    float zoom = 1.0 / max(-vViewPos.z, 0.25);
    vec3 col;
    for (int c = 0; c < 3; c++) {
        float eta = 1.0 / (uIor * (1.0 + (float(c) - 1.0) * uFringe));
        vec3 r = refract(-v, n, eta);
        vec2 off = (r.xy + v.xy) * uBend * zoom * 0.5;
        vec3 s = textureLod(tBg, clamp(uv + off, 0.001, 0.999), uFrost * 6.0).rgb;
        if (c == 0) col.r = s.r; else if (c == 1) col.g = s.g; else col.b = s.b;
    }
    vec3 tint = uTint * vInstTint * glassTint;
    col *= mix(vec3(1.0), clamp(tint, 0.0, 1.0), uAbsorb);
    float F0 = pow((uIor - 1.0) / (uIor + 1.0), 2.0);
    float F = F0 + (1.0 - F0) * pow(1.0 - NdV, 5.0);
    vec3 glints = vec3(0.0);
    ${lights ? LIGHTS_BODY : ''}
    vec3 rw = inverseTransformDirection(reflect(-v, n), viewMatrix);
    vec3 refl = envAt(rw, uFrost * 0.7) * uEnvInt;
    vec3 L = normalize((viewMatrix * vec4(uKeyDir, 0.0)).xyz);
    vec3 h = normalize(L + v);
    float spec = pow(max(dot(n, h), 0.0), mix(240.0, 12.0, uFrost)) * mix(1.0, 0.25, uFrost);
    gl_FragColor = vec4(mix(col, refl, F) + uKeyCol * spec * 0.5 + glints + glassGlow, 1.0);
    #include <encodings_fragment>
}`;

/**
 * A glass material. `shared` is the stage's shared uniforms (tBg, uBgRes,
 * uKeyDir, uKeyCol, uEnvInt; a host's lightList, if it has one); `extra` uniforms for the injected code.
 */
export function makeMeshGlass(shared, {
    head = '', body = '', fragHead = '', fragBody = '', extra = {},
} = {}) {
    return new THREE.ShaderMaterial({
        vertexShader: VERT(head, body),
        fragmentShader: FRAG(fragHead, fragBody, shared.lightList),
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: GLASS_STENCIL,
        stencilWriteMask: GLASS_STENCIL,
        stencilFunc: THREE.AlwaysStencilFunc,
        stencilZPass: THREE.ReplaceStencilOp,
        uniforms: {
            tBg: shared.tBg,
            uBgRes: shared.uBgRes,
            uKeyDir: shared.uKeyDir,
            uKeyCol: shared.uKeyCol,
            uEnvInt: shared.uEnvInt,
            envMap: { value: null },
            uIor: { value: 1.5 },
            uFringe: { value: 0.05 },
            uBend: { value: 0.4 },
            uFrost: { value: 0 },
            uAbsorb: { value: 0.4 },
            uTint: { value: new THREE.Color(1, 1, 1) },
            ...(shared.lightList ? shared.lightList.uniforms() : {}),
            ...extra,
        },
    });
}

/** Set a glass material's look from parameters (ior, dispersion, refractDepth, frost, absorb) and its environment. */
export function setMeshGlass(material, p, env) {
    const u = material.uniforms;
    u.uIor.value = p.ior;
    u.uFringe.value = p.dispersion;
    u.uBend.value = p.refractDepth;
    u.uFrost.value = p.frost;
    u.uAbsorb.value = p.absorb;
    if (env) setEnvMap(material, env);
}
