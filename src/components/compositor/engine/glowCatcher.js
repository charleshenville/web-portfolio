// Glow catchers: what light does to the real surfaces in the footage.
//
// The footage is a picture, so nothing in it can be lit. A catcher is an
// invisible surface where a real one is (a stand-in's plane on the water, the
// scan's mesh, a depth take's surface), drawn over the picture, that adds what
// the scene's light (lighting.js: Lights and everything that emits) would do
// to the real thing there. Two draws of it:
//
//   lit     dst * (1 + light): the surface takes the light as it takes the
//           day's, so a white wall brightens more than a black one
//   added   dst + light: the light's own colour, for what the footage is too
//           dark to show (Added glow), and what the surface mirrors
//
// What kind of surface it is says how it answers (SURFACES): a matte one only
// takes light; water takes none and mirrors it, drawn out toward the camera
// and broken up by its ripples; a wet or glossy one does both; metal mirrors
// nearly all of it.
//
// A plane lies on the whole of a surface, what stands in front of it in the
// footage too (a post in the water), and light on the water is not light on
// the post. So on a depth take each stand-in is told by the take's depth
// what is in front of it (frontMask): not by comparing depths outright (a
// plane laid by eye is rarely at the depth the take says), but by where the
// surface itself lies in the depth. A flat surface's disparity (1 / depth) is
// linear across the picture, so a robust linear fit over the plane's outline
// finds it whatever its depth is, and what is nearer than that is something else.

import * as THREE from 'three';
import { MESH_CUT } from '../../../lib/scanAssets/windows';
import { LIGHT_LIST_GLSL, lightListUniforms } from './lighting';
import { fitDisparity } from './surfaceFit';

/** The stencil bit each kind of catcher marks a pixel with (catchOnce). */
export const CATCH_BIT = { shadow: 1, glow: 2, shine: 4 };

// They are drawn before anything see-through (whose draw order is 0 or more),
// so what has no depth to hide them by (a faded voxel, a ribbon) is drawn
// over them, not under. A stand-in's come before the scan's or the depth's.
export const CATCH_ORDER = {
    scan: -60, shadow: -40, shadowUnder: -39, glow: -38, shine: -37, glowUnder: -36, shineUnder: -35,
};

/**
 * Let a catcher (shadow or glow) take each pixel once. Several catch
 * surfaces can lie over the same footage: the scan's, and a stand-in's laid
 * over it (a ground plane over the scan's floor). Where both pass the depth
 * test, each would darken or brighten the footage again, so it is shaded
 * twice on one side of where they cross and once on the other: a hard-edged
 * patch, ragged wherever depth can't tell the two apart. Instead the first
 * catcher of a kind drawn at a pixel marks it in the stencil, and the rest
 * of that kind leave it. The frame's stencil is cleared with its depth.
 */
export function catchOnce(material, bit) {
    material.stencilWrite = true;
    material.stencilRef = bit;
    material.stencilFunc = THREE.NotEqualStencilFunc;
    material.stencilFuncMask = bit;
    material.stencilWriteMask = bit;
    material.stencilFail = THREE.KeepStencilOp;
    material.stencilZFail = THREE.KeepStencilOp;
    material.stencilZPass = THREE.ReplaceStencilOp;
    return material;
}

/**
 * The kinds of surface, as the parameters each sets (model/schema.js
 * SURFACE_KINDS): how much light it takes (surfLit), how much is added in the
 * light's own colour (surfAdd), how much it mirrors (surfReflect) and how much
 * of that head-on (surfFacing: water next to nothing, metal nearly all), how
 * blurred (surfRough) and how rippled.
 */
export const SURFACES = {
    matte: { surfLit: 1, surfAdd: 0.2, surfReflect: 0, surfFacing: 0.04, surfRough: 0.5, surfRipple: 0 },
    water: { surfLit: 0, surfAdd: 0, surfReflect: 1, surfFacing: 0.02, surfRough: 0.3, surfRipple: 0.6 },
    wet: { surfLit: 1, surfAdd: 0.1, surfReflect: 0.7, surfFacing: 0.04, surfRough: 0.2, surfRipple: 0.12 },
    metal: { surfLit: 0.3, surfAdd: 0, surfReflect: 0.5, surfFacing: 0.7, surfRough: 0.3, surfRipple: 0 },
};
export const SURFACE_DEFAULTS = {
    surfKind: 'matte', catchGlow: true, ...SURFACES.matte, surfRippleSize: 0.45, surfRippleSpeed: 1, frontOn: true, frontTol: 0.3,
};

const VERT = /* glsl */ `
varying vec3 vEmitW;
varying vec4 vWinCutClip;
#ifdef AREA
varying vec2 vAreaUv;
varying vec3 vAreaN;
#endif
void main() {
#ifdef AREA
    vAreaUv = uv;
    vAreaN = mat3(modelMatrix) * normal;
#endif
    vec4 w = modelMatrix * vec4(position, 1.0);
    vEmitW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
    vWinCutClip = gl_Position;
}`;

const FRAG = /* glsl */ `
${LIGHT_LIST_GLSL}
uniform float uLit;
uniform float uAdd;
uniform float uReflect;
uniform float uFacing;
uniform float uRough;
uniform float uRipple;
uniform float uRipSize;
uniform float uTime;
uniform sampler2D tWinCut;
uniform float winCutOn;
// The take's depth: its map, the way into its camera, its lens; where this surface lies in it.
uniform float uFrontTol;
uniform sampler2D tFoot;
uniform vec2 uFootRes;
uniform mat4 uToFoot;
uniform vec4 uFootLens;
uniform vec4 uFit;
varying vec3 vEmitW;
varying vec4 vWinCutClip;

#ifdef AREA
// A Lit area (litArea.js): what of the picture it is, its edge, and which of the footage's brightnesses it leaves out.
uniform sampler2D tMask;
uniform sampler2D tFootage;
uniform float uEdge;
uniform float uSoft;
uniform float uDark;
uniform float uBright;
varying vec2 vAreaUv;
varying vec3 vAreaN;
float areaMask() {
    float m = texture2D(tMask, vAreaUv).r - uEdge;
    float k = smoothstep(0.5 - 0.5 * uSoft, 0.5 + 0.5 * uSoft, m);
    if (uDark > 0.0 || uBright < 0.999) {
        // (Its uv counts rows from the top; the footage's from the bottom.)
        vec3 f = texture2D(tFootage, vec2(vAreaUv.x, 1.0 - vAreaUv.y)).rgb;
        float y = sqrt(max(dot(f, vec3(0.2126, 0.7152, 0.0722)), 0.0));
        if (uBright < 0.999) k *= 1.0 - smoothstep(uBright, uBright * 1.7 + 0.05, y);
        if (uDark > 0.0) k *= smoothstep(uDark - 0.05, uDark, y);
    }
    return k;
}
#endif

float footDisp(ivec2 at) {
    ivec2 res = ivec2(uFootRes);
    return 1.0 / max(1e-4, texelFetch(tFoot, clamp(at, ivec2(0), res - 1), 0).r);
}
// 1 where the surface itself is what the footage shows, 0 where something stands in front of it, or it isn't there.
float frontMask() {
    vec3 q = (uToFoot * vec4(vEmitW, 1.0)).xyz;
    if (q.z > -1e-4) return 1.0;
    vec2 ray = q.xy / -q.z;
    vec2 uv = vec2(ray.x * uFootLens.x + uFootLens.z, ray.y * uFootLens.y + uFootLens.w);
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
    float own = uFit.w > 0.5 ? uFit.x / -q.z : uFit.x + uFit.y * ray.x + uFit.z * ray.y;
    if (own <= 0.0) return 1.0;
    // Each of the depth's pixels about here says whether it is the surface: not where it is nearer
    // (something stands in front), nor well behind it (the outline goes past the surface's own edge).
    // Blended across them, or its edge would show their steps, and drawn in a little: the depth's
    // edges are a pixel or so off the footage's.
    vec2 g = uv * uFootRes - 0.5;
    ivec2 at = ivec2(floor(g + 0.5));
    float sum = 0.0;
    float all = 0.0;
    for (int j = -2; j <= 2; j++) {
        for (int i = -2; i <= 2; i++) {
            vec2 o = vec2(at + ivec2(i, j)) - g;
            float w = max(0.0, 1.0 - dot(o, o) / 5.0);
            float d = footDisp(at + ivec2(i, j));
            float on = (1.0 - smoothstep(uFrontTol, uFrontTol * 1.6 + 0.02, d / own - 1.0))
                * (1.0 - smoothstep(uFrontTol * 1.5, uFrontTol * 2.4 + 0.03, own / max(d, 1e-5) - 1.0));
            sum += w * on;
            all += w;
        }
    }
    return smoothstep(0.45, 0.95, sum / max(all, 1e-5));
}

float hash12(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
// The water's height: four sizes of ripple, each drifting its own way.
float waves(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
        s += a * vnoise(p + uTime * vec2(0.35 * float(i + 1), 0.22 - 0.3 * float(i)));
        p = mat2(1.6, 1.2, -1.2, 1.6) * p;
        a *= 0.55;
    }
    return s;
}

void main() {
    // (A shader that may discard is run for every layer of a surface behind the one that
    // took the pixel; without, those are turned away before it. So only where one must.)
#ifdef CUT
    if (winCutOn > 0.5 && vWinCutClip.w > 0.0
        && texture2D(tWinCut, vWinCutClip.xy / vWinCutClip.w * 0.5 + 0.5).r > 0.5) discard;
#endif
    // The surface's facing, from how its position changes across the pixel.
    // Seen edge-on (a ground plane toward the horizon) that change is nothing,
    // and normalising nothing is NaN, which turns the footage under it black:
    // such a surface takes no light instead.
    vec3 px = dFdx(vEmitW);
    vec3 py = dFdy(vEmitW);
    vec3 c = cross(px, py);
    float cl = length(c);
    if (!(cl > 1e-12)) { gl_FragColor = vec4(0.0); return; }
    vec3 n = c / cl;
#ifdef AREA
    n = normalize(vAreaN);
#endif
    vec3 V = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(cameraPosition - vEmitW);
    // The side of it that is seen is the side that is lit.
    if (dot(n, V) < 0.0) n = -n;
    float open = 1.0;
#ifdef AREA
    open = areaMask();
    if (open < 0.004) discard;
#endif
#ifdef FRONT
    // (What stands in front is left to whatever else catches there: the depth's own surface, for one.)
    open = frontMask();
    if (open < 0.004) discard;
#endif
    // Nothing to do here: it only marks its pixels (catchOnce).
#ifdef SHINE
    if (uAdd <= 0.0 && uReflect <= 0.0) { gl_FragColor = vec4(0.0); return; }
#else
    if (uLit <= 0.0) { gl_FragColor = vec4(0.0); return; }
    const bool mirror = false;
#endif

    llShade(vEmitW, n);
    vec3 L = vec3(0.0);
    vec3 S = vec3(0.0);
    LLight l;
#ifdef SHINE
    bool mirror = uReflect > 0.0;
    vec3 nr = n;
    float sig = 0.02 + 0.9 * uRough;
    float NoV = max(dot(n, V), 0.04);
    if (mirror && uRipple > 0.0) {
        vec3 X = normalize(abs(n.z) < 0.9 ? cross(vec3(0.0, 0.0, 1.0), n) : cross(vec3(0.0, 1.0, 0.0), n));
        vec3 Y = cross(n, X);
        vec2 q = vec2(dot(vEmitW, X), dot(vEmitW, Y)) / uRipSize;
        float e = 0.03;
        float h = waves(q);
        vec2 slope = vec2(waves(q + vec2(e, 0.0)) - h, waves(q + vec2(0.0, e)) - h) / e;
        // Ripples smaller than a pixel are not seen one by one: they blur the mirror instead.
        float foot = max(max(abs(dot(px, X)), abs(dot(px, Y))), max(abs(dot(py, X)), abs(dot(py, Y)))) / uRipSize;
        float keep = 1.0 / (1.0 + 6.0 * foot * foot);
        nr = normalize(n - (X * slope.x + Y * slope.y) * uRipple * keep);
        sig = sqrt(sig * sig + uRipple * uRipple * 0.3 * (1.0 - keep));
    }
#endif
    for (int i = 0; i < uLLN; i++) {
        if (!llLight(i, vEmitW, true, mirror, l)) continue;
        float k = max(dot(n, llToward(l, n)), 0.0);
#ifdef SHINE
        k *= l.tint;
#endif
        L += l.color * k;
#ifdef SHINE
        if (mirror && dot(n, l.dir) > 0.0) {
            // Slopes about the way that mirrors it (Beckmann), so toward the horizon it draws out into a streak.
            vec3 H = normalize(l.dir + V);
            float nh = max(dot(nr, H), 1e-3);
            float s = sqrt(sig * sig + 0.5 * min(l.spread * l.spread, 1.0));
            float t2 = (1.0 - nh * nh) / (nh * nh);
            float D = exp(-t2 / (s * s)) / (s * s * nh * nh * nh * nh);
            float F = uFacing + (1.0 - uFacing) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
            S += l.source * (l.tint * F * D / (4.0 * NoV));
        }
#endif
    }
#ifdef SHINE
    vec3 O = L * uAdd + S * uReflect;
#else
    vec3 O = L * uLit;
#endif
    O *= open;
    // Anything not a finite, positive amount of light lights nothing.
    if (!(O.r >= 0.0 && O.g >= 0.0 && O.b >= 0.0 && O.r < 1e4 && O.g < 1e4 && O.b < 1e4)) O = vec3(0.0);
    gl_FragColor = vec4(O, 1.0);
}`;

const fin = (v, d) => (Number.isFinite(v) ? v : d);

function catcherMaterial(shared, add) {
    return new THREE.ShaderMaterial({
        uniforms: { ...lightListUniforms(), ...shared, tWinCut: MESH_CUT.tWinCut, winCutOn: MESH_CUT.winCutOn },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        // What it takes multiplies what is there (dst + dst * light); what is added is added (dst + light).
        blendSrc: add ? THREE.OneFactor : THREE.DstColorFactor,
        blendDst: THREE.OneFactor,
        defines: add ? { SHINE: '' } : {},
        extensions: { derivatives: true },
    });
}

/**
 * A glow catcher for `geometry`. Its `answer(p, { time, unit })` sets what
 * kind of surface it is (SURFACE_DEFAULTS' keys), `front(mask)` what stands in
 * front of it (FrontMask.of, or null). `under`: the scan's or the depth's own,
 * which takes what no stand-in covers. `area`: a Lit area's (litArea.js), its
 * part of the picture given by `areaUniforms`.
 */
export function makeGlowCatcher(geometry, { under = false, area = false } = {}) {
    const v = (x) => ({ value: x });
    const u = {
        uLit: v(1), uAdd: v(0), uReflect: v(0), uFacing: v(0.04), uRough: v(0.5), uRipple: v(0), uRipSize: v(0.45), uTime: v(0),
        uFrontTol: v(0.3), tFoot: v(null), uFootRes: v(new THREE.Vector2(1, 1)), uToFoot: v(new THREE.Matrix4()),
        uFootLens: v(new THREE.Vector4()), uFit: v(new THREE.Vector4()),
    };
    const a = area ? { tMask: v(null), tFootage: v(null), uEdge: v(0), uSoft: v(0.35), uDark: v(0), uBright: v(1) } : null;
    if (a) Object.assign(u, a);
    const m = catchOnce(catcherMaterial(u, false), CATCH_BIT.glow);
    const mesh = new THREE.Mesh(geometry, m);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = under ? CATCH_ORDER.glowUnder : CATCH_ORDER.glow; // after the shadow catchers, so shadowed footage glows less
    mesh.raycast = () => {};
    // What is added: the same surface again. A child: shown, layered and placed
    // as the catcher is (the same layers object), on whatever geometry it is given.
    const shine = new THREE.Mesh(geometry, catchOnce(catcherMaterial(u, true), CATCH_BIT.shine));
    shine.frustumCulled = false;
    shine.renderOrder = under ? CATCH_ORDER.shineUnder : CATCH_ORDER.shine;
    shine.raycast = () => {};
    shine.layers = mesh.layers;
    mesh.add(shine);
    if (a) { m.defines.AREA = ''; shine.material.defines.AREA = ''; mesh.areaUniforms = a; }
    let geo = geometry;
    Object.defineProperty(mesh, 'geometry', {
        get: () => geo,
        set: (g) => { geo = g; shine.geometry = g; },
        configurable: true,
    });
    const dispose = m.dispose.bind(m);
    m.dispose = () => { dispose(); shine.material.dispose(); };
    mesh.answer = (p, { time = 0, unit = 1 } = {}) => {
        const amt = (k) => Math.max(0, fin(p[k], SURFACE_DEFAULTS[k]));
        u.uLit.value = amt('surfLit');
        u.uAdd.value = amt('surfAdd');
        u.uReflect.value = amt('surfReflect');
        u.uFacing.value = Math.min(1, amt('surfFacing'));
        u.uRough.value = Math.min(1, amt('surfRough'));
        u.uRipple.value = amt('surfRipple');
        u.uRipSize.value = Math.max(1e-4, amt('surfRippleSize') * unit);
        u.uTime.value = time * fin(p.surfRippleSpeed, 1);
        // (With nothing to add, the scan's or the depth's own, drawn last, is not needed; a stand-in's still marks its pixels.)
        shine.visible = !under || u.uAdd.value > 0 || u.uReflect.value > 0;
    };
    const define = (key, on) => [m, shine.material].forEach((x) => {
        if ((key in x.defines) === on) return;
        if (on) x.defines[key] = ''; else delete x.defines[key];
        x.needsUpdate = true;
    });
    // Whether a window may cut it (engine: any that cut the scan now).
    mesh.cut = (on) => define('CUT', on);
    mesh.front = (mask) => {
        define('FRONT', !!mask);
        if (!mask) return;
        u.uFrontTol.value = Math.max(0.01, mask.tol);
        u.tFoot.value = mask.map;
        u.uFootRes.value.copy(mask.res);
        u.uToFoot.value.copy(mask.toFoot);
        u.uFootLens.value.copy(mask.lens);
        u.uFit.value.copy(mask.fit);
    };
    return mesh;
}

// ---- What stands in front of it ----------------------------------------------------------

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

/** What stands in front of depth take `rig`'s stand-ins: each one's place in the take's depth, worked out once a depth frame. */
export class FrontMask {
    constructor() { this.cache = new WeakMap(); }

    /**
     * For stand-in `mesh` (world placed) of shape `p`, on surface `v` (surfaceFit.js) if that is known: { map, res, toFoot, lens, fit, tol },
     * or null (no depth yet, or too little of it in the take's view to tell).
     */
    of(rig, mesh, p, v = null) {
        if (!rig?.isDepth || !rig.codes || p.frontOn === false) return null;
        if (!rig.ensureSurface()) return null;
        const S = rig.surf;
        const I = rig.intrinsics();
        const key = `${v ? 'on' : 'own'}|${S.key}|${mesh.geometry.uuid}|${mesh.matrixWorld.elements.map((x) => x.toFixed(4)).join()}|${rig.camGroup.matrixWorld.elements.map((x) => x.toFixed(4)).join()}`;
        let c = this.cache.get(mesh);
        if (!c || c.key !== key) {
            const toFoot = new THREE.Matrix4().copy(rig.camGroup.matrixWorld).invert();
            c = { key, toFoot, fit: v ? null : this.fit(S, I, _m.multiplyMatrices(toFoot, mesh.matrixWorld), mesh.geometry, p, rig) };
            this.cache.set(mesh, c);
        }
        const fit = v ? _fit.set(-v.z, v.x, v.y, 0) : c.fit;
        if (!fit) return null;
        return {
            map: rig.footDepth(),
            res: _res.set(rig.W, rig.H),
            toFoot: c.toFoot,
            // A ray (x / -z, y / -z) to the map's uv, whose rows are bottom-up.
            lens: _lens.set(I.fx / I.width, I.fy / I.height, I.cx / I.width, 1 - I.cy / I.height),
            fit,
            tol: fin(p.frontTol, 0.3),
        };
    }

    fit(S, I, M, geometry, p, rig) {
        const ceil = rig.skyDepth();
        if (p.shape === 'plane') {
            // The depth's own points whose rays meet the plane inside its outline.
            const o = new THREE.Vector3().applyMatrix4(M);
            const ex = new THREE.Vector3(1, 0, 0).applyMatrix4(M).sub(o);
            const ey = new THREE.Vector3(0, 1, 0).applyMatrix4(M).sub(o);
            const n = new THREE.Vector3().crossVectors(ex, ey);
            const hw = Math.max(1e-6, fin(p.width, 0.5) / 2);
            const hh = Math.max(1e-6, fin(p.height, 0.5) / 2);
            const lx = ex.lengthSq();
            const ly = ey.lengthSq();
            const on = n.dot(o);
            const rows = [];
            const step = Math.max(2, Math.round(Math.sqrt((S.sw * S.sh) / 9000)));
            for (let j = 0; j < S.sh; j += step) {
                for (let i = 0; i < S.sw; i += step) {
                    const v = j * S.sw + i;
                    const z = S.z[v];
                    if (!(z > 0) || z >= ceil) continue;
                    const x = S.pos[v * 3] / z;
                    const y = S.pos[v * 3 + 1] / z;
                    const t = on / (n.x * x + n.y * y - n.z);
                    if (!(t > 0)) continue;
                    _v.set(x * t, y * t, -t).sub(o);
                    if (Math.abs(_v.dot(ex) / lx) > hw || Math.abs(_v.dot(ey) / ly) > hh) continue;
                    rows.push([x, y, 1 / z]);
                }
            }
            const got = fitDisparity(rows);
            return got ? new THREE.Vector4(got.f[0], got.f[1], got.f[2], 0) : null;
        }
        // Another shape: how much nearer or farther than it is placed the depth says it is, over all of it.
        const pos = geometry.getAttribute('position');
        const nor = geometry.getAttribute('normal');
        const N = new THREE.Matrix3().getNormalMatrix(M);
        const nv = new THREE.Vector3();
        const ks = [];
        for (let i = 0; i < pos.count; i += Math.max(1, Math.floor(pos.count / 1500))) {
            _v.fromBufferAttribute(pos, i).applyMatrix4(M);
            if (_v.z > -1e-3) continue;
            if (nor && nv.fromBufferAttribute(nor, i).applyMatrix3(N).dot(_v) > 0) continue; // its far side
            const gx = Math.floor(((_v.x / -_v.z) * I.fx + I.cx) / I.width * S.sw);
            const gy = Math.floor((I.cy - (_v.y / -_v.z) * I.fy) / I.height * S.sh);
            if (gx < 0 || gy < 0 || gx >= S.sw || gy >= S.sh) continue;
            const z = S.z[gy * S.sw + gx];
            if (z > 0 && z < ceil) ks.push(-_v.z / z);
        }
        if (ks.length < 8) return null;
        ks.sort((a, b) => a - b);
        // (Low in the middle half: what stands in front reads nearer.)
        return new THREE.Vector4(ks[Math.floor(ks.length * 0.4)], 0, 0, 1);
    }
}
const _res = new THREE.Vector2();
const _lens = new THREE.Vector4();
const _fit = new THREE.Vector4();
