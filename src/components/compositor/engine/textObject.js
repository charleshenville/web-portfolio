// Text in a scene: a patch between four corners (placed and shaped like a
// window) with the text drawn onto it. It can be lit by the sun and cast a
// shadow in the shape of its letters, not its box.
//
// Or laid flat over the frame (2D): a box placed in frame coordinates that
// follows whatever camera is drawing, in front of everything.
//
// The text is plain (any font, the Computer Modern ones included) or LaTeX,
// each line typeset by MathJax (engine/latex.js).
//
// In the scene it can be given depth (extruded): the drawing stacked in
// slices along the patch's face, close enough together that they read as
// a solid (more the deeper it looks on screen), the end slices in its own
// colours and those between darker, as sides.

import * as THREE from 'three';
import { patchGeometry, quadAspect, bilinear } from '../../../lib/scanAssets/props';
import { CMU_FONTS, registerCmuFonts } from '../../../lib/cmuFonts';
import { texLayout, drawTex, loadTex, texFailed } from './latex';
import { frameAt } from './pictures';
import { surfaceIndex, wrapPatch } from './surfaceWrap';
import { drawMeter, meterKey } from './meters';
import { glassMaterial, setGlass } from './glass';
import { applySurface } from './surfaceLook';

const SURF_PARTS = 8;
const posIds = new WeakMap(); // a scan's position array -> a number, for cache keys
let posNext = 1;
const arrayId = (a) => { if (!posIds.has(a)) posIds.set(a, posNext++); return posIds.get(a); };

const D2R = Math.PI / 180;
// The most slices an extruded patch is drawn with, and how many screen
// pixels of its depth each covers at most.
const MAX_SLICES = 512;
const SLICE_PX = 1.25;

/**
 * The shape the letters are laid out in: the patch's own, or `drawAspect`
 * when given (2D text stretched or warped: laid out in its box as it was,
 * then that drawing pulled onto the stretched or warped patch, letters and all).
 */
const drawAspect = (p) => (Number.isFinite(p.drawAspect) && p.drawAspect > 0 ? p.drawAspect : quadAspect(p.corners));

/** The move, turn and scale a patch takes on top of its corners: its parameters and their resting values. */
export const PATCH_MOVE = { xfMoveX: 0, xfMoveY: 0, xfMoveZ: 0, xfTurn: 0, xfTilt: 0, xfSpin: 0, xfScale: 1 };

/**
 * A patch moved, turned and scaled on top of where its corners put it, so
 * a controller can drive it (corners themselves aren't linkable): moved
 * along the scene's axes, turned about its own middle and axes (turn about
 * its up, tilt about its width, spin about its facing), scaled about its
 * middle. `{ local, off }`: `local` turns and scales it in place, `off`
 * moves it, so the whole is off x local. Null when it is where its
 * corners are.
 */
export function patchMove(c, p) {
    if (!c || c.length < 4 || p.space === 'frame') return null;
    const n = (k) => (Number.isFinite(p[k]) ? p[k] : PATCH_MOVE[k]);
    if (Object.keys(PATCH_MOVE).every((k) => n(k) === PATCH_MOVE[k])) return null;
    const V = (i) => new THREE.Vector3().fromArray(c[i]);
    const mid = V(0).add(V(1)).add(V(2)).add(V(3)).multiplyScalar(0.25);
    // Its own axes, as face() takes them: across its top, up its side, out of its face.
    const x = V(1).sub(V(0));
    const y = V(0).sub(V(3));
    const B = new THREE.Matrix4();
    const z = new THREE.Vector3().crossVectors(x, y);
    if (x.lengthSq() > 1e-12 && z.lengthSq() > 1e-12) {
        x.normalize();
        z.normalize();
        y.crossVectors(z, x);
        B.makeBasis(x, y, z);
    }
    const k = Math.max(1e-3, n('xfScale'));
    const local = new THREE.Matrix4().makeTranslation(mid.x, mid.y, mid.z)
        .multiply(B)
        .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(n('xfTilt') * D2R, n('xfTurn') * D2R, n('xfSpin') * D2R, 'YXZ')))
        .multiply(new THREE.Matrix4().makeScale(k, k, k))
        .multiply(B.clone().transpose())
        .multiply(new THREE.Matrix4().makeTranslation(-mid.x, -mid.y, -mid.z));
    return { local, off: new THREE.Vector3(n('xfMoveX'), n('xfMoveY'), n('xfMoveZ')) };
}

// Painted into the scan: the patch shaded by the scan's own texture where
// it lies (its atlas `vScanPart`, at `vScanUv`): the light and grain of the
// surface come through it, as paint on that surface would show them.
const SURF_VERT_HEAD = 'attribute vec2 scanUv;\nattribute float scanPart;\nvarying vec2 vScanUv;\nvarying float vScanPart;\n';
const SURF_FRAG_HEAD = `
#ifdef SURF
uniform float surfOn;
uniform float surfAmount;
uniform float surfLight;
uniform float surfTint;
${Array.from({ length: SURF_PARTS }, (_, i) => `uniform sampler2D surfMap${i};`).join('\n')}
varying vec2 vScanUv;
varying float vScanPart;
vec4 surfSample() {
    float k = floor(vScanPart + 0.5);
${Array.from({ length: SURF_PARTS - 1 }, (_, i) => `    if (k < ${i}.5) return texture2D(surfMap${i}, vScanUv);`).join('\n')}
    return texture2D(surfMap${SURF_PARTS - 1}, vScanUv);
}
#endif`;
const SURF_APPLY = `
#ifdef SURF
if (surfOn > 0.5) {
    vec4 surf = surfSample();
    float surfLum = dot(surf.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 surfLit = mix(vec3(surfLum), surf.rgb, surfTint) * surfLight;
    diffuseColor.rgb *= mix(vec3(1.0), surfLit, surfAmount);
}
#endif
`;

export const FONTS = [
    ['grotesk', 'Inter Tight (site)', "'Inter Tight', 'Helvetica Neue', Helvetica, Arial, sans-serif"],
    ['mono', 'SF Mono (site)', "'SF Mono', ui-monospace, Menlo, Monaco, monospace"],
    ['helvetica', 'Helvetica', "'Helvetica Neue', Helvetica, Arial, sans-serif"],
    ['georgia', 'Georgia', 'Georgia, serif'],
    ['times', 'Times', "'Times New Roman', Times, serif"],
    ['courier', 'Courier', "'Courier New', Courier, monospace"],
    ...CMU_FONTS,
    ['impact', 'Impact', 'Impact, Haettenschweiler, sans-serif'],
    ['custom', 'Other (by name)…', null],
];
const FONT = Object.fromEntries(FONTS.map(([id, , stack]) => [id, stack]));

/** The CSS font-family for a text object's parameters. */
export const fontStack = (p) => (p.fontFamily === 'custom' && p.fontCustom
    ? `"${p.fontCustom.replace(/"/g, '')}", sans-serif`
    : FONT[p.fontFamily] || FONT.grotesk);

/**
 * How the letters meet what is behind them (the footage, mostly). Screen
 * only ever lightens, so the video's texture shows through the letters, as
 * if painted on; multiply darkens through them the same way; add glows;
 * difference inverts what is behind (white letters turn it to its negative,
 * black leave it be). Sources are premultiplied, so opacity and soft edges
 * blend correctly.
 */
export const TEXT_BLENDS = [['normal', 'Normal'], ['screen', 'Screen'], ['multiply', 'Multiply'], ['add', 'Add'], ['difference', 'Difference']];

/**
 * Difference in the blend unit: a fixed-function blend cannot take |B − A|
 * (it has no absolute value, and B is gone once written), so it is the
 * form a blend can do exactly, A + B − 2AB (exclusion). That is the
 * difference itself wherever each channel is 0 or 1 (white gives 1 − B,
 * black gives B, pure red inverts the red alone), and a little softer
 * than it on mid tones.
 */
export function setDifference(m) {
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.OneMinusDstColorFactor;
    m.blendDst = THREE.OneMinusSrcColorFactor;
    m.blendSrcAlpha = THREE.OneFactor;
    m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
}

function applyBlend(m, mode) {
    if (mode === 'normal' || !mode) {
        m.blending = THREE.NormalBlending;
        m.premultipliedAlpha = false;
    } else {
        m.blending = THREE.CustomBlending;
        m.premultipliedAlpha = true;
        m.blendEquation = THREE.AddEquation;
        m.blendSrcAlpha = THREE.OneFactor;
        m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
        if (mode === 'screen') {
            m.blendSrc = THREE.OneFactor;
            m.blendDst = THREE.OneMinusSrcColorFactor;
        } else if (mode === 'multiply') {
            m.blendSrc = THREE.DstColorFactor;
            m.blendDst = THREE.OneMinusSrcAlphaFactor;
        } else if (mode === 'difference') {
            setDifference(m);
        } else {
            m.blendSrc = THREE.OneFactor;
            m.blendDst = THREE.OneFactor;
        }
    }
    m.needsUpdate = true;
}

// Surface noise, so text sits in the footage rather than on top of it:
// softness blurs it to the shot's focus, grain is per-pixel like the
// video's own noise (moving each frame, or still), mottle varies its
// brightness in blotches and wear eats holes in it. Mottle and wear are in
// the text's own surface, so they stay put on the floor as the camera moves.
const NOISE_GLSL = /* glsl */`
uniform float textSoft;
uniform float textGrain;
uniform float textGrainMove;
uniform float textMottle;
uniform float textWear;
uniform float textDetail;
uniform float textAspect;
uniform float textTime;
float tHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
float tValue(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), u.x), mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float tFbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int k = 0; k < 4; k++) { s += a * tValue(p); p = p * 2.03 + 7.1; a *= 0.5; }
    return s / 0.9375;
}`;

const MAP_GLSL = /* glsl */`
#ifdef USE_MAP
    diffuseColor *= texture2D(map, vMapUv, textSoft);
    vec2 np = vMapUv * vec2(textAspect, 1.0) * textDetail;
    if (textMottle > 0.0) diffuseColor.rgb *= clamp(1.0 + textMottle * (tFbm(np) - 0.5) * 2.0, 0.0, 2.0);
    if (textWear > 0.0) diffuseColor.a *= smoothstep(textWear - 0.1, textWear + 0.1, tFbm(np * 0.6 + 41.3));
    if (textGrain > 0.0) {
        float frame = textGrainMove > 0.5 ? floor(textTime * 30.0) : 0.0;
        diffuseColor.rgb *= clamp(1.0 + textGrain * (tHash(gl_FragCoord.xy + frame * vec2(37.1, 11.7)) - 0.5) * 1.6, 0.0, 2.0);
    }
#endif
`;

/** Lines of `text` wrapped to `width` pixels in `ctx`'s font (with letter spacing). */
function wrap(ctx, text, width, spacing) {
    const measure = (s) => ctx.measureText(s).width + Math.max(0, s.length - 1) * spacing;
    const out = [];
    String(text || '').split('\n').forEach((para) => {
        const words = para.split(/(\s+)/);
        let line = '';
        words.forEach((w) => {
            const next = line + w;
            if (line && measure(next.trimEnd()) > width) {
                out.push(line.trimEnd());
                line = w.trimStart();
            } else {
                line = next;
            }
        });
        out.push(line.trimEnd());
    });
    return out;
}

export default class TextObject {
    constructor() {
        registerCmuFonts();
        this.object = new THREE.Group();
        this.canvas = document.createElement('canvas');
        this.tex = new THREE.CanvasTexture(this.canvas);
        this.tex.colorSpace = THREE.SRGBColorSpace;
        this.tex.anisotropy = 4;
        this.basic = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, side: THREE.DoubleSide, alphaTest: 0.01 });
        this.lit = new THREE.MeshPhysicalMaterial({ map: this.tex, transparent: true, side: THREE.DoubleSide, alphaTest: 0.01 });
        // The shadow follows the letters: the depth pass reads the same alpha.
        this.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.tex, alphaTest: 0.5, side: THREE.DoubleSide });
        // Hidden wherever the scan stands in front, when asked (shared by both materials).
        this.occlusion = {
            tScanDepth: { value: null }, scanOcclude: { value: 0 }, scanRes: { value: new THREE.Vector2(1, 1) },
        };
        this.surf = {
            surfOn: { value: 0 },
            surfAmount: { value: 1 },
            surfLight: { value: 1.6 },
            surfTint: { value: 0.3 },
            ...Object.fromEntries(Array.from({ length: SURF_PARTS }, (_, i) => [`surfMap${i}`, { value: null }])),
        };
        this.noise = {
            textSoft: { value: 0 },
            textGrain: { value: 0 },
            textGrainMove: { value: 1 },
            textMottle: { value: 0 },
            textWear: { value: 0 },
            textDetail: { value: 24 },
            textAspect: { value: 1 },
            textTime: { value: 0 },
        };
        [this.basic, this.lit].forEach((m) => {
            m.onBeforeCompile = (shader) => {
                Object.assign(shader.uniforms, this.occlusion, this.noise, this.surf);
                shader.vertexShader = SURF_VERT_HEAD + shader.vertexShader
                    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvScanUv = scanUv;\n\tvScanPart = scanPart;');
                shader.fragmentShader = shader.fragmentShader
                    .replace('#include <common>', `#include <common>\nuniform sampler2D tScanDepth;\nuniform float scanOcclude;\nuniform vec2 scanRes;\n${NOISE_GLSL}\n${SURF_FRAG_HEAD}`)
                    .replace('#include <map_fragment>', MAP_GLSL + SURF_APPLY)
                    .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (scanOcclude > 0.5 && gl_FragCoord.z > texture2D(tScanDepth, gl_FragCoord.xy / scanRes).r + 1e-5) discard;');
            };
            m.customProgramCacheKey = () => 'text-scan-occlude-noise-surf';
        });
        // Drawn instead of the patch when it is extruded (the patch still
        // answers clicks and places things): its slices.
        this.hidden = new THREE.MeshBasicMaterial({ visible: false });
        this.body = null;
        this.ext = null;
        this.mesh = null;
        this.geoKey = null;
        this.drawKey = null;
        this.op = {};
        this.fontsWaited = new Set();
        // Height the text is rasterised at to match its size on screen.
        this.autoH = 0;
        this.maxTex = 4096;
        this.v = [0, 1, 2, 3].map(() => new THREE.Vector3());
    }

    /**
     * Re-rasterise when the patch is drawn larger than its texture (or far
     * smaller): its corners projected through `camera` into a `size` drawing
     * buffer give the pixels the letters cover, preview or export alike.
     * Sizes step in quarter octaves, so a moving camera redraws rarely.
     */
    fit(camera, size, renderer) {
        const c = this.op.corners;
        if (!this.mesh || !camera || !size || !c || !this.object.visible) return;
        if (renderer) this.maxTex = Math.min(4096, renderer.capabilities.maxTextureSize || 4096);
        this.mesh.updateMatrixWorld(true);
        const pts = this.v;
        for (let i = 0; i < 4; i++) {
            const p = pts[i].fromArray(c[i]).applyMatrix4(this.mesh.matrixWorld);
            // Behind the camera, the projection means nothing: keep what we have.
            if (p.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) return;
            p.project(camera);
            p.set(((p.x + 1) / 2) * size.x, ((p.y + 1) / 2) * size.y, 0);
        }
        const len = (a, b) => pts[a].distanceTo(pts[b]);
        const aspect = drawAspect(this.op);
        const need = Math.max(len(0, 3), len(1, 2), Math.max(len(0, 1), len(3, 2)) / Math.max(1e-6, aspect));
        if (!Number.isFinite(need) || need <= 0) return;
        const step = 2 ** (Math.ceil(Math.log2(Math.max(64, need)) * 4) / 4);
        const target = Math.min(step, Math.floor(this.maxTex / Math.max(1, aspect)), this.maxTex);
        if (target > this.autoH || target < this.autoH / 2) {
            this.autoH = target;
            this.draw(this.op, aspect);
        }
    }

    sync(p, f = null) {
        this.op = p;
        const corners = p.corners;
        // Moved, turned and scaled on top of its corners: placed now, as
        // wrapping onto the scan reads where it is.
        this.move = patchMove(corners, p);
        if (p.space !== 'frame' && !p.faceCamera) this.unplace2D();
        // On the scan: shrunk onto it, painted into it, or both (in the scene, not turned to the camera).
        const surface = p.surface;
        const onScan = (p.wrapOn || p.paintOn) && p.space !== 'frame' && !p.faceCamera && !!surface?.mesh;
        let toSurf = null;
        let wrapKey = '';
        if (onScan) {
            this.object.updateWorldMatrix(true, false);
            surface.mesh.updateWorldMatrix(true, false);
            toSurf = new THREE.Matrix4().copy(surface.mesh.matrixWorld).invert().multiply(this.object.matrixWorld);
            const geo = surface.mesh.geometry;
            wrapKey = JSON.stringify([arrayId(geo.getAttribute('position').array), toSurf.elements.map((v) => Math.round(v * 1e4)),
                p.wrapLift, p.wrapReach, Math.round(p.wrapDetail ?? 24)]);
        }
        const geoKey = JSON.stringify([corners, wrapKey, p.patchSegs || 4]);
        if (geoKey !== this.geoKey) {
            this.geoKey = geoKey;
            this.mesh?.removeFromParent();
            this.mesh?.geometry.dispose();
            let geometry;
            this.flatPos = null;
            if (onScan) {
                const flat = patchGeometry(corners, { segs: Math.max(2, Math.min(96, Math.round(p.wrapDetail ?? 24))) });
                const ix = surfaceIndex(surface.mesh.geometry);
                if (ix) {
                    geometry = wrapPatch(flat, ix, toSurf, toSurf.clone().invert(), {
                        amount: 1, lift: Math.max(0, p.wrapLift ?? 0.2) / 100, reach: Math.max(0.01, p.wrapReach ?? 0.5),
                    });
                    // Where each point was and where it lands, to slide between.
                    this.flatPos = flat.toNonIndexed().getAttribute('position').array;
                    this.wrapPos = Float32Array.from(geometry.getAttribute('position').array);
                    this.wrapAmt = null;
                    flat.dispose();
                } else {
                    geometry = flat;
                }
            } else {
                geometry = patchGeometry(corners, { segs: p.patchSegs || 4 });
            }
            this.mesh = new THREE.Mesh(geometry, p.lit ? this.lit : this.basic);
            this.mesh.customDepthMaterial = this.depth;
            this.mesh.frustumCulled = false;
            this.object.add(this.mesh);
            if (this.body) this.body.geometry = geometry;
        }
        // How far onto the surface: slid between flat and wrapped, without finding it again.
        if (this.flatPos) {
            const amt = p.wrapOn ? Math.max(0, Math.min(1, p.wrapAmount ?? 1)) : 0;
            if (amt !== this.wrapAmt) {
                this.wrapAmt = amt;
                const pos = this.mesh.geometry.getAttribute('position');
                const a = pos.array;
                for (let i = 0; i < a.length; i++) a[i] = this.flatPos[i] + (this.wrapPos[i] - this.flatPos[i]) * amt;
                pos.needsUpdate = true;
                this.mesh.geometry.computeVertexNormals();
                this.mesh.geometry.computeBoundingSphere();
            }
        }
        const sf = this.surf;
        const paint = onScan && !!p.paintOn && !!this.flatPos && (surface.maps || []).some(Boolean);
        sf.surfOn.value = paint ? 1 : 0;
        // Only painted does it read the scan's textures: a lit material has few to spare.
        [this.lit, this.basic].forEach((m) => {
            if (!!m.defines?.SURF === paint) return;
            m.defines = { ...(m.defines || {}) };
            if (paint) m.defines.SURF = 1; else delete m.defines.SURF;
            m.needsUpdate = true;
        });
        if (paint) {
            sf.surfAmount.value = Math.max(0, Math.min(1, p.paintAmount ?? 1));
            sf.surfLight.value = Math.max(0, p.paintLight ?? 1.6);
            sf.surfTint.value = Math.max(0, Math.min(1, p.paintTint ?? 0.3));
            const maps = surface.maps;
            for (let i = 0; i < SURF_PARTS; i++) sf[`surfMap${i}`].value = maps[Math.min(i, maps.length - 1)] || maps.find(Boolean);
        }
        // Lying on the scan: drawn just in front of it where they meet.
        const offset = onScan && !!p.wrapOn;
        [this.lit, this.basic].forEach((m) => {
            if (m.polygonOffset !== offset) {
                m.polygonOffset = offset;
                m.polygonOffsetFactor = offset ? -1 : 0;
                m.polygonOffsetUnits = offset ? -4 : 0;
            }
        });
        // Glass (engine/glass.js), in the scene: its drawing's outline the
        // glass's shape, drawn in a pass of its own over the rest (Engine.drawGlass).
        const glass = !!p.glassOn && p.space !== 'frame';
        if (glass) {
            if (!this.glass) this.glass = glassMaterial(true);
            setGlass(this.glass, p, { map: this.tex, aspect: drawAspect(p) });
        }
        const mat = glass ? this.glass : p.lit ? this.lit : this.basic;
        if (mat === this.lit) applySurface(this.lit, paint ? { ...p, reflect: 0 } : p, f, { glows: false });
        this.extrude(p, onScan && !!p.wrapOn, mat);
        this.mesh.material = this.ext ? this.hidden : mat;
        this.mesh.userData.glass = glass && !this.ext;
        if (this.body) this.body.userData.glass = glass && !!this.ext;
        this.mesh.castShadow = !!p.castShadow && !glass;
        this.mesh.receiveShadow = !!p.lit;
        // Over the frame, it is drawn over everything else in its pass.
        const flat = p.space === 'frame';
        if (flat !== this.flat) {
            this.flat = flat;
            [this.lit, this.basic].forEach((m) => { m.depthTest = !flat; m.depthWrite = !flat; });
            if (!flat) this.unplace2D();
        }
        // Turned square to the camera in update; otherwise placed by its corners.
        if (!flat && !p.faceCamera) this.unplace2D();
        // Over the frame it is drawn on its own, in its place in the Layers (Engine.runStack).
        this.mesh.renderOrder = 0;
        // Not part of the 3D scene, as a glow from the 3D objects alone sees it.
        this.mesh.userData.frame2D = flat;
        [this.lit, this.basic].forEach((m) => { m.opacity = Math.max(0, Math.min(1, p.opacity ?? 1)); });
        const n = this.noise;
        n.textSoft.value = Math.max(0, p.softness || 0);
        n.textGrain.value = Math.max(0, p.grain || 0);
        n.textGrainMove.value = p.grainMove === false ? 0 : 1;
        n.textMottle.value = Math.max(0, p.mottle || 0);
        n.textWear.value = Math.max(0, p.wear || 0);
        n.textDetail.value = Math.max(0.1, p.noiseDetail ?? 24);
        n.textAspect.value = drawAspect(p);
        const blend = p.blend || 'normal';
        if (blend !== this.blend) {
            this.blend = blend;
            [this.lit, this.basic].forEach((m) => applyBlend(m, blend));
        }
        this.object.visible = p.visible !== false && (p.opacity ?? 1) > 0.002;
        this.draw(p, drawAspect(p));
    }

    /**
     * Given depth (p.extrude, a fraction of the box's height) in the scene,
     * not over the frame, turned to the camera or wrapped onto the scan:
     * the slices made (or put away) and where they run set; how many there
     * are, and in what order, follows the camera (layout).
     */
    extrude(p, wrapped, mat) {
        const c = p.corners;
        const depth = Math.max(0, +p.extrude || 0);
        const on = depth > 0 && p.space !== 'frame' && !p.faceCamera && !wrapped && c?.length >= 4;
        if (!on) {
            this.ext = null;
            if (this.body) this.body.visible = false;
            this.mesh.position.set(0, 0, 0);
            return;
        }
        const V = (i) => new THREE.Vector3().fromArray(c[i]);
        const n = new THREE.Vector3().crossVectors(V(1).sub(V(0)), V(0).sub(V(3)));
        if (n.lengthSq() < 1e-16) {
            this.ext = null;
            if (this.body) this.body.visible = false;
            this.mesh.position.set(0, 0, 0);
            return;
        }
        n.normalize();
        const h = (V(0).distanceTo(V(3)) + V(1).distanceTo(V(2))) / 2;
        const d = depth * h;
        // Its face stays put and the depth goes behind it, or it is centred on it, or comes out of it.
        const grow = p.extrudeGrow || 'back';
        const front = grow === 'both' ? d / 2 : grow === 'front' ? d : 0;
        this.ext = {
            n,
            front,
            back: front - d,
            corners: c.slice(0, 4).map((q) => new THREE.Vector3().fromArray(q)),
            shade: Math.max(0, Math.min(1, p.extrudeShade ?? 0.55)),
            fade: Math.max(0, Math.min(1, p.extrudeFade ?? 0)),
        };
        if (!this.body) {
            const b = new THREE.InstancedMesh(this.mesh.geometry, mat, MAX_SLICES);
            b.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            b.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SLICES * 3).fill(1), 3);
            b.instanceColor.setUsage(THREE.DynamicDrawUsage);
            b.customDepthMaterial = this.depth;
            b.frustumCulled = false;
            // Solid, not points, to the passes that sort them (Engine.drawPointSource and the point cover).
            b.userData.solid = true;
            // Clicks meet the patch (its face), not its slices.
            b.raycast = () => {};
            this.body = b;
            this.object.add(b);
        }
        const b = this.body;
        b.geometry = this.mesh.geometry;
        b.material = mat;
        b.visible = true;
        b.castShadow = !!p.castShadow && !mat.userData.isGlass;
        b.receiveShadow = !!p.lit && !mat.userData.isGlass;
        b.renderOrder = 0;
        b.userData.frame2D = false;
        // Clicks land on its face where it now is.
        this.mesh.position.copy(n).multiplyScalar(front);
        this.layoutKey = null;
        this.layout(this.lastCamera, this.lastSize);
    }

    /**
     * The slices for the view from `camera` into a `size` drawing buffer:
     * enough that none is more than SLICE_PX pixels from the next (so the
     * sides read solid), drawn farthest first (so their soft edges blend
     * over what is behind), the two ends in full colour and those between
     * darkened by its shade (and faded towards the back, if asked).
     */
    layout(camera, size) {
        const e = this.ext;
        const b = this.body;
        if (!e || !b) return;
        if (camera) { this.lastCamera = camera; this.lastSize = size; }
        let count = 24;
        let nearFront = true;
        if (camera && size) {
            this.object.updateMatrixWorld(true);
            camera.updateMatrixWorld();
            const M = this.object.matrixWorld;
            const toCam = camera.matrixWorldInverse;
            const px = (v) => {
                const w = v.clone().applyMatrix4(M);
                if (w.clone().applyMatrix4(toCam).z >= 0) return null;
                w.project(camera);
                return new THREE.Vector2(((w.x + 1) / 2) * size.x, ((w.y + 1) / 2) * size.y);
            };
            let most = 0;
            for (const q of e.corners) {
                const a = px(q.clone().addScaledVector(e.n, e.front));
                const z = px(q.clone().addScaledVector(e.n, e.back));
                most = a && z ? Math.max(most, a.distanceTo(z)) : MAX_SLICES * SLICE_PX;
            }
            count = Math.ceil(most / SLICE_PX) + 1;
            // Which end the camera is nearer: along its view (an orthographic camera) or from where it is.
            const nw = e.n.clone().transformDirection(M);
            const mid = e.corners.reduce((s, q) => s.add(q), new THREE.Vector3()).multiplyScalar(0.25).addScaledVector(e.n, e.front).applyMatrix4(M);
            const look = camera.isOrthographicCamera
                ? camera.getWorldDirection(new THREE.Vector3()).negate()
                : camera.getWorldPosition(new THREE.Vector3()).sub(mid);
            nearFront = look.dot(nw) >= 0;
        }
        count = Math.max(2, Math.min(MAX_SLICES, count));
        const key = `${count}|${nearFront}|${e.front}|${e.back}|${e.shade}|${e.fade}|${e.n.toArray()}`;
        if (key === this.layoutKey) return;
        this.layoutKey = key;
        const m = new THREE.Matrix4();
        const col = new THREE.Color();
        for (let i = 0; i < count; i++) {
            // 0 is the far end, count - 1 the near one.
            const t = i / (count - 1);
            const along = nearFront ? e.back + (e.front - e.back) * t : e.front + (e.back - e.front) * t;
            m.makeTranslation(e.n.x * along, e.n.y * along, e.n.z * along);
            b.setMatrixAt(i, m);
            // How far back this slice is (0 the face, 1 the far end), for the fade.
            const back = (e.front - along) / Math.max(1e-9, e.front - e.back);
            const end = i === 0 || i === count - 1;
            const k = (end ? 1 : e.shade) * (1 - e.fade * back);
            col.setRGB(k, k, k);
            b.setColorAt(i, col);
        }
        b.count = count;
        b.instanceMatrix.needsUpdate = true;
        b.instanceColor.needsUpdate = true;
    }

    /**
     * Its letters as an emitter (engine/emission.js): a point on the patch
     * for each drawn pixel of a small copy of its texture, in its colour
     * (linear), in the mesh's frame. Worked out again only when the text is
     * redrawn or the patch moves its corners, and kept otherwise (so the
     * light sources found from them are kept too). Null over the frame,
     * hidden, or with nothing drawn.
     */
    emitPoints() {
        const p = this.op;
        if (!this.mesh || !this.object.visible || p.space === 'frame' || !p.corners) return null;
        const key = `${this.drawKey}|${this.geoKey}`;
        if (key !== this.emitKey) {
            this.emitKey = key;
            this.emit = null;
            const src = this.canvas;
            if (!src.width || !src.height) return null;
            const s = Math.min(1, 160 / Math.max(src.width, src.height));
            const W = Math.max(1, Math.round(src.width * s));
            const H = Math.max(1, Math.round(src.height * s));
            const c = this.emitCanvas || (this.emitCanvas = document.createElement('canvas'));
            c.width = W;
            c.height = H;
            const g = c.getContext('2d', { willReadFrequently: true });
            g.clearRect(0, 0, W, H);
            g.drawImage(src, 0, 0, W, H);
            const d = g.getImageData(0, 0, W, H).data;
            const pos = [];
            const col = [];
            const v = new THREE.Vector3();
            const lut = this.srgbLut || (this.srgbLut = Float32Array.from({ length: 256 }, (_, i) => {
                const c = i / 255;
                return c < 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            }));
            const lin = (x) => lut[x];
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const i = (y * W + x) * 4;
                    if (d[i + 3] < 90) continue;
                    // The canvas's top row is the patch's top edge (v = 1).
                    bilinear(p.corners, (x + 0.5) / W, 1 - (y + 0.5) / H, v);
                    pos.push(v.x, v.y, v.z);
                    col.push(lin(d[i]), lin(d[i + 1]), lin(d[i + 2]));
                }
            }
            if (pos.length) this.emit = { pos: Float32Array.from(pos), col: Float32Array.from(col), count: pos.length / 3 };
        }
        if (!this.emit) return null;
        return { ...this.emit, matrixWorld: this.mesh.matrixWorld };
    }

    draw(p, aspect) {
        // At least the chosen sharpness, more when it is drawn larger, never
        // past the texture limit on either side.
        let h = Math.max(64, Math.round(Math.max(p.resolution || 512, this.autoH || 0)));
        if (h * aspect > this.maxTex) h = Math.floor(this.maxTex / aspect);
        h = Math.min(h, this.maxTex);
        const w = Math.max(16, Math.round(h * aspect));
        if (p.picture !== undefined) { this.drawPicture(p, w, h); return; }
        if (p.meter !== undefined) { this.drawMeter(p, aspect); return; }
        const family = fontStack(p);
        const latex = p.textMode === 'latex' && !texFailed();
        const key = JSON.stringify([w, h, p.text, family, p.fontSize, p.weight, p.italic, p.color, p.align, p.valign,
            p.letterSpacing, p.lineHeight, p.bgColor, p.bgOpacity, p.padding, this.fontTick, latex, p.outline, p.outlineColor,
            p.bgFit, p.bgMargin, p.bgRadius]);
        if (key === this.drawKey) return;
        this.drawKey = key;
        const c = this.canvas;
        if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
            // A new size needs a new texture upload of that size.
            this.tex.dispose();
        }
        const g = c.getContext('2d');
        g.clearRect(0, 0, w, h);
        // The fill: the whole box, or (fitted) only round the words, drawn with them below.
        const fitted = (p.bgOpacity ?? 0) > 0 && (p.bgFit === 'lines' || p.bgFit === 'text') && !latex;
        if ((p.bgOpacity ?? 0) > 0 && !fitted) {
            g.globalAlpha = p.bgOpacity;
            g.fillStyle = p.bgColor || '#000000';
            g.fillRect(0, 0, w, h);
            g.globalAlpha = 1;
        }
        // Laid out once at a fixed reference height and scaled up by the
        // canvas transform: line breaks, spacing and glyph shapes are then the
        // same at every resolution the text is redrawn at (outlines are
        // scaled as vectors, so it stays sharp).
        const REF = 1024;
        const k = h / REF;
        const W0 = w / k;
        g.setTransform(k, 0, 0, k, 0, 0);
        const px = Math.max(1, p.fontSize * REF);
        const font = `${p.italic ? 'italic ' : ''}${p.weight || 400} ${px}px ${family}`;
        g.font = font;
        g.fillStyle = p.color || '#ffffff';
        g.textBaseline = 'alphabetic';
        // An outline round the letters (and its colour), as a fraction of the
        // font size; the letters move in by it, so it isn't cut off at the box.
        const ow = Math.max(0, p.outline || 0) * px;
        const outline = ow > 0 ? { width: ow, color: p.outlineColor || '#000000' } : null;
        // A fitted fill's margin stays inside the box: the words keep at least that far from its edge.
        const margin = fitted ? Math.max(0, p.bgMargin ?? 0.15) * px : 0;
        const pad = Math.max((p.padding || 0) * REF + ow, fitted ? margin + ow : 0);
        if (latex) {
            this.drawLatex(g, p, px, pad, W0, REF, outline);
            g.setTransform(1, 0, 0, 1, 0, 0);
            this.tex.needsUpdate = true;
            return;
        }
        const spacing = (p.letterSpacing || 0) * px;
        if ('letterSpacing' in g) g.letterSpacing = `${spacing}px`;
        const lines = wrap(g, p.text, W0 - pad * 2, 'letterSpacing' in g ? spacing : 0);
        const lh = px * (p.lineHeight || 1.15);
        const block = lh * lines.length;
        let y = p.valign === 'top' ? pad : p.valign === 'bottom' ? REF - pad - block : (REF - block) / 2;
        y += lh * 0.5 + px * 0.35; // baseline within the first line
        g.textAlign = p.align || 'center';
        const x = p.align === 'left' ? pad : p.align === 'right' ? W0 - pad : W0 / 2;
        if (fitted) this.fillFitted(g, p, lines, x, y, lh, px, margin + ow);
        // Every line's outline first, then the letters, so no outline covers a letter.
        if (outline) {
            g.save();
            g.lineJoin = 'round';
            g.miterLimit = 2;
            g.lineWidth = outline.width * 2;
            g.strokeStyle = outline.color;
            lines.forEach((line, i) => g.strokeText(line, x, y + i * lh));
            g.restore();
        }
        lines.forEach((line) => { g.fillText(line, x, y); y += lh; });
        g.setTransform(1, 0, 0, 1, 0, 0);
        this.tex.needsUpdate = true;
        // A web font that is still loading draws in a fallback; redraw once it lands.
        if (!this.fontsWaited.has(font) && document.fonts?.load) {
            this.fontsWaited.add(font);
            document.fonts.load(font, p.text || 'A').then(() => { this.fontTick = (this.fontTick || 0) + 1; this.drawKey = null; }).catch(() => {});
        }
    }

    /**
     * The box's fill fitted to the words (Fill covers): a rounded box round
     * each line's ink ('lines'), or one round all of them ('text'), `m` out
     * from it. Every line's is as tall as the font's ascenders and
     * descenders, whatever letters it has, so the lines match. Filled as one
     * shape, so where two meet the fill isn't doubled.
     */
    fillFitted(g, p, lines, x, y0, lh, px, m) {
        const ref = g.measureText('Hhdgjpqy');
        const asc = ref.actualBoundingBoxAscent;
        const desc = ref.actualBoundingBoxDescent;
        const boxes = [];
        lines.forEach((line, i) => {
            if (!line.trim()) return;
            const mt = g.measureText(line);
            const y = y0 + i * lh;
            boxes.push([x - mt.actualBoundingBoxLeft - m, y - asc - m, x + mt.actualBoundingBoxRight + m, y + desc + m]);
        });
        if (!boxes.length) return;
        const rects = p.bgFit === 'text'
            ? [[Math.min(...boxes.map((b) => b[0])), boxes[0][1], Math.max(...boxes.map((b) => b[2])), boxes[boxes.length - 1][3]]]
            : boxes;
        const r = Math.max(0, p.bgRadius || 0) * px;
        g.save();
        g.globalAlpha = Math.min(1, p.bgOpacity);
        g.fillStyle = p.bgColor || '#000000';
        g.beginPath();
        rects.forEach(([l, t, rr, b]) => {
            const rad = Math.min(r, (rr - l) / 2, (b - t) / 2);
            if (rad > 0 && g.roundRect) g.roundRect(l, t, rr - l, b - t, rad);
            else g.rect(l, t, rr - l, b - t);
        });
        g.fill('nonzero');
        g.restore();
    }

    /**
     * An Image's picture (engine/pictures.js) on the patch instead of text:
     * its frame for now (`p.pictureTime`, sped up and offset), fitted inside
     * the padding over the box's fill, kept crisp for pixel art when asked.
     */
    drawPicture(p, w, h) {
        const pic = p.picture;
        const ready = !!pic?.ready;
        const fi = ready ? frameAt(pic, (p.imgOffset || 0) + (p.imgSpeed ?? 1) * (p.pictureTime || 0), p.imgLoop !== false) : -1;
        const crisp = p.smoothing === 'crisp';
        const key = JSON.stringify([w, h, pic?.id || null, ready, fi, p.fit, p.padding, p.bgColor, p.bgOpacity, crisp]);
        if (key === this.drawKey) return;
        this.drawKey = key;
        const c = this.canvas;
        if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
            this.tex.dispose();
        }
        const filter = crisp ? THREE.NearestFilter : THREE.LinearFilter;
        if (this.tex.magFilter !== filter) {
            this.tex.magFilter = filter;
            this.tex.dispose();
        }
        const g = c.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, w, h);
        if ((p.bgOpacity ?? 0) > 0) {
            g.globalAlpha = p.bgOpacity;
            g.fillStyle = p.bgColor || '#000000';
            g.fillRect(0, 0, w, h);
            g.globalAlpha = 1;
        }
        if (ready && pic.frames[fi]) {
            const pad = Math.max(0, p.padding || 0) * h;
            const bw = Math.max(1, w - pad * 2);
            const bh = Math.max(1, h - pad * 2);
            let dw = bw;
            let dh = bh;
            if (p.fit !== 'stretch') {
                const k = (p.fit === 'cover' ? Math.max : Math.min)(bw / pic.width, bh / pic.height);
                dw = pic.width * k;
                dh = pic.height * k;
            }
            g.save();
            g.beginPath();
            g.rect(pad, pad, bw, bh);
            g.clip();
            g.imageSmoothingEnabled = !crisp;
            g.imageSmoothingQuality = 'high';
            g.drawImage(pic.frames[fi], pad + (bw - dw) / 2, pad + (bh - dh) / 2, dw, dh);
            g.restore();
        }
        this.tex.needsUpdate = true;
    }

    /**
     * A visualizer (engine/meters.js) on the patch instead of text: drawn
     * again each frame it plays (and when its settings change), so it is
     * kept smaller than text may be, its texture going up every frame.
     */
    drawMeter(p, aspect) {
        const max = Math.min(this.maxTex, 2560);
        let h = Math.max(64, Math.round(Math.min(1440, Math.max(p.resolution || 512, this.autoH || 0))));
        if (h * aspect > max) h = Math.floor(max / aspect);
        const w = Math.max(16, Math.round(h * aspect));
        const m = p.meter || {};
        const key = `${meterKey(p, w, h, m.music, m.time)}|${this.fontTick || 0}`;
        if (key === this.drawKey) return;
        this.drawKey = key;
        const c = this.canvas;
        if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
            this.tex.dispose();
        }
        const g = c.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, w, h);
        const family = fontStack(p);
        drawMeter(g, w, h, p, m.music || null, m.time || 0, family);
        this.tex.needsUpdate = true;
        if (p.labelsOn || (p.kind === 'breakdown' && p.bdLabels)) {
            const font = `${p.weight || 500} 16px ${family}`;
            if (!this.fontsWaited.has(font) && document.fonts?.load) {
                this.fontsWaited.add(font);
                document.fonts.load(font, '0123456789k').then(() => { this.fontTick = (this.fontTick || 0) + 1; this.drawKey = null; }).catch(() => {});
            }
        }
    }

    /**
     * Over the frame: stand the patch square to `camera`, just past its near
     * plane, at the frame position `p` asks for (frameX / frameY its middle,
     * 0..1 across and down; frameH a fraction of the frame's height; the
     * patch's own aspect is already the box's). Works for any projection,
     * off-centre ones (a solved camera's) included.
     */
    /**
     * Whether nothing at all is drawn (its words empty now, say, from a Text
     * controller that is blank): worked out once a drawing, on a small copy.
     */
    blank() {
        const c = this.canvas;
        if (!this.mesh || !c.width || !c.height) return true;
        if (this.blankKey === this.drawKey) return this.isBlank;
        this.blankKey = this.drawKey;
        const s = this.blankCanvas || (this.blankCanvas = document.createElement('canvas'));
        const W = Math.max(1, Math.min(96, c.width));
        const H = Math.max(1, Math.min(96, c.height));
        s.width = W;
        s.height = H;
        const g = s.getContext('2d', { willReadFrequently: true });
        g.clearRect(0, 0, W, H);
        g.drawImage(c, 0, 0, W, H);
        const d = g.getImageData(0, 0, W, H).data;
        let any = false;
        for (let i = 3; i < d.length && !any; i += 4) any = d[i] > 0;
        this.isBlank = !any;
        return this.isBlank;
    }

    /**
     * Whether anything is drawn at the patch's (u, v) (v up), or within a
     * little of it (a hundredth of its size), so a click must land on the
     * letters (or the box's fill), not anywhere in their box.
     */
    drawnAt(uv) {
        const c = this.canvas;
        if (!c.width || !c.height) return false;
        const r = Math.max(2, Math.round(Math.max(c.width, c.height) * 0.01));
        const x = Math.round(uv.x * c.width);
        const y = Math.round((1 - uv.y) * c.height);
        const x0 = Math.max(0, x - r);
        const y0 = Math.max(0, y - r);
        const x1 = Math.min(c.width, x + r + 1);
        const y1 = Math.min(c.height, y + r + 1);
        if (x1 <= x0 || y1 <= y0) return false;
        const d = c.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return true;
        return false;
    }

    place2D(camera, p) {
        if (!camera || !this.mesh) return;
        const inv = camera.projectionMatrixInverse;
        const d = camera.isOrthographicCamera
            ? Math.max(camera.near + 1e-3, Math.min(camera.far * 0.5, camera.near + 0.01))
            : Math.min(camera.near * 4, (camera.near + camera.far) / 2);
        // The point at frame (x, y) on the plane d in front of the camera.
        const at = (x, y, out) => {
            const a = this.tmpA || (this.tmpA = new THREE.Vector3());
            const b = this.tmpB || (this.tmpB = new THREE.Vector3());
            a.set(x, y, -1).applyMatrix4(inv);
            b.set(x, y, 1).applyMatrix4(inv);
            const k = (-d - a.z) / ((b.z - a.z) || 1e-9);
            return out.copy(a).lerp(b, k);
        };
        const cx = (p.frameX ?? 0.5) * 2 - 1;
        const cy = 1 - (p.frameY ?? 0.5) * 2;
        const c = at(cx, cy, this.tmpC || (this.tmpC = new THREE.Vector3()));
        const up = at(cx, cy + 1, this.tmpD || (this.tmpD = new THREE.Vector3())).sub(c);
        // A frame unit (half its height) on that plane; the box is frameH of 2 units.
        const h = up.length() * 2 * Math.max(1e-4, p.frameH ?? 0.1);
        const m = this.place || (this.place = new THREE.Matrix4());
        const r = this.placeRot || (this.placeRot = new THREE.Matrix4());
        m.makeTranslation(c.x, c.y, c.z);
        r.makeRotationZ(-(p.frameRot || 0) * (Math.PI / 180));
        m.multiply(r);
        r.makeScale(h, h, h);
        m.multiply(r);
        m.premultiply(camera.matrixWorld);
        const parent = this.object.parent;
        if (parent) {
            parent.updateMatrixWorld(true);
            m.premultiply(r.copy(parent.matrixWorld).invert());
        }
        this.object.matrixAutoUpdate = false;
        this.object.matrix.copy(m);
        this.object.updateMatrixWorld(true);
    }

    /**
     * In the scene but square to `camera`: the patch turned about its
     * middle (or, `aboutOrigin`, about its parent's origin, so a label
     * stays to the same side of its point on screen) until it faces the
     * view, its top towards the camera's up.
     */
    face(camera, aboutOrigin = false) {
        const c = this.op.corners;
        if (!camera || !this.mesh || !c || c.length < 4) return;
        const V = (i) => new THREE.Vector3().fromArray(c[i]);
        const x = V(1).sub(V(0));
        const y = V(0).sub(V(3));
        if (x.lengthSq() < 1e-12 || y.lengthSq() < 1e-12) return;
        x.normalize();
        const z = new THREE.Vector3().crossVectors(x, y).normalize();
        if (z.lengthSq() < 1e-12) return;
        y.crossVectors(z, x);
        const own = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
        const parent = this.object.parent;
        const pq = new THREE.Quaternion();
        if (parent) {
            parent.updateWorldMatrix(true, false);
            parent.getWorldQuaternion(pq);
        }
        camera.updateMatrixWorld();
        const cq = camera.getWorldQuaternion(new THREE.Quaternion());
        // In the parent's frame: undo the parent's turn and the patch's own, then take the camera's.
        const q = pq.invert().multiply(cq).multiply(own.invert());
        const mid = aboutOrigin ? new THREE.Vector3() : V(0).add(V(1)).add(V(2)).add(V(3)).multiplyScalar(0.25);
        const m = this.place || (this.place = new THREE.Matrix4());
        m.makeTranslation(mid.x, mid.y, mid.z)
            .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
            .multiply(new THREE.Matrix4().makeTranslation(-mid.x, -mid.y, -mid.z));
        // Its own move on top: turned and scaled as it faces, then moved.
        if (this.move) m.multiply(this.move.local).premultiply(new THREE.Matrix4().makeTranslation(this.move.off.x, this.move.off.y, this.move.off.z));
        this.object.matrixAutoUpdate = false;
        this.object.matrix.copy(m);
        this.object.updateMatrixWorld(true);
    }

    /** Back in the scene: the patch's corners place it again, and its move (patchMove) on top. */
    unplace2D() {
        const mv = this.move;
        if (mv) {
            this.object.matrixAutoUpdate = false;
            this.object.matrix.makeTranslation(mv.off.x, mv.off.y, mv.off.z).multiply(mv.local);
            this.object.matrix.decompose(this.object.position, this.object.quaternion, this.object.scale);
            this.object.updateMatrixWorld(true);
            return;
        }
        if (this.object.matrixAutoUpdate) return;
        this.object.matrixAutoUpdate = true;
        this.object.position.set(0, 0, 0);
        this.object.quaternion.identity();
        this.object.scale.set(1, 1, 1);
        this.object.updateMatrixWorld(true);
    }

    /**
     * LaTeX, a line of TeX to each line of text, each typeset in display
     * style and stacked: line height spaces them as it would plain lines,
     * but a tall line (a fraction, a matrix) gets the room it needs.
     */
    drawLatex(g, p, em, pad, W, H, outline = null) {
        const lines = String(p.text || '').split('\n');
        const boxes = lines.map((l) => (l.trim() ? texLayout(l) : { width: 0, ascent: 0.75, descent: 0.25, ops: [] }));
        if (boxes.some((b) => !b)) {
            // MathJax is loading: draw once it's here.
            loadTex().then(() => { this.drawKey = null; }).catch(() => { this.drawKey = null; });
            return;
        }
        const gap = Math.max(0, (p.lineHeight || 1.15) - 1) * em;
        const block = boxes.reduce((a, b) => a + (b.ascent + b.descent) * em, 0) + gap * Math.max(0, boxes.length - 1);
        let y = p.valign === 'top' ? pad : p.valign === 'bottom' ? H - pad - block : (H - block) / 2;
        const at = boxes.map((b) => {
            y += b.ascent * em;
            const w = b.width * em;
            const x = p.align === 'left' ? pad : p.align === 'right' ? W - pad - w : (W - w) / 2;
            const here = [x, y];
            y += b.descent * em + gap;
            return here;
        });
        // Every line's outline first, then the letters, so no outline covers a letter.
        if (outline) boxes.forEach((b, i) => drawTex(g, b, at[i][0], at[i][1], em, p.color || '#ffffff', outline));
        boxes.forEach((b, i) => drawTex(g, b, at[i][0], at[i][1], em, p.color || '#ffffff'));
    }

    /** The timeline's time, for grain that moves. */
    setTime(t) { this.noise.textTime.value = t || 0; }

    /** The scan's depth from the camera (or null), and the drawing buffer's size. */
    setScanDepth(tex, size) {
        const on = !!tex && !!this.op.hideBehindScan;
        this.occlusion.tScanDepth.value = tex;
        this.occlusion.scanOcclude.value = on ? 1 : 0;
        this.occlusion.scanRes.value.copy(size);
    }

    dispose() {
        this.mesh?.removeFromParent();
        this.mesh?.geometry.dispose();
        this.body?.removeFromParent();
        this.body?.dispose();
        this.glass?.dispose();
        [this.basic, this.lit, this.depth, this.hidden].forEach((m) => m.dispose());
        this.tex.dispose();
        this.object.removeFromParent();
    }
}
