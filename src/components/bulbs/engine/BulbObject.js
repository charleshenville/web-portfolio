// A Bulb: the ray-marched field (shader.js) in a proxy box, as a studio
// tool object (see studio/Stage.js): { object, sync, setEnv, glowLights,
// hasGlass, dispose }. Everything it shows at time t is worked out here from
// (params, t), so it can be placed in the compositor as it is.

import * as THREE from 'three';
import {
    VERT, FRAG, SHADOW_FRAG, GBUFFER_FRAG,
} from './shader';
import { MODE_INDEX, MODES } from '../params';
import { setEnvMap } from '../../studio/glsl';
import { GLASS_LAYER } from '../../studio/Stage';
import { hash, rng } from '../../manifolds/model/random';

const TAU = Math.PI * 2;
const D2R = Math.PI / 180;
const NOISE = {
    simplex: 0, value: 1, ridged: 2, billow: 3, cells: 4,
};
const IFS = { menger: 0, sierpinski: 1, octa: 2 };
const MATERIAL = { surface: 0, glass: 1, emissive: 2 };
const GY = { sphere: 0, box: 1, blob: 2 };
const COLOR_MODE = {
    solid: 0, trap: 1, height: 2, cavity: 3, normal: 4,
};
const MODE_NAME = Object.fromEntries(MODES);

function makeUniforms(shared) {
    const v = (x) => ({ value: x });
    return {
        uBoxSize: v(1),
        uInvModel: v(new THREE.Matrix4()),
        uScale: v(1),
        uBound: v(1.6),
        uSteps: v(160),
        uEps: v(0.001),
        uStepK: v(0.9),
        uTwist: v(0),
        uBend: v(0),
        uDisp: v(0),
        uDispScale: v(3),
        uDispW: v(0),
        uSpikes: v(0),
        uSpikeFreq: v(4),
        uSpikeSharp: v(6),
        uSpikeW: v(0),
        uNScale: v(1),
        uNAmp: v(0.5),
        uNRadius: v(0.75),
        uNThreshold: v(0),
        uNLac: v(2),
        uNGain: v(0.5),
        uNW: v(0),
        uNOct: v(3),
        uNOff: v(new THREE.Vector3()),
        uBalls: v(Array.from({ length: 16 }, () => new THREE.Vector4())),
        uBallN: v(0),
        uBallK: v(0.1),
        uPower: v(8),
        uIters: v(8),
        uPhase: v(new THREE.Vector2()),
        uC: v(new THREE.Vector4()),
        uSlice: v(0),
        uBoxScale: v(-1.8),
        uBoxMinR2: v(0.25),
        uBoxFixR2: v(1),
        uBoxFold: v(1),
        uBoxZoom: v(4),
        uIfsScale: v(3),
        uIfsOffset: v(1),
        uIfsRot: v(new THREE.Matrix3()),
        uGyScale: v(7),
        uGyThick: v(0.09),
        uGyShell: v(0),
        uGyPhase: v(0),
        uGyShape: v(0),
        uColorMode: v(1),
        uColA: v(new THREE.Color()),
        uColB: v(new THREE.Color()),
        uColC: v(new THREE.Color()),
        uColScale: v(1),
        uColShift: v(0),
        uMetal: v(0),
        uRough: v(0.4),
        uClear: v(0),
        uIrid: v(0),
        uIor: v(1.45),
        uFringe: v(0.04),
        uRefractDepth: v(1),
        uAbsorb: v(0.5),
        uTint: v(new THREE.Color()),
        uFrost: v(0),
        uEmit: v(0),
        uEmitCol: v(new THREE.Color()),
        uEmitPal: v(1),
        uReflect: v(1),
        uAO: v(0.7),
        uSelfShadow: v(1),
        uShadowSoft: v(10),
        uHalo: v(0),
        uHaloCol: v(new THREE.Color()),
        uHaloFall: v(14),
        envMap: v(null),
        // shared with the stage: the frame behind the glass, the key, the fill, the environment's strength
        tBg: shared.tBg,
        uBgRes: shared.uBgRes,
        uKeyDir: shared.uKeyDir,
        uKeyCol: shared.uKeyCol,
        uFillCol: shared.uFillCol,
        uEnvInt: shared.uEnvInt,
        ...(shared.lightList ? shared.lightList.uniforms() : {}), // a host's lights
    };
}

/** The field's bounding radius in fractal units. */
function boundOf(p, balls) {
    let b;
    switch (p.mode) {
        case 'noise': b = p.noiseShape === 'blob' ? p.noiseRadius + p.noiseAmp * 0.55 + 0.05 : 1.02; break;
        case 'metaballs': b = balls; break;
        case 'mandelbulb': b = p.power < 4 ? 2.1 : 1.55; break;
        case 'julia': b = p.juliaKind === 'bulb' ? 1.9 : 1.7; break;
        case 'ifs': b = 1.8; break;
        case 'gyroid': b = p.gyShape === 'box' ? 1.4 : 1.12; break;
        case 'mandelbox': b = 1.85 / Math.min(1, p.boxZoom); break;
        default: b = 1.8;
    }
    return b * (1 + Math.abs(p.twist) * 0.15 + Math.abs(p.bend) * 0.2) + p.disp * 1.1 + p.spikes * 1.05;
}

export default class BulbObject {
    constructor(shared) {
        this.object = new THREE.Group();
        this.object.name = 'bulb';
        this.uniforms = makeUniforms(shared);
        this.lights = shared.lightList || null;
        this.mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 10;
        this.object.add(this.mesh);
        this.variant = '';
        this.env = null;
        this.p = null;
        this.balls = [];
        // The layer its glass is drawn on: the studio's, or a host's (the compositor sets its own).
        this.glassLayer = GLASS_LAYER;
    }

    build(p) {
        const defines = {
            MODE: MODE_INDEX[p.mode] ?? 2,
            NOISE_TYPE: NOISE[p.noiseType] ?? 0,
            NOISE_SHAPE: p.noiseShape === 'field' ? 1 : 0,
            JULIA_BULB: p.juliaKind === 'bulb' ? 1 : 0,
            IFS_KIND: IFS[p.ifsKind] ?? 0,
            MATERIAL: MATERIAL[p.material] ?? 0,
        };
        this.mesh.material.dispose();
        this.mesh.customDepthMaterial?.dispose();
        const pass = this.mesh.userData.passMaterials;
        if (pass) { pass.gbuffer.dispose(); pass.depth.dispose(); }
        this.mesh.material = new THREE.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: FRAG(this.lights),
            uniforms: this.uniforms,
            defines: { ...defines },
            side: THREE.BackSide,
            // Hits are opaque; a halo where it misses is added.
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendEquation: THREE.AddEquation,
        });
        this.mesh.customDepthMaterial = new THREE.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: SHADOW_FRAG,
            uniforms: this.uniforms,
            defines: { ...defines },
        });
        // A host's G-buffer and depth-only passes (the compositor's Lines effect, objects at depth) march it too.
        const gbuffer = (cover) => new THREE.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: GBUFFER_FRAG,
            uniforms: this.uniforms,
            defines: { ...defines, COVER: cover ? '1.0' : '0.0' },
            side: THREE.BackSide,
            colorWrite: cover,
        });
        this.mesh.userData.passMaterials = { gbuffer: gbuffer(true), depth: gbuffer(false) };
        if (this.env) setEnvMap(this.mesh.material, this.env);
    }

    /** Metaballs at time t: seeded paths of whole cycles a loop. Returns the bounding radius. */
    placeBalls(p, t) {
        const r = rng(hash(p.seed, 101));
        const n = Math.max(1, Math.min(16, Math.round(p.balls)));
        const ph = (TAU * t) / Math.max(0.05, p.loop);
        let bound = 0.2;
        const u = this.uniforms.uBalls.value;
        for (let i = 0; i < 16; i++) {
            const base = r.inSphere().map((x) => x * p.ballSpread * 0.55);
            const amp = [r.range(0.2, 1), r.range(0.2, 1), r.range(0.2, 1)].map((x) => x * p.ballSpread * 0.5);
            const f = [0, 1, 2].map(() => Math.round(p.ballCycles) * (1 + Math.floor(r() * 2)));
            const phase = [r() * TAU, r() * TAU, r() * TAU];
            const rad = p.ballSize * (1 - p.ballSizeVar * r() * 0.8);
            if (i >= n) continue;
            const x = base[0] + amp[0] * Math.sin(f[0] * ph + phase[0]);
            const y = base[1] + amp[1] * Math.sin(f[1] * ph + phase[1]);
            const z = base[2] + amp[2] * Math.sin(f[2] * ph + phase[2]);
            u[i].set(x, y, z, rad);
            bound = Math.max(bound, Math.hypot(x, y, z) + rad);
        }
        return bound + p.ballSmooth * 0.25 + 0.02;
    }

    sync(p, t) {
        this.p = p;
        const variant = [p.mode, p.noiseType, p.noiseShape, p.juliaKind, p.ifsKind, p.material].join('|');
        if (variant !== this.variant) {
            this.variant = variant;
            this.build(p);
        }
        const u = this.uniforms;
        const loop = Math.max(0.05, p.loop);
        const ph = (TAU * t) / loop;

        let balls = 1;
        if (p.mode === 'metaballs') {
            balls = this.placeBalls(p, t);
            u.uBallN.value = Math.max(1, Math.min(16, Math.round(p.balls)));
            u.uBallK.value = Math.max(1e-4, p.ballSmooth * 0.5);
        }
        const bound = boundOf(p, balls);
        u.uScale.value = Math.max(0.01, p.size);
        u.uBound.value = bound;
        u.uBoxSize.value = bound * u.uScale.value;
        u.uSteps.value = Math.round(p.steps);
        u.uEps.value = p.detail;
        u.uStepK.value = p.stepScale;

        u.uTwist.value = p.twist;
        u.uBend.value = p.bend;
        u.uDisp.value = p.disp;
        u.uDispScale.value = p.dispScale;
        u.uDispW.value = p.dispSpeed * t + p.seed * 0.137;
        u.uSpikes.value = p.spikes;
        u.uSpikeFreq.value = p.spikeFreq;
        u.uSpikeSharp.value = p.spikeSharp;
        u.uSpikeW.value = p.spikeSpeed * t + p.seed * 0.291;

        // Noise: w scrolls, swings (there and back, seamless) or holds.
        u.uNScale.value = p.noiseScale;
        u.uNAmp.value = p.noiseAmp;
        u.uNRadius.value = p.noiseRadius;
        u.uNThreshold.value = p.noiseThreshold;
        u.uNLac.value = p.lacunarity;
        u.uNGain.value = p.gain;
        u.uNOct.value = Math.round(p.octaves);
        const swing = p.wSpeed * loop * 0.5 * (0.5 - 0.5 * Math.cos(ph));
        u.uNW.value = p.w + (p.wMotion === 'scroll' ? p.wSpeed * t : p.wMotion === 'swing' ? swing : 0);
        const sr = rng(hash(p.seed, 7));
        u.uNOff.value.set(sr() * 100, sr() * 100, sr() * 100);

        // Mandelbulb / Julia.
        if (p.mode === 'julia') {
            u.uPower.value = p.juliaPower;
            u.uIters.value = Math.round(p.juliaIters);
            u.uPhase.value.set(0, 0);
            const a = Math.round(p.cCycles) * ph;
            const o = p.cOrbit;
            u.uC.value.set(p.cx + o * Math.cos(a), p.cy + o * Math.sin(a), p.cz + o * 0.6 * Math.cos(2 * a + 1), p.cw + o * 0.6 * Math.sin(a + 2));
            u.uSlice.value = p.slice;
        } else {
            u.uPower.value = Math.max(1.01, p.power + p.powerWave * Math.sin(Math.round(p.powerCycles) * ph));
            u.uIters.value = Math.round(p.iters);
            u.uPhase.value.set(p.phaseTheta, p.phasePhi + Math.round(p.phaseCycles) * ph);
        }

        // Mandelbox: fitted so its half-size is about 1 (its corners inside the bounds).
        if (p.mode === 'mandelbox') {
            const s = p.boxScale + p.boxWave * Math.sin(Math.round(p.boxCycles) * ph);
            const as = Math.abs(s);
            const bound = as > 1.05 ? (2 * (as + 1)) / (as - 1) : 8;
            const extent = Math.min(8, Math.max(2, s < 0 ? bound * 0.45 : bound));
            u.uBoxScale.value = s;
            u.uBoxMinR2.value = Math.max(1e-4, p.boxMinR * p.boxMinR);
            u.uBoxFixR2.value = Math.max(u.uBoxMinR2.value + 1e-4, p.boxFixR * p.boxFixR);
            u.uBoxFold.value = p.boxFold;
            u.uBoxZoom.value = extent * p.boxZoom; // its half-size to 1
            u.uIters.value = Math.round(p.boxIters);
        }

        if (p.mode === 'ifs') {
            const turn = Math.round(p.ifsCycles) * 360 * (t / loop);
            const e = new THREE.Euler((p.ifsRotX + turn * 0.5) * D2R, (p.ifsRotY + turn) * D2R, (p.ifsRotZ + turn * 0.25) * D2R);
            u.uIfsRot.value.setFromMatrix4(new THREE.Matrix4().makeRotationFromEuler(e));
            u.uIfsScale.value = p.ifsScale;
            u.uIfsOffset.value = p.ifsOffset;
            u.uIters.value = Math.round(p.ifsIters);
        }

        if (p.mode === 'gyroid') {
            u.uGyScale.value = p.gyScale;
            u.uGyThick.value = p.gyThick;
            u.uGyShell.value = p.gyShell;
            u.uGyPhase.value = Math.round(p.gyCycles) * ph;
            u.uGyShape.value = GY[p.gyShape] ?? 0;
        }

        // Look.
        u.uColorMode.value = COLOR_MODE[p.colorMode] ?? 1;
        u.uColA.value.set(p.colorA);
        u.uColB.value.set(p.colorB);
        u.uColC.value.set(p.colorC);
        u.uColScale.value = p.colorScale;
        u.uColShift.value = p.colorShift + Math.round(p.colorCycles) * (t / loop) * 2;
        u.uMetal.value = p.metalness;
        u.uRough.value = p.roughness;
        u.uClear.value = p.clearcoat;
        u.uIrid.value = p.iridescence;
        u.uIor.value = p.ior;
        u.uFringe.value = p.dispersion;
        u.uRefractDepth.value = p.refractDepth;
        u.uAbsorb.value = p.absorb;
        u.uTint.value.set(p.tint);
        u.uFrost.value = p.frost;
        u.uEmit.value = p.emit;
        u.uEmitCol.value.set(p.emitColor);
        u.uEmitPal.value = p.emitPalette ? 1 : 0;
        u.uReflect.value = p.reflections;
        u.uAO.value = p.ao;
        u.uSelfShadow.value = p.selfShadow ? 1 : 0;
        u.uShadowSoft.value = p.shadowSoft;
        u.uHalo.value = p.halo;
        u.uHaloCol.value.set(p.haloColor);
        u.uHaloFall.value = p.haloFalloff;

        const glass = p.material === 'glass';
        this.mesh.userData.glass = glass;
        this.mesh.layers.set(glass ? this.glassLayer : 0);
        this.mesh.castShadow = !!p.castShadow && !glass;
        this.mesh.updateMatrixWorld(true);
        u.uInvModel.value.copy(this.mesh.matrixWorld).invert();

        return { line: `${MODE_NAME[p.mode] || p.mode} · ${Math.round(p.steps)} steps` };
    }

    setEnv(texture) {
        this.env = texture;
        if (this.mesh.material.isShaderMaterial) setEnvMap(this.mesh.material, texture);
    }

    /** Its glow, thrown on the room from its middle. */
    glowLights(p) {
        const glowing = p.material === 'emissive' ? 0.15 + p.emit : p.emit;
        const room = Number.isFinite(p.roomGlow) ? p.roomGlow : 1;
        if (glowing <= 0 || room <= 0) return [];
        const c = new THREE.Color(p.colorMode === 'solid' || !p.emitPalette ? p.emitColor : p.colorB);
        if (p.material === 'emissive' && p.colorMode === 'solid') c.set(p.emitColor);
        return [{ pos: [0, 0, 0], color: c, intensity: glowing * room * 3 * p.size * p.size }];
    }

    hasGlass(p) { return p.material === 'glass'; }

    /** Where it can be, in its object's space (the field's bounds): for a host fitting a shadow map to it. */
    bounds() {
        const b = this.uniforms.uBoxSize.value;
        return new THREE.Box3(new THREE.Vector3(-b, -b, -b), new THREE.Vector3(b, b, b));
    }

    dispose() {
        this.mesh.geometry.dispose();
        this.mesh.material.dispose();
        this.mesh.customDepthMaterial?.dispose();
        const pass = this.mesh.userData.passMaterials;
        if (pass) { pass.gbuffer.dispose(); pass.depth.dispose(); }
    }
}
