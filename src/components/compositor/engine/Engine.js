// The compositor's renderer: one WebGL canvas that draws the program at any
// timeline time, in one of three modes:
//
//   preview  the program camera (a take's solve, or a camera object) over
//            the footage, with effects, nearly as an export renders it
//   orbit    a free camera (drag to orbit, WASD to fly) with effects on;
//            the footage stays hidden since it no longer lines up
//   edit     the free camera with no post processing, plus a grid, camera
//            frustums and the sun, for placing things
//
// It knows nothing of React. The host hands it the project (setProject),
// the selection, the audio analysis and a time to draw (renderAt), and
// listens for edits made in the viewport (gizmo drags, picks).
//
// The per-frame compositing is the scan compositor's: things behind the
// footage, the footage, windows cutting it back out and their effects, then
// things in front, with object mattes holding the front pass out where a
// real object stands in front of it. Over that 3D picture goes the program's
// stack (model/stack.js), bottom to top: the plain video tracks, the 2D
// objects (text, images and visualizers laid over the frame) and the
// effects, in whatever order they are put (runStack); each effect works on
// everything below it.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { GammaCorrectionShader } from 'three/examples/jsm/shaders/GammaCorrectionShader.js';
import DreamHazeShader from '../../../lib/dreamHaze';
import { PointGlowPass } from '../../../lib/pointGlow';
import { RefBloomPass } from '../../../lib/refBloom';
import {
    WindowCompositor, LAYER, cornersFacing, MESH_CUT, cutByWindows, setPointPunch, POINT_PUNCH,
} from '../../../lib/scanAssets/windows';
import { MeshEditor } from './meshEditor';
import SceneFitTool, { fitGround } from './sceneFitTool';
import { MatteSet, HoldoutPass, mattesFor } from '../../../lib/scanAssets/roto';
import { DEFAULT_SCREEN } from '../../../lib/scanAssets/library';
import { makeFrame, resolveObject, resolveTrack } from '../model/resolve';
import { globalsOf } from '../model/globals';
import { ALL_POINTS } from '../model/spline';
import { setPoint } from '../../manifolds/model/edits';
import { switchAt as switchStateAt, isSwitch } from '../model/controllers';
import {
    isPatchType, matteModeOf, paramDefs,
} from '../model/schema';
import { programAt, clipSourceTime, is3D } from '../model/timeline';
import { TakeRig, poseAt, applyIntrinsics, intrinsicsAt } from './takeRig';
import { DepthRig } from './depthRig';
import DepthMapLayer from './depthMapLayer';
import { makeAdapter } from './adapters';
import { editKeyFor } from '../model/meshEdits';
import { Emission } from './emission';
import { makeGlowCatcher, FrontMask, CATCH_ORDER } from './glowCatcher';
import { SurfaceFits, inFront } from './surfaceFit';
import { LightShadows, lightMaterials, MAX_LIGHT_SHADOWS } from './lighting';
import { withCut } from './cutout';
import PointCover from './pointCover';
import { stackOf, TRACKS, isEffect } from '../model/stack';
import { ownsKey } from '../ui/keys';
import { drawnSpan, knotU } from './curveObject';
import { VideoPool } from './media';
import { GLASS_SHARED } from './glass';
import { FogPass } from './fog';
import Backdrop from './backdrop';
import {
    baseFrame, basePicture, frameProjection, frameQuad, matteCropOf, frameMaterial, placeLayer, unframe, blendsOver,
} from './videoFrame';
import {
    GradeShader, applyGradePass, MatteSnapPass, MatteTopShader, gradeMaterial, setPictureGrade,
} from './passes';
import { isLensFx, makeLensPass, applyLensPass } from './lensFx';
import QuadTreeFx from '../../quadtree/engine/threeFx';
import { SceneGBuffer, LinesRunner } from './linesFx';
import SortFx from './sortFx';
import BlobFx from './blobFx';
import { BLOB_DEFAULTS } from '../../../lib/blobTracker';
import { setReactSeed } from '../../../lib/audioScene';
import { quadAspect } from '../../../lib/scanAssets/props';

// Effects that run on a picture (the program's or one track's) in compose, not as composer passes.
// They run in effect order, each on the picture the ones before it left.
const PICTURE_FX = new Set(['quadtree', 'pixelsort', 'blobs', 'lines']);
const NOT_PASSES = PICTURE_FX;
const PICTURE_KIND = {
    quadtree: 'qt', pixelsort: 'sort', blobs: 'blobs', lines: 'lines',
};

// The colour each effect works in. The frame is drawn in linear light; the
// glows, picture effects and 2D objects work on it that way, the grade,
// haze, grain and flare on display colour (sRGB), as they were made to;
// lens distortion, chromatic aberration and motion blur only move the
// picture about, so they take it as it comes. The stack turns the frame
// from one to the other only where the next thing in it wants the other.
const DISPLAY_FX = new Set(['grade', 'haze', 'grain', 'flare']);
const spaceOf = (type) => (DISPLAY_FX.has(type) ? 'display' : 'any');

// Display colour (sRGB) back to linear: the gamma pass undone.
const UngammaShader = {
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            vec3 v = max(c.rgb, vec3(0.0));
            gl_FragColor = vec4(mix(pow((v + 0.055) / 1.055, vec3(2.4)), v / 12.92, vec3(lessThanEqual(v, vec3(0.04045)))), c.a);
        }`,
};

// A 2D object over the frame: its own picture (drawn alone, premultiplied)
// laid over the stack so far with its blend, held off the mattes it is
// held off. Difference is the real one here, |B - A| (a blend unit can only
// manage exclusion). Video layers use it too, with overlay, soft light,
// lighten and darken (engine/videoFrame.js TRACK_BLENDS).
const FLAT_FRAG = /* glsl */`
uniform sampler2D tBase;
uniform sampler2D tLayer;
uniform sampler2D tMask;
uniform float hasMask;
uniform int mode;
varying vec2 vUv;
void main() {
    vec4 b = texture2D(tBase, vUv);
    vec4 l = texture2D(tLayer, vUv);
    l *= hasMask > 0.5 ? 1.0 - smoothstep(0.02, 0.35, texture2D(tMask, vUv).r) : 1.0;
    vec3 c;
    // The layer's own colour (not premultiplied), for the modes that need it.
    vec3 lu = l.rgb / max(l.a, 1e-4);
    vec3 bc = clamp(b.rgb, 0.0, 1.0);
    if (mode == 1) c = b.rgb * (1.0 - l.rgb) + l.rgb;
    else if (mode == 2) c = l.rgb * b.rgb + b.rgb * (1.0 - l.a);
    else if (mode == 3) c = b.rgb + l.rgb;
    else if (mode == 4) c = b.rgb * (1.0 - l.a) + abs(b.rgb * l.a - l.rgb);
    else if (mode == 5) {
        vec3 o = mix(2.0 * bc * lu, 1.0 - 2.0 * (1.0 - bc) * (1.0 - lu), step(0.5, bc));
        c = mix(b.rgb, o, l.a);
    } else if (mode == 6) {
        vec3 d = mix(((16.0 * bc - 12.0) * bc + 4.0) * bc, sqrt(bc), step(0.25, bc));
        vec3 o = mix(bc - (1.0 - 2.0 * lu) * bc * (1.0 - bc), bc + (2.0 * lu - 1.0) * (d - bc), step(0.5, lu));
        c = mix(b.rgb, o, l.a);
    } else if (mode == 7) c = mix(b.rgb, max(b.rgb, lu), l.a);
    else if (mode == 8) c = mix(b.rgb, min(b.rgb, lu), l.a);
    else c = b.rgb * (1.0 - l.a) + l.rgb;
    gl_FragColor = vec4(c, b.a);
}`;
const FLAT_MODES = {
    normal: 0, screen: 1, multiply: 2, add: 3, difference: 4, overlay: 5, softLight: 6, lighten: 7, darken: 8,
};
// The 2D laid so far, as coverage (what stops the points' glow).
const FLAT_ALPHA_FRAG = /* glsl */`
uniform sampler2D tLayer;
uniform sampler2D tMask;
uniform float hasMask;
varying vec2 vUv;
void main() {
    float a = texture2D(tLayer, vUv).a;
    a *= hasMask > 0.5 ? 1.0 - smoothstep(0.02, 0.35, texture2D(tMask, vUv).r) : 1.0;
    gl_FragColor = vec4(a);
}`;

// A window's picture laid flat: its patch drawn in its own UV space, each
// point reading the composite where the camera sees that point of the
// window. Clip coordinates are linear across each triangle in UV space, so
// dividing per fragment is exact perspective.
const UNWARP_VERT = /* glsl */`
varying vec4 vClip;
void main() {
    vClip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;
const UNWARP_FRAG = /* glsl */`
uniform sampler2D tComp;
varying vec4 vClip;
void main() {
    if (vClip.w <= 0.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    vec2 s = vClip.xy / vClip.w * 0.5 + 0.5;
    if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    gl_FragColor = vec4(texture2D(tComp, s).rgb, 1.0);
}`;

const D2R = Math.PI / 180;

/**
 * Lens distortion's warp (lensFx.js DISTORT_FRAG's warp, its middle
 * channel), from its uniforms: the point of the drawn picture (u, v, v up)
 * that shows at the screen's (u, v).
 */
function lensWarp(U, u, v) {
    const a = U.aspect.value;
    const c = U.centre.value;
    const k1 = U.k1.value;
    const k2 = U.k2.value;
    const dx = (u - c.x) * a;
    const dy = v - c.y;
    const n = 0.5 * Math.hypot(a, 1);
    const r2 = (dx * dx + dy * dy) / (n * n);
    const f = 1 + k1 * r2 + k2 * r2 * r2;
    const s = U.zoom.value * (U.fill.value > 0.5 ? Math.max(1 + k1 + k2, 1) : 1);
    return [c.x + (dx * f) / s / a, c.y + (dy * f) / s];
}

// The helpers (gizmo, corner markers, guides), drawn on their own, bent by
// the same lens distortions as the picture under them (lensWarp, each in
// turn, outermost first) and laid over it, so they sit on what they hold.
const MAX_BENDS = 4;
const BEND_FRAG = /* glsl */`
uniform sampler2D tOverlay;
uniform int count;
uniform float k1[${MAX_BENDS}], k2[${MAX_BENDS}], scale[${MAX_BENDS}], edge[${MAX_BENDS}], aspect;
uniform vec2 centre[${MAX_BENDS}];
varying vec2 vUv;
vec3 toSrgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
void main() {
    vec2 uv = vUv;
    for (int i = 0; i < ${MAX_BENDS}; i++) {
        if (i >= count) break;
        vec2 d = (uv - centre[i]) * vec2(aspect, 1.0);
        vec2 rn = d / (0.5 * length(vec2(aspect, 1.0)));
        float r2 = dot(rn, rn);
        float f = 1.0 + k1[i] * r2 + k2[i] * r2 * r2;
        uv = centre[i] + (d * f / scale[i]) / vec2(aspect, 1.0);
        if (edge[i] > 1.5) uv = 1.0 - abs(1.0 - mod(uv, 2.0));
        else if (edge[i] > 0.5) uv = clamp(uv, 0.0, 1.0);
        else if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) discard;
    }
    // Drawn into a linear target, premultiplied: to the screen's sRGB.
    vec4 c = texture2D(tOverlay, uv);
    if (c.a <= 0.0) discard;
    gl_FragColor = vec4(toSrgb(c.rgb / c.a) * c.a, c.a);
}`;

function makeOverlayBend() {
    const zeros = () => new Array(MAX_BENDS).fill(0);
    const mat = new THREE.ShaderMaterial({
        uniforms: {
            tOverlay: { value: null },
            count: { value: 0 },
            k1: { value: zeros() },
            k2: { value: zeros() },
            scale: { value: zeros().map(() => 1) },
            edge: { value: zeros() },
            aspect: { value: 1 },
            centre: { value: Array.from({ length: MAX_BENDS }, () => new THREE.Vector2(0.5, 0.5)) },
        },
        vertexShader: 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: BEND_FRAG,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    return new FullScreenQuad(mat);
}

const OVERLAY_ONLY = 1 << LAYER.OVERLAY;

// The sun's shadow is split across several shadow maps, one per thing that
// casts (see placeSun), so each map's texels fit that one thing and the
// softness doesn't depend on how many there are. The first map belongs to
// the sun itself; the rest to unlit copies of it (black, so they add no
// light). Three shades each light by its own map only, so lit surfaces are
// patched to darken the sun by all of them. Shadow catchers (ShadowMaterial)
// already multiply every map. Nothing else in the site has more than one
// shadowed directional light, which is what the patch keys on.
export const MAX_SHADOW_MAPS = 4;
const SHADOW_LAYER0 = 24; // object layers 24.. mark which map a caster draws into
// Object layer 23 marks what casts shadows now (its object visible and set to cast): what the Lights' shadow cameras see.
const LIGHT_CAST_BIT = 1 << 23;

/**
 * Where an object's shadow comes from, in the world: the box around just
 * the parts that are shown and cast. Three's own (Box3.expandByObject)
 * takes hidden parts too (a model's depth copies, wire and points, laid by
 * at its origin until shown) and a skinned mesh's box from whatever pose
 * it first stood in, so a model's map sat off to one side of him and cut
 * his shadow short. A skinned mesh is measured in its pose now.
 */
const _part = new THREE.Box3();
function casterBox(object, box) {
    const walk = (o) => {
        if (!o.visible) return;
        if (o.castShadow && (o.isMesh || o.isLine || o.isPoints) && o.geometry?.getAttribute('position')) {
            if (o.isSkinnedMesh) {
                o.computeBoundingBox();
                _part.copy(o.boundingBox);
            } else {
                const g = o.geometry;
                const v = g.getAttribute('position').version;
                if (!g.boundingBox || g.userData.casterBoxVersion !== v) {
                    g.computeBoundingBox();
                    g.userData.casterBoxVersion = v;
                }
                _part.copy(g.boundingBox);
            }
            if (!_part.isEmpty()) box.union(_part.applyMatrix4(o.matrixWorld));
        }
        o.children.forEach(walk);
    };
    object.updateWorldMatrix(true, true);
    walk(object);
    return box;
}
(() => {
    const chunk = THREE.ShaderChunk.lights_fragment_begin;
    if (chunk.includes('sunShadowAll')) return;
    const decl = `	DirectionalLightShadow directionalLightShadow;
	#endif
`;
    const each = '		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
    if (!chunk.includes(decl) || !chunk.includes(each)) {
        console.warn('Compositor: three changed lights_fragment_begin; lit surfaces show only the first shadow map');
        return;
    }
    THREE.ShaderChunk.lights_fragment_begin = chunk
        .replace(decl, `${decl}
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
	float sunShadowAll = 1.0;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		directionalLightShadow = directionalLightShadows[ i ];
		sunShadowAll *= receiveShadow ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
	}
	#pragma unroll_loop_end
	#endif
`)
        .replace(each, `		#if NUM_DIR_LIGHT_SHADOWS > 1
		directLight.color *= ( UNROLLED_LOOP_INDEX == 0 ) ? sunShadowAll : 1.0;
		#else
${each}
		#endif`);
})();

/**
 * A camera object's pose at `t`: its recorded path, or its placement; or,
 * for a camera whose pose comes from the take's solve (`source: 'solve'`),
 * the solve's at this moment of the take, `solve` (from Engine.solveView),
 * lens and all. Without a solve to follow it keeps its own.
 */
export function cameraPoseAt(obj, p, t, solve = null) {
    if (p.source === 'solve' && solve) {
        return {
            pos: solve.pos.clone(), quat: solve.quat.clone(), fov: solve.fov, intr: solve.intr, solve: true, ortho: false, height: 4,
        };
    }
    const path = obj.extra?.path;
    if (p.usePath !== false && path && path.length) {
        let i = 0;
        while (i < path.length - 1 && path[i + 1].t <= t) i++;
        const a = path[i];
        const b = path[Math.min(path.length - 1, i + 1)];
        const pos = new THREE.Vector3().fromArray(a.p);
        const quat = new THREE.Quaternion().fromArray(a.q);
        if (b !== a && t > a.t) {
            const f = Math.min(1, (t - a.t) / Math.max(1e-6, b.t - a.t));
            pos.lerp(new THREE.Vector3().fromArray(b.p), f);
            quat.slerp(new THREE.Quaternion().fromArray(b.q), f);
        }
        return { pos, quat, fov: a.fov ?? p.fov, ...projectionOf(p) };
    }
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rotX * D2R, p.rotY * D2R, p.rotZ * D2R, 'YXZ'));
    return { pos: new THREE.Vector3(p.posX, p.posY, p.posZ), quat, fov: p.fov, ...projectionOf(p) };
}

/**
 * The vertical field of view (degrees) a solve's lens shows at an output of
 * `aspect`, covering it as applyIntrinsics does: a wider output crops the
 * frame's top and bottom.
 */
function coverFov(intr, aspect) {
    const src = intr.width / intr.height;
    const k = aspect > src ? src / aspect : 1;
    return 2 * Math.atan((intr.height / (2 * intr.fy)) * k) / D2R;
}

/**
 * Between two views, `x` of the way (0 is `a`, 1 is `b`): position along a
 * line, rotation along the shortest arc, and the lens as a zoom would (the
 * view's size, tan of half the field, geometrically). A perspective and an
 * orthographic view can't be mixed, so between those it cuts at halfway.
 */
function blendViews(a, b, x, aspect) {
    if (a.ortho !== b.ortho) return x < 0.5 ? a : b;
    const pos = a.pos.clone().lerp(b.pos, x);
    const quat = a.quat.clone().slerp(b.quat, x);
    if (a.ortho) return { pos, quat, ortho: true, height: a.height * (b.height / a.height) ** x };
    const fa = a.intr ? coverFov(a.intr, aspect) : a.fov;
    const fb = b.intr ? coverFov(b.intr, aspect) : b.fov;
    const ta = Math.tan((fa * D2R) / 2);
    const tb = Math.tan((fb * D2R) / 2);
    const fov = 2 * Math.atan(ta * (tb / ta) ** x) / D2R;
    return { pos, quat, fov, ortho: false, height: 4 };
}

/** Whether a camera object draws orthographically, and how much it sees top to bottom. */
const projectionOf = (p) => ({ ortho: p.projection === 'orthographic', height: Math.max(1e-3, p.orthoHeight ?? 4) });

/** Frame an orthographic camera `height` tall at `aspect`. */
function setOrtho(cam, height, aspect, near, far) {
    const h = height / 2;
    cam.left = -h * aspect;
    cam.right = h * aspect;
    cam.top = h;
    cam.bottom = -h;
    cam.near = near;
    cam.far = far;
    cam.zoom = 1;
    cam.updateProjectionMatrix();
}

// ---- Scene views, kept in this browser ------------------------------------------

const VIEWS_KEY = 'compositor.sceneViews.v1';
const MAX_VIEWS = 300;

/** The views kept for scenes (sceneId -> view), or none if storage is unavailable. */
function loadViews() {
    try {
        const raw = window.localStorage.getItem(VIEWS_KEY);
        const obj = raw ? JSON.parse(raw) : null;
        return new Map(obj && typeof obj === 'object' ? Object.entries(obj) : []);
    } catch (e) {
        return new Map();
    }
}

function saveViews(views) {
    try {
        let entries = Array.from(views.entries());
        if (entries.length > MAX_VIEWS) {
            entries = entries.sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, MAX_VIEWS);
            views.clear();
            entries.forEach(([k, v]) => views.set(k, v));
        }
        window.localStorage.setItem(VIEWS_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (e) {
        // Private browsing, or storage full: views last as long as the page.
    }
}

// A track's picture after the post effects aimed at it (Engine.runTrackPost),
// premultiplied: P over where the track is, less what the effects made of
// nothing where it isn't (Z), its own coverage (A's alpha) as alpha.
const TRACK_POST_FRAG = /* glsl */`
uniform sampler2D tP, tA, tZ;
uniform float hasZ, opacity;
varying vec2 vUv;
void main() {
    float a = texture2D(tA, vUv).a;
    vec3 c = texture2D(tP, vUv).rgb;
    if (hasZ > 0.5) c -= (1.0 - a) * texture2D(tZ, vUv).rgb;
    gl_FragColor = vec4(max(c, 0.0), a) * opacity;
}`;

// Post effects that make something of black (a grade's lift, haze, grain):
// on a track, that is taken back out where the track isn't.
const MAKES_LIGHT = new Set(['grade', 'haze', 'grain']);

export default class Engine {
    constructor() {
        this.project = null;
        this.mode = 'preview';
        this.editView = { through: false, showHidden: false, frustums: true }; // setEditView
        this.selectedId = null;
        this.analysis = { music: null, spectrum: null, spectrumAt: () => null };
        this.library = () => ({ assets: [] });
        this.scenes = new Map(); // scene id -> { root, rig, adapters, take }
        this.activeSceneId = null;
        this.listeners = {
            edit: new Set(), pick: new Set(), change: new Set(), cornerPick: new Set(), corners: new Set(),
            meshEdit: new Set(), meshEditExit: new Set(), strandPick: new Set(),
        };
        this.size = new THREE.Vector2(1, 1);
        this.outputAspect = 4 / 3;
        this.ss = 1;
        this.exporting = false;
        this.lastTime = 0;
        this.keys = {};
        this.flySpeed = 1.5;
        this.recording = null;
        this.status = '';
        // Quad tree effects and windows, each with its own runner, by id.
        this.qtFx = new Map();
        // Pixel sort effects, likewise.
        this.sortFx = new Map();
        // Quad tree and pixel sort effects on now, in effect order: { obj, p, kind, target }.
        this.pictureFx = [];
        this.drawNo = 0;
        // Blob Tracker effects, by id, and those on now: { obj, p, fx, target }.
        this.blobFx = new Map();
        this.blobActive = [];
        // Lines effects and manifolds' own lines, each with its runner, by id;
        // the manifolds with lines on now; the 3D's G-buffer they read.
        this.linesFx = new Map();
        this.objectLines = [];
        this.gbuffer = null;
    }

    on(kind, fn) {
        this.listeners[kind].add(fn);
        return () => this.listeners[kind].delete(fn);
    }

    emit(kind, ...args) { this.listeners[kind].forEach((fn) => fn(...args)); }

    // ---- Setup -----------------------------------------------------------------

    mount(el) {
        this.el = el;
        const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.autoClear = false;
        // A stencil clear clears only the bits the write mask lets through,
        // and three leaves the mask as the last material drawn set it: after
        // a catcher (catchOnce), its one bit. Cleared that way, the other
        // catcher's bit would stay set into the next frame and keep it out.
        const clear = renderer.clear.bind(renderer);
        renderer.clear = (color = true, depth = true, stencil = true) => {
            if (stencil) renderer.state.buffers.stencil.setMask(0xff);
            clear(color, depth, stencil);
        };
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        renderer.shadowMap.autoUpdate = false;
        // Three draws a caster into the shadow maps only if the camera being
        // rendered sees its layer. The maps are refreshed by whichever pass
        // comes first, and that can see only part of the frame: with stand-in
        // shapes it is the scan on its own (renderLayer), so the maps held
        // nothing and no shadows landed anywhere. So each map is drawn on its
        // own, through a camera that sees just that map's casters (placeSun
        // marks them, in front of the footage or behind it, with the map's
        // layer bit, which is also its shadow camera's mask). Seen through
        // the frame's camera, every caster landed in every map: where maps
        // overlapped a shadow was laid twice, darker, with each map's
        // stair-steps along its edge, and cut off in a straight line where
        // a map ended.
        const shadows = renderer.shadowMap;
        const drawShadows = shadows.render;
        const shadowView = new THREE.Camera();
        shadows.render = (lights, scene) => {
            if (!shadows.enabled || (!shadows.autoUpdate && !shadows.needsUpdate)) return;
            const draw = (l) => {
                shadowView.layers.mask = l.shadow.camera.layers.mask;
                shadows.needsUpdate = true;
                drawShadows.call(shadows, [l], scene, shadowView);
            };
            lights.forEach(draw);
            // And those of the scene's Lights and emitters, which aren't lights of three's (lighting.js).
            if (scene === this.scene) this.lightShadows?.render(draw);
            shadows.needsUpdate = false;
        };
        renderer.domElement.style.display = 'block';
        // The canvas sits in a box exactly its size, so overlays (the roto
        // editor's) can be laid over the picture and nothing else.
        this.stage = document.createElement('div');
        this.stage.style.position = 'absolute';
        this.stage.appendChild(renderer.domElement);
        el.appendChild(this.stage);
        this.renderer = renderer;

        const scene = new THREE.Scene();
        this.scene = scene;
        const ambient = new THREE.AmbientLight(0xffffff, 0.55);
        const sun = new THREE.DirectionalLight(0xffffff, 1.1);
        // Thin curves and small points need fine texels; as fine as the GPU allows, up to 4096.
        const mapSize = Math.min(4096, renderer.capabilities.maxTextureSize || 2048);
        sun.shadow.mapSize.set(mapSize, mapSize);
        this.maxShadowSize = mapSize;
        sun.shadow.bias = -0.0004;
        sun.shadow.normalBias = 0.015;
        // Things drawn behind the footage cast shadows too (the shadow camera sees only layer 0 by default).
        sun.shadow.camera.layers.enable(LAYER.BEHIND);
        const fill = new THREE.DirectionalLight(0xffffff, 0.35);
        fill.position.set(-2, -1, -2);
        [ambient, sun, fill].forEach((l) => { l.layers.enableAll(); scene.add(l); });
        scene.add(sun.target);
        Object.assign(this, { ambient, sun, fill });
        // The sun's shadow maps after the first (see MAX_SHADOW_MAPS), added
        // after it so three keeps the sun's map first.
        this.shadowSuns = [sun];
        for (let k = 1; k < MAX_SHADOW_MAPS; k++) {
            const l = new THREE.DirectionalLight(0x000000, 0);
            l.shadow.bias = sun.shadow.bias;
            l.shadow.normalBias = sun.shadow.normalBias;
            l.shadow.mapSize.set(mapSize, mapSize);
            l.layers.enableAll();
            scene.add(l);
            scene.add(l.target);
            this.shadowSuns.push(l);
        }
        this.casterBits = new Map(); // adapter id -> its shadow map's layer bit

        this.trackedCamera = new THREE.PerspectiveCamera(50, 4 / 3, 0.01, 100);
        this.objectCamera = new THREE.PerspectiveCamera(50, 4 / 3, 0.01, 500);
        this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
        this.freeCamera = new THREE.PerspectiveCamera(50, 4 / 3, 0.001, 1000);
        this.freeCamera.position.set(0, 0.5, 4);
        this.controls = new OrbitControls(this.freeCamera, renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.enabled = false;
        // Where the free camera was left in each scene (sceneId -> view), so
        // coming back to a scene comes back to that view; kept in this
        // browser, not the project. viewScene is the scene the camera's
        // view now belongs to.
        this.sceneViews = loadViews();
        this.viewScene = null;
        this.viewKept = { key: '', at: 0 };

        // The footage, and plain video layers over everything, as quads.
        this.bgScene = new THREE.Scene();
        this.bgCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), gradeMaterial({ transparent: true, depthWrite: false }));
        this.bgScene.add(this.bgQuad);
        // A depth take's Depth map: its depth, colour-mapped, over the footage.
        this.depthMap = new DepthMapLayer();
        this.bgScene.add(this.depthMap.mesh);
        // Whether float textures (the depth) can be sampled smoothly.
        this.floatLinear = renderer.extensions.has('OES_texture_float_linear');
        this.layerScene = new THREE.Scene();
        this.layerQuads = [];

        // Post. The composite goes into fxTarget when any effect is on.
        // With a stencil (catchOnce), which also makes its depth 24 bits:
        // depth alone is 16, which Firefox keeps, and at 16 bits a surface a
        // few metres off is only told apart from one a few centimetres
        // behind it (a stand-in laid over the scan's floor fights it in teeth).
        const fxTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, stencilBuffer: true });
        this.composer = new EffectComposer(renderer, fxTarget);
        // The passes are run by runStack, in the stack's order, not by the
        // composer (which only sizes them and keeps the two buffers). Each
        // Glow effect has its own passes; the rest one each. Gamma and its
        // undoing turn the frame between linear light and display colour.
        this.gamma = new ShaderPass(GammaCorrectionShader);
        this.ungamma = new ShaderPass(UngammaShader);
        this.composer.addPass(this.gamma);
        this.composer.addPass(this.ungamma);
        // A 2D object laid over the frame, and its coverage kept (runStack).
        const fsq = (frag, uniforms, extra = {}) => new FullScreenQuad(new THREE.ShaderMaterial({
            uniforms,
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
            fragmentShader: frag,
            depthTest: false,
            depthWrite: false,
            ...extra,
        }));
        this.flatQuad = fsq(FLAT_FRAG, {
            tBase: { value: null }, tLayer: { value: null }, tMask: { value: null }, hasMask: { value: 0 }, mode: { value: 0 },
        });
        this.flatAlphaQuad = fsq(FLAT_ALPHA_FRAG, { tLayer: { value: null }, tMask: { value: null }, hasMask: { value: 0 } }, {
            transparent: true,
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcColorFactor,
            blendSrcAlpha: THREE.OneFactor,
            blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        });
        // The finished frame onto the screen as it is (already display colour).
        this.copyQuad = fsq('uniform sampler2D tSrc; varying vec2 vUv; void main() { gl_FragColor = texture2D(tSrc, vUv); }', { tSrc: { value: null } });
        // A track's picture after the post effects aimed at it (runTrackPost),
        // laid premultiplied: its colour where the track is (and its light,
        // a glow's, where it isn't), its own coverage as alpha. What those
        // effects make of nothing (a grade's lift, grain) is taken back out
        // where the track isn't, so they stay on it.
        this.trackPostQuad = fsq(TRACK_POST_FRAG, {
            tP: { value: null }, tA: { value: null }, tZ: { value: null }, hasZ: { value: 0 }, opacity: { value: 1 },
        }, {
            transparent: true,
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.OneFactor,
            blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        });
        this.flatNow = new Map(); // the 2D objects drawn this frame: id -> { a, p }
        this.stackNow = []; // the stack as it runs this frame (applyEffects)
        // Mattes over the glows: the frame before them, laid back where a matte is.
        this.matteSnap = new MatteSnapPass();
        this.matteTop = new ShaderPass(MatteTopShader);
        this.matteSnap.enabled = false;
        this.matteTop.enabled = false;
        this.glowPasses = []; // [{ id, bloom, point }]
        this.postPasses = []; // [{ id, type, pass, space }]

        this.windows = new WindowCompositor(renderer);
        this.holdout = new HoldoutPass(renderer);
        // Where objects hidden behind the mattes on their own are hidden (withHidden).
        this.hideMask = new HoldoutPass(renderer);
        this.mattes = new MatteSet();

        // Editing furniture, on the overlay layer.
        this.helpers = new THREE.Group();
        scene.add(this.helpers);
        this.grid = new THREE.GridHelper(20, 40, 0x555555, 0x2a2a2a);
        this.grid.material.transparent = true;
        this.grid.material.opacity = 0.6;
        this.helpers.add(this.grid);
        this.sunHelper = new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 0.6, 0xffd34d, 0.12, 0.06);
        this.helpers.add(this.sunHelper);
        this.cameraHelpers = new Map();
        this.helpers.traverse((o) => o.layers.set(LAYER.OVERLAY));

        this.gizmo = new TransformControls(this.freeCamera, renderer.domElement);
        // Its handles are drawn bent with the picture (drawOverlayBent), so
        // the pointer is followed back through the lens to where they are.
        const pointer = this.gizmo._getPointer;
        this.gizmo._getPointer = (event) => {
            const q = this.unlensEvent(event);
            return q ? pointer({ button: event.button, clientX: q.x, clientY: q.y }) : { x: 9, y: 9, button: event.button };
        };
        this.gizmo.setSize(0.7);
        this.gizmo.enabled = false;
        this.gizmo.visible = false;
        scene.add(this.gizmo);
        // Drawn last, on the overlay layer, so effects never touch it. Its
        // raycaster only sees layer 0 by default, which would leave every
        // handle unclickable.
        this.gizmo.traverse((o) => o.layers.set(LAYER.OVERLAY));
        this.gizmo.getRaycaster().layers.enableAll();
        this.gizmo.addEventListener('dragging-changed', (e) => {
            this.controls.enabled = !e.value && !this.programView;
            this.dragging = e.value;
            // What it holds isn't reset from the project mid-drag (a spline's handle).
            if (this.gizmo.object) this.gizmo.object.userData.dragging = e.value;
            const ct = this.cornerTargetNow;
            if (e.value) {
                // Where the corners were as the drag began: every step of it,
                // the last included, is applied to these.
                this.cornerDrag = ct ? {
                    corners: ct.corners.map((c) => [...c]),
                    mid: ct.corners.reduce((a, c) => a.add(new THREE.Vector3().fromArray(c)), new THREE.Vector3()).multiplyScalar(1 / ct.corners.length),
                } : null;
                return;
            }
            this.commitGizmo(true);
            this.cornerDrag = null;
        });
        this.gizmo.addEventListener('objectChange', () => this.commitGizmo(false));
        this.cameraProxy = new THREE.Object3D();
        scene.add(this.cameraProxy);

        // Corner editing (windows, screens, the pulse plane and line, a
        // spline's points): a marker per corner plus one in the middle that
        // moves them all, the gizmo on a proxy standing where the picked one
        // is, and lines joining them. Markers are made as many as needed.
        this.cornerProxy = new THREE.Object3D();
        scene.add(this.cornerProxy);
        this.cornerHandles = new THREE.Group();
        this.cornerGeo = new THREE.OctahedronGeometry(1, 0);
        this.cornerMarkers = [];
        this.cornerMid = this.makeMarker();
        this.cornerHandles.visible = false;
        scene.add(this.cornerHandles);
        this.cornerGuide = new THREE.LineSegments(
            new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 3), 3)),
            new THREE.LineBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false }),
        );
        this.cornerGuide.layers.set(LAYER.OVERLAY);
        // Its parent may be a placed object (a prop's screen, a spline), whose layers the frame resets: not this.
        this.cornerGuide.userData.handle = true;
        this.cornerGuide.frustumCulled = false;
        this.cornerGuide.renderOrder = 1000;
        this.cornerGuide.visible = false;
        scene.add(this.cornerGuide);

        this.cornerHandles.add(this.cornerMid);
        this.pool = new VideoPool((missing) => { this.dirty = true; if (missing) this.emit('change'); });

        // Mesh edit mode's tools and overlay (engine/meshEditor.js).
        this.meshEditor = new MeshEditor(this);
        this.meshEditor.mount(this.stage);
        // Geometry fitted to a depth take's real scene (engine/sceneFitTool.js).
        this.sceneFit = new SceneFitTool(this);
        this.sceneFit.mount(this.stage);

        this.onPointerDown = (e) => this.pick(e);
        // The viewport is never a source of text selection or native drags
        // (a stray selection would otherwise be dragged off as a clipping
        // instead of orbiting the camera).
        this.onNoDrag = (e) => e.preventDefault();
        this.onClearSelection = () => window.getSelection?.()?.removeAllRanges();
        el.addEventListener('dragstart', this.onNoDrag);
        el.addEventListener('selectstart', this.onNoDrag);
        el.addEventListener('pointerdown', this.onClearSelection, true);
        renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
        // Held keys, with when each last said so (its auto-repeat keeps that
        // fresh). A Mac sends no keyup for a key let go while ⌘ is down, so
        // ⌘S would otherwise leave S held and fly the camera backwards:
        // shortcuts are not flying, letting go of ⌘ or leaving the window
        // drops everything, and a key that has gone quiet is dropped too.
        this.onKey = (e) => {
            if (e.key === 'Meta' || e.key === 'Control') {
                if (e.type === 'keyup') this.keys = {};
                return;
            }
            if (e.type === 'keyup') { delete this.keys[e.code]; return; }
            // A key the tool used as a shortcut (S cutting a switch) is not flying.
            if (e.defaultPrevented) return;
            if (e.metaKey || e.ctrlKey || e.altKey) { this.keys = {}; return; }
            if (ownsKey(e)) return;
            // `repeating` once the OS has started auto-repeating it: only
            // then does going quiet mean it was let go.
            this.keys[e.code] = { at: performance.now(), repeating: !!e.repeat || !!this.keys[e.code] };
        };
        this.dropKeys = () => { this.keys = {}; };
        window.addEventListener('keydown', this.onKey);
        window.addEventListener('keyup', this.onKey);
        window.addEventListener('blur', this.dropKeys);
        document.addEventListener('visibilitychange', this.dropKeys);
        this.resizeObserver = new ResizeObserver(() => this.fit());
        this.resizeObserver.observe(el);
        this.fit();
    }

    /** A corner marker: on top of everything, on the overlay. */
    makeMarker() {
        const m = new THREE.Mesh(this.cornerGeo, new THREE.MeshBasicMaterial({
            color: 0xffffff, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9, toneMapped: false,
        }));
        m.layers.set(LAYER.OVERLAY);
        m.renderOrder = 1001;
        m.userData.handle = true;
        return m;
    }

    /** The handle that moves all of the target's corners at once. */
    allHandle(target) { return target?.kind === 'spline' || target?.kind === 'manifold' ? ALL_POINTS : 4; }

    dispose() {
        this.resizeObserver?.disconnect();
        window.removeEventListener('keydown', this.onKey);
        window.removeEventListener('keyup', this.onKey);
        window.removeEventListener('blur', this.dropKeys);
        document.removeEventListener('visibilitychange', this.dropKeys);
        this.renderer?.domElement.removeEventListener('pointerdown', this.onPointerDown);
        this.meshEditor?.dispose();
        this.sceneFit?.dispose();
        this.scenes.forEach((s) => this.dropScene(s));
        this.scenes.clear();
        this.pool?.dispose();
        this.gizmo?.detach();
        this.gizmo?.dispose();
        this.rememberView();
        this.matteSnap?.dispose();
        this.matteTop?.dispose?.();
        this.controls?.dispose();
        this.windows?.dispose();
        this.holdout?.dispose();
        this.hideMask?.dispose();
        this.overMatteRT?.dispose();
        this.atDepthRT?.dispose();
        this.depthOnly?.dispose();
        this.emission?.dispose();
        this.lightShadows?.dispose();
        this.atDepthQuad?.dispose();
        this.mapCutQuad?.dispose();
        this.underMapRT?.dispose();
        this.layerRT?.dispose();
        this.flatAlphaRT?.dispose();
        this.flatQuad?.material.dispose();
        this.flatAlphaQuad?.material.dispose();
        this.copyQuad?.material.dispose();
        this.pointCoverFx?.dispose();
        this.footRT?.dispose();
        this.scanDepthRT?.dispose();
        this.frontRT?.dispose();
        this.preRT?.dispose();
        this.scanDepthCutRT?.dispose();
        this.blackTex?.dispose();
        this.mattes?.dispose();
        this.matteSets?.forEach((m) => m.dispose());
        this.subRTs?.forEach((rt) => rt?.dispose());
        this.backRTs?.forEach((rt) => rt.dispose());
        this.composer?.dispose();
        this.glowPasses?.forEach((g) => { g.bloom.dispose(); g.point.dispose(); });
        this.postPasses?.forEach(({ pass }) => pass.dispose?.());
        this.qtFx?.forEach((fx) => fx.dispose());
        this.qtFx?.clear();
        this.sortFx?.forEach((fx) => fx.dispose());
        this.sortFx?.clear();
        this.blobFx?.forEach((fx) => fx.dispose());
        this.winBlobs?.forEach((e) => { e.fx.dispose(); e.over.dispose(); e.crop?.dispose(); });
        this.blobFx?.clear();
        this.linesFx?.forEach((fx) => fx.dispose());
        this.linesFx?.clear();
        this.gbuffer?.dispose();
        this.soloLayer?.quad.material.dispose();
        this.trackRT?.dispose();
        this.glassBgRT?.dispose();
        this.fogRT?.dispose();
        this.fogPass?.dispose();
        this.bgWorld?.dispose();
        this.bgWorlds?.forEach((b) => { if (b !== this.bgWorld) b.dispose(); });
        this.unwarp?.targets.forEach((rt) => rt.dispose());
        this.unwarp?.mat.dispose();
        this.renderer?.dispose();
        this.stage?.remove();
    }

    /**
     * The shape the canvas takes: the output's; while rotoscoping, the
     * take's as it is; orbiting or editing (the free camera) a take, its own
     * resolution's, unless the edit view asks for the output's shape.
     */
    viewAspect() {
        if (this.roto?.on && this.roto.aspect) return this.roto.aspect;
        if (!this.programView && this.takeAspect && !this.editView?.outputShape) return this.takeAspect;
        return this.outputAspect;
    }

    /** Size the canvas to the largest box of its shape (viewAspect) that fits the mount. */
    fit() {
        if (!this.el || !this.renderer || this.exporting) return;
        const W = this.el.clientWidth;
        const H = this.el.clientHeight;
        if (!W || !H) return;
        const aspect = this.viewAspect();
        this.fittedAspect = aspect;
        let w = W;
        let h = w / aspect;
        if (h > H) { h = H; w = h * aspect; }
        w = Math.max(2, Math.round(w));
        h = Math.max(2, Math.round(h));
        // In the output's shape the canvas draws at the output's own size,
        // scaled to fit, so what is previewed is drawn at the pixels the
        // export draws: blurs, glows and thin lines come out as previewed.
        // Otherwise (a take's own shape, rotoscoping) at the screen's.
        const out = this.project?.output;
        const outShaped = !this.roto?.on && out?.width > 1 && out?.height > 1 && Math.abs(aspect - this.outputAspect) < 1e-4;
        const c = this.renderer.domElement;
        if (outShaped) {
            this.renderer.setPixelRatio(1);
            this.renderer.setSize(Math.round(out.width), Math.round(out.height), false);
            c.style.width = `${w}px`;
            c.style.height = `${h}px`;
        } else {
            this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
            this.renderer.setSize(w, h, true);
        }
        // Drawing pixels to a CSS pixel, for furniture drawn a fixed size on screen.
        this.displayRatio = c.width / Math.max(1, w);
        this.fittedSize = `${w}x${h}|${c.width}x${c.height}`;
        Object.assign(this.stage.style, {
            left: `${Math.round((W - w) / 2)}px`, top: `${Math.round((H - h) / 2)}px`, width: `${w}px`, height: `${h}px`,
        });
        this.dirty = true;
    }

    // ---- State from the host ------------------------------------------------------

    /** Roto mode: `{ on, plain, aspect }`. Plain draws the footage and nothing else. */
    setRoto(roto) {
        const was = this.roto?.on ? this.roto.aspect : null;
        this.roto = roto;
        if ((roto?.on ? roto.aspect : null) !== was) this.fit();
        this.dirty = true;
    }

    /** Mesh edit mode: `{ on, sceneId }`, the scene whose scan is being edited. */
    setMeshEdit(edit) {
        this.meshEdit = edit;
        this.dirty = true;
    }

    /** Where to read every scan's mesh edits from: `() => ({ [fingerprint]: { doc } })`. */
    setMeshEdits(fn) { this.meshEdits = fn; this.dirty = true; }

    /** Corner editing: `{ objectId, handle, strand }` (0-3 a corner, 4 all of them; a Manifold's strand whose points), or null. */
    setCornerEdit(edit) {
        this.cornerEdit = edit;
        this.dirty = true;
    }

    setMode(mode) {
        this.mode = mode;
        this.controls.enabled = !this.programView;
        if (mode !== 'preview') this.viewActive();
        this.dirty = true;
    }

    /**
     * Edit mode's view: `through` the program camera (the clip's, as the
     * preview has it, footage and all) instead of the free one, `showHidden`
     * objects (drawn, and picked, as if Visible), and the camera `frustums`.
     */
    setEditView(view) {
        this.editView = { ...this.editView, ...view };
        this.controls.enabled = !this.programView;
        this.dirty = true;
    }

    /** Looking through the program camera: preview, or edit mode looking through it. */
    get programView() {
        return this.mode === 'preview' || (this.mode === 'edit' && !!this.editView?.through);
    }

    /** The free camera's view now: where it is, what it orbits, its lens and fly speed. */
    currentView() {
        const r = (v) => Math.round(v * 1e5) / 1e5;
        return {
            p: this.freeCamera.position.toArray().map(r),
            t: this.controls.target.toArray().map(r),
            fov: this.freeCamera.fov,
            fly: this.flySpeed,
            at: Date.now(),
        };
    }

    /** Keep the free camera's view as scene `id`'s (if the view is that scene's). */
    rememberView(id = this.activeSceneId) {
        if (!id || this.viewScene !== id) return;
        this.sceneViews.set(id, this.currentView());
        saveViews(this.sceneViews);
    }

    /** Put the free camera back where it was left in scene `id`; false if it never was. */
    restoreView(id) {
        const v = id && this.sceneViews.get(id);
        if (!v || !Array.isArray(v.p) || !Array.isArray(v.t)) return false;
        this.freeCamera.position.fromArray(v.p);
        this.controls.target.fromArray(v.t);
        if (Number.isFinite(v.fov) && v.fov !== this.freeCamera.fov) {
            this.freeCamera.fov = v.fov;
            this.freeCamera.updateProjectionMatrix();
        }
        if (Number.isFinite(v.fly)) this.flySpeed = v.fly;
        this.controls.update();
        this.framed = true;
        this.viewScene = id;
        return true;
    }

    /** The active scene's view on the free camera: where it was left, else (editing) framed on its scan. */
    viewActive() {
        const id = this.activeSceneId;
        if (!id || this.viewScene === id) return;
        if (this.restoreView(id)) return;
        if (this.mode !== 'preview') this.frameActive();
    }

    /**
     * Select object `id` (or none). The scene it is in (or `sceneId`, a 3D
     * clip's, picked on the timeline) is the one the free camera then shows
     * (renderAt), until something in another scene is picked.
     */
    setSelection(id, sceneId = null) {
        this.selectedId = id;
        const s = sceneId || (id && this.project?.objects.find((o) => o.id === id)?.sceneId);
        if (s) this.pickedScene = s;
        this.dirty = true;
    }

    setAnalysis(a) {
        this.analysis = a || { music: null, spectrum: null, spectrumAt: () => null };
        this.dirty = true;
    }

    setLibrary(fn) { this.library = fn; }

    /** Where to read each take's scan colour correction from: `() => ({ take: look })`. */
    setLooks(fn) { this.looks = fn; this.dirty = true; }

    setGizmoMode(m) {
        this.userGizmoMode = m;
        this.dirty = true;
    }

    /**
     * The colour on screen at a client point, as it is without the grade of
     * `owner` (an object's or a track's id): the colour as that grade takes
     * it in, which is what its colour isolation keys on. [r, g, b] from 0 to
     * 1 as displayed, averaged over a few pixels; null off the canvas.
     */
    pickColor(clientX, clientY, owner = null) {
        const r = this.renderer;
        if (!r || !this.project) return null;
        const rect = r.domElement.getBoundingClientRect();
        const fx = (clientX - rect.left) / Math.max(1, rect.width);
        const fy = (clientY - rect.top) / Math.max(1, rect.height);
        if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
        this.gradeBypass = owner;
        try {
            this.renderAt(this.lastTime || 0, { dt: 0, playing: !!this.lastPlaying });
        } finally {
            this.gradeBypass = null;
        }
        const gl = r.getContext();
        const w = gl.drawingBufferWidth;
        const h = gl.drawingBufferHeight;
        const R = 2;
        const x0 = Math.max(0, Math.min(w - 1, Math.round(fx * (w - 1))) - R);
        const y0 = Math.max(0, Math.min(h - 1, Math.round((1 - fy) * (h - 1))) - R);
        const ww = Math.min(w - x0, 2 * R + 1);
        const hh = Math.min(h - y0, 2 * R + 1);
        const buf = new Uint8Array(ww * hh * 4);
        r.setRenderTarget(null);
        gl.readPixels(x0, y0, ww, hh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        const sum = [0, 0, 0];
        for (let i = 0; i < ww * hh; i++) for (let c = 0; c < 3; c++) sum[c] += buf[i * 4 + c];
        this.dirty = true;
        return sum.map((v) => v / (ww * hh * 255));
    }

    setProject(project) {
        this.project = project;
        const out = project.output || {};
        const aspect = (out.width || 4) / (out.height || 3);
        const outKey = `${out.width}x${out.height}`;
        if (Math.abs(aspect - this.outputAspect) > 1e-4 || outKey !== this.outputKey) {
            this.outputAspect = aspect;
            this.outputKey = outKey;
            this.fit();
        }
        // Scenes: make what is new, drop what is gone.
        const wanted = new Set(project.scenes.map((s) => s.id));
        this.scenes.forEach((s, id) => { if (!wanted.has(id)) { this.dropScene(s); this.scenes.delete(id); } });
        project.scenes.forEach((sc) => {
            if (this.scenes.has(sc.id)) return;
            const root = new THREE.Group();
            root.visible = false;
            this.scene.add(root);
            const s = { id: sc.id, root, adapters: new Map(), take: sc.take, rig: null };
            const changed = () => { this.dirty = true; this.emit('change'); };
            if (sc.take) s.rig = sc.kind === 'depth' ? new DepthRig(sc.take, root, changed) : new TakeRig(sc.take, root, changed);
            this.scenes.set(sc.id, s);
        });
        // Objects: adapters for the placed ones.
        const byScene = new Map();
        project.objects.forEach((o) => {
            if (!o.sceneId) return;
            if (!byScene.has(o.sceneId)) byScene.set(o.sceneId, []);
            byScene.get(o.sceneId).push(o);
        });
        this.scenes.forEach((s, id) => {
            const objs = byScene.get(id) || [];
            const ids = new Set(objs.map((o) => o.id));
            s.adapters.forEach((a, oid) => {
                if (ids.has(oid)) return;
                if (this.gizmo.object && (this.gizmo.object === a.object || this.gizmo.object === a.gizmoTarget)) this.gizmo.detach();
                a.dispose();
                a.anchor?.removeFromParent();
                s.adapters.delete(oid);
            });
            objs.forEach((o) => {
                if (s.adapters.has(o.id)) return;
                const a = makeAdapter(o, s.root, { library: () => this.library(), changed: () => { this.dirty = true; this.emit('change'); }, rig: () => s.rig });
                if (a) s.adapters.set(o.id, a);
            });
        });
        // Media no longer used by any clip.
        const used = new Set(project.clips.map((c) => c.mediaId));
        Array.from(this.pool.items.keys()).forEach((id) => { if (!used.has(id)) this.pool.drop(id); });
        this.rebuildPost();
        this.dirty = true;
    }

    dropScene(s) {
        const world = this.bgWorlds?.get(s.id);
        if (world) {
            world.dispose();
            this.bgWorlds.delete(s.id);
            if (this.bgWorld === world) this.bgWorld = null;
        }
        s.rig?.glowCatcher?.material.dispose();
        s.adapters.forEach((a) => a.dispose());
        s.adapters.clear();
        s.rig?.dispose();
        s.root.removeFromParent();
    }

    rig(sceneId) { return this.scenes.get(sceneId)?.rig || null; }

    /** Media ids the pool could not find. */
    get missingMedia() { return this.pool ? this.pool.missing : new Set(); }

    // ---- Effects ----------------------------------------------------------------------

    rebuildPost() {
        const effects = this.project.objects.filter(isEffect);
        const key = effects.map((e) => `${e.id}:${e.type}`).join(',');
        if (key === this.postKey) return;
        this.postKey = key;
        const c = this.composer;
        [...c.passes].forEach((pass) => c.removePass(pass));
        this.glowPasses.forEach((g) => { g.bloom.dispose(); g.point.dispose(); });
        this.postPasses.forEach(({ pass }) => pass.dispose?.());
        c.addPass(this.matteSnap);
        this.glowPasses = effects.filter((e) => e.type === 'glow').map((e) => {
            const point = new PointGlowPass();
            const bloom = new RefBloomPass(new THREE.Vector2(1, 1), 0, 0.6, 0.5);
            point.enabled = false;
            bloom.enabled = false;
            c.addPass(point);
            c.addPass(bloom);
            return { id: e.id, point, bloom };
        });
        c.addPass(this.matteTop);
        c.addPass(this.gamma);
        c.addPass(this.ungamma);
        this.postPasses = effects.filter((e) => e.type !== 'glow' && !NOT_PASSES.has(e.type)).map((e) => {
            let pass;
            if (isLensFx(e.type)) pass = makeLensPass(e.type);
            else pass = new ShaderPass(e.type === 'grade' ? GradeShader : DreamHazeShader);
            c.addPass(pass);
            return {
                id: e.id, type: e.type, pass, space: spaceOf(e.type),
            };
        });
        // New passes size themselves from the composer at the next frame.
        this.composerSized = null;
    }

    /** Push the effects' parameters onto the passes; returns whether any pass runs. */
    applyEffects(frame, sub = false) {
        const fx = this.mode !== 'edit';
        const effects = this.project.objects.filter((o) => !o.sceneId);
        let any = false;
        // What a post effect works on: the program, or one video track's
        // picture alone ('none': a track no longer there; it then does nothing).
        const videoTracks = new Set(this.project.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
        const aimOf = (p) => {
            const t = p?.target || 'program';
            return t === 'program' || videoTracks.has(t) ? t : 'none';
        };
        this.glowPasses.forEach((g) => {
            const { id, bloom, point } = g;
            const obj = effects.find((o) => o.id === id);
            // Resolved, so a glow whose visibility follows a controller turns on and off with it.
            const glow = obj ? resolveObject(obj, frame) : null;
            g.target = aimOf(glow);
            const on = fx && !!glow && glow.visible !== false && g.target !== 'none';
            // Points only, or the 3D objects only: their own source, bloomed and laid over the frame.
            // (On a track, its picture is the source.)
            const own = on && g.target === 'program' && (glow.source === 'points' || glow.source === 'scene');
            bloom.enabled = on && !own && glow.strength > 0;
            point.enabled = own && (glow.strength > 0 || glow.bleed > 0);
            point.mode = glow?.source === 'scene' ? 'scene' : 'points';
            point.threshold = point.mode === 'scene' ? (glow.threshold ?? 0.8) : 0;
            if (on) {
                g.blurScale = glow.blurScale ?? 1;
                bloom.strength = glow.strength;
                bloom.radius = glow.radius;
                bloom.threshold = glow.threshold;
                point.halo = glow.strength;
                point.spread = glow.radius;
                point.bleed = glow.bleed;
                point.reach = glow.reach;
            }
            any = any || bloom.enabled || point.enabled;
        });
        const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
        this.postPasses.forEach((x) => {
            const { id, type, pass } = x;
            const obj = effects.find((o) => o.id === id);
            const p = obj ? resolveObject(obj, frame) : null;
            x.target = aimOf(p);
            pass.enabled = fx && !!p && p.visible !== false && x.target !== 'none';
            if (!pass.enabled) return;
            const u = pass.uniforms;
            if (isLensFx(type)) {
                if (type === 'flare') pass.blurScale = p.blurScale ?? 1;
                pass.enabled = applyLensPass(type, pass, p, {
                    t: frame.t, aspect: size.x / Math.max(1, size.y), drawNo: this.drawNo,
                });
            } else if (type === 'haze') {
                pass.enabled = p.amount > 0;
                u.intensity.value = p.amount;
                u.tint.value = Math.min(1, p.amount);
                u.time.value = frame.t;
            } else {
                // Left out while its colour is picked (pickColor): the colour as it comes in.
                if (id === this.gradeBypass) pass.enabled = false;
                else applyGradePass(pass, p, size.x / Math.max(1, size.y));
            }
            any = any || pass.enabled;
        });
        // Quad trees, pixel sorts and Blob Trackers run in compose (some on
        // one track's picture only); here they are resolved, and their
        // runners kept or let go.
        this.pictureFx = fx ? effects.filter((o) => PICTURE_FX.has(o.type)).map((obj) => {
            const p = resolveObject(obj, frame);
            const qt = obj.type === 'quadtree';
            if (obj.type === 'lines') {
                return {
                    obj, p, kind: 'lines', target: p.target || 'program', mix: 1, preview: p.preview,
                };
            }
            return {
                obj, p, kind: PICTURE_KIND[obj.type],
                target: (qt ? p.qt_target : p.target) || 'program',
                mix: qt ? (p.qt_mix ?? 1) : obj.type === 'pixelsort' ? (p.sortMix ?? 1) : 1,
                preview: qt ? p.qt_preview : p.preview,
            };
        }).filter((e) => e.p.visible !== false && e.mix > 0 && (this.exporting || e.preview !== false)) : [];
        any = any || this.pictureFx.length > 0;
        const keepSort = new Set(effects.filter((o) => o.type === 'pixelsort').map((o) => o.id));
        // Blob Trackers that are on (their mattes are loaded with the take's).
        this.blobActive = this.pictureFx.filter((e) => e.kind === 'blobs');
        const keepBlobs = new Set(effects.filter((o) => o.type === 'blobs').map((o) => o.id));
        this.blobFx.forEach((b, id) => { if (!keepBlobs.has(id)) { b.dispose(); this.blobFx.delete(id); } });
        this.sortFx.forEach((q, id) => { if (!keepSort.has(id)) { q.dispose(); this.sortFx.delete(id); } });
        const keepQt = new Set(effects.filter((o) => o.type === 'quadtree').map((o) => o.id));
        // Windows with a quad tree need the frame in a target they can read.
        let winQt = false;
        this.blobActive.forEach(({ obj }) => this.blobFx.get(obj.id)?.windows.forEach((w) => {
            if (!w.model.op?.qt_on) return;
            keepQt.add(`win:${w.id}`);
            winQt = true;
        }));
        this.scenes.forEach((sc) => sc.adapters.forEach((a, id) => {
            const op = a.model?.op;
            if (!op?.qt_on && !op?.blob_on) return;
            keepQt.add(`win:${id}`);
            if (sc.id === this.activeSceneId && this.winPictureOn(op)) winQt = true;
        }));
        this.winBlobs?.forEach((e, id) => {
            if (keepQt.has(`win:${id}`)) return;
            e.fx.dispose();
            e.over.dispose();
            e.crop?.dispose();
            this.winBlobs.delete(id);
        });
        any = any || winQt || (fx && !!this.frameWanted);
        this.qtFx.forEach((q, id) => { if (!keepQt.has(id)) { q.dispose(); this.qtFx.delete(id); } });
        // Manifolds in the scene on now with lines of their own (resolved at their sync this frame).
        this.objectLines = [];
        if (fx) {
            this.scenes.get(this.activeSceneId)?.adapters.forEach((a) => {
                if (a.isManifold && a.object.visible && a.p?.linesOn && (a.p.edgeOn || a.p.fillMode !== 'render')) this.objectLines.push(a);
            });
        }
        any = any || this.objectLines.length > 0;
        // 2D objects are laid in the stack, which needs the frame in a target (so do blended video layers).
        any = any || this.flatNow.size > 0 || !!this.tracksBlend || !!this.glassWanted || !!this.fogWanted || !!this.baseCrop?.masked;
        // The stack as it runs now, bottom first (what draws nothing now left out).
        const glowOf = new Map(this.glowPasses.map((g) => [g.id, g]));
        const passOf = new Map(this.postPasses.map((x) => [x.id, x]));
        const pictureOf = new Map(this.pictureFx.filter((e) => e.target === 'program').map((e) => [e.obj.id, e]));
        this.stackIds = stackOf(this.project);
        this.stackNow = this.stackIds.map((id, index) => {
            if (id === TRACKS) return { kind: 'tracks', id, index };
            const flat = this.flatNow.get(id);
            if (flat) return flat.p.frameBehind ? null : { kind: '2d', id, index, ...flat };
            const g = glowOf.get(id);
            if (g) return g.target === 'program' && (g.point.enabled || g.bloom.enabled) ? { kind: 'glow', index, ...g } : null;
            const pic = pictureOf.get(id);
            if (pic) return { kind: 'picture', id, index, fx: pic };
            const pass = passOf.get(id);
            if (pass?.pass.enabled && pass.target === 'program') return { kind: 'pass', index, ...pass };
            return null;
        // A scene under the program's: its own 2D only (the effects are the program's, run once over everything).
        }).filter((it) => it && (!sub || it.kind === '2d'));
        if (sub) any = true;
        // 2D objects laid behind the 3D (Behind the 3D), in the stack's order:
        // drawn into the scene's background (compose), not in the stack.
        this.flatBehind = this.stackIds.filter((id) => this.flatNow.get(id)?.p.frameBehind).map((id) => ({ id, ...this.flatNow.get(id) }));
        this.flatBehindIds = new Set(this.flatBehind.map((x) => x.id));
        // The post effects aimed at one track, by track, in the stack's order:
        // run on its picture alone as it is laid (drawTracks).
        this.trackPost = new Map();
        this.stackIds.forEach((id, index) => {
            const g = glowOf.get(id);
            const x = passOf.get(id);
            let it = null;
            if (g && g.target !== 'program' && g.bloom.enabled) it = { kind: 'glow', index, ...g };
            else if (x && x.target !== 'program' && x.pass.enabled) it = { kind: 'pass', index, ...x };
            if (!it) return;
            if (!this.trackPost.has(it.target)) this.trackPost.set(it.target, []);
            this.trackPost.get(it.target).push(it);
        });
        const keepLines = new Set([
            ...this.pictureFx.filter((e) => e.kind === 'lines').map((e) => e.obj.id),
            ...this.objectLines.map((a) => `obj:${a.obj.id}`),
        ]);
        // (And those of a scene drawn under this one, kept between its draws.)
        this.scenes.forEach((sc) => sc.adapters.forEach((a) => { if (a.isManifold && a.obj) keepLines.add(`obj:${a.obj.id}`); }));
        this.linesFx.forEach((l, id) => { if (!keepLines.has(id)) { l.dispose(); this.linesFx.delete(id); } });
        this.unwarp?.targets.forEach((rt, id) => { if (!keepQt.has(`win:${id}`)) { rt.dispose(); this.unwarp.targets.delete(id); } });
        const cur = this.composer.renderTarget1;
        // Glows and the flare blur at sizes set from the output's width, not
        // the drawing's, so the preview blurs as the export does; Blur size
        // shrinks that width, which widens their blurs against the frame.
        const refW = this.project.output?.width || 1440;
        const refOf = (scale) => Math.round(refW / Math.max(0.25, Math.min(8, Number.isFinite(scale) ? scale : 1)));
        const sized = [
            ...this.glowPasses.flatMap((g) => [[g.bloom, refOf(g.blurScale)], [g.point, refOf(g.blurScale)]]),
            ...this.postPasses.filter(({ type }) => type === 'flare').map(({ pass }) => [pass, refOf(pass.blurScale)]),
        ];
        const sizeKey = `${size.x}x${size.y}@${refW}`;
        if (cur.width !== size.x || cur.height !== size.y || this.composerSized !== sizeKey) {
            this.composerSized = sizeKey;
            sized.forEach(([pass, w]) => { pass.refWidth = w; });
            this.composer.setPixelRatio(1);
            this.composer.setSize(size.x, size.y);
        } else {
            // A Blur size changed: only that pass is resized (resizing them all would restart motion blur's trails).
            sized.forEach(([pass, w]) => {
                if (pass.refWidth === w) return;
                pass.refWidth = w;
                pass.setSize(size.x, size.y);
            });
        }
        return any;
    }

    // ---- Picking and the gizmo ------------------------------------------------------------

    adapterOf(id) {
        for (const s of this.scenes.values()) {
            const a = s.adapters.get(id);
            if (a) return { scene: s, adapter: a };
        }
        return null;
    }

    // ---- The lens: what the screen shows where --------------------------------------------
    //
    // Lens distortion (lensFx.js) bends the finished picture: what shows at a
    // point of the screen was drawn somewhere else, or nowhere (past the
    // picture's edge). Picking, the gizmo and the boxes over the frame follow
    // a point back through it, so they meet things where they are seen. The
    // gizmo, the corner markers and the other helpers are drawn after the
    // effects but bent the same way (drawOverlayBent), so the pointer meets
    // them through it too: what shows and what takes the click never differ.

    /**
     * The distortions bending the picture now, outermost first: of what is
     * in the stack at `id` (a 2D object, say), only those under it; of the
     * 3D picture (no `id`), all of them.
     */
    lensWarps(id = null) {
        if (this.mode === 'edit' || this.exporting || !this.stackNow) return [];
        // What is behind the 3D is bent as the 3D picture is: by all of them.
        const at = id && !this.flatBehindIds?.has(id) ? this.stackIds?.indexOf(id) ?? -1 : -1;
        return this.stackNow
            .filter((x) => x.kind === 'pass' && x.type === 'distort' && x.pass.enabled && (at < 0 || x.index < at))
            .map((x) => x.pass.uniforms)
            .reverse();
    }

    /** The helpers' layer drawn on its own and laid over the screen through the lens (BEND_FRAG). */
    drawOverlayBent(cam, warps) {
        const r = this.renderer;
        const size = r.getDrawingBufferSize(new THREE.Vector2());
        let rt = this.overlayRT;
        if (!rt || rt.width !== size.x || rt.height !== size.y) {
            rt?.dispose();
            rt = new THREE.WebGLRenderTarget(size.x, size.y, { samples: 4, type: THREE.HalfFloatType });
            this.overlayRT = rt;
        }
        const clear = r.getClearColor(new THREE.Color());
        const alpha = r.getClearAlpha();
        r.setRenderTarget(rt);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, false);
        r.render(this.scene, cam);
        r.setRenderTarget(null);
        r.setClearColor(clear, alpha);
        const q = this.overlayBend || (this.overlayBend = makeOverlayBend());
        const u = q.material.uniforms;
        u.tOverlay.value = rt.texture;
        u.count.value = Math.min(MAX_BENDS, warps.length);
        warps.slice(0, MAX_BENDS).forEach((U, i) => {
            u.k1.value[i] = U.k1.value;
            u.k2.value[i] = U.k2.value;
            u.scale.value[i] = U.zoom.value * (U.fill.value > 0.5 ? Math.max(1 + U.k1.value + U.k2.value, 1) : 1);
            u.edge.value[i] = U.edge.value;
            u.centre.value[i].copy(U.centre.value);
        });
        u.aspect.value = warps[0].aspect.value;
        q.render(r);
    }

    /** What changes where things show (what is at `id` in the stack): for anything kept in step with it. */
    lensKey(id = null) {
        return this.lensWarps(id).map((U) => [U.k1.value, U.k2.value, U.zoom.value, U.fill.value, U.edge.value, U.aspect.value, U.centre.value.x, U.centre.value.y].join()).join('|');
    }

    /**
     * Where on the drawn frame (u, v 0..1, v up) the screen's point (u, v)
     * shows, or null where it shows nothing of it (past a black edge).
     */
    lensToFrame(u, v, id = null) {
        let x = u;
        let y = v;
        for (const U of this.lensWarps(id)) {
            [x, y] = lensWarp(U, x, y);
            const edge = U.edge.value;
            if (edge > 1.5) { x = 1 - Math.abs(1 - (((x % 2) + 2) % 2)); y = 1 - Math.abs(1 - (((y % 2) + 2) % 2)); }
            else if (edge > 0.5) { x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y)); }
            else if (x < 0 || y < 0 || x > 1 || y > 1) return null;
        }
        return { x, y };
    }

    /** Where on the screen (u, v) the drawn frame's point (u, v) shows: lensToFrame undone. */
    lensToScreen(u, v, id = null) {
        let x = u;
        let y = v;
        const warps = this.lensWarps(id);
        for (let i = warps.length - 1; i >= 0; i--) {
            const tx = x;
            const ty = y;
            for (let k = 0; k < 40; k++) {
                const [wx, wy] = lensWarp(warps[i], x, y);
                const ex = tx - wx;
                const ey = ty - wy;
                x += ex;
                y += ey;
                if (Math.abs(ex) + Math.abs(ey) < 1e-6) break;
            }
        }
        return { x, y };
    }

    /** A pointer event's place on the canvas followed back through the lens (what bends `id`), in client pixels; null where nothing shows. */
    unlensEvent(e, id = null) {
        const box = this.renderer.domElement.getBoundingClientRect();
        if (!this.lensWarps(id).length) return { x: e.clientX, y: e.clientY };
        const q = this.lensToFrame((e.clientX - box.left) / box.width, 1 - (e.clientY - box.top) / box.height, id);
        return q ? { x: box.left + q.x * box.width, y: box.top + (1 - q.y) * box.height } : null;
    }

    /**
     * What a ray meets that is shown, nearest first: not hidden objects (a
     * model hides by fading out, still there), nor the hidden parts of shown
     * ones, nor the empty parts of text, pictures and visualizers (only where
     * they draw something, or within a little of it).
     */
    hitsAt(s, ray, only = null) {
        const targets = [];
        s.adapters.forEach((a, id) => {
            // The 2D over the frame is met apart (pick), each through the lens under it.
            if (!only && this.flatNow.has(id)) return;
            if ((!only || id === only) && a.object?.visible !== false && !this.hiddenIds?.has(id)) targets.push(a.object);
        });
        const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
        const drawn = (h) => {
            let o = h.object;
            while (o && !o.userData.objectId) o = o.parent;
            const tx = o && s.adapters.get(o.userData.objectId)?.text;
            if (!tx || h.object !== tx.mesh || !h.uv) return true;
            return tx.drawnAt(h.uv);
        };
        return ray.intersectObjects(targets, true).filter((h) => shown(h.object) && drawn(h));
    }

    /** Whether object `id` shows something at the screen's point (client pixels), through the lens. */
    shownAt(id, x, y) {
        const s = this.scenes.get(this.activeSceneId);
        if (!s || !this.activeCamera) return false;
        const at = this.unlensEvent({ clientX: x, clientY: y }, id);
        if (!at) return false;
        const box = this.renderer.domElement.getBoundingClientRect();
        const ray = new THREE.Raycaster();
        ray.layers.enableAll();
        ray.setFromCamera(new THREE.Vector2(((at.x - box.left) / box.width) * 2 - 1, -((at.y - box.top) / box.height) * 2 + 1), this.activeCamera);
        return this.hitsAt(s, ray, id).length > 0;
    }

    pick(e) {
        if (e.button !== 0 || this.gizmo.dragging || this.gizmo.axis || !this.activeCamera) return;
        // Editing a mesh, a click is the mesh editor's; picking scene geometry, the picker's.
        if (this.meshEditor?.active || this.sceneFit?.active) return;
        const s = this.scenes.get(this.activeSceneId);
        if (!s) return;
        const box = this.renderer.domElement.getBoundingClientRect();
        // The 2D over the frame is over all the 3D: the topmost in the stack
        // showing something here (each met through the lens under it).
        const flat = [...this.stackNow].reverse().find((x) => x.kind === '2d' && this.shownAt(x.id, e.clientX, e.clientY));
        // Where the click lands on what is drawn, through any lens distortion.
        const at = this.unlensEvent(e);
        const only = (id) => {
            this.pickStart = { x: e.clientX, y: e.clientY };
            const none = (ev) => {
                window.removeEventListener('pointerup', none);
                if (Math.hypot(ev.clientX - this.pickStart.x, ev.clientY - this.pickStart.y) <= 4) this.emit('pick', id);
            };
            window.addEventListener('pointerup', none);
        };
        // Past the picture's edge: nothing of the 3D there to pick.
        if (!at) { only(flat ? flat.id : null); return; }
        // A corner marker, by distance on screen: they are only a few pixels across.
        if (this.cornerTargetNow && this.cornerHandles.visible) {
            const p = new THREE.Vector3();
            let best = null;
            const all = this.allHandle(this.cornerTargetNow);
            [...this.cornerMarkers.map((h, i) => [h, i]), [this.cornerMid, all]].forEach(([h, i]) => {
                if (!h.visible) return;
                h.getWorldPosition(p).project(this.activeCamera);
                if (p.z < -1 || p.z > 1) return;
                // Bent with the picture (drawOverlayBent), so met through the lens.
                const d = Math.hypot(((p.x + 1) / 2) * box.width + box.left - at.x, ((1 - p.y) / 2) * box.height + box.top - at.y);
                if (d < 18 && (!best || d < best.d)) best = { d, i };
            });
            if (best) { this.emit('cornerPick', best.i); return; }
        }
        if (flat) { only(flat.id); return; }
        const ndc = new THREE.Vector2(((at.x - box.left) / box.width) * 2 - 1, -((at.y - box.top) / box.height) * 2 + 1);
        const ray = new THREE.Raycaster();
        ray.params.Points.threshold = 0.02;
        ray.layers.enableAll();
        ray.setFromCamera(ndc, this.activeCamera);
        const hits = this.hitsAt(s, ray);
        this.pickStart = { x: e.clientX, y: e.clientY };
        const up = (ev) => {
            window.removeEventListener('pointerup', up);
            // A drag is an orbit, not a pick.
            if (Math.hypot(ev.clientX - this.pickStart.x, ev.clientY - this.pickStart.y) > 4) return;
            // Editing a manifold's points, a click on it picks the strand clicked.
            const ed = this.cornerEdit;
            const ma = ed ? s.adapters.get(ed.objectId) : null;
            if (ma?.isManifold) {
                const h = hits.find((x) => x.object === ma.mesh && x.face);
                const strand = h ? ma.strandAtVertex(h.face.a) : null;
                if (strand) { this.emit('strandPick', ed.objectId, strand); return; }
            }
            for (const h of hits) {
                let o = h.object;
                while (o && !o.userData.objectId) o = o.parent;
                if (o) { this.emit('pick', o.userData.objectId); return; }
            }
            this.emit('pick', null);
        };
        window.addEventListener('pointerup', up);
    }

    /** What the gizmo should hold for the selected object, if anything. */
    gizmoTargetFor(obj) {
        // A Lit area is where the footage has it: nothing of it moves.
        if (!obj || obj.gizmo === false || obj.type === 'area' || this.exporting) return null;
        // Hidden, it has no gizmo (see pick).
        if (this.hiddenIds?.has(obj.id)) return null;
        if (obj.type === 'take') {
            const s = this.scenes.get(obj.sceneId);
            return s ? { node: s.root, kind: 'take' } : null;
        }
        if (obj.type === 'camera') return { node: this.cameraProxy, kind: 'camera' };
        const a = this.adapterOf(obj.id)?.adapter;
        if (!a) return null;
        if (obj.type === 'window' || isPatchType(obj.type) || obj.type === 'splinePoint') return null; // moved by their corners
        const node = a.gizmoTarget || a.object;
        return node ? { node, kind: 'object' } : null;
    }

    syncGizmo() {
        const obj = this.project?.objects.find((o) => o.id === this.selectedId);
        let target = obj && obj.sceneId === this.activeSceneId ? this.gizmoTargetFor(obj) : null;
        if (this.cornerTargetNow) target = { node: this.cornerProxy, kind: 'corners' };
        if (this.roto?.on || this.exporting) target = null;
        this.gizmoKind = target?.kind || null;
        // One corner only moves; all of them together move, turn and size
        // about their middle like any object.
        const one = this.gizmoKind === 'corners' && (this.cornerEdit?.handle ?? 4) < (this.cornerTargetNow?.corners.length ?? 4);
        const want = one ? 'translate' : (this.userGizmoMode || 'translate');
        if (this.gizmo.mode !== want && !this.dragging) this.gizmo.setMode(want);
        if (target && obj.type === 'camera' && !this.dragging) {
            const p = obj.params;
            this.cameraProxy.position.set(p.posX, p.posY, p.posZ);
            this.cameraProxy.rotation.set(p.rotX * D2R, p.rotY * D2R, p.rotZ * D2R, 'YXZ');
        }
        if (target) {
            if (this.gizmo.object !== target.node) this.gizmo.attach(target.node);
            this.gizmo.enabled = true;
            this.gizmo.visible = true;
        } else if (this.gizmo.object) {
            this.gizmo.detach();
            this.gizmo.enabled = false;
            this.gizmo.visible = false;
        }
    }

    commitGizmo(done) {
        const r = (v, k = 1e4) => Math.round(v * k) / k;
        if (this.gizmoKind === 'corners') {
            const t = this.cornerTargetNow;
            const start = this.cornerDrag;
            if (!t) return;
            const p = this.cornerProxy.position;
            const h = this.cornerEdit?.handle ?? 4;
            let corners;
            if (h < t.corners.length) {
                corners = t.corners.map((c, k) => (k === h ? [r(p.x), r(p.y), r(p.z)] : c));
            } else {
                // All of them, from where they were when the drag began: the
                // proxy started at their middle, unturned and unscaled, so
                // its transform now is what the drag did to them.
                const from = start || { corners: t.corners, mid: new THREE.Vector3() };
                this.cornerProxy.updateMatrix();
                const m = this.cornerProxy.matrix;
                corners = from.corners.map((c) => new THREE.Vector3().fromArray(c).sub(from.mid).applyMatrix4(m).toArray().map((v) => r(v)));
            }
            if (t.toOwn) corners = corners.map(t.toOwn);
            if (t.toRest) corners = t.toRest(corners);
            this.emit('corners', {
                objectId: t.obj.id, kind: t.kind, key: t.key, entryId: t.entry?.id, corners, done, handle: h, patchFor: t.patchFor,
            });
            return;
        }
        const obj = this.project?.objects.find((o) => o.id === this.selectedId);
        const node = this.gizmo.object;
        if (!obj || !node) return;
        const deg = (v) => r(v / D2R, 100);
        const e = node.rotation;
        let patch;
        if (this.gizmoKind === 'take') {
            patch = {
                offsetX: r(node.position.x), offsetY: r(node.position.y), offsetZ: r(node.position.z),
                rotX: deg(e.x), rotY: deg(e.y), rotZ: deg(e.z), scale: r(node.scale.x),
            };
        } else {
            patch = { posX: r(node.position.x), posY: r(node.position.y), posZ: r(node.position.z) };
            if (this.gizmoKind === 'camera') node.rotation.reorder('YXZ');
            patch.rotX = deg(node.rotation.x);
            patch.rotY = deg(node.rotation.y);
            patch.rotZ = deg(node.rotation.z);
            if (this.gizmoKind !== 'camera') patch.scale = r(node.scale.x);
            if (paramDefs(obj.type).has('stretchX')) Object.assign(patch, this.shapeScalePatch(obj, node, r));
        }
        this.emit('edit', obj.id, patch, done);
    }

    /**
     * An object's Stretch X/Y/Z (Transform), on top of the Scale its own
     * code gives the node the gizmo holds (and, for a curve or manifold, the
     * group it is drawn in). Its code may set that scale every frame or only
     * when its settings change, so what was stretched last is taken off
     * first where it is still as it was left. Shapes stretch themselves;
     * the node being dragged is left as the gizmo has it.
     */
    applyStretch(o, a, p) {
        if (!p || o.type === 'shape' || !paramDefs(o.type).has('stretchX')) return;
        const st = [p.stretchX, p.stretchY, p.stretchZ].map((v) => (Number.isFinite(v) && v > 0 ? v : 1));
        const plain = st.every((v) => v === 1);
        new Set([a.gizmoTarget || a.object, a.group].filter(Boolean)).forEach((n) => {
            if (this.dragging && n === this.gizmo.object) return;
            const was = n.userData.stretched;
            if (was && n.scale.equals(was.set)) n.scale.divide(was.by);
            if (plain) { n.userData.stretched = null; return; }
            const by = new THREE.Vector3(st[0], st[1], st[2]);
            n.scale.multiply(by);
            n.userData.stretched = { set: n.scale.clone(), by };
        });
    }

    /**
     * An object scales along each axis: a drag that grew all three alike (the
     * gizmo's middle handle) is its Scale, one along an axis its Stretch on
     * that axis. Measured against what it is drawn at now, links applied.
     */
    shapeScalePatch(obj, node, r) {
        const p = this.adapterOf(obj.id)?.adapter?.op || obj.params;
        const k = Math.max(1e-4, p.scale ?? 1);
        const st = ['stretchX', 'stretchY', 'stretchZ'].map((key) => Math.max(1e-4, Number.isFinite(p[key]) ? p[key] : 1));
        const now = [node.scale.x, node.scale.y, node.scale.z];
        const f = now.map((v, i) => v / (k * st[i]));
        const same = Math.abs(f[0] - f[1]) < 1e-4 * Math.abs(f[0]) && Math.abs(f[0] - f[2]) < 1e-4 * Math.abs(f[0]);
        if (same) return { scale: r(k * f[0]) };
        return {
            scale: r(k), stretchX: r(now[0] / k), stretchY: r(now[1] / k), stretchZ: r(now[2] / k),
        };
    }

    /**
     * Hang an object's node where it belongs: in its scene, or in its
     * parent's frame; a spline's point label on an anchor at its point
     * (shown while the spline shows labels).
     */
    attach(o, a, S, resolved, f) {
        const node = a.object;
        if (!node) return;
        let want = S.root;
        const pa = o.parentId ? S.adapters.get(o.parentId) : null;
        const frameOf = pa ? (pa.group || pa.object) : null;
        if (frameOf) {
            if (o.pointLabel) {
                if (!a.anchor) a.anchor = new THREE.Group();
                if (a.anchor.parent !== frameOf) frameOf.add(a.anchor);
                // (A spline whose symbol another has is solved by its adapter alone.)
                const st = f.globals?.spline(o.parentId) || pa.splineState;
                const i = o.pointLabel.index;
                const pt = st?.points?.[i];
                const ok = !!pt && pt.every(Number.isFinite);
                if (ok) a.anchor.position.set(pt[0], pt[1], pt[2]);
                const sp = resolved.get(o.parentId) || {};
                // A Text label (from before points were objects) shows with the labels.
                let shown = ok && (o.type === 'splinePoint' || sp.labels === true);
                let grow = 1;
                if (shown && sp.pointsByU) {
                    // Only once the drawn part of the curve has reached it.
                    const u = knotU(st.sol)[i];
                    const span = drawnSpan(sp, f.time);
                    const eps = 1e-6;
                    shown = !!span && Number.isFinite(u) && u >= span[0] - eps && u <= span[1] + eps;
                    const over = Math.max(0, sp.pointsAppear || 0);
                    if (shown && over > 0) {
                        const lead = sp.revealFrom === 'end' ? u - span[0] : sp.revealFrom === 'centre' ? Math.min(u - span[0], span[1] - u) : span[1] - u;
                        const x = Math.max(0, Math.min(1, lead / over));
                        grow = x * x * (3 - 2 * x);
                    }
                }
                a.anchor.visible = shown && grow > 1e-4;
                a.anchor.scale.setScalar(Math.max(1e-4, grow));
                want = a.anchor;
            } else {
                want = frameOf;
            }
        }
        if (want !== a.anchor && a.anchor) { a.anchor.removeFromParent(); a.anchor = null; }
        if (node.parent !== want) want.add(node);
    }

    /** The corners being edited, in the space they are written in, or null. */
    cornerTarget(objects, S) {
        const ed = this.cornerEdit;
        if (!ed || !S || this.exporting || this.roto?.on) return null;
        const obj = objects.find((o) => o.id === ed.objectId);
        if (!obj) return null;
        // Windows and text are both drawn by their corners, written to `corners`
        // (text over the frame is placed in frame coordinates instead).
        if (isPatchType(obj.type) && obj.params.space === 'frame') return null;
        if (isPatchType(obj.type) || obj.type === 'splinePoint') {
            // In the text's own frame: its parent's (a label's, from its point),
            // turned with it when it faces the camera, so the markers sit on it.
            const a = S.adapters.get(obj.id);
            if (obj.type === 'splinePoint' && (a?.look?.labels !== true || obj.params.showLabel === false)) return null;
            const node = a?.labelNode || a?.object;
            return { obj, kind: 'window', corners: obj.params.corners, space: node?.parent ? node : S.root };
        }
        if (obj.type === 'window') return { obj, kind: 'window', corners: obj.params.corners, space: S.root };
        if (obj.type === 'prop') {
            const a = S.adapters.get(obj.id);
            const entry = this.library().assets.find((x) => x.id === obj.params.assetId);
            if (!a?.model?.ready || entry?.category !== 'screen') return null;
            return { obj, kind: 'screen', entry, corners: { ...DEFAULT_SCREEN, ...entry.screen }.corners, space: a.model.norm };
        }
        if (obj.type === 'spline') {
            // Where its points are now (expressions worked out), in its own frame.
            const a = S.adapters.get(obj.id);
            // Edited in the scene's frame (its X, Y and Z, whatever the spline's
            // rotation, scale or spin), and written back in the spline's own.
            const pts = a?.splineState?.points;
            if (!pts?.length) return null;
            S.root.updateMatrixWorld(true);
            a.object.updateMatrixWorld(true);
            const toScene = new THREE.Matrix4().copy(S.root.matrixWorld).invert().multiply(a.group.matrixWorld);
            const toOwn = toScene.clone().invert();
            const v = new THREE.Vector3();
            const r = (x) => Math.round(x * 1e4) / 1e4;
            return {
                obj,
                kind: 'spline',
                corners: pts.map((pt) => v.set(...pt.map((x) => (Number.isFinite(x) ? x : 0))).applyMatrix4(toScene).toArray()),
                toOwn: (c) => v.fromArray(c).applyMatrix4(toOwn).toArray().map(r),
                space: S.root,
                path: true,
                closed: obj.params.ends === 'closed',
            };
        }
        if (obj.type === 'manifold') {
            // The picked strand's defining points where they are drawn now
            // (wobbled, placed, spun), edited in the scene's frame; a move is
            // made to where they rest, so the wobble carries on over it.
            const a = S.adapters.get(obj.id);
            const pts = a?.isManifold && ed.strand ? a.pointsOf(ed.strand) : null;
            if (!pts?.posed.length) return null;
            S.root.updateMatrixWorld(true);
            a.object.updateMatrixWorld(true);
            const toScene = new THREE.Matrix4().copy(S.root.matrixWorld).invert().multiply(a.mesh.matrixWorld);
            const toOwn = toScene.clone().invert();
            const v = new THREE.Vector3();
            const { posed, rest } = pts;
            const gen = a.manifold.cache.gen;
            const strand = ed.strand;
            return {
                obj,
                kind: 'manifold',
                key: strand,
                corners: posed.map((pt) => v.set(pt[0], pt[1], pt[2]).applyMatrix4(toScene).toArray()),
                toOwn: (c) => v.fromArray(c).applyMatrix4(toOwn).toArray(),
                toRest: (own) => own.map((c, i) => [0, 1, 2].map((k) => rest[i][k] + c[k] - posed[i][k])),
                // The params patch for points moved to `to` (rest): one (`handle`) or all.
                patchFor: (params, to, handle) => {
                    let q = params;
                    const out = {};
                    to.forEach((pos, i) => {
                        if (handle < to.length && i !== handle) return;
                        const patch = setPoint(q, gen, strand, i, pos);
                        q = { ...q, ...patch };
                        Object.assign(out, patch);
                    });
                    return out;
                },
                space: S.root,
                path: true,
                closed: false,
            };
        }
        // The pulse plane or line of the points or the wireframe, in that one's own frame.
        const pulseSpace = obj.type === 'scanPoints' || obj.type === 'depthPoints' ? S.rig?.cloud && S.rig.overlay
            : obj.type === 'scanWire' ? S.rig?.wire && S.rig.wireOverlay : null;
        if (pulseSpace) {
            const key = obj.params.pulseMode === 'plane' ? 'pulsePlane' : obj.params.pulseMode === 'line' ? 'pulseLine' : null;
            const pts = key && obj.params[key];
            if (!pts) return null;
            return { obj, kind: 'pulse', key, corners: pts, space: pulseSpace };
        }
        return null;
    }

    syncCorners(target, cam) {
        // A hidden object's handles aren't shown: it can't be clicked on, as it can't be picked.
        this.cornerTargetNow = target && !this.hiddenIds?.has(target.obj?.id) ? target : null;
        const H = this.cornerHandles;
        const G = this.cornerGuide;
        if (!this.cornerTargetNow) { H.visible = false; G.visible = false; return; }
        if (H.parent !== target.space) target.space.add(H);
        if (G.parent !== target.space) target.space.add(G);
        target.space.updateMatrixWorld(true);
        H.visible = true;
        G.visible = true;
        const C = target.corners.map((c) => new THREE.Vector3().fromArray(c));
        const mid = C.reduce((a, c) => a.add(c), new THREE.Vector3()).multiplyScalar(1 / C.length);
        const all = this.allHandle(target);
        const picked = this.cornerEdit.handle ?? all;
        const active = picked < C.length ? picked : all;
        const camAt = cam.getWorldPosition(new THREE.Vector3());
        const k = target.space.getWorldScale(new THREE.Vector3()).x || 1;
        const wp = new THREE.Vector3();
        while (this.cornerMarkers.length < C.length) {
            const m = this.makeMarker();
            this.cornerMarkers.push(m);
            H.add(m);
        }
        const place = (m, at, on, color) => {
            m.position.copy(at);
            m.material.color.set(on ? '#ffb347' : color);
            m.updateMatrixWorld(true);
            m.getWorldPosition(wp);
            m.scale.setScalar((wp.distanceTo(camAt) * (on ? 0.016 : 0.011)) / k);
        };
        this.cornerMarkers.forEach((m, i) => {
            m.visible = i < C.length;
            if (m.visible) place(m, C[i], i === active, '#ffffff');
        });
        this.cornerMid.visible = true;
        place(this.cornerMid, mid, active === all, '#7fe3ff');
        // The outline, closed for a quad or plane; a line runs on past its
        // ends; a spline's points are joined in order (back to the first if it loops).
        const segs = [];
        if (target.path) {
            for (let i = 0; i < C.length - 1; i++) segs.push([C[i], C[i + 1]]);
            if (target.closed && C.length > 2) segs.push([C[C.length - 1], C[0]]);
        } else if (C.length === 2) {
            const d = C[1].clone().sub(C[0]);
            segs.push([C[0].clone().addScaledVector(d, -0.5), C[1].clone().addScaledVector(d, 0.5)]);
        } else {
            C.forEach((c, i) => segs.push([c, C[(i + 1) % C.length]]));
        }
        let attr = G.geometry.getAttribute('position');
        if (attr.count < segs.length * 2) {
            attr = new THREE.BufferAttribute(new Float32Array(Math.ceil(segs.length * 1.5) * 2 * 3), 3);
            G.geometry.setAttribute('position', attr);
        }
        segs.forEach(([a, b], i) => {
            attr.setXYZ(i * 2, a.x, a.y, a.z);
            attr.setXYZ(i * 2 + 1, b.x, b.y, b.z);
        });
        G.geometry.setDrawRange(0, segs.length * 2);
        attr.needsUpdate = true;
        if (!this.dragging) {
            if (this.cornerProxy.parent !== target.space) target.space.add(this.cornerProxy);
            this.cornerProxy.position.copy(active !== all && active < C.length ? C[active] : mid);
            this.cornerProxy.rotation.set(0, 0, 0);
            this.cornerProxy.scale.set(1, 1, 1);
            this.cornerProxy.updateMatrixWorld(true);
        }
    }

    /**
     * A pulse plane (three points) or line (two) for the scan points (or,
     * `type` 'scanWire', the wireframe) of `sceneId`, set from the camera as
     * it is now, in that one's own frame.
     */
    pulsePreset(sceneId, kind, which, type = 'scanPoints') {
        const S = this.scenes.get(sceneId);
        const sp = type === 'scanWire' ? S?.rig?.wireOverlay : S?.rig?.overlay;
        const cam = this.activeCamera;
        if (!sp || !cam || !S.rig.sphere) return null;
        sp.updateMatrixWorld(true);
        const inv = new THREE.Matrix4().copy(sp.matrixWorld).invert();
        const q = cam.getWorldQuaternion(new THREE.Quaternion());
        const toLocal = (v) => v.clone().applyQuaternion(q).transformDirection(inv);
        const f = {
            up: new THREE.Vector3(0, 1, 0).transformDirection(inv),
            right: toLocal(new THREE.Vector3(1, 0, 0)),
            camUp: toLocal(new THREE.Vector3(0, 1, 0)),
            toward: toLocal(new THREE.Vector3(0, 0, 1)),
            c: S.rig.sphere.center.clone(),
            r: S.rig.sphere.radius * 0.5,
        };
        const r4 = (v) => Math.round(v * 1e4) / 1e4;
        const pts = (...vs) => vs.map((v) => v.toArray().map(r4));
        const at = (d, k) => f.c.clone().addScaledVector(d, k * f.r);
        const presets = {
            plane: {
                flat: () => pts(f.c, at(f.right, 1), at(f.up.clone().cross(f.right).normalize(), 1)),
                facing: () => pts(f.c, at(f.right, 1), at(f.camUp, 1)),
                upright: () => pts(f.c, at(f.toward, 1), at(f.up, 1)),
            },
            line: {
                upright: () => pts(at(f.up, -1), at(f.up, 1)),
                across: () => pts(at(f.right, -1), at(f.right, 1)),
                into: () => pts(at(f.toward, 1), at(f.toward, -1)),
            },
        };
        return presets[kind]?.[which]?.() || null;
    }

    /** A new window's corners: square to the camera, as far off as the scan, a third of the frame across. */
    windowCorners(sceneId) {
        const S = this.scenes.get(sceneId);
        const cam = this.activeCamera;
        if (!S || !cam) return null;
        S.root.updateMatrixWorld(true);
        const c = S.rig?.sphere ? S.root.localToWorld(S.rig.sphere.center.clone()) : new THREE.Vector3();
        const dist = Math.max(0.3, c.distanceTo(cam.getWorldPosition(new THREE.Vector3())));
        const span = cam.isOrthographicCamera
            ? (cam.top - cam.bottom) / (cam.zoom || 1) / dist
            : 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov || 50) / 2);
        return cornersFacing(cam, S.root, dist, dist * span * 0.35);
    }

    /**
     * A turn (Rot X/Y/Z, degrees) that faces something in the scene square
     * on to the camera in view: its front (+Z) toward it, its up the
     * camera's up. For an object added in front of the camera (a Glyph).
     */
    facingRotation(sceneId) {
        const S = this.scenes.get(sceneId);
        const cam = this.activeCamera;
        if (!S || !cam) return null;
        S.root.updateMatrixWorld(true);
        cam.updateMatrixWorld();
        const q = S.root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(cam.getWorldQuaternion(new THREE.Quaternion()));
        const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
        const d = (v) => Math.round(THREE.MathUtils.radToDeg(v) * 10) / 10;
        return { rotX: d(e.x), rotY: d(e.y), rotZ: d(e.z) };
    }

    /** Point the free camera at what the active scene holds. */
    frameActive() {
        const s = this.scenes.get(this.activeSceneId);
        const sphere = s?.rig?.sphere;
        if (!sphere) return;
        this.framed = true;
        this.viewScene = this.activeSceneId;
        const c = s.root.localToWorld(sphere.center.clone());
        this.controls.target.copy(c);
        this.freeCamera.position.set(c.x, c.y + sphere.radius * 0.6, c.z + sphere.radius * 2.6);
        this.flySpeed = Math.max(0.2, sphere.radius);
        this.controls.update();
    }

    /** WASD / space / shift fly for the free camera. */
    fly(dt) {
        // A key the OS has been auto-repeating that has said nothing for a
        // second is no longer held, whatever happened to its keyup. Keys that
        // never repeat (repeat turned off, or a Mac's press-and-hold accent
        // menu, or Shift) rely on their keyup and the resets above.
        const now = performance.now();
        Object.keys(this.keys).forEach((code) => {
            const k = this.keys[code];
            if (k.repeating && now - k.at > 1000) delete this.keys[code];
        });
        const k = this.keys;
        if (this.programView || !(k.KeyW || k.KeyS || k.KeyA || k.KeyD || k.KeyQ || k.KeyE)) return;
        const cam = this.freeCamera;
        const fwd = cam.getWorldDirection(new THREE.Vector3());
        const right = new THREE.Vector3().crossVectors(fwd, cam.up).normalize();
        const move = new THREE.Vector3();
        if (k.KeyW) move.add(fwd);
        if (k.KeyS) move.sub(fwd);
        if (k.KeyD) move.add(right);
        if (k.KeyA) move.sub(right);
        if (k.KeyE) move.y += 1;
        if (k.KeyQ) move.y -= 1;
        if (!move.lengthSq()) return;
        const fast = k.ShiftLeft || k.ShiftRight ? 3 : 1;
        move.normalize().multiplyScalar(this.flySpeed * fast * dt);
        cam.position.add(move);
        this.controls.target.add(move);
        this.dirty = true;
    }

    // ---- Export --------------------------------------------------------------------------

    /** Draw at a fixed size, as the program, with no editing furniture. */
    beginExport(w, h, ss) {
        this.exporting = true;
        this.saved = {
            mode: this.mode,
            size: this.renderer.getSize(new THREE.Vector2()),
            ratio: this.renderer.getPixelRatio(),
        };
        this.mode = 'preview';
        this.ss = ss;
        this.recording = null;
        this.gizmo.detach();
        this.gizmo.visible = false;
        this.renderer.setPixelRatio(1);
        this.renderer.setSize(w, h, false);
        this.scenes.forEach((s) => s.adapters.forEach((a) => a.reset?.()));
        // Tracking starts from nothing, so an export's boxes are its own.
        this.blobFx.forEach((b) => b.reset());
    }

    endExport() {
        const s = this.saved;
        this.exporting = false;
        this.ss = 1;
        if (!s) return;
        this.mode = s.mode;
        this.renderer.setPixelRatio(s.ratio);
        this.renderer.setSize(s.size.x, s.size.y, true);

        this.saved = null;
        this.blobFx.forEach((b) => b.reset());
        this.fit();
        this.dirty = true;
    }

    // ---- Camera paths ----------------------------------------------------------------------

    /** Start capturing the free camera into a camera object's path. */
    startRecording(objectId) { this.recording = { id: objectId, samples: [] }; }

    /** Stop capturing; returns { id, samples } or null. */
    stopRecording() {
        const r = this.recording;
        this.recording = null;
        return r && r.samples.length ? r : null;
    }

    // ---- Drawing -------------------------------------------------------------------------

    /**
     * Draw the program at timeline time `t`. `opts.playing` says whether the
     * transport is running (video elements play rather than seek), `opts.dt`
     * the seconds since the last frame, `opts.exportFrame` supplies decoded
     * pictures by media id during an export.
     *
     * `opts.sub` draws, instead of the program, a scene under it (one that
     * shows behind a scene whose Background is Transparent): `{ program,
     * frame, depth, into }`, its clip as the base of `program`, drawn into
     * target `into` as its picture is before the stack (with its own 2D),
     * in linear light; nothing on the screen, the editor left as it is.
     */
    renderAt(t, opts = {}) {
        const P = this.project;
        if (!this.renderer || !P) return;
        const dt = opts.dt ?? 0;
        const exporting = !!opts.exporting;
        const sub = opts.sub || null;
        if (!sub) {
            this.lastPlaying = !!opts.playing;
            // Flying runs on the wall clock: the timeline's step is zero while
            // it is paused, which is when you most want to look around.
            const now = performance.now();
            const flyDt = Math.min(0.1, (now - (this.lastDrawAt || now)) / 1000);
            this.lastDrawAt = now;
            if (this.roto?.on && this.mode !== 'preview') this.setMode('preview');
            if (!exporting) this.fly(flyDt);
            // Self-healing: a gizmo detached mid-drag (its object went with a
            // scene change) never says the drag ended, which would leave the
            // camera controls off for good.
            if (this.dragging && !this.gizmo.dragging) this.dragging = false;
            this.controls.enabled = !this.programView && !this.dragging && !this.roto?.on;
            if (this.mode !== 'preview') this.controls.update();
        }

        const frame = sub ? sub.frame : makeFrame(P, t, this.analysis);
        if (!sub) {
            this.lastFrame = frame;
            this.drawNo++;
        }
        const program = sub ? sub.program : programAt(P, t, (tr) => resolveTrack(tr, frame).visible !== false);
        const base = program.base;

        // Which scene is on: the base clip's, or (between clips, while
        // editing) whatever the selection belongs to.
        let sceneId = base ? this.sceneOfMedia(base.media) : null;
        // Orbiting (or editing with the free camera): the scene of what was
        // picked last, whatever scene the program shows now (one under it, say).
        if (!sub && !this.programView && this.pickedScene && this.scenes.has(this.pickedScene)) sceneId = this.pickedScene;
        if (sub) {
            // A scene under another: on only while it is drawn.
            sub.prevScene = this.activeSceneId;
            this.activeSceneId = sceneId;
        }
        if (!sceneId && this.mode !== 'preview' && !sub) {
            const sel = P.objects.find((o) => o.id === this.selectedId);
            sceneId = sel?.sceneId || this.activeSceneId;
        }
        // Editing a scan's mesh with a free camera shows that scan, wherever the playhead is.
        const meshEditing = !!this.meshEdit?.on && !exporting && !sub;
        if (meshEditing && this.mode !== 'preview' && this.scenes.has(this.meshEdit.sceneId)) sceneId = this.meshEdit.sceneId;
        if (sceneId !== this.activeSceneId && !sub) {
            // The scene left keeps its view; the one come to gets its own back.
            this.rememberView(this.activeSceneId);
            this.activeSceneId = sceneId;
        }
        // (Again each frame until it takes: a scene whose scan is still loading can't be framed yet.)
        if (!sub) this.viewActive();
        // While editing, the view is kept as it moves too (a second apart at most), so a reload comes back to it.
        if (this.mode !== 'preview' && sceneId && this.viewScene === sceneId && !sub) {
            const v = this.currentView();
            const key = `${v.p.join(',')}|${v.t.join(',')}|${v.fov}`;
            if (key !== this.viewKept.key && v.at - this.viewKept.at > 1000) {
                this.viewKept = { key, at: v.at };
                this.rememberView(sceneId);
            }
        }
        // Each track's picture this frame, for the editor's handles (ui/TrackFrameOverlay.js).
        if (!sub) {
            this.trackPics = new Map();
            // Media followed this frame (and kept playing), the scenes under this one's too.
            this.keepMedia = new Set();
        }
        // The scenes under this one, when its Background is Transparent:
        // each drawn first, on its own, into a picture laid behind it as a
        // video track under it would be (renderUnder).
        const shownUnder = this.programView && base ? this.underShown(program, frame) : [];
        const subPics = new Map();
        const below = shownUnder.findIndex((u) => is3D(u.media));
        if (below >= 0) {
            const u = shownUnder[below];
            const depth = (sub?.depth || 0) + 1;
            // (One into another, a scene deep: a scene under a scene under a scene...)
            if (depth <= 4) {
                if (!this.subRTs) this.subRTs = [];
                const bs = this.renderer.getDrawingBufferSize(new THREE.Vector2());
                let into = this.subRTs[depth];
                if (!into) {
                    into = new THREE.WebGLRenderTarget(bs.x, bs.y, { type: THREE.HalfFloatType, depthBuffer: false });
                    this.subRTs[depth] = into;
                }
                if (into.width !== bs.x || into.height !== bs.y) into.setSize(bs.x, bs.y);
                const subProgram = { base: u, overlays: [], underlays: program.underlays.slice(0, program.underlays.indexOf(u)) };
                const drawn = this.renderAt(t, {
                    ...opts, sub: { program: subProgram, frame, depth, into },
                });
                if (drawn) subPics.set(u.clip.id, into.texture);
            }
        }
        this.scenes.forEach((s, id) => { s.root.visible = id === sceneId; });
        const S = this.scenes.get(sceneId);
        // Its Background's world (a scene's own: two drawn at once don't remake one between them).
        this.bgWorld = this.backdropFor(sceneId);
        if (!sub) {
            // Orbiting or editing a take, the canvas is its own resolution's shape (viewAspect).
            const intr0 = S?.rig?.track?.intrinsics;
            this.takeAspect = intr0?.width && intr0?.height ? intr0.width / intr0.height : null;
            if (!exporting && Math.abs(this.viewAspect() - (this.fittedAspect || 0)) > 1e-4) this.fit();
        }
        const objects = S ? P.objects.filter((o) => o.sceneId === sceneId) : [];
        // Editing with hidden objects shown: each 3D object (and window) drawn as if Visible.
        const showHidden = this.mode === 'edit' && !!this.editView?.showHidden && !exporting;
        const showable = (type) => type === 'window' || paramDefs(type).has('depthLayer');
        // Editing is of the scene in 3D: what is laid over the frame (2D text,
        // pictures, visualizers) isn't there, nor picked, hidden ones shown or not.
        const editing = this.mode === 'edit' && !exporting;
        const resolved = new Map(objects.map((o) => {
            let p = resolveObject(o, frame);
            // Its own grade left out while a colour is picked for it (pickColor).
            if (o.id === this.gradeBypass && p.gradeOn) p = { ...p, gradeOn: false };
            if (editing && p.space === 'frame' && isPatchType(o.type)) return [o.id, p.visible === false ? p : { ...p, visible: false }];
            return [o.id, showHidden && p.visible === false && showable(o.type) ? { ...p, visible: true } : p];
        }));
        // What can't be picked (nor shows a box, handles or a gizmo): what
        // isn't drawn this frame. Hidden, or faded right out: either by its
        // own settings or by a controller (a kick flashing it on, a Switch,
        // an LFO), as resolved for this moment.
        const faded = (o, p) => paramDefs(o.type).has('opacity') && Number.isFinite(p.opacity) && p.opacity <= 0.002;
        this.hiddenIds = new Set(objects.filter((o) => {
            const p = resolved.get(o.id);
            return p && (p.visible === false || faded(o, p));
        }).map((o) => o.id));
        const ofType = (type) => {
            const o = objects.find((x) => x.type === type);
            return o ? resolved.get(o.id) : null;
        };
        const takeP = ofType('take');
        // What a depth take's own surface catches (placeSun, placeEmission).
        this.depthCatch = { shadows: takeP?.depthShadows !== false, glow: takeP?.depthGlow !== false, add: takeP?.depthAdd ?? 0 };
        const footageP = ofType('footage');
        const sunP = ofType('sun');

        // Source time in the base clip.
        const src = base ? clipSourceTime(base.clip, base.media, t) : null;
        const takeTime = src ? src.time : null;

        // ---- Camera
        const rig = S?.rig;
        const drawSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
        const aspect = drawSize.x / Math.max(1, drawSize.y);
        // The take's solve at this moment: what the 'solve' camera and any
        // camera object following it film through.
        const solve = this.solveView(rig, takeTime, takeP);
        if (!sub) this.lastSolve = solve;
        // The base track's picture (engine/videoFrame.js basePicture): the
        // output's shape, or a picture of its own (the take's resolution, or
        // one set) that the camera films at and that is then placed on the
        // output. Not while rotoscoping, which draws the footage as shot.
        const baseP = this.programView && base && !this.roto?.on ? resolveTrack(base.track, frame) : null;
        const pic = baseP ? basePicture(baseP, base.media.kind === 'take' ? rig?.track?.intrinsics : null, P.output) : null;
        const camAspect = pic?.own ? pic.w / pic.h : aspect;
        this.picAspect = camAspect;
        let cam;
        this.throughId = null; // the camera object looked through, if any ('solve': the take's)
        if (!this.programView) {
            cam = this.freeCamera;
            cam.aspect = aspect;
            cam.updateProjectionMatrix();
        } else {
            // The clip's camera, or, when it follows a Switch, the camera
            // the Switch's state now picks.
            let camId = base?.clip.camera;
            const sw = base?.clip.cameraSwitch;
            const swCtrl = sw && P.controllers.find((c) => c.id === sw.controller && isSwitch(c));
            if (swCtrl) camId = sw.map?.[switchStateAt(swCtrl, t, frame.controller)] ?? camId;
            // A view by id: 'solve' (or nothing, on a take) is the take's
            // solve; a camera object is its pose (the solve's, if it follows it).
            const viewOf = (id) => {
                const o = id && id !== 'solve'
                    ? objects.find((x) => x.id === id && x.type === 'camera')
                    : (base?.media.kind === 'stage' ? objects.find((x) => x.type === 'camera') : null);
                if (o) return { id: o.id, ...cameraPoseAt(o, resolveObject(o, frame), t, solve) };
                return solve ? { id: 'solve', ...solve } : null;
            };
            // Or, blending, two views and how far between them the
            // controller (keyframes, usually) is: 0 the first, 1 the second.
            const bl = base?.clip.cameraBlend;
            const blCtrl = bl && P.controllers.find((c) => c.id === bl.controller);
            let view = null;
            if (blCtrl) {
                const a = viewOf(bl.from);
                const b = viewOf(bl.to);
                const x = Math.max(0, Math.min(1, frame.value(blCtrl.id) || 0));
                if (a && b) {
                    // At either end it is that camera exactly (a solve's own frustum).
                    view = x <= 1e-4 ? a : x >= 1 - 1e-4 ? b : { ...blendViews(a, b, x, camAspect), id: x < 0.5 ? a.id : b.id };
                } else view = a || b;
            } else view = viewOf(camId);
            if (view?.solve) {
                this.throughId = view.id;
                cam = this.trackedCamera;
                cam.position.copy(view.pos);
                cam.quaternion.copy(view.quat);
                applyIntrinsics(cam, view.intr, camAspect);
            } else if (view) {
                this.throughId = view.id;
                cam = view.ortho ? this.orthoCamera : this.objectCamera;
                cam.position.copy(view.pos);
                cam.quaternion.copy(view.quat);
                if (view.ortho) {
                    setOrtho(cam, view.height, camAspect, 0.01, 1000);
                } else {
                    cam.fov = view.fov;
                    cam.aspect = camAspect;
                    cam.updateProjectionMatrix();
                }
            } else {
                cam = this.freeCamera;
                cam.aspect = camAspect;
                cam.updateProjectionMatrix();
            }
        }
        // The base track's Crop and Frame (engine/videoFrame.js): the frame
        // as the camera shows it, cropped, fitted, placed and turned, so the
        // camera's projection takes it and the footage, its mattes and depth
        // map follow (coverQuad); the backdrop shows where it no longer
        // covers the frame (maskBase). Not while rotoscoping, which draws on
        // the footage as shot.
        this.baseCrop = null;
        this.baseBg = baseP?.canvasColor || '#000000';
        if (baseP) {
            this.trackPics.set(base.track.id, {
                picAspect: camAspect, own: pic.own ? [pic.w / pic.outH, pic.h / pic.outH] : null, aspect, p: baseP, base: true,
            });
        }
        if (baseP) {
            this.baseCrop = baseFrame(aspect, baseP, pic.own ? pic : null);
            frameProjection(cam, this.baseCrop);
        }
        // How big the base's picture is drawn against the frame (its height,
        // in the frame's): what is sized in screen pixels (points, wisps,
        // lines) is scaled with it, as if drawn at the picture's own size.
        const zoomE = this.baseCrop?.K.elements;
        const zoom = zoomE ? Math.max(1e-3, Math.hypot(zoomE[4] * aspect, zoomE[5])) : 1;
        this.pictureZoom = zoom;
        cam.updateMatrixWorld(true);
        this.activeCamera = cam;
        if (!sub) this.gizmo.camera = cam;

        // Recording a path: the free camera, sampled on the timeline.
        if (this.recording && opts.playing && this.mode !== 'preview' && !sub) {
            this.recording.samples.push({
                t: Math.round(t * 1000) / 1000,
                p: this.freeCamera.position.toArray().map((v) => Math.round(v * 1e4) / 1e4),
                q: this.freeCamera.quaternion.toArray().map((v) => Math.round(v * 1e5) / 1e5),
                fov: this.freeCamera.fov,
            });
        }

        // ---- Scene contents
        const music = this.analysis.music;
        const freq = this.analysis.spectrumAt?.(t) || null;
        // The audio reaction's scatter follows the timeline's frame, so a
        // paused frame holds still (and what is tracked in it does too).
        setReactSeed(Math.floor(t * (P.output?.fps || 30) + 1e-6));
        const live = !!freq;
        const behind = { points: false, mesh: false, wire: false };
        // What the take's mattes do to each of its parts ('take', 'hidden' or 'over').
        const matteOf = (p) => (p && p.depthLayer !== 'behind' ? matteModeOf(p) : 'take');
        const takeMatte = { points: 'take', mesh: 'take', wire: 'take' };

        // The footage, followed (or, exporting, decoded) when it is shown,
        // when a matte shows it over hidden footage, or when a depth take's
        // points and map take their colour from it (in edit mode too).
        const showFootage = this.programView && base?.media.kind === 'take' && (footageP?.visible !== false || !!this.roto?.on);
        // With footage hidden, mattes can still put the real object in front:
        // the footage is then followed but only ever drawn inside a matte.
        const matteOnly = !showFootage && this.programView && base?.media.kind === 'take'
            && !!takeP?.mattesOverHidden && takeP?.mattesOn !== false;
        const depthFootage = !!rig?.isDepth && base?.media.kind === 'take';
        let footageTex = null;
        if (showFootage || matteOnly || depthFootage) {
            footageTex = opts.exportFrame ? opts.exportFrame(base.media.id) : this.pool.follow(base.clip, base.media, t, { playing: !!opts.playing });
        }

        // Objects drawn at the footage's depth (Layer: At depth): only through
        // the take's camera, where the footage is what they are behind.
        const atDepthOn = this.programView && base?.media.kind === 'take' && !!rig;
        const atDepthAny = atDepthOn && objects.some((o) => {
            const p = resolved.get(o.id);
            return p?.depthLayer === 'depth' && p.visible !== false;
        });
        if (rig?.isDepth) {
            const pts = ofType('depthPoints');
            rig.update({ take: takeP, points: pts }, {
                atDepth: atDepthAny,
                takeTime, dir: src?.dir ?? 1, footage: footageTex, time: t, freq, live, drawSize, ss: this.ss * zoom, zoom,
                // Editing: the whole take as one still cloud, not the frame's cone.
                world: this.mode === 'edit' && !exporting && !this.programView,
            });
            behind.points = pts?.depthLayer === 'behind';
            takeMatte.points = matteOf(pts);
        } else if (rig) {
            const pts = ofType('scanPoints');
            const mesh = ofType('scanMesh');
            const wire = ofType('scanWire');
            // The scan's shared edits, this take's own, or none (meshSource).
            rig.editKey = editKeyFor(rig.fingerprint, rig.take, mesh?.meshSource);
            const editsOf = (key) => (key ? this.meshEdits?.()[key]?.doc || null : null);
            rig.applyEdits(editsOf(rig.editKey));
            // Drawn smoother, if its Surface asks (a copy: the editor still edits the scan).
            rig.smooth(mesh);
            // Each part's own version, if it isn't the drawn one (Versions).
            const version = (src) => {
                const key = !src || src === 'drawn' ? rig.editKey : editKeyFor(rig.fingerprint, rig.take, src);
                return rig.geometryFor(key, editsOf(key));
            };
            if (rig.occluder) rig.occluder.geometry = version(mesh?.occludeSource) || rig.occluder.geometry;
            if (rig.catcher) rig.catcher.geometry = version(mesh?.shadowSource) || rig.catcher.geometry;
            rig.glowGeometry = version(mesh?.glowSource);
            rig.keepVersions();
            rig.apply({ take: takeP, points: pts, mesh, wire }, drawSize, this.ss * zoom, zoom);
            rig.applyLook(this.looks?.()[S.take]);
            rig.react(pts, wire, freq, live);
            rig.animatePoints(pts, t, drawSize, this.ss * zoom);
            behind.points = pts?.depthLayer === 'behind';
            behind.mesh = mesh?.depthLayer === 'behind';
            behind.wire = wire?.depthLayer === 'behind';
            Object.assign(takeMatte, { points: matteOf(pts), mesh: matteOf(mesh), wire: matteOf(wire) });
        }
        const f = {
            // What expressions read now: variables and splines.
            globals: globalsOf(frame, P),
            // What links read at other times (a spline's spin adds its rates up from 0 s).
            frame,
            // A spline whose points are being dragged holds its spin still, so they go where they're pulled.
            holdSpin: this.dragging && (this.cornerTargetNow?.kind === 'spline' || this.cornerTargetNow?.kind === 'manifold') ? this.cornerTargetNow.obj.id : null,
            music, time: t, take: takeTime, freq, live, drawSize, renderer: this.renderer, scene: this.scene, camera: cam,
            // The Background's world as a cube map (graded as it shows), when it has one: what reflects the scene sees it.
            backdropCube: () => this.bgWorld?.cube() || null,
            // The scan's mesh as drawn, and its textures (one per part), for text and images laid onto it.
            scanSurface: rig?.mesh ? { mesh: rig.mesh, maps: (rig.texturedList || []).map((m) => m?.map || null) } : null,
            exporting, playing: !!opts.playing, envReady: !!rig?.envMesh, ss: this.ss * zoom,
            // The scene's light (for objects that shade by hand: a Bulb), and the output's width (for sizes in output pixels).
            sun: this.sun, ambient: this.ambient, outW: this.project?.output?.width || 1440,
            // A window shows at its drawn size while one of its corners is dragged.
            holdWindow: this.dragging && this.cornerTargetNow?.kind === 'window' ? S?.adapters.get(this.cornerTargetNow.obj.id) : null,
        };
        if (S) {
            // Parents first, so their children are placed from where they are now.
            const order = objects.some((o) => o.parentId) ? [...objects.filter((o) => !o.parentId), ...objects.filter((o) => o.parentId)] : objects;
            // Which of each spline's points are objects of their own (and draw their own markers).
            const owners = new Map();
            objects.forEach((o) => {
                if (o.type !== 'splinePoint' || !o.pointLabel) return;
                if (!owners.has(o.parentId)) owners.set(o.parentId, new Set());
                owners.get(o.parentId).add(o.pointLabel.index);
            });
            // Stand-ins first of all: what is kept in front of the real surfaces is placed by where they are now.
            f.surfaces = [];
            const fits = [];
            const early = new Set(order.filter((o) => !o.parentId && (resolved.get(o.id)?.role === 'occluder' || o.type === 'area')));
            [...early, ...order.filter((o) => !early.has(o))].forEach((o) => {
                const a = S.adapters.get(o.id);
                if (!a) return;
                if (o.type === 'spline') a.knotOwners = owners.get(o.id) || null;
                if (o.type === 'splinePoint') {
                    a.look = resolved.get(o.parentId) || {};
                    a.parentId = o.parentId;
                }
                a.selected = o.id === this.selectedId;
                this.attach(o, a, S, resolved, f);
                a.sync(o, resolved.get(o.id), f);
                a.update(dt, f);
                this.applyStretch(o, a, resolved.get(o.id));
                if (a.onSurface) this.placeOnSurface(o, a, rig, f, fits);
                if (a.isArea && rig?.isDepth) { rig.root.updateMatrixWorld(true); const s = a.surfaceNow(rig); if (s) f.surfaces.push(s); }
            });
            if (rig?.isDepth) this.surfaceFits?.keepOnly(rig, fits);
            this.surfacesNow = f.surfaces;
        }
        // Text, pictures and visualizers drawing nothing at all now (empty
        // words from a blank Text controller, say) are as good as hidden.
        S?.adapters.forEach((a, id) => { if (a.text?.blank?.()) this.hiddenIds.add(id); });
        // What is laid over the frame now (2D), each drawn in its place in the stack (runStack).
        this.flatNow = new Map();
        S?.adapters.forEach((a, id) => {
            const p = resolved.get(id);
            if (a.text && p?.space === 'frame' && a.object.visible && !this.hiddenIds.has(id)) this.flatNow.set(id, { a, p });
        });
        // Whether the real scene is there to catch shadows and glow: the
        // footage (or a depth take's Depth map) shown, or the scan's mesh
        // drawn. Hidden, its invisible catchers would lay shadows and glow
        // over whatever is behind (a backdrop, a model standing in for the
        // place). A stage has no real scene: its stand-ins always catch.
        const realSurface = !rig || showFootage || matteOnly || !!rig.mesh?.visible
            || (!!rig.isDepth && this.programView && ofType('depthMap')?.visible === true);
        this.placeLights(S);
        this.placeSun(S, sunP, realSurface);
        this.footageNow = footageTex;
        this.placeEmission(S, rig, ofType, realSurface, t);
        if (!sub) {
            this.syncHelpers(objects, resolved, S, takeTime);
            this.syncCorners(this.cornerTarget(objects, S), cam);
            this.syncGizmo();
            this.meshEditor.frame(meshEditing && S && S.id === this.meshEdit.sceneId ? rig : null, cam, drawSize);
        }

        // ---- Layers: behind or in front of the footage
        let behindCount = rig ? rig.assignLayers(behind, takeMatte) : 0;
        // Anything hidden behind the mattes on its own (they are followed for it).
        let hiddenCount = Object.values(takeMatte).filter((m) => m === 'hidden').length;
        // Glass is drawn in a pass of its own (drawGlass), which wants the frame in a target.
        this.glassWanted = false;
        // Fog is laid over the 3D once it is drawn (drawFog), which wants the frame in a target.
        this.fogWanted = false;
        S?.adapters.forEach((a) => { if (a.isFog && a.fogNow()) this.fogWanted = true; });
        if (S) {
            S.adapters.forEach((a, id) => {
                // Windows keep the camera layers their passes draw them on.
                if (a.model?.cutMesh) return;
                // A stand-in shape hides things as the scan's depth-only copy does, on both layers.
                if (a.standIn) { a.assignStandInLayers(); return; }
                const p = resolved.get(id);
                const back = p?.depthLayer === 'behind';
                // What the mattes do to it (a spline's points as to their spline). Laid
                // over the frame (2D) it has no Behind footage: its own setting, always.
                const flat = a.text && p?.space === 'frame';
                const matte = flat ? matteModeOf(p) : matteOf(a.parentId ? resolved.get(a.parentId) || p : p);
                if (matte === 'hidden' && a.object.visible) hiddenCount++;
                // Laid over the frame (2D): on a layer of its own, drawn only in the stack.
                if (flat) {
                    const flatWalk = (o) => {
                        if (o !== a.object && o.userData.objectId && o.userData.objectId !== id) return;
                        o.layers.set(o.userData.handle ? LAYER.OVERLAY : LAYER.FLAT_LAST);
                        o.children.forEach(flatWalk);
                    };
                    flatWalk(a.object);
                    return;
                }
                const matteBit = matte === 'over' ? 1 << LAYER.OVER_MATTE : matte === 'hidden' ? 1 << LAYER.UNDER_MATTE : 0;
                // At the footage's depth (a spline's points as their spline is): drawn in drawAtDepth.
                const depthBit = atDepthOn && (a.parentId ? resolved.get(a.parentId) || p : p)?.depthLayer === 'depth' ? 1 << LAYER.AT_DEPTH : 0;
                // And the shadow map it casts into (a spline's points cast into their spline's).
                // (A spline's points cast as their spline says.)
                const castsNow = a.object.visible && !!(a.model?.op?.castShadow ?? (a.parentId && S.adapters.get(a.parentId)?.model?.op?.castShadow));
                const lightBit = castsNow ? LIGHT_CAST_BIT : 0;
                const mask = (1 << (back ? LAYER.BEHIND : LAYER.FRONT)) | matteBit | depthBit | lightBit
                    | (this.casterBits.get(id) || this.casterBits.get(a.parentId) || 0);
                const walk = (o) => {
                    // A child object's nodes are its own to set.
                    if (o !== a.object && o.userData.objectId && o.userData.objectId !== id) return;
                    if (o.userData.handle) o.layers.set(LAYER.OVERLAY);
                    else if (o.userData.glass) {
                        // Glass: on its own layer, held off the mattes as its Mattes says (drawGlass);
                        // and, if it casts, in its shadow map's layer too (the sun's shadow cameras see only that).
                        o.layers.set(LAYER.GLASS);
                        if (o.castShadow) o.layers.mask |= (this.casterBits.get(id) || this.casterBits.get(a.parentId) || 0) | lightBit;
                        o.userData.glassMatte = matte;
                        if (a.object.visible) this.glassWanted = true;
                    } else if (o.layers.mask !== mask && o.layers.mask !== (1 << LAYER.WIN_CUT) && o.layers.mask !== (1 << LAYER.WIN_FX)) o.layers.mask = mask;
                    o.children.forEach(walk);
                };
                walk(a.object);
                if (back && a.object.visible) behindCount++;
            });
        }

        // ---- Footage
        this.bgQuad.visible = !!footageTex && showFootage;
        if (footageTex) {
            if (this.bgQuad.material.map !== footageTex) { this.bgQuad.material.map = footageTex; this.bgQuad.material.needsUpdate = true; }
            this.bgQuad.material.opacity = showFootage ? (footageP?.opacity ?? 1) : 1;
            // Graded as it is laid down (also where a matte shows it over hidden footage).
            setPictureGrade(this.bgQuad.material, footageP);
        }
        // Covering the frame, footage shown or not: mattes and windows are laid by it.
        this.coverQuad(this.bgQuad, rig?.track?.intrinsics, aspect);
        // A depth take's Depth map, over the footage, covering the frame as it does.
        const mapShown = this.programView && base?.media.kind === 'take' && !!rig?.isDepth
            && this.depthMap.apply(ofType('depthMap'), rig, footageTex, t, this.floatLinear);
        if (!mapShown) this.depthMap.mesh.visible = false;
        else {
            this.coverQuad(this.depthMap.mesh, rig.track?.intrinsics, aspect);
            // Mattes and windows crop by the footage quad's cover, footage shown or not.
            this.coverQuad(this.bgQuad, rig.track?.intrinsics, aspect);
        }
        // Whether the real scene is in the picture: objects at depth are behind it only then.
        this.realShown = this.bgQuad.visible || !!mapShown;

        // Plain video layers over the base (preview only); and under it, those
        // that show behind a scene whose Background is Transparent (and the
        // scene under them, drawn above into a picture of its own: framed,
        // graded and with its quad trees and sorts as its base track is).
        const layerOf = (ov) => {
            const scenePic = subPics.get(ov.clip.id);
            if (is3D(ov.media)) {
                if (!scenePic) return null;
                const tr = resolveTrack(ov.track, frame);
                return {
                    tex: scenePic, opacity: tr.opacity ?? 1, media: ov.media, trackId: ov.track.id, grade: null, p: tr, scene: true,
                };
            }
            const tex = opts.exportFrame ? opts.exportFrame(ov.media.id) : this.pool.follow(ov.clip, ov.media, t, { playing: !!opts.playing });
            if (!tex) return null;
            const tr = resolveTrack(ov.track, frame);
            const L = {
                tex, opacity: tr.opacity ?? 1, media: ov.media, trackId: ov.track.id, grade: ov.track.id === this.gradeBypass ? null : tr, p: tr,
            };
            const [w, h] = this.layerDims(L);
            const outH = P.output?.height || 0;
            this.trackPics.set(ov.track.id, {
                picAspect: w / h, own: outH > 0 ? [w / outH, h / outH] : null, aspect, p: tr, base: false,
            });
            return L;
        };
        const layers = this.programView ? program.overlays.map(layerOf).filter(Boolean) : [];
        const underLayers = shownUnder.map(layerOf).filter(Boolean);
        // A layer laid with a blend other than Normal is drawn alone and
        // blended in the stack, which needs the frame in a target.
        this.tracksBlend = layers.some((L) => blendsOver(L.p));
        const keep = this.keepMedia;
        if (showFootage || matteOnly || depthFootage) keep.add(base.media.id);
        program.overlays.forEach((o) => keep.add(o.media.id));
        shownUnder.forEach((o) => { if (!is3D(o.media)) keep.add(o.media.id); });
        if (!exporting && !sub) this.pool.park(keep);

        // Rotoscoping on plain footage: the frame and nothing over it.
        if (this.roto?.on && this.roto.plain && !sub) {
            const r0 = this.renderer;
            r0.setRenderTarget(null);
            r0.setClearColor(0x000000, 1);
            r0.clear();
            this.depthMap.mesh.visible = false;
            if (footageTex) {
                frameQuad(this.bgQuad, 1, 1, null);
                this.bgQuad.material.opacity = 1;
                // Mattes are drawn on the footage as shot.
                setPictureGrade(this.bgQuad.material, null);
                r0.render(this.bgScene, this.bgCamera);
            }
            this.lastTime = t;
            return;
        }

        // Mattes on the take's frame.
        const mattesOn = (showFootage || (matteOnly && !!footageTex)) && takeP?.mattesOn !== false && rig?.track && !rig.track.unsolved;
        // Objects hidden behind the mattes on their own want every one of
        // them, whatever the holdouts and the footage are doing.
        const hiding = hiddenCount > 0 && this.mode === 'preview' && base?.media.kind === 'take' && !!rig?.track && !rig.track.unsolved;
        let holdTex = [];
        let hideTex = [];
        // Each take's mattes their own (two takes on at once don't fight over one set).
        this.mattes = this.matteSet(S?.take);
        if (S?.take) {
            this.mattes.set(S.take, mattesFor(S.take));
            if (mattesOn || hiding) {
                const ids = Array.from(this.mattes.tracks.keys());
                const idx = Math.max(0, Math.min(rig.track.frame_count - 1, Math.floor(takeTime * rig.track.fps + 1e-3)));
                let all = hiding ? [...ids] : [];
                if (mattesOn) {
                    const holdMap = objects.find((o) => o.type === 'take')?.extra?.matteHoldout || {};
                    const winMattes = [];
                    S.adapters.forEach((a) => { if (a.model?.op?.matte) winMattes.push(a.model.op.matte); });
                    this.blobActive.forEach(({ p }) => { if (p.spawnWindows && p.matte) winMattes.push(p.matte); });
                    all = [...all, ...ids.filter((id) => holdMap[id] !== false), ...winMattes];
                    holdTex = ids.filter((id) => holdMap[id] !== false).map((id) => this.mattes.texture(id)).filter(Boolean);
                }
                all = Array.from(new Set(all));
                if (!opts.exportFrame) this.mattes.follow(all, idx, src?.dir < 0);
                this.matteFrame = { all, idx, back: src?.dir < 0 };
                if (hiding) hideTex = ids.map((id) => this.mattes.texture(id)).filter(Boolean);
            }
        }
        // Hiding needs the frame in a target it can read back (applyEffects).
        this.frameWanted = hideTex.length > 0;

        this.compose({
            cam, behindCount, footage: this.bgQuad.visible || this.depthMap.mesh.visible, matteFootage: matteOnly && !!footageTex, holdTex, hideTex, layers, underLayers, S, frame, sortNow: exporting, objects,
            baseTrack: base?.track?.id || null, into: sub?.into || null,
        });
        if (sub) {
            this.activeSceneId = sub.prevScene;
            return true;
        }
        this.lastTime = t;
        this.dirty = false;
        return true;
    }

    /** Scene `sceneId`'s Background world (engine/backdrop.js), made on first use. */
    backdropFor(sceneId) {
        if (!this.bgWorlds) this.bgWorlds = new Map();
        const key = sceneId || '';
        let b = this.bgWorlds.get(key);
        if (!b) {
            b = new Backdrop(this.renderer);
            b.onLoad = () => { this.dirty = true; };
            this.bgWorlds.set(key, b);
        }
        return b;
    }

    /** The scene a take's or stage's media is (its id), or null. */
    sceneOfMedia(m) {
        if (!m) return null;
        if (m.kind === 'stage') return m.sceneId || null;
        if (m.kind === 'take') return this.project.scenes.find((s) => s.take === m.src?.take)?.id || null;
        return null;
    }

    /** Whether a scene's Background is Transparent now. */
    sceneClear(sceneId, frame) {
        const o = sceneId && this.project.objects.find((x) => x.sceneId === sceneId && (x.type === 'take' || x.type === 'stage'));
        return !!o && resolveObject(o, frame).bgMode === 'clear';
    }

    /**
     * What shows under the base of `program` (bottom first): nothing, unless
     * its scene's Background is Transparent; then the clips under it, down
     * to and including the first other scene (whose own Transparent
     * Background shows what is under it in turn: underShown again, when
     * that scene is drawn).
     */
    underShown(program, frame) {
        const { base, underlays } = program;
        if (!base || !underlays.length || !this.sceneClear(this.sceneOfMedia(base.media), frame)) return [];
        const out = [];
        for (let i = underlays.length - 1; i >= 0; i--) {
            out.unshift(underlays[i]);
            if (is3D(underlays[i].media)) break;
        }
        return out;
    }

    /**
     * Every clip showing under the base of `program`, through the scenes
     * under it that show what is under them (the exporter decodes these).
     */
    allShownUnder(program, frame) {
        const out = [];
        let prog = program;
        for (let depth = 0; depth < 4; depth++) {
            const shown = this.underShown(prog, frame);
            out.push(...shown);
            const u = shown.find((x) => is3D(x.media));
            if (!u) break;
            prog = { base: u, overlays: [], underlays: prog.underlays.slice(0, prog.underlays.indexOf(u)) };
        }
        return out;
    }

    /** The mattes of take `take` (a set each, kept while the engine lives). */
    matteSet(take) {
        if (!this.matteSets) this.matteSets = new Map();
        const key = take || '';
        if (!this.matteSets.has(key)) this.matteSets.set(key, new MatteSet());
        return this.matteSets.get(key);
    }

    /**
     * The take's solve at `takeTime`: where its camera was and the lens it
     * filmed through (a zoom take's own focal at that frame; a depth take's
     * through its Take's focal scale), or null without one.
     */
    solveView(rig, takeTime, takeP) {
        if (!rig?.track || rig.track.unsolved || takeTime == null) return null;
        // A depth take's camera holds at each frame's pose, stepping with its footage and depth.
        const pose = rig.isDepth ? rig.poseAt(takeTime) : poseAt(takeTime, rig.track);
        if (!pose) return null;
        const intr = rig.isDepth
            ? rig.intrinsics(Math.max(0.05, Number.isFinite(takeP?.focalScale) ? takeP.focalScale : 1)) || rig.track.intrinsics
            : intrinsicsAt(rig.track.intrinsics, pose);
        if (!intr) return null;
        return {
            pos: pose.pos, quat: pose.quat, intr, fov: 2 * Math.atan(intr.height / (2 * intr.fy)) / D2R, solve: true, ortho: false, height: 4,
        };
    }

    /**
     * The backdrop (colour `bg`) over `target` wherever the base track's
     * picture isn't now it is framed (fitted inside, scaled down, cropped
     * in place, turned), softly at its soft edges (videoFrame.js baseFrame).
     */
    maskBase(target, bg) {
        const f = this.baseCrop;
        if (!this.baseMask) {
            this.baseMask = new FullScreenQuad(new THREE.ShaderMaterial({
                uniforms: { toBox: { value: new THREE.Matrix4() }, feather: { value: new THREE.Vector2() }, color: { value: new THREE.Color() } },
                vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
                fragmentShader: `uniform mat4 toBox; uniform vec2 feather; uniform vec3 color; varying vec2 vUv;
                    void main() {
                        vec2 q = (toBox * vec4(vUv * 2.0 - 1.0, 0.0, 1.0)).xy;
                        vec2 d = 1.0 - abs(q);
                        float ix = feather.x > 0.0 ? smoothstep(0.0, 2.0 * feather.x, d.x) : step(0.0, d.x);
                        float iy = feather.y > 0.0 ? smoothstep(0.0, 2.0 * feather.y, d.y) : step(0.0, d.y);
                        gl_FragColor = vec4(color, 1.0 - ix * iy);
                    }`,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            }));
        }
        const u = this.baseMask.material.uniforms;
        u.toBox.value.copy(f.toBox);
        u.feather.value.set(f.feather[0], f.feather[1]);
        // The backdrop as it is drawn (linear light, as the frame here is).
        u.color.value.copy(bg);
        this.renderer.setRenderTarget(target);
        this.baseMask.render(this.renderer);
    }

    /** Scale the footage quad to cover an output of `aspect`, as the solve's frustum is (framed as it is). */
    coverQuad(quad, intr, outAspect) {
        // Covering the base's picture: the output, or a picture of its own.
        const aspect = this.picAspect || outAspect;
        const src = intr ? intr.width / intr.height : aspect;
        const sx = aspect > src ? 1 : src / aspect;
        const sy = aspect > src ? aspect / src : 1;
        // And framed as the camera is, when the base track is.
        frameQuad(quad, sx, sy, this.baseCrop);
    }

    /**
     * The scene's sun (`p`, its resolved parameters; null when the scene has
     * none). Hidden, it gives no light and casts nothing, its Sky fill kept;
     * deleted, there is only a dim fill. `real` is whether the real scene is
     * there to catch shadows (see renderAt): the footage shown, or the scan.
     */
    placeSun(S, p, real = true) {
        const none = !p;
        const off = none || p.visible === false;
        const sun = p || { azimuth: 45, elevation: 47, intensity: 1.1, color: '#ffffff', ambient: 0.25, shadows: false, shadowOpacity: 0.4, shadowSoftness: 0.5 };
        const az = sun.azimuth * D2R;
        const el = sun.elevation * D2R;
        const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
        if (S) dir.applyQuaternion(S.root.getWorldQuaternion(new THREE.Quaternion())).normalize();
        this.sun.color.set(sun.color);
        this.sun.intensity = off ? 0 : sun.intensity;
        this.ambient.intensity = sun.ambient;
        this.fill.intensity = sun.ambient * 0.64;
        this.sunHelper.visible = !off;
        // Each thing that casts, and where it is.
        const casters = [];
        S?.adapters.forEach((a, id) => {
            if (!a.object.visible || !(a.model?.op?.castShadow ?? false)) return;
            // A curve rewrites its geometry every frame, so it says where it is itself.
            const own = a.shadowBox ? a.shadowBox() : undefined;
            const b = new THREE.Box3();
            if (own) b.copy(own);
            else if (own === undefined) casterBox(a.object, b);
            if (!b.isEmpty()) casters.push({ id, box: b });
        });
        const box = new THREE.Box3();
        casters.forEach((c) => box.union(c.box));
        const casting = !off && !!sun.shadows && casters.length > 0;
        // The catchers take the sun's shadows, as dark as it says, and the Lights', each as dark as its own says (lighting.js).
        const catching = (casting || !!this.lightCast) && real;
        const darkness = casting ? sun.shadowOpacity : 0;
        if (S?.rig?.catcher) {
            // A depth take's catcher is its depth as a mesh, made for the frame
            // when something casts (unless its Take leaves catching to fitted geometry).
            const own = catching && !(S.rig.isDepth && this.depthCatch?.shadows === false);
            if (own) S.rig.ensureSurface?.();
            S.rig.catcher.visible = own;
            S.rig.catcher.material.opacity = darkness;
        }
        // Stand-in shapes catch shadows where they replace the scan.
        S?.adapters.forEach((a) => a.setShadowCatch?.(catching, darkness));
        const center = box.isEmpty() ? (S?.rig?.sphere ? S.root.localToWorld(S.rig.sphere.center.clone()) : new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
        this.sunHelper.position.copy(center).addScaledVector(dir, 0.8);
        this.sunHelper.setDirection(dir.clone().negate());

        // One shadow map per caster (the last takes any past MAX_SHADOW_MAPS),
        // each covering just its caster as the sun sees it: a shadow falls
        // straight behind its caster along the light, so that is all a map
        // needs, and all its texels go on it. One map over everything spreads
        // them over the gaps between, and once a texel is wider than the
        // softness the shadow blurs to the texel instead.
        const maps = [];
        if (casting) {
            casters.forEach((c, i) => {
                const k = Math.min(i, MAX_SHADOW_MAPS - 1);
                if (!maps[k]) maps[k] = { box: new THREE.Box3(), ids: [] };
                maps[k].box.union(c.box);
                maps[k].ids.push(c.id);
            });
        }
        this.casterBits.clear();
        // Softness is a size in the scene (cm: hundredths of a scene unit),
        // the same however much a map covers. Three's filter blurs over
        // `radius` texels with 17 samples; past a few texels they show as
        // separate copies, so a soft shadow gets a coarser map (and a radius
        // of a couple of texels) rather than a wide one.
        const unit = S ? S.root.getWorldScale(new THREE.Vector3()).x : 1;
        const soft = Math.max(0, sun.shadowSoftness ?? 0.5) * 0.01 * unit;
        const v = new THREE.Vector3();
        const fits = maps.map((m, k) => {
            const l = this.shadowSuns[k];
            const mc = m.box.getCenter(new THREE.Vector3());
            l.target.position.copy(mc);
            l.target.updateMatrixWorld();
            l.position.copy(mc).addScaledVector(dir, 20);
            l.updateMatrixWorld();
            const c = l.shadow.camera;
            c.position.copy(l.position);
            c.lookAt(l.target.position);
            c.updateMatrixWorld(true);
            const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
            const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
            for (let i = 0; i < 8; i++) {
                v.set(i & 1 ? m.box.max.x : m.box.min.x, i & 2 ? m.box.max.y : m.box.min.y, i & 4 ? m.box.max.z : m.box.min.z).applyMatrix4(c.matrixWorldInverse);
                lo.min(v);
                hi.max(v);
            }
            const pad = Math.max(0.02, 0.04 * Math.max(hi.x - lo.x, hi.y - lo.y));
            Object.assign(c, {
                left: lo.x - pad,
                right: hi.x + pad,
                bottom: lo.y - pad,
                top: hi.y + pad,
                // From just before the nearest caster to well past the farthest, where its shadow lands.
                near: Math.max(0.01, -hi.z - 1),
                far: -lo.z + 40,
            });
            c.updateProjectionMatrix();
            const bit = 1 << (SHADOW_LAYER0 + k);
            c.layers.mask = bit;
            m.ids.forEach((id) => this.casterBits.set(id, bit));
            const extent = Math.max(c.right - c.left, c.top - c.bottom);
            let size = this.maxShadowSize;
            // Down to 128 texels: a map fitted to one small model is a few
            // tenths of a metre, and at 512 its radius reached seven texels.
            if (soft > 0) while (size > 128 && soft / (extent / size) > 2.5) size /= 2;
            return { extent, size };
        });
        // At most three full-size maps' worth of memory (each 4096 map is 64 MB);
        // past that the widest give way first.
        const budget = 3 * this.maxShadowSize * this.maxShadowSize;
        for (;;) {
            const used = fits.reduce((s, f) => s + f.size * f.size, 0);
            if (used <= budget) break;
            const widest = fits.filter((f) => f.size > 512).sort((a, b) => b.extent / b.size - a.extent / a.size)[0];
            if (!widest) break;
            widest.size /= 2;
        }
        this.shadowSuns.forEach((l, k) => {
            const on = k < fits.length;
            l.castShadow = on;
            if (k > 0) l.visible = on;
            if (!on) return;
            const sh = l.shadow;
            const { extent, size } = fits[k];
            if (sh.mapSize.x !== size) {
                sh.mapSize.set(size, size);
                sh.map?.dispose();
                sh.map = null;
            }
            sh.radius = soft / (extent / size);
        });
        // Thin lines and small dots cast at least a texel or so wide, so their shadows stay solid.
        if (fits.length) {
            const texelOf = new Map(fits.map((ft, k) => [1 << (SHADOW_LAYER0 + k), ft.extent / ft.size]));
            S.adapters.forEach((a, id) => {
                const bit = this.casterBits.get(id) || this.casterBits.get(a.parentId);
                if (bit) a.setShadowTexel?.(texelOf.get(bit));
            });
        }
        // With no casters the sun still aims at the scene.
        if (!fits.length) {
            this.sun.target.position.copy(center);
            this.sun.target.updateMatrixWorld();
            this.sun.position.copy(center).addScaledVector(dir, 20);
            this.sun.updateMatrixWorld();
        }
    }

    /**
     * Stand-in `a` (object `o`) on a depth take, moved onto the surface its
     * outline is on in this frame (engine/surfaceFit.js), and that surface
     * told to what keeps in front of it (`f.surfaces`). `keys`: the fits this
     * frame asked for.
     */
    placeOnSurface(o, a, rig, f, keys) {
        let v = null;
        if (a.follows && rig?.isDepth && rig.codes) {
            if (!this.surfaceFits) this.surfaceFits = new SurfaceFits(() => { this.dirty = true; });
            rig.root.updateMatrixWorld(true);
            const p = a.op;
            const moved = (k) => !!o.links?.[k];
            const still = !['posX', 'posY', 'posZ', 'rotX', 'rotY', 'rotZ', 'scale', 'stretchX', 'stretchY', 'stretchZ', 'width', 'height'].some(moved);
            const w = Math.max(1e-6, p.width ?? 0.5);
            const h = Math.max(1e-6, p.height ?? 0.5);
            v = this.surfaceFits.at(rig, a.group, w, h, still);
            keys.push(this.surfaceFits.last);
            if (v) {
                const cam = rig.camGroup.matrixWorld;
                f.surfaces.push({ v, cam, inv: cam.clone().invert(), plane: a.group.matrixWorld.clone().invert().multiply(cam), w, h });
            }
        }
        a.onSurface(v, rig?.camGroup?.matrixWorld || null);
    }

    /** A brightness to keep Lit area `id` under: well past most of it, where that means anything (1: nothing left out). */
    areaBright(id) {
        const a = this.adapterOf(id)?.adapter;
        const b = a?.isArea ? a.brightness(this.footageNow) : null;
        if (!b) return null;
        const at = b.hi * 1.6 + 0.2;
        return at < 0.7 ? Math.round(at * 100) / 100 : 1;
    }

    /** Once every stand-in's surface is known across the take (an export, before it draws). */
    async surfacesReady(sceneId) {
        const S = this.scenes.get(sceneId);
        if (!S?.rig?.isDepth) return;
        // (Asked for here as well: nothing may have been drawn of this scene yet.)
        S.adapters.forEach((a, id) => {
            const o = this.project.objects.find((x) => x.id === id);
            if (o && a.follows) this.placeOnSurface(o, a, S.rig, { surfaces: [] }, []);
            if (o && a.isArea) a.sync(o, o.params);
        });
        await this.surfaceFits?.ready();
        await Promise.all([...S.adapters.values()].filter((a) => a.isArea).map((a) => a.ready()));
    }

    /**
     * The scene's Lights (engine/lightObject.js) this frame, for the light
     * list (placeEmission): `lightsNow`, as many as there are, and `lightCast`,
     * whether any casts shadows onto the footage (placeSun's catchers).
     */
    placeLights(S) {
        const unit = S ? S.root.getWorldScale(new THREE.Vector3()).x : 1;
        this.lightsNow = [];
        S?.adapters.forEach((a) => {
            if (!a.isLight) return;
            const l = a.lightNow(unit);
            if (l && l.intensity > 0) this.lightsNow.push({ ...l, color: l.color.clone(), size: Math.min(this.maxShadowSize || 2048, l.size) });
        });
        this.lightCast = this.lightsNow.some((l) => l.shadows && l.shadowOpacity > 0);
    }

    /**
     * The scene's fogs (engine/fog.js) over `target`, the 3D drawn into it:
     * the scene's depth first (depth only, each thing grown and cut as it is
     * drawn: the 3D in front of the footage, glass and what is at depth; and
     * the real scene's, where the footage is to be fogged at its depth),
     * then the fog laid over by how much of it each pixel's view passes
     * through, the scene's point lights (Lights and emitters) glowing in it.
     */
    drawFog(S, cam, target, footage, t) {
        const fogs = [];
        S.adapters.forEach((a) => {
            if (!a.isFog) return;
            const f = a.fogNow();
            if (f) fogs.push(f);
        });
        if (!fogs.length) return;
        const r = this.renderer;
        const w = target.width;
        const h = target.height;
        if (!this.fogRT || this.fogRT.width !== w || this.fogRT.height !== h) {
            this.fogRT?.dispose();
            this.fogRT = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true });
            this.fogRT.depthTexture = new THREE.DepthTexture(w, h);
        }
        if (!this.depthOnly) this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
        const prevTarget = r.getRenderTarget();
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        const prevAuto = r.autoClear;
        const prevMask = cam.layers.mask;
        r.autoClear = false;
        r.setRenderTarget(this.fogRT);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, false);
        // The footage at its depth (the scan's depth-only copy, a depth take's surface), if a fog fogs it.
        const occ = footage && fogs.some((f) => f.p.fogFootage !== false) ? this.realSceneOccluder(S) : null;
        const occWas = occ ? occ.visible : false;
        if (occ) occ.visible = true;
        const skip = [];
        const swapped = [];
        const pointDepth = [];
        // (Not the gizmo: it reads its handles' own colours as it is placed, so theirs can't be swapped.)
        const gizmo = this.gizmo?.visible ? this.gizmo : null;
        if (gizmo) gizmo.visible = false;
        this.scene.traverseVisible((o) => {
            if (o.isLight) return;
            if (o.userData.handle || o.userData.frame2D || o.isLine || o.isSprite) { skip.push(o); return; }
            if (o.isPoints) {
                // Their own material (their size), writing depth only.
                const mats = (Array.isArray(o.material) ? o.material : [o.material]).filter((m) => m && m.depthWrite);
                if (!mats.length) skip.push(o);
                mats.forEach((m) => { if (m.colorWrite && !pointDepth.includes(m)) { m.colorWrite = false; pointDepth.push(m); } });
                return;
            }
            if (o.isMesh) {
                // Catchers and what draws without depth (glows, see-through fills) are not where anything is.
                const m = Array.isArray(o.material) ? o.material[0] : o.material;
                if (m && (m.isShadowMaterial || (m.transparent && !m.depthWrite && !o.userData.glass))) skip.push(o);
                else swapped.push([o, o.material]);
            }
        });
        skip.forEach((o) => { o.visible = false; });
        swapped.forEach(([o]) => { o.material = o.userData.passMaterials?.depth || withCut(this.depthOnly, o); });
        cam.layers.mask = (1 << LAYER.FRONT) | (1 << LAYER.GLASS) | (1 << LAYER.AT_DEPTH);
        r.render(this.scene, cam);
        pointDepth.forEach((m) => { m.colorWrite = true; });
        swapped.forEach(([o, m]) => { o.material = m; });
        skip.forEach((o) => { o.visible = true; });
        if (occ) occ.visible = occWas;
        if (gizmo) gizmo.visible = true;
        cam.layers.mask = prevMask;

        // The lights in it: the Lights, and what emits (Emission.fogRows), strongest first.
        const lights = [...(this.emission?.fogRows || [])].sort((a, b) => b.strength - a.strength);
        if (!this.fogPass) this.fogPass = new FogPass();
        r.setRenderTarget(target);
        this.fogPass.render(r, cam, this.fogRT.depthTexture, footage, fogs, lights, t);
        r.setRenderTarget(prevTarget);
        r.setClearColor(prevClear, prevAlpha);
        r.autoClear = prevAuto;
    }

    /**
     * The scene's local light (engine/lighting.js): its Lights and everything
     * in it that emits (engine/emission.js: splines, glyphs, text, shapes,
     * models, clouds of points, Bulbs, trees) written into the one list that
     * every surface reads; the shadows they ask for; and the glow catchers
     * (engine/glowCatcher.js), which show that light on the footage.
     */
    placeEmission(S, rig, ofType, real = true, time = 0) {
        if (!this.emission) {
            this.emission = new Emission();
            this.lightShadows = new LightShadows(LIGHT_CAST_BIT, this.renderer.capabilities.maxTextureSize);
            this.frontMask = new FrontMask();
        }
        const em = this.emission;
        const sources = [];
        const unit = S ? S.root.getWorldScale(new THREE.Vector3()).x : 1;
        if (S) {
            S.root.updateMatrixWorld(true);
            const P = rig?.cloud ? ofType(rig.pointsType || 'scanPoints') : null;
            if (P?.emitOn && P.visible !== false && rig.cloudReact?.base) {
                const g = rig.cloud.geometry;
                const total = g.getAttribute('position').count;
                sources.push({
                    id: `scan:${S.id}`,
                    pos: rig.cloudReact.base,
                    // A depth take's points colour on the GPU; it reads them off the footage for this (rig.pointColors).
                    col: P.colorMode === 'solid' ? null : (rig.pointColors || g.getAttribute('color')?.array || null),
                    count: Math.min(total, g.drawRange.count, rig.cloudReact.base.length / 3),
                    matrixWorld: rig.cloud.matrixWorld,
                    unit,
                    p: P.colorMode === 'solid' && P.emitColorMode !== 'solid' ? { ...P, emitColorMode: 'solid', emitColor: P.color } : P,
                });
            }
            S.adapters.forEach((a, id) => {
                const rec = a.rec;
                const p = a.op;
                if (!p?.emitOn || a.isLight) return;
                // What it drew this frame that shines.
                const drawn = a.emitPoints?.();
                if (drawn) { sources.push({ id, ...drawn, unit, p, object: a.object }); return; }
                if (!rec?.basePositions || !rec.instancedMesh || !a.group?.visible) return;
                sources.push({
                    id,
                    pos: rec.basePositions,
                    col: rec.instancedMesh.instanceColor?.array || null,
                    count: rec.count,
                    matrixWorld: rec.instancedMesh.matrixWorld,
                    unit,
                    p,
                    object: a.group,
                });
            });
        }
        const lit = em.update(this.lightsNow || [], sources, MAX_LIGHT_SHADOWS, S && this.surfacesNow?.length ? (q) => inFront(this.surfacesNow, q) : null);
        this.lightShadows.place(lit.shadows);
        // Every material that takes light takes the list's (once anything has shone: until then none is compiled for it).
        if (S && em.any) {
            S.adapters.forEach((a, id) => lightMaterials(a.object, em.owner(id, a.op?.emitSelf === true), id));
            if (rig) [rig.mesh, rig.catcher].forEach((o) => { if (o) lightMaterials(o); });
        }
        // (Caught on the real scene's surfaces only while it is there: see placeSun.)
        const glow = lit.footage && real;
        const how = { time, unit, footage: this.footageNow };
        // The scan's surface takes it where the mesh isn't drawn lit (hidden, or
        // scan-textured or flat): a lit mesh takes the light itself instead.
        if (rig?.mesh) {
            if (!rig.glowCatcher) {
                rig.glowCatcher = makeGlowCatcher(rig.mesh.geometry, { under: true });
                rig.root.add(rig.glowCatcher);
            }
            rig.glowCatcher.geometry = rig.glowGeometry || rig.mesh.geometry;
            const M = ofType('scanMesh');
            // A lit mesh takes the light itself, unless the glow is caught on another version.
            const own = rig.mesh.visible && M?.shading === 'shaded' && rig.glowCatcher.geometry === rig.mesh.geometry;
            rig.glowCatcher.visible = glow && !this.meshEditor.active && !own;
            if (rig.glowCatcher.visible) rig.glowCatcher.answer({ surfAdd: M?.glowAdd ?? 0 }, how);
        }
        // The scan's mesh and points, see-through, are drawn before what light does to them, as the footage is.
        [rig?.mesh, rig?.cloud].forEach((o) => {
            if (o) o.renderOrder = [].concat(o.material).some((m) => m?.transparent) ? CATCH_ORDER.scan : 0;
        });
        // A depth take's surface takes it as a scan's does (unless its Take says not).
        if (rig?.isDepth && rig.glowCatcher) {
            const own = glow && this.depthCatch?.glow !== false && !!rig.codes;
            if (own) { rig.ensureSurface(); rig.glowCatcher.answer({ surfAdd: this.depthCatch?.add ?? 0 }, how); }
            rig.glowCatcher.visible = own;
        }
        const ctx = { ...how, front: rig?.isDepth ? (mesh, p, v) => this.frontMask.of(rig, mesh, p, v) : null };
        S?.adapters.forEach((a) => a.setGlowCatch?.(glow, ctx));
    }

    // ---- Scene geometry (engine/sceneFitTool.js) ----------------------------------

    /** Pick geometry out of depth take `sceneId`'s scene: see SceneFitTool.start. */
    startSceneFit(opts) { this.sceneFit.start(opts); }

    stopSceneFit() { this.sceneFit.stop(); }

    /** The ground of depth take `sceneId`, fitted across the take: { params, name, note }. */
    async fitGround(sceneId) {
        const rig = this.scenes.get(sceneId)?.rig;
        if (!rig?.sampleTake) throw new Error('not a depth take');
        return fitGround(rig);
    }

    /** A camera and a frustum drawn for it, in one colour, on the overlay. */
    makeFrustum(color, ortho = false) {
        const cam = ortho ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.05, 0.4) : new THREE.PerspectiveCamera(50, this.outputAspect, 0.05, 0.4);
        this.scene.add(cam);
        const h = new THREE.CameraHelper(cam);
        const c = new THREE.Color(color);
        h.setColors(c, c, c, c, c);
        h.userData.cam = cam;
        h.layers.set(LAYER.OVERLAY);
        h.material.depthTest = false;
        h.material.transparent = true;
        h.renderOrder = 999;
        h.userData.ortho = ortho;
        this.helpers.add(h);
        return h;
    }

    /** Point a frustum's camera; its length follows the scene's size so it reads at any scale. */
    placeFrustum(h, pos, quat, fov, reach, orthoHeight = null) {
        const c = h.userData.cam;
        c.position.copy(pos);
        c.quaternion.copy(quat);
        if (c.isOrthographicCamera) {
            // An orthographic one shows its true width, its length the scene's.
            setOrtho(c, orthoHeight || 1, this.outputAspect, reach * 0.04, reach);
        } else {
            c.fov = fov;
            c.aspect = this.outputAspect;
            c.near = reach * 0.04;
            c.far = reach;
            c.updateProjectionMatrix();
        }
        c.updateMatrixWorld(true);
        h.update();
    }

    /**
     * Edit mode's furniture: the grid, every camera object's frustum (orange)
     * and the take's solved camera where it is now (cyan).
     */
    syncHelpers(objects, resolved, S, takeTime = null) {
        const edit = this.mode === 'edit' && !this.exporting;
        this.helpers.visible = edit;
        const frustums = this.editView?.frustums !== false;
        // A depth take's grid stays put under the whole take (its sphere follows the camera).
        const sphere = S?.rig?.worldSphere || S?.rig?.sphere;
        const reach = sphere ? Math.max(0.15, sphere.radius * 0.35) : 0.4;
        if (sphere) {
            const c = S.root.localToWorld(sphere.center.clone());
            this.grid.position.set(c.x, c.y - sphere.radius * 0.6, c.z);
        }
        const cams = objects.filter((o) => o.type === 'camera');
        const ids = new Set(cams.map((c) => c.id));
        this.cameraHelpers.forEach((h, id) => {
            if (ids.has(id)) return;
            h.removeFromParent();
            h.userData.cam.removeFromParent();
            this.cameraHelpers.delete(id);
        });
        cams.forEach((o) => {
            const pose = cameraPoseAt(o, resolved.get(o.id), takeTime ?? this.lastTime, this.lastSolve);
            let h = this.cameraHelpers.get(o.id);
            if (h && h.userData.ortho !== pose.ortho) {
                h.removeFromParent();
                h.userData.cam.removeFromParent();
                h = null;
            }
            if (!h) {
                h = this.makeFrustum('#ffb347', pose.ortho);
                h.traverse((x) => x.layers.set(LAYER.OVERLAY));
                this.cameraHelpers.set(o.id, h);
            }
            this.placeFrustum(h, pose.pos, pose.quat, pose.fov, reach, pose.height);
            // Off when asked, and the one looked through.
            h.visible = frustums && this.throughId !== o.id;
        });
        // The solve: where the real camera was at this moment of the take.
        if (!this.solveHelper) this.solveHelper = this.makeFrustum('#6fd3ff');
        const track = S?.rig?.track;
        const pose = track && !track.unsolved && takeTime != null
            ? (S.rig.isDepth ? S.rig.poseAt(takeTime) : poseAt(takeTime, track)) : null;
        // A camera object following the solve draws it instead.
        const shown = cams.some((o) => resolved.get(o.id)?.source === 'solve');
        this.solveHelper.visible = !!pose && frustums && !shown && this.throughId !== 'solve';
        if (pose) {
            // A depth take's camera films through its Take's focal scale.
            const intr = S.rig.isDepth ? S.rig.intrinsics() || track.intrinsics : intrinsicsAt(track.intrinsics, pose);
            const fov = THREE.MathUtils.radToDeg(2 * Math.atan(intr.height / (2 * intr.fy)));
            this.placeFrustum(this.solveHelper, pose.pos, pose.quat, fov, reach);
        }
    }

    /**
     * Draw `layer` (FRONT or BEHIND) of the scene. Shapes standing in for the
     * scan hide what is behind them, but not the scan itself: where the scan
     * dips just behind one (a floor under a ground plane laid over it, say),
     * the stand-in's depth would take the scan's mesh and points out in
     * patches. So with stand-ins in `S`, the scan's own parts are drawn
     * first, then the stand-ins and everything else, against the depth the
     * scan left.
     *
     * The scan's shadow and glow catchers wait for the second draw, with the
     * stand-ins' own: against the depth of both, the surface nearer the
     * camera catches, and each pixel takes each catch once (catchOnce).
     * Drawn first, the scan's would catch under a stand-in too, and its
     * shadow and glow would land twice where the stand-in also catches.
     */
    renderLayer(S, cam, layer, r = this.renderer) {
        const rig = S?.rig;
        let standIns = false;
        S?.adapters.forEach((a) => { if (a.standIn) standIns = true; });
        cam.layers.set(layer);
        if (!standIns || !rig) { r.render(this.scene, cam); return; }
        const scanBit = layer === LAYER.BEHIND ? LAYER.SCAN_BEHIND : LAYER.SCAN_FRONT;
        const catchers = [rig.catcher, rig.glowCatcher].filter(Boolean);
        const caught = catchers.map((o) => o.visible);
        catchers.forEach((o) => { o.visible = false; });
        cam.layers.set(scanBit);
        r.render(this.scene, cam);
        catchers.forEach((o, i) => { o.visible = caught[i]; });
        // Kept out of the second draw: only what the first drew.
        const parts = rig.parts.filter((o) => o.layers.isEnabled(scanBit) && !catchers.includes(o));
        const was = parts.map((o) => o.visible);
        parts.forEach((o) => { o.visible = false; });
        cam.layers.set(layer);
        r.render(this.scene, cam);
        parts.forEach((o, i) => { o.visible = was[i]; });
    }

    /**
     * The 3D-objects glow's source: everything in the scene in front of the
     * footage, over black. The footage and video layers are drawn apart from
     * the scene, so they are not in it; nor is the 2D over the frame (on a
     * layer of its own, drawn in the stack).
     */
    drawSceneSource(r, cam) {
        this.withHidden(r, cam, (layer) => {
            if (layer === LAYER.FRONT) this.renderLayer(this.composeScene, cam, LAYER.FRONT, r);
            else { cam.layers.set(layer); r.render(this.scene, cam); }
        }, [LAYER.AT_DEPTH]);
        this.drawAtDepth(this.composeScene, cam, false);
        this.holdOutSource();
    }

    /** What is visible in front of the footage and on layer `bit` too (not the lights, which are on every layer). */
    nodesOn(bit) {
        const out = [];
        this.scene.traverseVisible((o) => {
            if (!o.isLight && o.layers.isEnabled(bit) && o.layers.isEnabled(LAYER.FRONT)) out.push(o);
        });
        return out;
    }

    /**
     * Draw the scene in front of the footage with `draw(layer)`, into the
     * bound target. What is on the `aside` layers is left out (still casting
     * into the shadow maps, which pick their casters by their own layers).
     * What is hidden behind the mattes on its own goes last: the frame
     * without it is kept, it is drawn (against the depth of the rest), and
     * the frame without it laid back wherever a matte is, so only it is
     * hidden there and everything else is as it was.
     */
    withHidden(r, cam, draw, aside = []) {
        const target = r.getRenderTarget();
        // (Objects at depth are drawAtDepth's, hidden behind the mattes or not: it holds them off them itself.)
        const atDepth = (o) => o.layers.isEnabled(LAYER.AT_DEPTH);
        const allUnder = this.hideOn && target ? this.nodesOn(LAYER.UNDER_MATTE) : [];
        const under = allUnder.filter((o) => !atDepth(o));
        const out = [...under, ...aside.flatMap((b) => this.nodesOn(b))];
        const masks = out.map((o) => o.layers.mask);
        out.forEach((o) => { o.layers.disable(LAYER.FRONT); o.layers.disable(LAYER.SCAN_FRONT); });
        draw(LAYER.FRONT);
        out.forEach((o, i) => { o.layers.mask = masks[i]; });
        if (under.length) {
            const snap = this.hideMask.baseRT;
            r.setRenderTarget(snap);
            this.windows.blit(target.texture);
            r.setRenderTarget(target);
            const deep = allUnder.filter(atDepth);
            deep.forEach((o) => o.layers.disable(LAYER.UNDER_MATTE));
            draw(LAYER.UNDER_MATTE);
            deep.forEach((o) => o.layers.enable(LAYER.UNDER_MATTE));
            this.hideMask.apply(snap.texture);
        }
        cam.layers.set(LAYER.FRONT);
    }

    /**
     * The scene in front of the footage (`lift`: less what is drawn over the
     * mattes, which waits for them). What is laid over the frame (2D text,
     * pictures, visualizers) isn't: it is on a layer of its own, laid in the
     * stack over the finished 3D (runStack).
     */
    drawFront(S, cam, lift) {
        const r = this.renderer;
        this.withHidden(r, cam, (layer) => {
            if (layer === LAYER.FRONT) this.renderLayer(S, cam, LAYER.FRONT);
            else { cam.layers.set(layer); r.render(this.scene, cam); }
        }, lift ? [LAYER.OVER_MATTE, LAYER.AT_DEPTH] : [LAYER.AT_DEPTH]);
        this.drawAtDepth(S, cam);
    }

    /**
     * Glass (engine/glass.js) over `target`, the 3D drawn into it: a copy
     * of the frame first (mipmapped, for frosted glass to read blurred),
     * then the glass on its own layer, against the frame's depth, so the 3D
     * in front of it hides it, each reading that copy through itself. Held
     * off the mattes as each one's Mattes says (the take's holdouts, every
     * matte, or none). Glass seen through glass is the frame without it.
     */
    drawGlass(cam, target) {
        const nodes = [];
        this.scene.traverseVisible((o) => { if (o.userData.glass && o.layers.isEnabled(LAYER.GLASS)) nodes.push(o); });
        if (!nodes.length) return;
        const r = this.renderer;
        const w = target.width;
        const h = target.height;
        let rt = this.glassBgRT;
        if (!rt) {
            rt = new THREE.WebGLRenderTarget(1, 1, {
                type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
            });
            this.glassBgRT = rt;
        }
        if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
        r.setRenderTarget(rt);
        this.windows.blit(target.texture);
        const G = GLASS_SHARED;
        G.tBg.value = rt.texture;
        G.bgRes.value.set(w, h);
        G.bgLod.value = Math.floor(Math.log2(Math.max(w, h)));
        G.sunDir.value.copy(this.sun.position).sub(this.sun.target.position).normalize();
        G.sunColor.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);
        G.tHold.value = this.pointHold ? this.holdout.holdRT.texture : null;
        G.tHide.value = this.hideOn ? this.hideMask.holdRT.texture : null;
        nodes.forEach((o) => {
            const u = o.material?.uniforms;
            if (!u?.holdMode) return;
            const m = o.userData.glassMatte;
            u.holdMode.value = m === 'over' ? 0 : m === 'hidden' ? (this.hideOn ? 2 : 0) : (this.pointHold ? 1 : 0);
        });
        const prevAuto = r.autoClear;
        r.autoClear = false;
        r.setRenderTarget(target);
        const mask = cam.layers.mask;
        cam.layers.set(LAYER.GLASS);
        r.render(this.scene, cam);
        cam.layers.mask = mask;
        r.autoClear = prevAuto;
    }

    /**
     * Objects at the footage's depth (Layer: At depth), over what is bound:
     * drawn in a target of their own against the depth of the rest of the
     * 3D and of the real scene (a depth take's depth surface, or the scan's
     * depth-only copy), then laid over the frame. Where the real scene is
     * nearer the camera, the footage stays in front of them. The frame's
     * own depth is left as it was, so nothing drawn later is hidden by the
     * real scene's. With a depth take's Depth map on, there is no map under
     * them: the frame without it (footage over the backdrop) is laid back
     * wherever they are, first, so what shows through them is the footage
     * (`cutMap` false for a source that has no footage in it: the glow's).
     */
    drawAtDepth(S, cam, cutMap = true) {
        const nodes = this.nodesOn(LAYER.AT_DEPTH);
        if (!nodes.length) return;
        // Those also hidden behind the mattes (Mattes: Hidden behind them) are a
        // second lot, held off wherever a matte is; the rest are as the depth says.
        const hidden = this.hideOn ? nodes.filter((o) => o.layers.isEnabled(LAYER.UNDER_MATTE)) : [];
        const plain = nodes.filter((o) => !hidden.includes(o));
        if (plain.length) this.drawAtDepthLot(S, cam, plain, nodes, cutMap, null);
        if (hidden.length) this.drawAtDepthLot(S, cam, hidden, nodes, cutMap, this.hideMask.holdRT.texture);
    }

    /** One lot of the objects at depth (`lot`, of `all` of them), laid over the bound target; held off `mask` (red) if given. */
    drawAtDepthLot(S, cam, lot, all, cutMap, mask) {
        const r = this.renderer;
        const target = r.getRenderTarget();
        const size = r.getDrawingBufferSize(new THREE.Vector2());
        if (!this.atDepthRT) {
            this.atDepthRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
            this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
            const quad = (frag, blend) => new FullScreenQuad(new THREE.ShaderMaterial({
                transparent: true,
                depthTest: false,
                depthWrite: false,
                ...blend,
                uniforms: {
                    tObj: { value: null }, tUnder: { value: null }, tMask: { value: null }, uHasMask: { value: 0 },
                },
                vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
                fragmentShader: `uniform sampler2D tObj; uniform sampler2D tUnder; uniform sampler2D tMask; uniform float uHasMask; varying vec2 vUv;
                    float keep() { return uHasMask > 0.5 ? 1.0 - smoothstep(0.02, 0.35, texture2D(tMask, vUv).r) : 1.0; }
                    void main() { ${frag} }`,
            }));
            // The objects, premultiplied (their target was cleared to nothing).
            this.atDepthQuad = quad('gl_FragColor = texture2D(tObj, vUv) * keep();', {
                blending: THREE.CustomBlending,
                blendSrc: THREE.OneFactor,
                blendDst: THREE.OneMinusSrcAlphaFactor,
                blendSrcAlpha: THREE.OneFactor,
                blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
            });
            // The frame without the Depth map, wherever any of them is, even faintly (glass, a fade).
            this.mapCutQuad = quad('gl_FragColor = vec4(texture2D(tUnder, vUv).rgb, clamp(texture2D(tObj, vUv).a * 20.0, 0.0, 1.0) * keep());', {});
        }
        const rt = this.atDepthRT;
        if (rt.width !== size.x || rt.height !== size.y) rt.setSize(size.x, size.y);
        const prevAuto = r.autoClear;
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        r.autoClear = false;
        r.setRenderTarget(rt);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, true);

        // 1. Depth: the rest of the 3D in front of the footage, and the real
        // scene's (a depth take's untorn surface, or the scan's depth-only copy).
        const occ = this.realSceneOccluder(S);
        const occWas = occ ? occ.visible : false;
        if (occ) occ.visible = true;
        const masks = lot.map((o) => o.layers.mask);
        lot.forEach((o) => { o.layers.disable(LAYER.FRONT); o.layers.disable(LAYER.SCAN_FRONT); });
        const skip = [];
        const swapped = [];
        // Points stand for the real scene too: with it not shown (a take's
        // points alone), what is at depth is behind them where they are.
        const pointDepth = [];
        const gizmo = this.gizmo?.visible ? this.gizmo : null; // (left out, as in drawFog)
        if (gizmo) gizmo.visible = false;
        this.scene.traverseVisible((o) => {
            const solidPoints = o.isPoints && !occ && !o.userData.frame2D
                && (Array.isArray(o.material) ? o.material : [o.material]).filter((m) => m && m.depthWrite);
            if (solidPoints && solidPoints.length) {
                // Their own material (their size), writing depth only.
                solidPoints.forEach((m) => { if (m.colorWrite && !pointDepth.includes(m)) { m.colorWrite = false; pointDepth.push(m); } });
            } else if (o.userData.frame2D || o.isPoints || o.isLine || o.isSprite) skip.push(o);
            // Depth only; text, pictures and visualizers only where they draw something (cutout.js).
            else if (o.isMesh) swapped.push([o, o.material]);
        });
        skip.forEach((o) => { o.visible = false; });
        swapped.forEach(([o]) => { o.material = o.userData.passMaterials?.depth || withCut(this.depthOnly, o); });
        cam.layers.set(LAYER.FRONT);
        r.render(this.scene, cam);
        pointDepth.forEach((m) => { m.colorWrite = true; });
        swapped.forEach(([o, m]) => { o.material = m; });
        skip.forEach((o) => { o.visible = true; });
        lot.forEach((o, i) => { o.layers.mask = masks[i]; });
        if (occ) occ.visible = occWas;
        if (gizmo) gizmo.visible = true;

        // 2. This lot, against that (the other lot's left out).
        const others = all.filter((o) => !lot.includes(o));
        others.forEach((o) => o.layers.disable(LAYER.AT_DEPTH));
        cam.layers.set(LAYER.AT_DEPTH);
        r.render(this.scene, cam);
        others.forEach((o) => o.layers.enable(LAYER.AT_DEPTH));

        const setQuad = (q, under = null) => {
            const u = q.material.uniforms;
            u.tObj.value = rt.texture;
            u.tUnder.value = under;
            u.tMask.value = mask;
            u.uHasMask.value = mask ? 1 : 0;
        };
        // 3. No depth map under them: the frame without it, wherever they are.
        if (cutMap && this.depthMap.mesh.visible) {
            const under = this.frameUnderMap(size);
            r.setRenderTarget(target);
            setQuad(this.mapCutQuad, under);
            this.mapCutQuad.render(r);
        }
        // 4. Over the frame.
        r.setRenderTarget(target);
        setQuad(this.atDepthQuad);
        this.atDepthQuad.render(r);
        r.setClearColor(prevClear, prevAlpha);
        r.autoClear = prevAuto;
        cam.layers.set(LAYER.FRONT);
    }

    /** What stands for the real scene's depth in scene `S` (objects at depth are behind it), or null. */
    realSceneOccluder(S) {
        // Only while the real scene is shown (the footage, or the depth take's
        // Depth map): with neither, there is nothing there to stand in front.
        if (!this.realShown) return null;
        return S?.rig?.solidOccluder || S?.rig?.occluder || null;
    }

    /**
     * The 3D that is drawn over the take's mattes, once they are laid: on
     * top of them, against the depth of everything else in front. With a
     * glow on, the holdout is taken off what it covers too, so it glows,
     * lights and is left out of the mattes laid back over the glow.
     */
    drawOverMattes(cam, out, glowing) {
        const r = this.renderer;
        cam.layers.set(LAYER.OVER_MATTE);
        r.render(this.scene, cam);
        if (glowing) {
            const hold = this.holdout.holdRT;
            if (!this.overMatteRT) this.overMatteRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
            if (this.overMatteRT.width !== hold.width || this.overMatteRT.height !== hold.height) this.overMatteRT.setSize(hold.width, hold.height);
            r.setRenderTarget(this.overMatteRT);
            r.setClearColor(0x000000, 0);
            r.clear();
            r.render(this.scene, cam);
            this.holdout.cut(this.overMatteRT.texture);
            r.setRenderTarget(out);
        }
        cam.layers.set(LAYER.FRONT);
    }

    /** A held-out (matted) object stands in front of everything drawn: nothing behind it glows through it or lights it. */
    holdOutSource() {
        if (!this.pointHold) return;
        if (!this.blackTex) {
            this.blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
            this.blackTex.needsUpdate = true;
        }
        this.holdout.apply(this.blackTex);
    }

    /**
     * The points-only glow's source: points in front of the footage, solids
     * still writing depth (text and pictures in the scene only where they
     * draw), so a point hidden behind one is left out. Points at the
     * footage's depth (Layer: At depth) go last, behind the real scene's
     * depth too, as they are drawn: one the real scene hides doesn't glow.
     */
    drawPointSource(r, cam) {
        const points = [];
        const solids = [];
        const lines = [];
        this.scene.traverseVisible((o) => {
            if (o.isPoints || (o.isInstancedMesh && !o.userData.solid)) points.push(o);
            else if (o.isLineSegments2 || o.isLine) lines.push(o);
            else if (o.isMesh) solids.push(o);
        });
        const deep = points.filter((o) => o.layers.isEnabled(LAYER.AT_DEPTH));
        const occ = deep.length ? this.realSceneOccluder(this.composeScene) : null;
        const mats = [];
        solids.forEach((o) => (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
            if (m && m.colorWrite) { m.colorWrite = false; mats.push(m); }
        }));
        const show = (list, v) => list.forEach((o) => { o.visible = v; });
        const draw = (layer) => {
            mats.forEach((m) => { m.colorWrite = false; });
            show(points, false);
            show(lines, false);
            cam.layers.set(layer);
            r.render(this.scene, cam);
            mats.forEach((m) => { m.colorWrite = true; });
            show(solids, false);
            show(points, true);
            show(deep, false);
            r.render(this.scene, cam);
            if (deep.length) {
                show(points, false);
                if (occ) {
                    // The real scene's depth (its depth-only copy draws no colour).
                    const was = occ.visible;
                    occ.visible = true;
                    r.render(this.scene, cam);
                    occ.visible = was;
                }
                show(deep, true);
                r.render(this.scene, cam);
                show(points, true);
            }
            show(solids, true);
            show(lines, true);
        };
        this.withHidden(r, cam, draw);
        this.holdOutSource();
    }

    /**
     * What stands in front of the points for a glow (engine/pointCover.js):
     * the points' depth, front and at depth apart; the solids' (their own
     * materials drawing no colour, so cut-out text only where it draws); the
     * real scene's for the points at depth; and the 2D laid so far. Drawn
     * once a frame (a second glow of the points reuses it), unless the 2D
     * under it differs. `depth` false: the 2D alone (a glow of the 3D).
     */
    pointCover(cam, depth = true) {
        const r = this.renderer;
        const flat = this.flatAlphaOn ? this.flatAlphaRT.texture : null;
        if (!this.pointCoverFx) this.pointCoverFx = new PointCover(r);
        const pc = this.pointCoverFx;
        const size = r.getDrawingBufferSize(new THREE.Vector2());
        pc.setSize(size.x, size.y);
        if (!depth) return flat ? pc.flatCover(flat) : null;
        const key = `${this.drawNo}:${this.flatAlphaCount || 0}`;
        if (this.pointCoverKey === key) return this.pointCoverTex;
        const prevTarget = r.getRenderTarget();
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        const prevMask = cam.layers.mask;
        const front = [];
        const deep = [];
        const solids = [];
        const lines = [];
        this.scene.traverseVisible((o) => {
            if (o.isLight || !o.layers.isEnabled(LAYER.FRONT)) return;
            if (o.isPoints || (o.isInstancedMesh && !o.userData.solid)) (o.layers.isEnabled(LAYER.AT_DEPTH) ? deep : front).push(o);
            else if (o.isLineSegments2 || o.isLine || o.isSprite || o.material?.isShadowMaterial) lines.push(o);
            else if (o.isMesh) solids.push(o);
        });
        // (Shadow catchers are the scan's or depth's surface drawn for its shadows: not in front of anything.)
        const all = [...front, ...deep, ...solids, ...lines];
        const was = all.map((o) => o.visible);
        const only = (list) => { all.forEach((o) => { o.visible = false; }); list.forEach((o) => { o.visible = true; }); };
        const into = (which) => {
            r.setRenderTarget(pc.target(which));
            r.setClearColor(0x000000, 0);
            r.clear(true, true, false);
        };
        cam.layers.set(LAYER.FRONT);
        // The points, each writing its depth (a soft one too).
        const pointMats = [];
        [...front, ...deep].forEach((o) => (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
            if (m && !m.depthWrite) { m.depthWrite = true; pointMats.push(m); }
        }));
        into('a');
        if (front.length) { only(front); r.render(this.scene, cam); }
        into('b');
        if (deep.length) { only(deep); r.render(this.scene, cam); }
        pointMats.forEach((m) => { m.depthWrite = false; });
        // What hides them: the solids, as they write depth, drawing no colour.
        const solidMats = [];
        solids.forEach((o) => (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
            if (m && m.colorWrite) { m.colorWrite = false; solidMats.push(m); }
        }));
        into('solid');
        if (solids.length) { only(solids); r.render(this.scene, cam); }
        solidMats.forEach((m) => { m.colorWrite = true; });
        // And for the points at depth, the real scene.
        const occ = deep.length ? this.realSceneOccluder(this.composeScene) : null;
        into('real');
        if (occ) {
            only([]);
            const occWas = occ.visible;
            occ.visible = true;
            r.render(this.scene, cam);
            occ.visible = occWas;
        }
        all.forEach((o, i) => { o.visible = was[i]; });
        cam.layers.mask = prevMask;
        r.setClearColor(prevClear, prevAlpha);
        this.pointCoverTex = pc.finish(cam, { hasB: deep.length > 0, hasReal: !!occ, flat });
        this.pointCoverKey = key;
        r.setRenderTarget(prevTarget);
        return this.pointCoverTex;
    }

    /**
     * The scan's depth from `cam`, into a depth texture the size of the
     * drawing buffer, whether or not the mesh is shown. Stand-in shapes
     * count as the scan. Null with neither.
     */
    renderScanDepth(S, cam, size, key = 'scanDepthRT') {
        const rig = S?.rig;
        const standIns = [];
        S?.adapters.forEach((a) => { if (a.standIn) standIns.push(a); });
        // The scan's mesh (its depth-only copy's version), or a depth take's depth as a mesh.
        const surface = rig?.mesh
            ? { geometry: rig.occluder?.geometry || rig.mesh.geometry, matrixWorld: S.root.matrixWorld }
            : rig?.depthSurface?.() || null;
        if (!surface && !standIns.length) return null;
        // `key` names the target: 'scanDepthCutRT' keeps a second depth, the
        // scan as windows that cut it leave it (drawn with MESH_CUT on).
        if (!this[key] || this[key].width !== size.x || this[key].height !== size.y) {
            this[key]?.dispose();
            this[key] = new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: true });
            this[key].depthTexture = new THREE.DepthTexture(size.x, size.y);
        }
        if (!this.depthScene) {
            this.depthScene = new THREE.Scene();
            this.depthMesh = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
            cutByWindows(this.depthMesh.material);
            this.depthMesh.matrixAutoUpdate = false;
            this.depthMesh.frustumCulled = false;
            this.depthScene.add(this.depthMesh);
            this.depthPlain = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
            this.depthStandIns = [];
        }
        S.root.updateMatrixWorld(true);
        this.depthMesh.visible = !!surface;
        if (surface) {
            // What hides things behind the scan.
            this.depthMesh.geometry = surface.geometry;
            this.depthMesh.matrix.copy(surface.matrixWorld);
            this.depthMesh.matrixWorld.copy(surface.matrixWorld);
        }
        while (this.depthStandIns.length < standIns.length) {
            const m = new THREE.Mesh(undefined, this.depthPlain);
            m.matrixAutoUpdate = false;
            m.frustumCulled = false;
            this.depthScene.add(m);
            this.depthStandIns.push(m);
        }
        this.depthStandIns.forEach((m, i) => {
            const a = standIns[i];
            m.visible = !!a;
            if (!a) return;
            m.geometry = a.occ.geometry;
            m.matrix.copy(a.occ.matrixWorld);
            m.matrixWorld.copy(a.occ.matrixWorld);
            m.material = a.windowCut ? this.depthMesh.material : this.depthPlain;
        });
        const r = this.renderer;
        const prev = r.getRenderTarget();
        cam.layers.set(LAYER.FRONT);
        r.setRenderTarget(this[key]);
        r.setClearColor(0x000000, 1);
        r.clear(true, true, false);
        r.render(this.depthScene, cam);
        r.setRenderTarget(prev);
        return this[key].depthTexture;
    }

    /**
     * The depth of the 3D drawn in front of the footage, from `cam`, made at
     * most once a frame (`this.frontDepthTex`, cleared as each frame starts):
     * what windows working on the finished frame keep off when it is in front
     * of them. The scan and what stands in for it are left out (windows are
     * drawn on it); the points, props, models and shapes are in, drawn with
     * their own materials, so points have their size and their flow.
     */
    frontDepth(S, cam, size) {
        if (this.frontDepthTex) return this.frontDepthTex;
        if (!this.frontRT || this.frontRT.width !== size.x || this.frontRT.height !== size.y) {
            this.frontRT?.dispose();
            this.frontRT = new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: true });
            this.frontRT.depthTexture = new THREE.DepthTexture(size.x, size.y);
        }
        const rig = S?.rig;
        const hide = [rig?.mesh, rig?.occluder, rig?.catcher, rig?.glowCatcher, rig?.wire];
        S?.adapters.forEach((a) => { if (a.standIn) hide.push(a.group); });
        const was = hide.map((o) => o?.visible);
        hide.forEach((o) => { if (o) o.visible = false; });
        const r = this.renderer;
        const prev = r.getRenderTarget();
        const clear = r.getClearColor(new THREE.Color());
        const alpha = r.getClearAlpha();
        const mask = cam.layers.mask;
        cam.layers.set(LAYER.FRONT);
        r.setRenderTarget(this.frontRT);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, false);
        r.render(this.scene, cam);
        r.setRenderTarget(prev);
        r.setClearColor(clear, alpha);
        cam.layers.mask = mask;
        hide.forEach((o, i) => { if (o) o.visible = was[i]; });
        this.frontDepthTex = this.frontRT.depthTexture;
        return this.frontDepthTex;
    }

    /** A copy of `target` as it is now (made once per frame's need, kept in preRT). */
    copyFrame(target, size) {
        if (!this.preRT) this.preRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
        if (this.preRT.width !== size.x || this.preRT.height !== size.y) this.preRT.setSize(size.x, size.y);
        const r = this.renderer;
        r.setRenderTarget(this.preRT);
        this.windows.blit(target.texture);
        r.setRenderTarget(target);
        return this.preRT.texture;
    }

    /** The footage alone, full frame, into its own target: what a matte shows over hidden footage. */
    /** The frame as the footage's scene draws it without the Depth map: the footage (as shown) over the backdrop. */
    frameUnderMap(size) {
        if (!this.underMapRT) this.underMapRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
        if (this.underMapRT.width !== size.x || this.underMapRT.height !== size.y) this.underMapRT.setSize(size.x, size.y);
        const r = this.renderer;
        r.setRenderTarget(this.underMapRT);
        r.setClearColor(this.backdrop || 0x000000, 1);
        r.clear();
        const mapWas = this.depthMap.mesh.visible;
        this.depthMap.mesh.visible = false;
        r.render(this.bgScene, this.bgCamera);
        this.depthMap.mesh.visible = mapWas;
        return this.underMapRT.texture;
    }

    footageOnly(size) {
        if (!this.footRT) this.footRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
        if (this.footRT.width !== size.x || this.footRT.height !== size.y) this.footRT.setSize(size.x, size.y);
        const r = this.renderer;
        r.setRenderTarget(this.footRT);
        r.setClearColor(0x000000, 1);
        r.clear();
        // The footage alone: not the depth map over it.
        const mapWas = this.depthMap.mesh.visible;
        this.depthMap.mesh.visible = false;
        this.bgQuad.visible = true;
        r.render(this.bgScene, this.bgCamera);
        this.bgQuad.visible = false;
        this.depthMap.mesh.visible = mapWas;
        return this.footRT.texture;
    }

    /** The runner for a quad tree effect or window, made on first use. */
    linesRunner(id) {
        let l = this.linesFx.get(id);
        if (!l) { l = new LinesRunner(this.renderer); this.linesFx.set(id, l); }
        return l;
    }

    /** The 3D in front of the footage as a G-buffer, drawn once a frame (or for `only` one manifold). */
    sceneGBuffer(cam, only = null) {
        if (!this.gbuffer) this.gbuffer = new SceneGBuffer(this.renderer);
        // Objects at depth are behind the real scene's depth there too.
        return this.gbuffer.render(this.scene, cam, {
            only, key: only ? null : `all:${this.drawNo}`, realScene: this.realSceneOccluder(this.composeScene),
        });
    }

    /**
     * Each manifold with lines of its own: found on it alone (what is in
     * front hides them), drawn over the 3D picture (so under all the 2D,
     * which is laid after it in the stack).
     */
    drawObjectLines(cam, out, t) {
        const outW = this.project.output?.width || 1440;
        this.objectLines.forEach((a) => {
            const g = this.sceneGBuffer(cam, a.manifold);
            // Held off the mattes as the object is: the take's holdouts, every matte, or none.
            const mode = matteModeOf(a.p);
            const hold = mode === 'over' ? null : mode === 'hidden' ? (this.hideOn ? this.hideMask.holdRT.texture : null) : this.composeHold;
            const res = this.linesRunner(`obj:${a.obj.id}`).run({
                src: out, gbuffer: g, params: a.p, outW, time: t, hold, lumaOnSurface: true,
            });
            this.renderer.setRenderTarget(out);
            this.windows.blit(res.texture);
        });
        // The next whole-scene G-buffer is drawn afresh.
        if (this.gbuffer) this.gbuffer.key = null;
    }

    qtRunner(id) {
        let q = this.qtFx.get(id);
        if (!q) { q = new QuadTreeFx(this.renderer); this.qtFx.set(id, q); }
        return q;
    }

    /** Frame quad `q` (a frameMaterial's) as video layer `L` is laid on the drawing buffer: cropped, fitted, placed and keyed (engine/videoFrame.js). */
    layerScale(L, q, bufSize) {
        // A scene under the program's: drawn framed already (as its base track), over the whole frame.
        if (L.scene) { unframe(q); return; }
        const [w, h] = this.layerDims(L);
        placeLayer(q, w, h, bufSize.x / Math.max(1, bufSize.y), L.p, this.project?.output?.height || 0);
    }

    /** Video layer `L`'s picture's size in pixels. */
    layerDims(L) {
        const img = L.tex.image;
        const w = img?.videoWidth || img?.displayWidth || img?.width || L.media.width || 16;
        const h = img?.videoHeight || img?.displayHeight || img?.height || L.media.height || 9;
        return [w, h];
    }

    /** Draw video layer `L` alone, framed as the program draws it, into the bound target. */
    drawLayerAlone(L, bufSize) {
        if (!this.soloLayer) {
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), frameMaterial({ transparent: true, depthTest: false, depthWrite: false }));
            const scene = new THREE.Scene();
            scene.add(quad);
            this.soloLayer = { quad, scene };
        }
        const { quad, scene } = this.soloLayer;
        if (quad.material.map !== L.tex) { quad.material.map = L.tex; quad.material.needsUpdate = true; }
        // Graded before its track's quad trees and pixel sorts, as it is when drawn without them.
        setPictureGrade(quad.material, L.grade);
        this.layerScale(L, quad, bufSize);
        this.renderer.render(scene, this.bgCamera);
    }

    /** The runner for a Blob Tracker effect, made on first use. */
    blobRunner(id) {
        let b = this.blobFx.get(id);
        if (!b) {
            b = new BlobFx(this.renderer, this.windows, id);
            this.blobFx.set(id, b);
        }
        return b;
    }

    /**
     * A Blob Tracker at its place in the effects, on `rt` (the picture the
     * effects before it left): it looks at that picture, before anything of
     * its own is on it, then puts its windows over the boxes and draws its
     * boxes and labels, in place. Effects after it see all of that.
     */
    runBlobs(obj, p, rt, t) {
        const bf = this.blobRunner(obj.id);
        const o = this.project.output || {};
        const outW = o.width || 1440;
        const cam = this.composeCam;
        bf.begin(this.drawNo);
        bf.captureTexture(rt.texture, rt.width, rt.height, this.exporting);
        bf.step(p, t);
        bf.placeWindows(cam, p, outW, { music: this.analysis.music, time: t });
        this.blobWindowsOver(bf, rt, cam, t);
        bf.drawOver(rt, p, outW, o.height || 1080);
    }

    /**
     * Draw a Blob Tracker's windows over `rt` with the window passes the
     * placed windows use: each window's cut, then its hue shift, pixel sort
     * and quad tree, read from `rt` as it is and held to the window's shape
     * (feather, matte, the scan in front).
     */
    blobWindowsOver(bf, rt, cam, t) {
        const r = this.renderer;
        const comp = this.windows;
        const ctx = this.winCtx || {};
        const wins = bf.windows.filter((w) => w.open).map((w) => w.model);
        bf.windows.forEach((w) => {
            if (w.open) return;
            w.model.cutMesh.visible = false;
            w.model.fxMesh.visible = false;
        });
        if (!wins.length) return;
        // Over the finished frame: kept off the 3D in front of them, as placed windows are.
        const front = ctx.front?.() || null;
        wins.forEach((w) => {
            w.setScanDepth(ctx.scanDepth || null);
            w.setFrontDepth(front, cam);
            w.setMatte(ctx.matteOn && w.op.matte ? this.mattes.texture(w.op.matte) : null, comp.size, ctx.crop);
        });
        const cutWins = wins.filter((w) => w.op.cut);
        if (cutWins.length) {
            r.setRenderTarget(rt);
            wins.forEach((w) => { w.cutMesh.visible = cutWins.includes(w); comp.prepareCut(w); });
            cam.layers.set(LAYER.WIN_CUT);
            r.render(bf.scene, cam);
        }
        const qtOn = (w) => w.op.qt_on && (this.exporting || w.op.qt_preview !== false);
        wins.forEach((w) => { if (!qtOn(w)) w.qt = null; w.blob = null; });
        const fxWins = wins.filter((w) => w.op.hueOn || w.op.sortOn || qtOn(w));
        if (fxWins.length) {
            r.setRenderTarget(comp.compRT);
            comp.blit(rt.texture);
            fxWins.filter((w) => w.op.sortOn).forEach((w) => comp.sortWindow(w, cam, this.exporting));
            fxWins.filter(qtOn).forEach((w) => this.windowQuadTree(w, cam, t));
            r.setRenderTarget(rt);
            wins.forEach((w) => { w.fxMesh.visible = fxWins.includes(w); comp.prepareFx(w, 'all'); });
            cam.layers.set(LAYER.WIN_FX);
            r.render(bf.scene, cam);
        }
        wins.forEach((w) => w.setFrontDepth(null));
        cam.layers.set(LAYER.FRONT);
    }

    /** The runner for a pixel sort effect, made on first use. */
    sortRunner(id) {
        let s = this.sortFx.get(id);
        if (!s) { s = new SortFx(this.renderer, this.windows); this.sortFx.set(id, s); }
        return s;
    }

    /**
     * Run the picture effects `list` (quad trees and pixel sorts, from
     * pictureFx) in order on `src`, a render target; returns the target
     * holding the result (`src` itself when the list is empty). Lengths are
     * in output pixels.
     */
    runPictureFx(list, src, t) {
        const out = this.project.output || {};
        const outW = out.width || 1440;
        const outH = out.height || 1080;
        let cur = src;
        list.forEach(({
            obj, p, kind, target,
        }) => {
            // In place: the picture stays where it is.
            if (kind === 'blobs') { this.runBlobs(obj, p, cur, t); return; }
            if (kind === 'lines') {
                // The 3D's outlines and folds where the picture is the 3D scene's (the
                // program, or the base track's); a video track's picture has only its own.
                const on3d = p.edgeSource !== 'picture' && this.composeCam && this.composeScene
                    && (target === 'program' || target === this.composeBaseTrack);
                cur = this.linesRunner(obj.id).run({
                    src: cur,
                    gbuffer: on3d ? this.sceneGBuffer(this.composeCam) : null,
                    params: p,
                    outW,
                    time: t,
                    hold: on3d ? this.composeHold : null,
                });
                return;
            }
            cur = kind === 'qt'
                ? this.qtRunner(obj.id).run({
                    src: cur, params: { ...p, qt_mix: p.qt_mix ?? 1 }, outW, outH, time: t,
                })
                : this.sortRunner(obj.id).run({
                    src: cur, params: p, outW, now: this.exporting, drawNo: this.drawNo,
                });
        });
        return cur;
    }

    /** Run the picture effects `list` on `rt` and draw the result back into it. */
    applyPictureFx(list, rt, t) {
        if (!list.length) return;
        const res = this.runPictureFx(list, rt, t);
        if (res === rt) return;
        this.renderer.setRenderTarget(rt);
        this.windows.blit(res.texture);
    }

    /**
     * A window's picture, unwarped into its own plane at w x h: what the
     * window would show seen face on. Kept per window between frames.
     */
    unwarpWindow(win, cam, id, w, h) {
        const r = this.renderer;
        if (!this.unwarp) {
            const mat = new THREE.ShaderMaterial({
                uniforms: { tComp: { value: null } },
                vertexShader: UNWARP_VERT,
                fragmentShader: UNWARP_FRAG,
                side: THREE.DoubleSide,
                depthTest: false,
                depthWrite: false,
            });
            const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
            mesh.matrixAutoUpdate = false;
            mesh.frustumCulled = false;
            const scene = new THREE.Scene();
            scene.add(mesh);
            this.unwarp = { mesh, mat, scene, targets: new Map() };
        }
        const U = this.unwarp;
        let rt = U.targets.get(id);
        if (!rt) {
            rt = new THREE.WebGLRenderTarget(w, h, {
                type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
            });
            U.targets.set(id, rt);
        } else if (rt.width !== w || rt.height !== h) {
            rt.setSize(w, h);
        }
        win.fxMesh.updateMatrixWorld(true);
        U.mesh.geometry = win.fxMesh.geometry;
        U.mesh.matrix.copy(win.fxMesh.matrixWorld);
        U.mesh.matrixWorldNeedsUpdate = true;
        U.mat.uniforms.tComp.value = this.windows.compRT.texture;
        const mask = cam.layers.mask;
        cam.layers.enableAll();
        r.setRenderTarget(rt);
        r.setClearColor(0x000000, 1);
        r.clear();
        r.render(U.scene, cam);
        cam.layers.mask = mask;
        return rt;
    }

    /** Whether a window's quad tree is drawn now (exports always; the preview unless it says not). */
    winQtOn(op) { return !!op?.qt_on && (this.exporting || op.qt_preview !== false); }

    /** Whether a window's Blob Tracker is drawn now (as winQtOn). */
    winBlobOn(op) { return !!op?.blob_on && (this.exporting || op.blob_preview !== false); }

    /** Whether a window works on its picture now: a quad tree, a Blob Tracker. */
    winPictureOn(op) { return this.winQtOn(op) || this.winBlobOn(op); }

    /**
     * A window's quad tree and Blob Tracker, for its effect pass. On the
     * window plane: the picture is unwarped into the window's own space,
     * worked on there at the plane resolution, and drawn back through the
     * window's UVs, so the quads and boxes lie on the plane in perspective
     * and follow it frame by frame. On the screen: over the window's box on
     * screen, as drawn. The Blob Tracker looks at the quad tree, when there
     * is one, laid out as that is; its boxes and labels go over everything
     * the window does (win.blob, an overlay).
     */
    windowQuadTree(win, cam, t) {
        const op = win.op;
        const id = win.item?.id || win.object.userData.itemId;
        const qtOn = this.winQtOn(op);
        const btOn = this.winBlobOn(op);
        win.qt = null;
        win.blob = null;
        const plane = qtOn ? op.qt_space === 'plane' : op.blob_space !== 'screen';
        if (plane) {
            const aspect = Math.max(0.05, Math.min(20, quadAspect(win.corners || op.corners)));
            const res = Math.max(64, Math.min(4096, Math.round((qtOn ? op.qt_planeRes : op.blob_planeRes) || 768)));
            let h = res;
            let w = Math.round(res * aspect);
            if (w > 4096) { w = 4096; h = Math.round(4096 / aspect); }
            let pic = this.unwarpWindow(win, cam, id, Math.max(2, w), Math.max(2, h));
            if (qtOn) {
                pic = this.qtRunner(`win:${id}`).run({
                    src: pic, params: op, outW: pic.width, outH: pic.height, time: t,
                });
                win.qt = { tex: pic.texture, rect: null, plane: true };
            }
            // Its own picture, at its own size: labels are sized as if it were the output.
            if (btOn) win.blob = { tex: this.windowBlobs(id, pic, op, t, pic.width, pic.height).texture, rect: null, plane: true };
            return;
        }
        const rect = this.windows.screenRect(win, cam);
        if (!rect) return;
        const out = this.project.output || {};
        const k = (out.width || 1440) / Math.max(1, this.windows.size.x);
        let pic = null;
        if (qtOn) {
            pic = this.qtRunner(`win:${id}`).run({
                src: this.windows.compRT, rect, params: win.op, outW: rect.w * k, outH: rect.h * k, time: t,
            });
            win.qt = { tex: pic.texture, rect, plane: false };
        }
        if (btOn) {
            if (!pic) pic = this.windowCrop(id, rect);
            win.blob = { tex: this.windowBlobs(id, pic, op, t, rect.w * k, rect.h * k).texture, rect, plane: false };
        }
    }

    /** The frame behind the window (compRT) inside `rect` (drawing-buffer pixels), in a target of that size. */
    windowCrop(id, rect) {
        const e = this.winBlobEntry(id);
        if (!e.crop) {
            e.crop = new THREE.WebGLRenderTarget(2, 2, {
                type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
            });
        }
        if (e.crop.width !== rect.w || e.crop.height !== rect.h) e.crop.setSize(rect.w, rect.h);
        const { x: W, y: H } = this.windows.size;
        this.renderer.setRenderTarget(e.crop);
        this.windows.blit(this.windows.compRT.texture, new THREE.Vector4(rect.x / W, rect.y / H, rect.w / W, rect.h / H));
        return e.crop;
    }

    /** A window's Blob Tracker: its runner and overlay, made on first use. */
    winBlobEntry(id) {
        if (!this.winBlobs) this.winBlobs = new Map();
        let e = this.winBlobs.get(id);
        if (!e) {
            e = {
                fx: new BlobFx(this.renderer, this.windows, `win:${id}`),
                over: new THREE.WebGLRenderTarget(2, 2, {
                    type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
                }),
                crop: null,
                op: null,
                key: '',
                p: null,
            };
            this.winBlobs.set(id, e);
        }
        return e;
    }

    /**
     * Run window `id`'s Blob Tracker on `pic` (a target: its picture) and
     * draw its boxes, labels and connections, alone, into its overlay (the
     * target returned, premultiplied), at `pic`'s size; `labelW` x `labelH`
     * is the size its labels count in. Its settings are the window's blob_ ones.
     */
    windowBlobs(id, pic, op, t, labelW, labelH) {
        const r = this.renderer;
        const e = this.winBlobEntry(id);
        // The settings without their prefix, the same object while they don't change (the overlay is redrawn when they do).
        if (e.op !== op) {
            e.op = op;
            const p = {};
            Object.keys(BLOB_DEFAULTS).forEach((key) => { p[key] = op[`blob_${key}`] ?? BLOB_DEFAULTS[key]; });
            const key = JSON.stringify(p);
            if (key !== e.key) { e.key = key; e.p = p; }
        }
        const bf = e.fx;
        bf.begin(this.drawNo);
        bf.captureTexture(pic.texture, pic.width, pic.height, this.exporting);
        bf.step(e.p, t);
        if (e.over.width !== pic.width || e.over.height !== pic.height) e.over.setSize(pic.width, pic.height);
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        r.setRenderTarget(e.over);
        r.setClearColor(0x000000, 0);
        r.clear(true, false, false);
        r.setClearColor(prevClear, prevAlpha);
        bf.drawOver(e.over, e.p, Math.max(1, labelW), Math.max(1, labelH));
        return e.over;
    }

    compose({
        cam, behindCount, footage, matteFootage, holdTex, hideTex = [], layers, underLayers = [], S, frame, sortNow, objects, baseTrack, into = null,
    }) {
        const r = this.renderer;
        // A take's backdrop, or a stage's. Resolved, so one linked to a controller follows it.
        const takeObj = objects.find((o) => o.type === 'take' || o.type === 'stage');
        const bgP = takeObj ? resolveObject(takeObj, frame) : null;
        const bgColor = bgP?.bgColor || '#000000';
        // Its Background as a world (a sky, or a 360° picture or HDRI: engine/backdrop.js),
        // drawn first, behind everything; and, if asked, lighting the shiny objects.
        if (!this.bgWorld) this.bgWorld = this.backdropFor(S?.id);
        const world = S ? this.bgWorld.sync(bgP) : null;
        const envLight = world ? this.bgWorld.lighting(bgP) : null;
        if (this.scene.environment !== envLight) this.scene.environment = envLight;
        // (A scene under the program's is always drawn into a target: `into`, through the stack's 2D.)
        const fx = this.applyEffects(frame, !!into);
        this.glowPasses.forEach(({ point }) => {
            if (!point.enabled) { point.drawSource = null; point.drawCover = null; return; }
            point.drawSource = point.mode === 'scene' ? (rr) => this.drawSceneSource(rr, cam) : (rr) => this.drawPointSource(rr, cam);
            // What stops it: for the points, whatever is in front of them; for the 3D, the 2D under it.
            point.drawCover = () => this.pointCover(cam, point.mode !== 'scene');
        });
        const out = fx ? this.composer.readBuffer : null;
        const drawScene = !!S;
        const bufSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
        this.composeCam = cam;
        this.composeScene = S;
        const wins = [];
        let screens = false;
        S?.adapters.forEach((a) => {
            if (!a.model?.cutMesh) return;
            if (a.open) {
                wins.push(a.model);
                if (a.screen?.showing) screens = true;
            } else {
                // A window that is hidden (or squashed to nothing) draws none
                // of its passes, and forgets its sort: otherwise its meshes keep
                // the visibility they last had and the last sort stays stuck
                // on screen while other windows draw.
                a.model.cutMesh.visible = false;
                if (a.model.fxMesh) a.model.fxMesh.visible = false;
                a.model.dropSort?.();
            }
        });
        const size = this.windows.ensure();
        this.frontDepthTex = null; // made this frame if a window wants it (frontDepth)
        // Windows that punch out the scan's points near them, in the scene's frame.
        setPointPunch(S?.rig?.cloud ? wins : [], S?.root);
        // Windows and text that hide behind the scan read its depth (the
        // whole scan: drawn before any window cuts it).
        MESH_CUT.winCutOn.value = 0;
        let wantDepth = wins.some((w) => w.op.hideBehindScan);
        let textDepth = false;
        S?.adapters.forEach((a) => { if (a.setScanDepth && a.model?.op?.hideBehindScan) textDepth = true; });
        if (textDepth) wantDepth = true;
        if (this.blobActive.some(({ p }) => p.spawnWindows && p.hideBehindScan)) wantDepth = true;
        const scanDepth = wantDepth ? this.renderScanDepth(S, cam, size) : null;
        wins.forEach((w) => w.setScanDepth(scanDepth));
        // The footage quad is scaled up to cover the frame; mattes are cropped the same.
        // (Framed with it, when the base track is: a point of the frame to the footage's.)
        const crop = matteCropOf(this.bgQuad, this.matteCrop || (this.matteCrop = new THREE.Matrix3()));
        // A window holds to its matte wherever that object is in the picture:
        // over the footage, or over hidden footage when the take's mattes put
        // the real object back in front.
        wins.forEach((w) => w.setMatte((footage || matteFootage) && w.op.matte ? this.mattes.texture(w.op.matte) : null, size, crop));
        // Windows that cut through the scan mesh: their shapes, now they are
        // set up for this frame and before anything is drawn, so the scan
        // mesh and its depth-only copy drop what falls inside them (on
        // screen: the geometry is left as it is). Not while editing the mesh.
        const meshCutters = S?.rig?.mesh && !this.meshEditor.active ? wins.filter((w) => w.op.cutScanMesh) : [];
        if (meshCutters.length) this.windows.renderMeshMask(this.scene, cam, wins, meshCutters);
        // What the light lands on is cut with it (and only then: see glowCatcher.js).
        S?.rig?.glowCatcher?.cut(meshCutters.length > 0);
        S?.adapters.forEach((a) => a.glow?.cut?.(meshCutters.length > 0));
        // Text behind the scan shows through those windows too.
        const textScanDepth = scanDepth && meshCutters.length && textDepth ? this.renderScanDepth(S, cam, size, 'scanDepthCutRT') : scanDepth;
        S?.adapters.forEach((a) => a.setScanDepth?.(textScanDepth, size));
        // The same for the Blob Trackers' windows, drawn later with the effects.
        this.winCtx = {
            scanDepth, matteOn: !!(footage || matteFootage), crop,
            front: drawScene ? () => this.frontDepth(S, cam, size) : () => null,
        };
        const hold = holdTex.length > 0 && drawScene;
        const target = hold ? this.holdout.baseRT : out;
        // Over hidden footage a half-on patch inside a matte would let the
        // scene show through the person; firm it up so only the outline is soft.
        if (hold) this.holdout.build(holdTex, size, crop, matteFootage ? [0.25, 0.45] : null);
        this.pointHold = hold;
        // Objects hidden behind any matte on their own (drawFront).
        this.hideOn = hideTex.length > 0 && drawScene && !!out;
        if (this.hideOn) this.hideMask.build(hideTex, size, crop);
        // With a glow on, the matted part of the frame goes back over it afterwards.
        const glowing = this.glowPasses.some((g) => g.point.enabled || g.bloom.enabled);
        this.matteSnap.enabled = hold && !!out && glowing;
        this.matteTop.enabled = this.matteSnap.enabled;
        if (this.matteTop.enabled) {
            this.matteTop.uniforms.tBase.value = this.matteSnap.snap.texture;
            this.matteTop.uniforms.tHold.value = this.holdout.holdRT.texture;
        }
        // The glow's halo and light stay off the held-out objects too, not just its points.
        this.glowPasses.forEach(({ point }) => { point.hold = hold ? this.holdout.holdRT.texture : null; });

        // Windows that work on everything (3D too) wait for the finished
        // frame, after the scene in front is drawn; the rest work on the
        // footage, under it. Without post (editing) there is no finished
        // frame to read, so they all work on the footage.
        const late = (w) => !!out && w.op.fxStage === 'all';
        const earlyWins = wins.filter((w) => !late(w));
        const lateWins = wins.filter(late);
        // Quad trees and late sorts read the finished frame, so they keep a
        // copy of it from before the 3D in front was drawn, to read past that.
        const readsFrame = (w) => this.winPictureOn(w.op) || (late(w) && w.op.sortOn);
        const needPre = !!out && drawScene && wins.some(readsFrame);
        let pre = null;

        const bg = this.backdrop || (this.backdrop = new THREE.Color());
        bg.set(bgColor);
        const clearTo = (tg) => { r.setRenderTarget(tg); r.setClearColor(bg, 1); r.clear(); };
        // A Transparent Background: the video tracks under the scene's, behind it (over black).
        const clearBg = bgP?.bgMode === 'clear';
        if (clearBg) bg.set(0x000000);
        // The background, when there is more to it than a colour or a world:
        // the tracks under the scene (when it is Transparent, with their own
        // effects) and the 2D laid behind the 3D, drawn once, laid wherever
        // the backdrop would be.
        const under = clearBg ? underLayers : [];
        const flatsBehind = drawScene && out ? this.flatBehind || [] : [];
        const backTex = under.length || flatsBehind.length
            ? this.renderBack({
                bg, world, under, flats: flatsBehind, cam, bufSize, t: frame.t,
            })
            : null;
        // Cleared to the backdrop, and the Background's world drawn over it
        // (or all of that, and what is behind the 3D, as renderBack drew it).
        const clearBack = (tg) => {
            clearTo(tg);
            if (backTex) {
                this.copyQuad.material.uniforms.tSrc.value = backTex;
                this.copyQuad.render(r);
            } else if (world) this.bgWorld.draw(cam);
        };

        if (!behindCount && !wins.length) {
            clearBack(target);
            if (footage) { r.render(this.bgScene, this.bgCamera); r.clearDepth(); }
            if (!hold && drawScene) {
                r.shadowMap.needsUpdate = true;
                this.drawFront(S, cam, false);
            }
        } else {
            const comp = this.windows;
            const cutWins = footage ? earlyWins.filter((w) => w.op.cut) : [];
            // Hue shift and sort here; quad trees go last, over everything.
            const fxWins = earlyWins.filter((w) => w.op.hueOn || w.op.sortOn);
            clearBack(comp.behindRT);
            if (behindCount) {
                r.shadowMap.needsUpdate = true;
                this.renderLayer(S, cam, LAYER.BEHIND);
            } else {
                comp.resolve();
            }
            clearTo(fxWins.length ? comp.compRT : target);
            comp.blit(comp.behindRT.texture);
            if (footage) r.render(this.bgScene, this.bgCamera);
            if (cutWins.length) {
                wins.forEach((w) => { w.cutMesh.visible = cutWins.includes(w); comp.prepareCut(w); });
                cam.layers.set(LAYER.WIN_CUT);
                r.render(this.scene, cam);
            }
            if (fxWins.length) {
                fxWins.filter((w) => w.op.sortOn).forEach((w) => comp.sortWindow(w, cam, !!sortNow));
                clearTo(target);
                comp.blit(comp.compRT.texture);
                wins.forEach((w) => { w.fxMesh.visible = fxWins.includes(w); comp.prepareFx(w, 'early'); });
                cam.layers.set(LAYER.WIN_FX);
                r.render(this.scene, cam);
            }
            // Windows showing a video: the picture over the window's cut and
            // effects, as part of the window's own composite.
            if (screens) {
                cam.layers.set(LAYER.WIN_SCREEN);
                r.render(this.scene, cam);
            }
            if (!hold && drawScene) {
                if (needPre) pre = this.copyFrame(target, size);
                r.clearDepth();
                r.shadowMap.needsUpdate = true;
                this.drawFront(S, cam, false);
            }
        }
        if (hold) {
            // Footage hidden: the matte shows the footage, not the shot under it.
            const over = matteFootage ? this.footageOnly(size) : this.holdout.baseRT.texture;
            if (needPre) pre = this.holdout.baseRT.texture;
            clearTo(out);
            this.windows.blit(this.holdout.baseRT.texture);
            r.shadowMap.needsUpdate = true;
            // What is drawn over the mattes waits until they are laid.
            const lifted = this.nodesOn(LAYER.OVER_MATTE).length;
            this.drawFront(S, cam, true);
            this.holdout.apply(over);
            if (lifted) this.drawOverMattes(cam, out, glowing);
        }

        // Glass, over the 3D as it is now drawn, reading it through itself.
        if (out && drawScene) this.drawGlass(cam, out);
        // Fog, over the 3D (glass too) and the footage, by how much of it each pixel's view passes through.
        if (out && drawScene && this.fogWanted) this.drawFog(S, cam, out, footage, frame.t);

        // Windows on the finished frame (footage, windows, and the meshes,
        // props, points and text in front): the cuts of those that work on
        // everything, which lay what is behind the video over all of it,
        // then their hue shifts and sorts, and every window's quad tree,
        // drawn over it and held to each window's shape. Quad trees are left
        // out of the preview when asked; exports always have them.
        const lateCut = lateWins.filter((w) => w.op.cut);
        // (A window's quad tree and its Blob Tracker: on its picture, the frame behind it.)
        const qtWins = out ? wins.filter((w) => this.winPictureOn(w.op)) : [];
        const lateFx = lateWins.filter((w) => w.op.hueOn || w.op.sortOn);
        // What is in front of a window stays as it is: the points, props and
        // shapes nearer the camera than it are left out of what it does.
        const front = out && (lateCut.length || qtWins.length || lateFx.length) && drawScene ? this.frontDepth(S, cam, size) : null;
        wins.forEach((w) => w.setFrontDepth(front, cam));
        if (lateCut.length) {
            const comp = this.windows;
            r.setRenderTarget(out);
            wins.forEach((w) => { w.cutMesh.visible = lateCut.includes(w); comp.prepareCut(w); });
            cam.layers.set(LAYER.WIN_CUT);
            r.render(this.scene, cam);
        }
        wins.forEach((w) => { if (!qtWins.includes(w)) { w.qt = null; w.blob = null; } });
        if (qtWins.length || lateFx.length) {
            const comp = this.windows;
            // Each window's quad tree and sort read the frame as it is behind
            // that window: what is in front of it put back as it was before
            // the 3D was drawn (so the 3D in front isn't in their cells).
            const sortWins = lateFx.filter((w) => w.op.sortOn);
            wins.filter((w) => sortWins.includes(w) || qtWins.includes(w)).forEach((w) => {
                r.setRenderTarget(comp.compRT);
                comp.blit(out.texture);
                if (front && pre) comp.restoreFront(w, this.scene, cam, wins, pre, front);
                if (sortWins.includes(w)) comp.sortWindow(w, cam, !!sortNow);
                if (qtWins.includes(w)) this.windowQuadTree(w, cam, frame.t);
            });
            // The hue shift reads the frame as it is (what is in front is left out by the mask).
            r.setRenderTarget(comp.compRT);
            comp.blit(out.texture);
            r.setRenderTarget(out);
            wins.forEach((w) => {
                w.fxMesh.visible = qtWins.includes(w) || lateFx.includes(w);
                comp.prepareFx(w, late(w) ? 'all' : 'late');
            });
            cam.layers.set(LAYER.WIN_FX);
            r.render(this.scene, cam);
        }
        wins.forEach((w) => w.setFrontDepth(null));

        // Quad trees and pixel sorts on the base track's picture (a take or
        // stage), before the plain video layers go over it.
        const fxOn = (target) => this.pictureFx.filter((e) => e.target === target);
        // Manifolds' own lines, over the 3D as it is drawn (before any effect on its picture).
        this.composeBaseTrack = baseTrack;
        this.composeHold = hold ? this.holdout.holdRT.texture : null;
        if (out && drawScene && this.objectLines.length) this.drawObjectLines(cam, out, frame.t);
        if (out && baseTrack) this.applyPictureFx(fxOn(baseTrack), out, frame.t);
        // The base track framed so it no longer covers the frame: the backdrop where it isn't.
        if (out && this.baseCrop?.masked) this.maskBase(out, (this.baseBgColor || (this.baseBgColor = new THREE.Color())).set(this.baseBg));

        // The stack over the 3D picture: the video tracks, the 2D and the
        // effects, in their order. Without a target (editing, nothing over
        // it but the tracks), the tracks go straight onto the screen.
        this.composeTracks = { layers, bufSize, fxOn };
        if (out) this.runStack(cam, frame, into);
        else if (layers.length) this.drawTracks(null, frame.t);

        if (!this.exporting && !into) {
            r.setRenderTarget(null);
            // The mesh editor's shell hides what is behind the scan from its
            // lines: against its own depth, not what the frame left.
            if (this.meshEditor.active) r.clearDepth();
            cam.layers.set(LAYER.OVERLAY);
            // Bent with the picture, where a lens distortion bends it.
            const warps = fx ? this.lensWarps() : [];
            if (warps.length) this.drawOverlayBent(cam, warps);
            else r.render(this.scene, cam);
        }
        cam.layers.set(LAYER.FRONT);
        // The mask is this frame's: nothing drawn after it (another camera's
        // render, the mesh editor's picking) should be cut by it.
        MESH_CUT.winCutOn.value = 0;
        POINT_PUNCH.uPunchN.value = 0;
    }

    /**
     * The video tracks under the scene's (`list`, bottom first), laid on
     * target `rt` (renderBack's, once a frame): each as it would be
     * over the scene (framed, graded, at its opacity; Normal blending), with
     * its track's own effects (quad trees, pixel sorts, and the post effects
     * aimed at it) as drawTracks gives a track over it. What shows behind a
     * scene whose Background is Transparent.
     */
    renderUnder(list, bufSize, t, rt) {
        const r = this.renderer;
        if (!this.underLayer) {
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), frameMaterial({ transparent: true, depthTest: false, depthWrite: false }));
            const scene = new THREE.Scene();
            scene.add(quad);
            this.underLayer = { quad, scene };
        }
        const { quad, scene } = this.underLayer;
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        list.forEach((L) => {
            // Its track's quad trees and pixel sorts: the layer alone, through them.
            L.qt = null;
            // (A scene's picture had them as it was drawn, as its base track's.)
            const pics = L.scene ? [] : this.pictureFx.filter((e) => e.target === L.trackId);
            if (pics.length) {
                if (!this.qtLayerRT) this.qtLayerRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
                if (this.qtLayerRT.width !== bufSize.x || this.qtLayerRT.height !== bufSize.y) this.qtLayerRT.setSize(bufSize.x, bufSize.y);
                r.setRenderTarget(this.qtLayerRT);
                r.setClearColor(0x000000, 1);
                r.clear();
                this.drawLayerAlone(L, bufSize);
                L.qt = this.runPictureFx(pics, this.qtLayerRT, t).texture;
            }
            // The post effects aimed at it.
            const post = this.trackPost?.get(L.trackId);
            const out = post?.length ? this.runTrackPost(L, post, bufSize) : null;
            r.setRenderTarget(rt);
            if (out) {
                const u = this.trackPostQuad.material.uniforms;
                u.tP.value = out.P;
                u.tA.value = out.A;
                u.tZ.value = out.Z;
                u.hasZ.value = out.Z ? 1 : 0;
                u.opacity.value = L.opacity;
                this.trackPostQuad.render(r);
            } else {
                const map = L.qt || L.tex;
                if (quad.material.map !== map) { quad.material.map = map; quad.material.needsUpdate = true; }
                quad.material.opacity = L.opacity;
                setPictureGrade(quad.material, L.qt ? null : L.grade);
                if (L.qt) unframe(quad);
                else this.layerScale(L, quad, bufSize);
                r.render(scene, this.bgCamera);
            }
            L.qt = null;
        });
        r.setClearColor(prevClear, prevAlpha);
    }

    /**
     * The scene's background as one picture (compose's clearBack lays it):
     * the backdrop colour `bg`, its world, the video tracks under the scene
     * (`under`, renderUnder) and the 2D objects laid behind the 3D (`flats`,
     * in their order, each as drawFlat lays it in the stack).
     */
    renderBack({
        bg, world, under, flats, cam, bufSize, t,
    }) {
        const r = this.renderer;
        if (!this.backRTs) this.backRTs = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
        this.backRTs.forEach((rt) => { if (rt.width !== bufSize.x || rt.height !== bufSize.y) rt.setSize(bufSize.x, bufSize.y); });
        let [read, write] = this.backRTs;
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        r.setRenderTarget(read);
        r.setClearColor(bg, 1);
        r.clear();
        if (world) this.bgWorld.draw(cam);
        if (under.length) this.renderUnder(under, bufSize, t, read);
        flats.forEach((it) => {
            this.drawFlat(it, cam, {
                read, write, swap: () => { [read, write] = [write, read]; }, cover: false,
            });
        });
        r.setClearColor(prevClear, prevAlpha);
        return read.texture;
    }

    /**
     * The plain video tracks over the bound picture (`target`, or the
     * screen): each track's picture effects (quad trees, pixel sorts... aimed
     * at it) on its picture alone first, when there is a target to run them.
     */
    drawTracks(target, t) {
        const r = this.renderer;
        const { layers, bufSize, fxOn } = this.composeTracks;
        const layerScale = (L, q) => this.layerScale(L, q, bufSize);
        // A layer with a quad tree or pixel sort on its track: the layer
        // alone, framed as it would be drawn, through those, then drawn as that.
        layers.forEach((L) => {
            const list = target ? fxOn(L.trackId) : [];
            L.qt = null;
            if (!list.length) return;
            if (!this.qtLayerRT) this.qtLayerRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
            if (this.qtLayerRT.width !== bufSize.x || this.qtLayerRT.height !== bufSize.y) this.qtLayerRT.setSize(bufSize.x, bufSize.y);
            r.setRenderTarget(this.qtLayerRT);
            r.setClearColor(0x000000, 1);
            r.clear();
            this.drawLayerAlone(L, bufSize);
            L.qt = this.runPictureFx(list, this.qtLayerRT, t).texture;
        });
        while (this.layerQuads.length < layers.length) {
            const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), frameMaterial({ transparent: true, depthTest: false, depthWrite: false }));
            this.layerQuads.push(q);
            this.layerScene.add(q);
        }
        // Bottom first, one at a time: a Normal one straight onto the frame,
        // any other blend drawn alone (premultiplied, over nothing) and laid
        // with it, as a 2D object is (FLAT_FRAG). Without a target (editing,
        // nothing blended) they go straight onto the screen.
        const c = this.composer;
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        this.layerQuads.forEach((q) => { q.visible = false; });
        layers.forEach((L, i) => {
            const q = this.layerQuads[i];
            // The post effects aimed at its track, on its picture alone.
            const post = target ? this.trackPost?.get(L.trackId) : null;
            if (post?.length) {
                const out = this.runTrackPost(L, post, bufSize);
                const u = this.trackPostQuad.material.uniforms;
                u.tP.value = out.P;
                u.tA.value = out.A;
                u.tZ.value = out.Z;
                u.hasZ.value = out.Z ? 1 : 0;
                u.opacity.value = L.opacity;
            }
            const draw = () => {
                if (post?.length) this.trackPostQuad.render(r);
                else r.render(this.layerScene, this.bgCamera);
            };
            const map = L.qt || L.tex;
            if (q.material.map !== map) { q.material.map = map; q.material.needsUpdate = true; }
            q.material.opacity = L.opacity;
            setPictureGrade(q.material, L.qt ? null : L.grade);
            // A quad tree's picture is the layer already framed.
            if (L.qt) unframe(q);
            else layerScale(L, q);
            q.visible = !post?.length;
            const mode = target ? FLAT_MODES[L.p?.blend] ?? 0 : 0;
            if (!mode) {
                r.setRenderTarget(target ? c.readBuffer : null);
                draw();
            } else {
                const read = c.readBuffer;
                if (!this.trackRT) this.trackRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthBuffer: false });
                if (this.trackRT.width !== read.width || this.trackRT.height !== read.height) this.trackRT.setSize(read.width, read.height);
                r.setRenderTarget(this.trackRT);
                r.setClearColor(0x000000, 0);
                r.clear(true, false, false);
                draw();
                const u = this.flatQuad.material.uniforms;
                u.tBase.value = read.texture;
                u.tLayer.value = this.trackRT.texture;
                u.tMask.value = null;
                u.hasMask.value = 0;
                u.mode.value = mode;
                r.setRenderTarget(c.writeBuffer);
                this.flatQuad.render(r);
                c.swapBuffers();
            }
            q.visible = false;
        });
        r.setClearColor(prevClear, prevAlpha);
    }

    /**
     * The post effects aimed at one track (`list`, from this.trackPost) on
     * layer `L`'s picture alone: drawn premultiplied over nothing (after its
     * track's quad trees and pixel sorts, if it has any), then through them in
     * order, as the stack runs them. Returns the textures trackPostQuad lays:
     * the result (P), the picture as drawn, for its coverage (A), and what
     * the effects that make something of nothing (a grade's lift, haze,
     * grain) make of it (Z, or null).
     */
    runTrackPost(L, list, bufSize) {
        const r = this.renderer;
        const n = 5;
        if (!this.trackPostRTs) this.trackPostRTs = Array.from({ length: n }, () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
        const rts = this.trackPostRTs;
        rts.forEach((rt) => { if (rt.width !== bufSize.x || rt.height !== bufSize.y) rt.setSize(bufSize.x, bufSize.y); });
        const [alone, a, b, z0, z1] = rts;
        r.setClearColor(0x000000, 0);
        r.setRenderTarget(alone);
        r.clear(true, false, false);
        if (L.qt) {
            this.copyQuad.material.uniforms.tSrc.value = L.qt;
            this.copyQuad.render(r);
        } else {
            this.drawLayerAlone(L, bufSize);
        }
        const chain = (items, read0, write0, start) => {
            let read = read0;
            let write = write0;
            r.setRenderTarget(read);
            if (start) {
                this.copyQuad.material.uniforms.tSrc.value = start.texture;
                this.copyQuad.render(r);
            } else {
                r.clear(true, false, false);
            }
            let space = 'linear';
            const run = (pass) => {
                pass.render(r, write, read, 0, false);
                if (pass.needsSwap) [read, write] = [write, read];
            };
            const to = (want) => {
                if (want === 'any' || want === space) return;
                run(want === 'display' ? this.gamma : this.ungamma);
                space = want;
            };
            items.forEach((it) => {
                to(it.kind === 'glow' ? 'linear' : it.space);
                run(it.kind === 'glow' ? it.bloom : it.pass);
            });
            to('linear');
            return read;
        };
        const P = chain(list, a, b, alone);
        // What they make of nothing: only the effects that brighten black.
        const lift = list.filter((it) => it.kind === 'pass' && MAKES_LIGHT.has(it.type));
        const Z = lift.length ? chain(lift, z0, z1, null) : null;
        return { P: P.texture, A: alone.texture, Z: Z ? Z.texture : null };
    }

    /**
     * The stack (model/stack.js, as applyEffects found it for this frame)
     * over the 3D picture in the composer's read buffer, bottom to top, then
     * onto the screen. The frame is in linear light; an effect that works
     * on display colour has it turned to that first, and back if what comes
     * next wants linear (see DISPLAY_FX). The 2D laid so far is kept as
     * coverage, which the points' glow stops at.
     */
    runStack(cam, frame, into = null) {
        const r = this.renderer;
        const c = this.composer;
        let space = 'linear';
        const run = (pass) => {
            pass.render(r, c.writeBuffer, c.readBuffer, 0, false);
            if (pass.needsSwap) c.swapBuffers();
        };
        const to = (want) => {
            if (want === 'any' || want === space) return;
            run(want === 'display' ? this.gamma : this.ungamma);
            space = want;
        };
        this.flatAlphaOn = false;
        this.flatAlphaCount = 0;
        this.stackNow.forEach((it) => {
            if (it.kind === 'tracks') {
                if (!this.composeTracks.layers.length) return;
                to('linear');
                this.drawTracks(c.readBuffer, frame.t);
            } else if (it.kind === '2d') {
                to('linear');
                this.drawFlat(it, cam);
            } else if (it.kind === 'picture') {
                to('linear');
                this.applyPictureFx([it.fx], c.readBuffer, frame.t);
            } else if (it.kind === 'glow') {
                to('linear');
                // The frame before it laid back over a held-out object (a matte), after.
                const snap = this.matteSnap.enabled;
                if (snap) run(this.matteSnap);
                if (it.point.enabled) run(it.point);
                if (it.bloom.enabled) run(it.bloom);
                if (snap) run(this.matteTop);
            } else if (it.kind === 'pass') {
                to(it.space);
                run(it.pass);
            }
        });
        // A scene under the program's: into its picture, in linear light (laid as a track is).
        to(into ? 'linear' : 'display');
        r.setRenderTarget(into);
        this.copyQuad.material.uniforms.tSrc.value = c.readBuffer.texture;
        this.copyQuad.render(r);
    }

    /**
     * A 2D object (`it` of the stack: its adapter and parameters) laid over
     * the composer's read buffer: drawn on its own into a target (plainly,
     * premultiplied), then laid with its blend, held off the mattes as it
     * is (the take's holdouts, every matte, or none); its coverage kept.
     */
    drawFlat({ id, a, p }, cam, buf = null) {
        const r = this.renderer;
        const c = this.composer;
        // Laid on the composer's frame, or (behind the 3D, renderBack) on a pair of targets of its own.
        const read = buf ? buf.read : c.readBuffer;
        const w = read.width;
        const h = read.height;
        if (!this.layerRT) this.layerRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
        if (this.layerRT.width !== w || this.layerRT.height !== h) this.layerRT.setSize(w, h);
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        r.setRenderTarget(this.layerRT);
        r.setClearColor(0x000000, 0);
        r.clear(true, true, false);
        // It alone, blended plainly over nothing (its blend is the lay's).
        const others = [];
        this.flatNow.forEach((x, oid) => { if (oid !== id && x.a.object.visible) others.push(x.a.object); });
        others.forEach((o) => { o.visible = false; });
        const mats = [a.text.basic, a.text.lit];
        const keep = mats.map((m) => [m.blending, m.blendSrc, m.blendDst, m.blendEquation, m.blendSrcAlpha, m.blendDstAlpha, m.blendEquationAlpha]);
        mats.forEach((m) => {
            m.blending = THREE.CustomBlending;
            m.blendEquation = THREE.AddEquation;
            m.blendSrc = m.premultipliedAlpha ? THREE.OneFactor : THREE.SrcAlphaFactor;
            m.blendDst = THREE.OneMinusSrcAlphaFactor;
            m.blendEquationAlpha = THREE.AddEquation;
            m.blendSrcAlpha = THREE.OneFactor;
            m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
        });
        const mask = cam.layers.mask;
        cam.layers.set(LAYER.FLAT_LAST);
        r.render(this.scene, cam);
        cam.layers.mask = mask;
        mats.forEach((m, i) => {
            [m.blending, m.blendSrc, m.blendDst, m.blendEquation, m.blendSrcAlpha, m.blendDstAlpha, m.blendEquationAlpha] = keep[i];
        });
        others.forEach((o) => { o.visible = true; });
        // Held off the mattes as it is: the take's holdouts, every matte, or none.
        const mode = matteModeOf(p);
        const held = mode === 'over' ? null : mode === 'hidden' ? (this.hideOn ? this.hideMask.holdRT.texture : null) : (this.pointHold ? this.holdout.holdRT.texture : null);
        let u = this.flatQuad.material.uniforms;
        u.tBase.value = read.texture;
        u.tLayer.value = this.layerRT.texture;
        u.tMask.value = held;
        u.hasMask.value = held ? 1 : 0;
        u.mode.value = FLAT_MODES[p.blend] ?? 0;
        r.setRenderTarget(buf ? buf.write : c.writeBuffer);
        this.flatQuad.render(r);
        if (buf) buf.swap(); else c.swapBuffers();
        if (buf && !buf.cover) { r.setClearColor(prevClear, prevAlpha); return; }
        // Its coverage, over the 2D's before it.
        if (!this.flatAlphaRT) this.flatAlphaRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
        if (this.flatAlphaRT.width !== w || this.flatAlphaRT.height !== h) this.flatAlphaRT.setSize(w, h);
        r.setRenderTarget(this.flatAlphaRT);
        if (!this.flatAlphaOn) {
            r.setClearColor(0x000000, 0);
            r.clear(true, false, false);
            this.flatAlphaOn = true;
        }
        u = this.flatAlphaQuad.material.uniforms;
        u.tLayer.value = this.layerRT.texture;
        u.tMask.value = held;
        u.hasMask.value = held ? 1 : 0;
        this.flatAlphaQuad.render(r);
        this.flatAlphaCount++;
        r.setClearColor(prevClear, prevAlpha);
    }
}

export { OVERLAY_ONLY };
