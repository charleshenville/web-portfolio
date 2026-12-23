// Fog (schema 'fog'): the scene's air thickened, everywhere or in a box.
//
// The adapter is the fog's place (its level, or its box) and, while editing,
// the box's outline. The fog itself is a pass over the 3D (FogPass), drawn
// once the scene (glass too) is in the frame: each pixel's view is followed
// from the camera to whatever is drawn there (its depth, from a depth-only
// draw of the scene; the backdrop as if Backdrop distance away; footage at
// the real scene's depth, where that is known), through every fog in the
// scene, and how much of the view it hides and how much light it holds
// laid over the pixel:
//
//   density   thinning with height above the fog's level (Everywhere), or
//             only inside the box, softened towards its faces (In a box);
//             patchy with drifting, swirling noise (Wisps)
//   colour    the fog's own, as far as the view is hidden
//   glow      the scene's point lights (Lights, and what emits light: a
//             tree's glow) scattered in it, brightest about each light, so
//             lamps and glowing things haze the air around them
//
// Laid on as  frame * T + light,  T what the fog lets through, so it is one
// blend over the frame (no copy of it).

import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass';

export const MAX_FOGS = 4;
export const MAX_FOG_LIGHTS = 24;
const STEPS = 40;

const GUIDE_COLOR = '#b9d2ff';

export class FogAdapter {
    constructor(obj, parent) {
        this.group = new THREE.Group();
        this.object = this.group;
        this.group.userData.objectId = obj.id;
        parent.add(this.group);
        this.isFog = true;
        this.model = { op: { castShadow: false } };
        this.op = {};
        // The box's outline (editing only), and a handle at its middle to pick it by.
        this.guide = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
            new THREE.LineBasicMaterial({ color: GUIDE_COLOR, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false }),
        );
        this.guide.userData.handle = true;
        this.guide.raycast = () => {};
        this.guide.renderOrder = 998;
        this.group.add(this.guide);
        this.handle = new THREE.Mesh(
            new THREE.OctahedronGeometry(1, 0),
            new THREE.MeshBasicMaterial({ color: GUIDE_COLOR, wireframe: true, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false }),
        );
        this.handle.userData.handle = true;
        this.handle.renderOrder = 999;
        this.group.add(this.handle);
    }

    sync(obj, p) {
        this.op = p;
        this.group.userData.objectId = obj.id;
        const box = p.fogShape === 'box';
        if (!this.group.userData.dragging) {
            this.group.position.set(p.posX || 0, p.posY || 0, p.posZ || 0);
            if (box) {
                const D = Math.PI / 180;
                this.group.rotation.set((p.rotX || 0) * D, (p.rotY || 0) * D, (p.rotZ || 0) * D);
                this.group.scale.setScalar(Math.max(1e-4, p.scale ?? 1));
            } else {
                this.group.rotation.set(0, 0, 0);
                this.group.scale.set(1, 1, 1);
            }
        }
        this.group.visible = p.visible !== false;
        this.guide.scale.set(Math.max(1e-3, p.width || 1), Math.max(1e-3, p.height || 1), Math.max(1e-3, p.depth || 1));
    }

    update(dt, f) {
        const editing = !f.exporting && this.group.visible;
        this.guide.visible = editing && this.op.fogShape === 'box' && this.op.showGuide !== false;
        this.guide.material.opacity = this.selected ? 0.9 : 0.4;
        this.handle.visible = editing;
        if (!editing || !f.camera) return;
        // The handle a few pixels across wherever it is.
        const cam = f.camera;
        const at = this.group.getWorldPosition(new THREE.Vector3());
        const d = Math.max(1e-3, at.distanceTo(cam.getWorldPosition(new THREE.Vector3())));
        const px = cam.isOrthographicCamera
            ? (cam.top - cam.bottom) / Math.max(1, f.drawSize?.y || 800)
            : (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov || 50) / 2)) / Math.max(1, f.drawSize?.y || 800);
        const ws = this.group.getWorldScale(new THREE.Vector3()).x;
        this.handle.scale.setScalar((px * 7) / Math.max(1e-6, ws));
    }

    /** This fog now, for the pass (world space), or null when it does nothing. */
    fogNow() {
        const p = this.op;
        if (!this.group.visible || !((p.density ?? 0) > 0) || !((p.fogMax ?? 1) > 0)) return null;
        this.group.updateWorldMatrix(true, false);
        const unit = this.group.parent ? this.group.parent.getWorldScale(new THREE.Vector3()).x : 1;
        return { p, matrixWorld: this.group.matrixWorld, unit };
    }

    dispose() {
        this.guide.geometry.dispose();
        this.guide.material.dispose();
        this.handle.geometry.dispose();
        this.handle.material.dispose();
        this.group.removeFromParent();
    }
}

const FOG_FRAG = /* glsl */`
#define NF ${MAX_FOGS}
#define NL ${MAX_FOG_LIGHTS}
#define STEPS ${STEPS}
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform float uOrtho;
uniform float uTime;
uniform int uNF;
uniform mat4 uInv[NF];      // world -> the fog's own frame (unscaled for Everywhere; the box's for a box)
uniform vec3 uHalf[NF];     // a box's half size (its own frame), or 0 for Everywhere
uniform vec4 uA[NF];        // density, most it hides, starts at, thins with height
uniform vec4 uB[NF];        // backdrop distance, soft edges, wisps, wisp size
uniform vec4 uC[NF];        // drift (own frame, units/s) xyz, swirl
uniform vec4 uD[NF];        // colour, light glow
uniform int uNL;
uniform vec3 uLPos[NL];
uniform vec3 uLEnd[NL];     // a line's other end (a curve's light), or the same place
uniform vec3 uLCol[NL];
uniform vec3 uLRD[NL];      // reach (0: none), falloff, halo size
varying vec2 vUv;

float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y);
    float b = mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(a, b, f.z);
}
float fbm(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int o = 0; o < 4; o++) {
        s += a * vnoise(p);
        p = p * 2.03 + vec3(1.7, 9.2, 3.1);
        a *= 0.5;
    }
    return s / 0.9375;
}

vec3 viewAt(vec2 uv, float d) {
    vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return v.xyz / v.w;
}

// The density of fog k at world point w (per world unit).
float densityAt(int k, vec3 w) {
    vec3 q = (uInv[k] * vec4(w, 1.0)).xyz;
    vec4 A = uA[k];
    vec4 B = uB[k];
    vec4 C = uC[k];
    float d = A.x;
    vec3 h = uHalf[k];
    float y;
    if (h.x > 0.0) {
        vec3 e = h - abs(q);
        float inside = min(e.x, min(e.y, e.z));
        if (inside <= 0.0) return 0.0;
        float soft = B.y * min(h.x, min(h.y, h.z));
        d *= soft > 0.0 ? smoothstep(0.0, soft, inside) : 1.0;
        y = q.y + h.y;
    } else {
        y = q.y;
    }
    d *= exp(-max(0.0, y) * A.w);
    if (B.z > 0.0) {
        float t = uTime;
        vec3 s = q / max(1e-3, B.w);
        // A slow swirl: the noise's own coordinates turned about the vertical, more with height.
        float a = C.w * (0.35 * t + 0.25 * s.y);
        s.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * s.xz;
        s -= C.xyz * t / max(1e-3, B.w);
        float n = fbm(s);
        d *= max(0.0, mix(1.0, n * 2.2 - 0.25, B.z));
    }
    return d;
}

void main() {
    float dep = texture2D(tDepth, vUv).r;
    vec3 vFar = viewAt(vUv, 1.0);
    vec3 vNear = viewAt(vUv, 0.0);
    vec3 oW;
    vec3 dirW;
    if (uOrtho > 0.5) {
        oW = (uCamWorld * vec4(vNear, 1.0)).xyz;
        dirW = normalize(mat3(uCamWorld) * vec3(0.0, 0.0, -1.0));
    } else {
        oW = (uCamWorld * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        dirW = normalize(mat3(uCamWorld) * vFar);
    }
    bool hit = dep < 0.99999;
    float tHit = hit ? length((uCamWorld * vec4(viewAt(vUv, dep), 1.0)).xyz - oW) : -1.0;

    // Each fog's stretch of the view: from where it starts to where the view ends, or its box's.
    float t0 = 1e9;
    float t1 = 0.0;
    float tEnd[NF];
    for (int k = 0; k < NF; k++) {
        tEnd[k] = 0.0;
        if (k >= uNF) continue;
        float end = tHit;
        if (!hit) {
            end = uB[k].x;
            if (end <= 0.0) continue;
        }
        float a = uA[k].z;
        float b = end;
        vec3 h = uHalf[k];
        if (h.x > 0.0) {
            vec3 o = (uInv[k] * vec4(oW, 1.0)).xyz;
            vec3 dd = mat3(uInv[k]) * dirW;
            vec3 inv = 1.0 / dd;
            vec3 lo = (-h - o) * inv;
            vec3 hi = (h - o) * inv;
            vec3 mn = min(lo, hi);
            vec3 mx = max(lo, hi);
            a = max(a, max(mn.x, max(mn.y, mn.z)));
            b = min(b, min(mx.x, min(mx.y, mx.z)));
        }
        if (b <= a) continue;
        tEnd[k] = b;
        t0 = min(t0, a);
        t1 = max(t1, b);
    }
    if (t1 <= t0) { gl_FragColor = vec4(0.0); return; }

    // Marched front to back, jittered a little per pixel so the steps don't band.
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float dt = (t1 - t0) / float(STEPS);
    float T = 1.0;
    vec3 L = vec3(0.0);
    for (int i = 0; i < STEPS; i++) {
        float t = t0 + (float(i) + jit) * dt;
        vec3 w = oW + dirW * t;
        float sig = 0.0;
        vec3 col = vec3(0.0);
        float glow = 0.0;
        for (int k = 0; k < NF; k++) {
            if (k >= uNF) continue;
            if (t < uA[k].z || t > tEnd[k]) continue;
            float s = densityAt(k, w);
            sig += s;
            col += s * uD[k].rgb;
            glow += s * uD[k].a;
        }
        if (sig <= 0.0) continue;
        col /= sig;
        glow /= sig;
        // Light from each light that reaches here, scattered back towards the camera.
        vec3 lit = vec3(0.0);
        for (int j = 0; j < NL; j++) {
            if (j >= uNL) continue;
            // Its halo, taken along the whole of a line's, so a curve hazes the air as a line.
            vec3 A = uLPos[j] - w;
            vec3 AB = uLEnd[j] - uLPos[j];
            float len = length(AB);
            float r2 = dot(A + 0.5 * AB, A + 0.5 * AB);
            float reach = uLRD[j].x;
            float fall = reach > 0.0 ? pow(clamp(1.0 - sqrt(r2) / reach, 0.0, 1.0), max(uLRD[j].y, 0.01)) : 1.0;
            float hs = uLRD[j].z;
            float halo = 1.0 / (1.0 + r2 / (hs * hs));
            if (len > 1e-5) {
                vec3 T = AB / len;
                float sa = dot(A, T);
                float q = sqrt(hs * hs + max(dot(A, A) - sa * sa, 0.0));
                halo = hs * hs / q * (atan((sa + len) / q) - atan(sa / q)) / len;
            }
            lit += uLCol[j] * fall * halo;
        }
        float a = 1.0 - exp(-sig * dt);
        L += T * a * (col + lit * glow);
        T *= 1.0 - a;
        if (T < 0.003) break;
    }
    // Most it hides: the fog's at most that much of the view.
    float most = 0.0;
    for (int k = 0; k < NF; k++) { if (k < uNF) most = max(most, uA[k].y); }
    float hide = (1.0 - T) * most;
    L *= most;
    gl_FragColor = vec4(L, hide);
}`;

/** The fog over the frame, drawn by the engine with the scene's depth. */
export class FogPass {
    constructor() {
        const arr = (n, make) => Array.from({ length: n }, make);
        this.uniforms = {
            tDepth: { value: null },
            uProjInv: { value: new THREE.Matrix4() },
            uCamWorld: { value: new THREE.Matrix4() },
            uOrtho: { value: 0 },
            uTime: { value: 0 },
            uNF: { value: 0 },
            uInv: { value: arr(MAX_FOGS, () => new THREE.Matrix4()) },
            uHalf: { value: arr(MAX_FOGS, () => new THREE.Vector3()) },
            uA: { value: arr(MAX_FOGS, () => new THREE.Vector4()) },
            uB: { value: arr(MAX_FOGS, () => new THREE.Vector4()) },
            uC: { value: arr(MAX_FOGS, () => new THREE.Vector4()) },
            uD: { value: arr(MAX_FOGS, () => new THREE.Vector4()) },
            uNL: { value: 0 },
            uLPos: { value: arr(MAX_FOG_LIGHTS, () => new THREE.Vector3()) },
            uLEnd: { value: arr(MAX_FOG_LIGHTS, () => new THREE.Vector3()) },
            uLCol: { value: arr(MAX_FOG_LIGHTS, () => new THREE.Vector3()) },
            uLRD: { value: arr(MAX_FOG_LIGHTS, () => new THREE.Vector3()) },
        };
        this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
            uniforms: this.uniforms,
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
            fragmentShader: FOG_FRAG,
            depthTest: false,
            depthWrite: false,
            transparent: true,
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.ZeroFactor,
            blendDstAlpha: THREE.OneFactor,
        }));
        this.m = new THREE.Matrix4();
        this.s = new THREE.Vector3();
        this.c = new THREE.Color();
    }

    /**
     * Lay `fogs` (FogAdapter.fogNow()s) over the bound target, seen through
     * `cam`; `depth` the scene's depth (the real scene's in it where the
     * footage is fogged), `footage` whether footage covers what is not drawn,
     * `lights` the scene's lights (Emission.fogRows: { a, b, color, strength, reach, falloff, unit }).
     */
    render(r, cam, depth, footage, fogs, lights, time) {
        const u = this.uniforms;
        u.tDepth.value = depth;
        u.uProjInv.value.copy(cam.projectionMatrixInverse);
        u.uCamWorld.value.copy(cam.matrixWorld);
        u.uOrtho.value = cam.isOrthographicCamera ? 1 : 0;
        u.uTime.value = time;
        const n = Math.min(MAX_FOGS, fogs.length);
        u.uNF.value = n;
        for (let k = 0; k < n; k++) {
            const { p, matrixWorld, unit } = fogs[k];
            const box = p.fogShape === 'box';
            const fin = (v, d) => (Number.isFinite(v) ? v : d);
            // Its own frame, in scene units: a box's turned and scaled with it; Everywhere's only placed.
            this.m.copy(matrixWorld);
            if (!box) {
                // Everywhere: placed (its level) and turned as the scene is, in world units (scaled back below).
                const pos = new THREE.Vector3();
                const q = new THREE.Quaternion();
                matrixWorld.decompose(pos, q, this.s);
                this.m.compose(pos, q, this.s.set(1, 1, 1));
            }
            u.uInv.value[k].copy(this.m).invert();
            const W = (box ? 1 : unit);
            if (box) u.uHalf.value[k].set(fin(p.width, 4) / 2, fin(p.height, 2) / 2, fin(p.depth, 4) / 2);
            else u.uHalf.value[k].set(0, 0, 0);
            // Density is per scene unit (whatever a box's scale); the view is followed in world units.
            const perWorld = Math.max(0, fin(p.density, 0.08)) / Math.max(1e-6, unit);
            u.uA.value[k].set(perWorld, Math.max(0, Math.min(1, fin(p.fogMax, 0.85))), Math.max(0, fin(p.fogStart, 0)) * unit, Math.max(0, fin(p.heightFalloff, 0.4)) / W);
            // Where nothing is drawn: the backdrop, as if that far; or the footage, left clear unless fogged (at its depth, drawn into `depth`).
            const back = footage && p.fogFootage === false ? 0 : Math.max(0, fin(p.backDistance, 40)) * unit;
            u.uB.value[k].set(back, Math.max(0, Math.min(1, fin(p.edge, 0.3))), Math.max(0, Math.min(1, fin(p.noise, 0.5))), Math.max(0.01, fin(p.noiseScale, 2)));
            const sp = Math.max(0, fin(p.driftSpeed, 0.15));
            u.uC.value[k].set(fin(p.driftX, 1) * sp, fin(p.driftY, 0.15) * sp, fin(p.driftZ, 0.3) * sp, Math.max(0, fin(p.swirl, 0.3)));
            this.c.set(p.fogColor || '#c9d4e6');
            u.uD.value[k].set(this.c.r, this.c.g, this.c.b, Math.max(0, fin(p.lightGlow, 1)));
            // (Everywhere's frame is unscaled: its noise and height in world units, scaled back to the scene's.)
            if (!box) {
                u.uB.value[k].w *= unit;
                u.uC.value[k].x *= unit; u.uC.value[k].y *= unit; u.uC.value[k].z *= unit;
            }
        }
        const nl = Math.min(MAX_FOG_LIGHTS, lights.length);
        u.uNL.value = nl;
        for (let j = 0; j < nl; j++) {
            const l = lights[j];
            u.uLPos.value[j].copy(l.a);
            u.uLEnd.value[j].copy(l.b);
            u.uLCol.value[j].set(l.color[0], l.color[1], l.color[2]).multiplyScalar(l.strength);
            // The halo about it: a tenth of its reach, or a scene unit.
            u.uLRD.value[j].set(l.reach || 0, l.falloff ?? 2, Math.max(1e-3, l.reach > 0 ? l.reach * 0.12 : (l.unit || 1) * 0.6));
        }
        this.quad.render(r);
    }

    dispose() {
        this.quad.material.dispose();
        this.quad.dispose();
    }
}
