// What every branch material shares, in GLSL: the growth (a branch shows as
// much of itself as the depth grown to allows, tapering to a point at the
// front), the sway, the colour scheme and the glow. Shared uniforms (one set
// for the whole tree), so a frame's growth or colour is one write.
//
// Per vertex (per instance for voxels): aTree = (growT, distN, depthN, rnd)
//   growT   the depth grown to when this point appears: (d - 1) + along
//   distN   its distance from the root along the tree, 0..1
//   depthN  (d - 1 + along) / levels
//   rnd     its branch's random number
// and for tubes aCenter, the point on the branch's middle it is round.
//
// patchTree(material, kind) puts this into three's own materials (physical,
// depth for the shadows, basic) through onBeforeCompile.

import * as THREE from 'three';

export function makeTreeUniforms() {
    const v = (x) => ({ value: x });
    return {
        uGrow: v(6),
        uTip: v(0.25),
        uSway: v(0),
        uSwayScale: v(1),
        uSwayPhase: v(0),
        uPal: v([new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()]),
        uPalN: v(3),
        uColorBy: v(0),
        uPalBias: v(1),
        uPalJitter: v(0),
        uPalFlow: v(0),
        uPalShift: v(0),
        uYMin: v(0),
        uYMax: v(1),
        uEmit: v(0),
        uEmitRamp: v(0),
        uFlicker: v(0),
        uFlickerRate: v(8),
        uTime: v(0),
        uVoxel: v(0.05),
        uVoxGap: v(0.86),
        uQuant: v(1),
        // Blossoms' own colours (voxel blossoms: aBloom says which voxels are petals, how far along, or the middle).
        uPetalCol: v(new THREE.Color(1, 0.7, 0.8)),
        uPetalTip: v(new THREE.Color(1, 1, 1)),
        uTipMix: v(0),
        uCentreCol: v(new THREE.Color(1, 0.8, 0.3)),
        uBloomScheme: v(0),
    };
}

/** Fill the shared uniforms from a scheme (model/palette.js schemeOf). */
export function setScheme(u, sc) {
    for (let i = 0; i < 4; i++) {
        const s = sc.stops[i];
        u.uPal.value[i].setRGB(s[0], s[1], s[2]);
    }
    u.uPalN.value = sc.n;
    u.uColorBy.value = sc.by;
    u.uPalBias.value = sc.bias;
    u.uPalJitter.value = sc.jitter;
    u.uPalFlow.value = sc.flow ? 1 : 0;
    u.uPalShift.value = sc.shift;
    u.uYMin.value = sc.yMin;
    u.uYMax.value = sc.yMax;
}

export const TREE_UNIFORMS_GLSL = /* glsl */`
uniform float uGrow;
uniform float uTip;
uniform float uSway;
uniform float uSwayScale;
uniform float uSwayPhase;
uniform vec3 uPal[4];
uniform int uPalN;
uniform int uColorBy;
uniform float uPalBias;
uniform float uPalJitter;
uniform float uPalFlow;
uniform float uPalShift;
uniform float uYMin;
uniform float uYMax;
uniform float uEmit;
uniform float uEmitRamp;
uniform float uFlicker;
uniform float uFlickerRate;
uniform float uTime;
uniform float uVoxel;
uniform float uVoxGap;
uniform float uQuant;
uniform vec3 uPetalCol;
uniform vec3 uPetalTip;
uniform float uTipMix;
uniform vec3 uCentreCol;
uniform float uBloomScheme;
`;

export const TREE_FUNCS_GLSL = /* glsl */`
vec3 treeSway(vec3 p, float w) {
    if (uSway <= 0.0) return vec3(0.0);
    vec3 q = p * uSwayScale;
    float k = uSway * w * w;
    return k * vec3(sin(q.y * 1.7 + q.z * 0.9 + uSwayPhase),
                    0.6 * sin(q.z * 1.3 + q.x * 1.1 + uSwayPhase + 1.7),
                    sin(q.x * 1.5 + q.y * 0.7 + uSwayPhase + 3.1));
}
float treeS(vec4 tr, float y) {
    float s;
    if (uColorBy == 0) s = tr.z;
    else if (uColorBy == 1) s = tr.y;
    else if (uColorBy == 2) s = (y - uYMin) / max(uYMax - uYMin, 1e-4);
    else if (uColorBy == 3) s = tr.w;
    else s = 0.0;
    s = pow(clamp(s, 0.0, 1.0), uPalBias);
    s += (tr.w - 0.5) * uPalJitter;
    if (uPalFlow > 0.5) {
        s += uPalShift;
        s = 1.0 - abs(1.0 - mod(s, 2.0));
    } else {
        s = clamp(s, 0.0, 1.0);
    }
    return s;
}
vec3 treePal(float s) {
    if (uPalN < 2) return uPal[0];
    float x = s * float(uPalN - 1);
    int i = int(clamp(floor(x), 0.0, float(uPalN - 2)));
    return mix(uPal[i], uPal[i + 1], clamp(x - float(i), 0.0, 1.0));
}
// A voxel's colour: the scheme's, or a blossom's own (bloom.x 1 a petal, bloom.y how far along it; 2 its middle).
vec3 treeColor(vec4 tr, float y, vec2 bloom) {
    vec3 c = treePal(treeS(tr, y));
    if (bloom.x > 1.5) return uCentreCol;
    if (bloom.x > 0.5) return mix(uBloomScheme > 0.5 ? c : uPetalCol, uPetalTip, smoothstep(0.15, 1.0, bloom.y) * uTipMix);
    return c;
}
float treeGlow(vec4 tr) {
    if (uEmit <= 0.0) return 0.0;
    float w = clamp(1.0 + uEmitRamp * (2.0 * tr.z - 1.0), 0.0, 2.0);
    if (uFlicker > 0.0) {
        float h = fract(sin(tr.w * 917.3 + floor(uTime * uFlickerRate) * 13.71) * 43758.5453);
        w *= mix(1.0, smoothstep(0.15, 0.85, h) * 1.6, uFlicker);
    }
    return uEmit * w;
}
`;

// The vertex: grown, tapered at the front, swayed (voxels: grown by popping in, swayed on their grid).
export const TREE_VARY = 'varying vec4 vTree;\nvarying float vTreeY;\nvarying float vTreeCut;\n';
/** A tube's vertex body: sets `transformed` (declared already) from position, aCenter and aTree. */
export const TUBE_BODY = /* glsl */`
{
    float gT = uGrow - aTree.x;
    vTreeCut = -gT;
    float kT = uTip > 0.0 ? clamp(gT / uTip, 0.0, 1.0) : step(0.0, gT);
    transformed = aCenter + (position - aCenter) * kT;
    transformed += treeSway(aCenter, aTree.y);
    vTree = aTree;
    vTreeY = aCenter.y;
}`;
const TUBE_VERT = `vec3 transformed = vec3(position);\n${TUBE_BODY}`;
/** A voxel's vertex body (in its unit cube, before its instance matrix): sets `transformed`. */
export const VOXEL_BODY = /* glsl */`
{
    float gT = uGrow - aTree.x;
    vTreeCut = -1.0;
    float kT = clamp(gT / max(uTip * 0.35, 1e-3), 0.0, 1.0);
    transformed = position * kT * uVoxGap;
    vec3 c = instanceMatrix[3].xyz;
    vec3 sw = treeSway(c, aTree.y);
    if (uQuant > 0.5) sw = floor((c + sw) / uVoxel + 0.5) * uVoxel - c;
    transformed += sw / uVoxel;
    vTree = aTree;
    vTreeY = c.y;
}`;
const VOXEL_VERT = `vec3 transformed = vec3(position);\n${VOXEL_BODY}\nvBloom = aBloom;`;
/** What a voxel's colour needs besides (a blossom's part of it). */
export const BLOOM_VERT = 'attribute vec2 aBloom;\nvarying vec2 vBloom;\n';
export const BLOOM_FRAG = 'varying vec2 vBloom;\n';

/**
 * For a host's own passes (the compositor's Lines effect and depth-only
 * draws): the branches grown and swayed as they are drawn, as a G-buffer
 * (view normal x, y, view depth, coverage) or, `cover` false, depth alone.
 */
export function makeTreeGBuffer(kind, uniforms, cover) {
    const tube = kind === 'tube';
    return new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        colorWrite: cover,
        uniforms,
        vertexShader: /* glsl */`
            ${tube ? 'attribute vec3 aCenter;' : ''}
            attribute vec4 aTree;
            ${TREE_VARY}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}
            varying vec3 vNormalV;
            varying float vDepth;
            void main() {
                vec3 transformed = vec3(position);
                ${tube ? TUBE_BODY : VOXEL_BODY}
                vec3 n = normal;
            #ifdef USE_INSTANCING
                transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;
                n = mat3(instanceMatrix) * n;
            #endif
                vNormalV = normalize(normalMatrix * n);
                vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
                vDepth = -mv.z;
                gl_Position = projectionMatrix * mv;
            }`,
        fragmentShader: /* glsl */`
            ${TREE_VARY}
            varying vec3 vNormalV;
            varying float vDepth;
            void main() {
                if (vTreeCut > 0.0) discard;
                vec3 n = normalize(vNormalV) * (gl_FrontFacing ? 1.0 : -1.0);
                gl_FragColor = vec4(n.xy, vDepth, ${cover ? '1.0' : '0.0'});
            }`,
    });
}

/**
 * Put the tree's growth, sway, colour and glow into a three material.
 * kind: 'tube' (aCenter + aTree per vertex) or 'voxel' (aTree per instance).
 * Depth materials only take the shape (and the cut at the growing front).
 */
export function patchTree(material, kind, uniforms) {
    const depthOnly = material.isMeshDepthMaterial || material.isMeshDistanceMaterial;
    material.customProgramCacheKey = () => `tree-${kind}-${depthOnly ? 'd' : 'c'}`;
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        const attrs = kind === 'tube' ? 'attribute vec3 aCenter;\nattribute vec4 aTree;\n' : `attribute vec4 aTree;\n${BLOOM_VERT}`;
        const vary = TREE_VARY;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\n${attrs}${vary}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`)
            .replace('#include <begin_vertex>', kind === 'tube' ? TUBE_VERT : VOXEL_VERT);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${vary}${kind === 'tube' ? '' : BLOOM_FRAG}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`)
            .replace('#include <clipping_planes_fragment>', 'if (vTreeCut > 0.0) discard;\n#include <clipping_planes_fragment>');
        if (!depthOnly) {
            shader.fragmentShader = shader.fragmentShader
                .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `vec3 treeC = ${kind === 'tube' ? 'treePal(treeS(vTree, vTreeY))' : 'treeColor(vTree, vTreeY, vBloom)'};\nvec4 diffuseColor = vec4( diffuse * treeC, opacity );`)
                .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += treeC * treeGlow(vTree);');
        }
    };
    material.needsUpdate = true;
    return material;
}

/** Leaves (instanced, coloured per instance): a glow in their own colour. */
export function patchLeafGlow(material, uniform) {
    material.customProgramCacheKey = () => 'tree-leaf';
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uLeafEmit = uniform;
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uLeafEmit;')
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance += vColor * uLeafEmit;\n#endif');
    };
    return material;
}

/**
 * Petals (instanced, coloured per instance): their colour blended towards
 * uTipCol along their length (aAlong) by uTipMix, and the leaves' glow.
 */
export function patchPetal(material, uniforms) {
    material.customProgramCacheKey = () => 'tree-petal';
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute float aAlong;\nvarying float vAlong;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = aAlong;');
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uLeafEmit;\nuniform vec3 uTipCol;\nuniform float uTipMix;\nvarying float vAlong;')
            .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, uTipCol, smoothstep(0.15, 1.0, vAlong) * uTipMix);')
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uLeafEmit;');
    };
    return material;
}
