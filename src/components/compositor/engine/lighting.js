// The scene's local light, the same for everything it lands on.
//
// Whatever shines in a scene (Lights, and everything that emits: splines,
// glyphs, text, shapes, clouds, Bulbs, trees) is a row of one list, kept in a
// small float texture, and one piece of GLSL (LIGHT_LIST_GLSL) says how much
// of a row's light reaches a point. Every surface reads that list with that
// code: three's lit materials (hooked by lightMaterials), glass (glass.js),
// a Bulb's and a tree's hand-written shaders (studio/), and the catchers the
// footage takes light on (glowCatcher.js). So a light is as strong, falls
// off and is shadowed alike on all of them.
//
// A row is a line from `a` to `b`, not a point: a curve is a chain of them,
// end to end, and each is integrated along its length (the mean direction of
// a line's light has a closed form), so the light comes from the line and no
// place on it shows as a source. A point is a line of no length; its `size`
// is how far what it stands for (a cluster of voxels) spreads around it.
//
//   texel 0   its middle, how far from there it reaches at all (0: no end)
//   texel 1   from its middle to its end, falloff
//   texel 2   colour x strength (linear), size
//   texel 3   owner (what it is part of: things don't light themselves
//             unless asked; and a half, negative where it isn't to land on
//             footage), how much of its own colour shows on footage (added,
//             mirrored), shadow slot (-1: none), reach (0: no end)
//
// Units are those of three's lights here (its legacy ones, which this
// renderer uses): a white surface facing a light of strength 1, near it, is
// at 1. Falloff is (1 - d / reach) ^ falloff.
//
// Up to four of them cast shadows, each from a cube of its own, all of them in
// one texture (LightShadows): the Lights that ask first, then the strongest emitters.

import * as THREE from 'three';

export const MAX_ROWS = 160;
export const MAX_LIGHT_SHADOWS = 4;
const W = 4;

const data = new Float32Array(MAX_ROWS * W * 4);
const tex = new THREE.DataTexture(data, W, MAX_ROWS, THREE.RGBAFormat, THREE.FloatType);
tex.minFilter = THREE.NearestFilter;
tex.magFilter = THREE.NearestFilter;
tex.generateMipmaps = false;
tex.needsUpdate = true;

const vec4s = () => Array.from({ length: MAX_LIGHT_SHADOWS }, () => new THREE.Vector4());
const atlas = { map: null }; // every shadow's map, one above the other in one texture (LightShadows)

/** What every surface reads (shared uniform objects; each material adds its own uLLSelf). */
export const LIGHT_LIST = {
    tLL: { value: tex },
    uLLN: { value: 0 },
    // Each shadow: where it is seen from and how far its map reaches; its bias, radius, height in texels, normal bias.
    uLLShAt: { value: vec4s() },
    uLLShP: { value: vec4s() },
    uLLShNear: { value: new Array(MAX_LIGHT_SHADOWS).fill(0) },
    // How dark each lies on the footage (the Lights' Darkness; the emitters' only hold their own light off it).
    uLLDark: { value: new Array(MAX_LIGHT_SHADOWS).fill(0) },
    // (Read when drawn: it is made the first time one casts.)
    tLLSh: { get value() { return atlas.map; } },
    // Where each one's is in it: its width and height there, and how far up it starts.
    uLLShUv: { value: vec4s() },
};

export const LIGHT_LIST_GLSL = /* glsl */`
uniform sampler2D tLL;
uniform int uLLN;
uniform float uLLSelf;
uniform vec4 uLLShAt[${MAX_LIGHT_SHADOWS}];
uniform vec4 uLLShP[${MAX_LIGHT_SHADOWS}];
uniform float uLLShNear[${MAX_LIGHT_SHADOWS}];
uniform vec4 uLLShUv[${MAX_LIGHT_SHADOWS}];
uniform sampler2D tLLSh; // all of them in one: lit materials have few textures to spare
float llShadow[${MAX_LIGHT_SHADOWS}];

float llDepth(vec4 v) { return dot(v, (255.0 / 256.0) / vec4(16777216.0, 65536.0, 256.0, 1.0)); }
// Three's layout of a cube's six faces in one map.
vec2 llCubeUv(vec3 v, float texel) {
    vec3 a = abs(v);
    float k = 1.0 / max(a.x, max(a.y, a.z));
    a *= k;
    v *= k * (1.0 - 2.0 * texel);
    vec2 p = v.xy;
    float edge = 1.0 - 1.5 * texel;
    if (a.z >= edge) { if (v.z > 0.0) p.x = 4.0 - v.x; }
    else if (a.x >= edge) { float s = sign(v.x); p.x = v.z * s + 2.0 * s; }
    else if (a.y >= edge) { float s = sign(v.y); p.x = v.x + 2.0 * s + 2.0; p.y = v.z * s - 2.0; }
    return vec2(0.125, 0.25) * p + vec2(0.375, 0.75);
}
float llTap(vec4 uv, vec3 v, float texel, float ref) {
    vec2 p = llCubeUv(v, texel);
    return step(ref, llDepth(texture2D(tLLSh, vec2(p.x * uv.x, p.y * uv.y + uv.z))));
}
float llCube(vec3 P, vec3 N, vec4 at, vec4 par, float near, vec4 uv) {
    vec3 v = P + N * par.w - at.xyz;
    float ref = (length(v) - near) / (at.w - near) + par.x;
    if (ref >= 1.0) return 1.0;
    vec3 d = normalize(v);
    float texel = 1.0 / (par.z * 2.0);
    vec2 o = vec2(-1.0, 1.0) * par.y * texel;
    return (llTap(uv, d + o.xyy, texel, ref) + llTap(uv, d + o.yyy, texel, ref) + llTap(uv, d + o.xyx, texel, ref)
        + llTap(uv, d + o.yyx, texel, ref) + llTap(uv, d, texel, ref) + llTap(uv, d + o.xxy, texel, ref)
        + llTap(uv, d + o.yxy, texel, ref) + llTap(uv, d + o.xxx, texel, ref) + llTap(uv, d + o.yxx, texel, ref)) / 9.0;
}
/** Each shadow at P (a surface facing N): once a pixel, before the lights are gone through. */
void llShade(vec3 P, vec3 N) {
    for (int i = 0; i < ${MAX_LIGHT_SHADOWS}; i++) {
        llShadow[i] = uLLShAt[i].w > 0.0 ? llCube(P, N, uLLShAt[i], uLLShP[i], uLLShNear[i], uLLShUv[i]) : 1.0;
    }
}

struct LLight {
    vec3 dir;     // the way to it
    vec3 color;   // what of it reaches here (a surface facing dir takes this)
    vec3 source;  // its strength as it is, before falloff (what a mirror sees)
    float dist;
    float spread; // how wide it looks from here, half (radians, about)
    float tint;   // how much of its own colour shows on footage
    float wide;   // how wide what it stands for is, by how far it is (0 a point or a line)
};
// The way to it as a surface facing N takes it: a wide source (a cluster of points) near a
// surface still shows over it when its middle is behind it.
vec3 llToward(LLight l, vec3 N) { return l.wide > 0.001 ? normalize(l.dir + N * l.wide) : l.dir; }
/** Row i at P. False: it gives nothing here (out of reach, unless \`mirror\` wants what is seen past it; its own light; or not on footage when \`footage\`). */
bool llLight(int i, vec3 P, bool footage, bool mirror, out LLight l) {
    // Its middle and how far it reaches from there: most lights, most places, are out of it.
    vec4 t0 = texelFetch(tLL, ivec2(0, i), 0);
    vec3 M = t0.xyz - P;
    float d2 = dot(M, M);
    if (!mirror && t0.w > 0.0 && d2 > t0.w * t0.w) return false;
    vec4 t3 = texelFetch(tLL, ivec2(3, i), 0);
    if (uLLSelf > 0.5 && abs(floor(abs(t3.x)) - uLLSelf) < 0.5) return false;
    if (footage && t3.x < 0.0) return false;
    vec4 t1 = texelFetch(tLL, ivec2(1, i), 0);
    vec4 t2 = texelFetch(tLL, ivec2(2, i), 0);
    float s2 = t2.w * t2.w + 1e-10;
    float h2 = dot(t1.xyz, t1.xyz);
    float hlf = sqrt(h2);
    // The mean over the line of the direction to it: longer the more of it lies one way.
    // (Well off it, a line is as good as its middle.)
    vec3 D;
    if (h2 < 0.01 * d2 || h2 < 1e-10) D = M / sqrt(d2 + s2);
    else {
        vec3 T = t1.xyz / hlf;
        float c = dot(M, T);
        float a = c - hlf;
        float b = c + hlf;
        vec3 perp = M - T * c;
        float p2 = dot(perp, perp) + s2;
        float ra = sqrt(p2 + a * a);
        float rb = sqrt(p2 + b * b);
        float g = c > 0.0 ? log((rb + b) / max(ra + a, 1e-9)) : log((ra - a) / max(rb - b, 1e-9));
        D = (perp * g + T * (rb - ra)) / (2.0 * hlf);
    }
    float m = length(D);
    if (!(m > 1e-6)) return false;
    float reach = t3.w;
    l.dist = max(sqrt(d2), 1e-5);
    l.dir = D / m;
    // Its end eased over the last of its reach, so an even light (falloff 0) stops without an edge.
    float f = 1.0;
    if (reach > 0.0) {
        float k = clamp(1.0 - l.dist / reach, 0.0, 1.0);
        f = k > 0.0 ? pow(k, t1.w) * smoothstep(0.0, 0.12, k) : 0.0;
    }
    float sh = t3.z > -0.5 ? llShadow[int(t3.z + 0.5)] : 1.0;
    l.color = t2.rgb * (f * min(m, 1.0) * sh);
    l.source = t2.rgb * sh / (1.0 + 4.0 * (reach > 0.0 ? d2 / (reach * reach) : 0.0));
    l.spread = (hlf + 0.5 * t2.w) / l.dist;
    l.tint = t3.y;
    l.wide = min(t2.w / l.dist, 1.5);
    return true;
}`;

// ---- The list, written each frame -------------------------------------------------------

/**
 * This frame's rows: each { a, b (Vector3, world), color ([r, g, b], linear),
 * strength, reach, falloff, size, owner, footage, slot }. Past MAX_ROWS the
 * rest are left out (Emission keeps within it).
 */
export function writeLights(rows) {
    const n = Math.min(rows.length, MAX_ROWS);
    for (let i = 0; i < n; i++) {
        const r = rows[i];
        const o = i * W * 4;
        const k = Math.max(0, r.strength);
        const hx = (r.b.x - r.a.x) / 2; const hy = (r.b.y - r.a.y) / 2; const hz = (r.b.z - r.a.z) / 2;
        data[o] = r.a.x + hx; data[o + 1] = r.a.y + hy; data[o + 2] = r.a.z + hz; data[o + 3] = r.reach > 0 ? r.reach : 0;
        data[o + 4] = hx; data[o + 5] = hy; data[o + 6] = hz; data[o + 7] = r.falloff;
        data[o + 8] = r.color[0] * k; data[o + 9] = r.color[1] * k; data[o + 10] = r.color[2] * k; data[o + 11] = r.size || 0;
        data[o + 12] = ((r.owner || 0) + 0.5) * (r.footage ? 1 : -1); data[o + 13] = r.tint ?? 1; data[o + 14] = r.slot ?? -1; data[o + 15] = r.reach > 0 ? r.reach : 0;
    }
    // (A NaN in here would turn everything it lights black.)
    for (let i = 0; i < n * W * 4; i++) if (!Number.isFinite(data[i])) data[i] = 0;
    LIGHT_LIST.uLLN.value = n;
    tex.needsUpdate = true;
}

// ---- Materials --------------------------------------------------------------------------

// Lit materials go through the list after the sun, with their own surface
// (three's RE_Direct): diffuse and highlight alike. A line's highlight is as
// wide as the line looks, so a chain of them makes one streak, not beads.
(() => {
    const C = THREE.ShaderChunk;
    if (C.lights_pars_begin.includes('USE_LIGHT_LIST')) return;
    C.lights_pars_begin += `\n#ifdef USE_LIGHT_LIST\n${LIGHT_LIST_GLSL}\n#endif\n`;
    const at = '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )';
    if (!C.lights_fragment_begin.includes(at)) {
        console.warn('Compositor: three changed lights_fragment_begin; lit surfaces take no light from Lights or emitters');
        return;
    }
    C.lights_fragment_begin = C.lights_fragment_begin.replace(at, `#if defined( USE_LIGHT_LIST ) && defined( RE_Direct )
	if ( uLLN > 0 ) {
		mat3 llView = mat3( viewMatrix );
		vec3 llP = ( geometry.position - viewMatrix[ 3 ].xyz ) * llView;
		vec3 llN = geometry.normal * llView;
		if ( receiveShadow ) llShade( llP, llN );
		else for ( int i = 0; i < ${MAX_LIGHT_SHADOWS}; i ++ ) llShadow[ i ] = 1.0;
		LLight ll;
		#ifdef STANDARD
		float llRough = material.roughness;
		#endif
		for ( int i = 0; i < uLLN; i ++ ) {
			if ( ! llLight( i, llP, false, false, ll ) || max( ll.color.r, max( ll.color.g, ll.color.b ) ) <= 0.0 ) continue;
			directLight.direction = normalize( llView * llToward( ll, llN ) );
			directLight.color = ll.color * PI;
			directLight.visible = true;
			#ifdef STANDARD
			float llW = 0.8 * min( ll.spread, 1.2 );
			material.roughness = min( 1.0, sqrt( sqrt( pow4( llRough ) + llW * llW ) ) );
			#endif
			RE_Direct( directLight, geometry, material, reflectedLight );
		}
		#ifdef STANDARD
		material.roughness = llRough;
		#endif
	}
#endif

${at}`);
})();

const hooked = new WeakSet();
const NO_SELF = { value: 0 };

/** Let lit material `m` take the list's light; `self` ({ value }) is the owner whose own light it leaves out. */
function hookLit(m, self) {
    hooked.add(m);
    const prev = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = (shader, renderer) => {
        prev?.call(m, shader, renderer);
        Object.assign(shader.uniforms, LIGHT_LIST, { uLLSelf: self });
        shader.fragmentShader = `#define USE_LIGHT_LIST\n${shader.fragmentShader}`;
    };
    m.customProgramCacheKey = () => `${prevKey ? prevKey.call(m) : ''}|ll`;
    m.needsUpdate = true;
}

// A shadow catcher (ShadowMaterial) lays the sun's shadows; the Lights' lie
// on it too, each as dark as its own Darkness says.
function hookShadow(m) {
    hooked.add(m);
    const prev = m.onBeforeCompile;
    const prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = (shader, renderer) => {
        prev?.call(m, shader, renderer);
        Object.assign(shader.uniforms, LIGHT_LIST, { uLLSelf: NO_SELF });
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vLLW;')
            .replace('#include <project_vertex>', '#include <project_vertex>\nvLLW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\nvarying vec3 vLLW;\nuniform float uLLDark[${MAX_LIGHT_SHADOWS}];\n${LIGHT_LIST_GLSL}`)
            .replace('gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );', `
    float llOpen = 1.0 - opacity * (1.0 - getShadowMask());
    vec3 llC = cross(dFdx(vLLW), dFdy(vLLW));
    float llL = length(llC);
    vec3 llN = llL > 1e-12 ? llC / llL : vec3(0.0);
    if (dot(llN, cameraPosition - vLLW) < 0.0) llN = -llN;
    llShade(vLLW, llN);
    for (int i = 0; i < ${MAX_LIGHT_SHADOWS}; i++) llOpen *= 1.0 - uLLDark[i] * (1.0 - llShadow[i]);
    gl_FragColor = vec4( color, 1.0 - llOpen );`);
    };
    m.customProgramCacheKey = () => `${prevKey ? prevKey.call(m) : ''}|llsh`;
    m.needsUpdate = true;
}

/** Every material under `root` that takes light, taking the list's (each hooked once). Objects of their own inside are left to theirs. */
export function lightMaterials(root, self = NO_SELF, id = null) {
    const one = (m) => {
        if (!m) return;
        if (m.isShaderMaterial) {
            if (m.uniforms.tLL && m.uniforms.uLLSelf) m.uniforms.uLLSelf.value = self.value;
            return;
        }
        if (hooked.has(m)) return;
        if (m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshLambertMaterial || m.isMeshToonMaterial) hookLit(m, self);
        else if (m.isShadowMaterial) hookShadow(m);
    };
    const walk = (o) => {
        if (id && o !== root && o.userData.objectId && o.userData.objectId !== id) return;
        if (o.material) { if (Array.isArray(o.material)) o.material.forEach(one); else one(o.material); }
        o.children.forEach(walk);
    };
    walk(root);
}

/** The uniforms a hand-written shader adds to read the list (with LIGHT_LIST_GLSL). */
export const lightListUniforms = () => ({ ...LIGHT_LIST, uLLSelf: { value: 0 } });

// ---- Shadows ----------------------------------------------------------------------------

/**
 * The cube maps the list's shadows are read from. The lights they are drawn
 * for are not in the scene (three would light with them again): the engine
 * draws their maps with the sun's (Engine's shadowMap.render).
 */
export class LightShadows {
    constructor(castBit, most = 8192) {
        this.castBit = castBit;
        this.most = Math.min(most, 16384);
        this.lights = [];
        this.faces = []; // each light's faces' own places, as three lays them
        this.rt = null;
        this.active = [];
    }

    light(i) {
        if (this.lights[i]) return this.lights[i];
        // Reach 0, always: three would set its shadow's far plane by it, and what is past that reads as in shadow.
        const l = new THREE.PointLight(0xffffff, 0, 0, 2);
        l.castShadow = true;
        l.shadow.camera.layers.mask = this.castBit;
        this.lights[i] = l;
        this.faces[i] = l.shadow._viewports.map((v) => v.y);
        return l;
    }

    /**
     * `want`: up to MAX_LIGHT_SHADOWS of { at (world), size (texels a face),
     * softness, bias, dark, unit, without (the object left out: what emits
     * doesn't stand in its own light) }.
     */
    place(want) {
        const on = want.slice(0, MAX_LIGHT_SHADOWS);
        this.active.length = 0;
        // A cube's faces are laid four across and two up. All of them in one texture, within its limits.
        let sizes = on.map((w) => w.size);
        while (sizes.length && (2 * sizes.reduce((a, b) => a + b, 0) > this.most || 4 * Math.max(...sizes) > this.most)) {
            const big = Math.max(...sizes);
            sizes = sizes.map((s) => (s === big ? s / 2 : s));
        }
        const W2 = 4 * Math.max(1, ...sizes);
        const H2 = 2 * sizes.reduce((a, b) => a + b, 0);
        if (on.length && (!this.rt || this.rt.width !== W2 || this.rt.height !== H2)) {
            this.rt?.dispose();
            this.rt = new THREE.WebGLRenderTarget(W2, H2, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
            this.rt.scissorTest = true; // each clears only its own
            atlas.map = this.rt.texture;
        }
        let y = 0;
        for (let i = 0; i < MAX_LIGHT_SHADOWS; i++) {
            const w = on[i];
            if (!w) { LIGHT_LIST.uLLShAt.value[i].w = 0; LIGHT_LIST.uLLDark.value[i] = 0; continue; }
            const size = sizes[i];
            const l = this.light(i);
            l.position.copy(w.at);
            l.updateMatrixWorld(true);
            const sh = l.shadow;
            sh.mapSize.set(size, size);
            sh.map = this.rt;
            // Its faces, in its own place up the texture.
            const up = y / size;
            sh._viewports.forEach((v, f) => { v.y = this.faces[i][f] + up; });
            const c = sh.camera;
            const near = Math.max(0.005, 0.02 * w.unit);
            const far = 2000 * w.unit;
            if (c.near !== near || c.far !== far) { c.near = near; c.far = far; }
            c.updateProjectionMatrix();
            LIGHT_LIST.uLLShAt.value[i].set(w.at.x, w.at.y, w.at.z, far);
            LIGHT_LIST.uLLShP.value[i].set(w.bias, w.softness, size, 0.01 * w.unit);
            LIGHT_LIST.uLLShNear.value[i] = near;
            LIGHT_LIST.uLLShUv.value[i].set((4 * size) / W2, (2 * size) / H2, y / H2, 0);
            LIGHT_LIST.uLLDark.value[i] = w.dark || 0;
            this.active.push({ light: l, without: w.without || null, y, size });
            y += 2 * size;
        }
    }

    /** Draw them: `draw(light)` fills one's part (inside three's own shadow pass). */
    render(draw) {
        this.active.forEach(({ light, without, y, size }) => {
            const off = [];
            without?.traverse((o) => { if (o.layers.mask & this.castBit) { off.push(o); o.layers.mask &= ~this.castBit; } });
            this.rt.scissor.set(0, y, 4 * size, 2 * size);
            draw(light);
            off.forEach((o) => { o.layers.mask |= this.castBit; });
        });
    }

    dispose() {
        this.rt?.dispose();
        this.rt = null;
        atlas.map = null;
        LIGHT_LIST.uLLShAt.value.forEach((v) => { v.w = 0; });
        this.lights = [];
        this.active = [];
    }
}
