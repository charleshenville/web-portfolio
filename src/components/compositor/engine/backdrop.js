// A take's or stage's Background as a world around it, not a flat colour:
// one of the Manifolds tool's skies (components/manifolds/engine/
// environment.js: sky, studio, bands, room) or a 360° picture (an
// equirectangular JPEG / PNG / WebP, or an HDRI, .hdr), drawn behind
// everything through the program camera (so it turns as the camera does,
// and is never nearer than anything), wherever the footage and the 3D leave
// the frame showing. It can also light the scene's shiny objects (a
// prefiltered copy as the scene's environment: reflections and soft light on
// lit shapes and models).
//
//   bgMode       'color' (the Backdrop colour, as before) or 'env'
//   bgEnv        sky | studio | stripes | room | image
//   bgImage      the picture's upload id (bgEnv 'image')
//   bgEnvRotate, bgEnvTilt, bgEnvBands, bgEnvColorA, bgEnvColorB
//   bgEnvIntensity  its brightness
//   bgEnvLight   whether it lights and is reflected in shiny objects
//   gradeOn and the grade's params: the Background grade, on what is seen of
//                it and on its light and reflections (brighter than white kept)

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader';
import { skyScene, studioScene } from '../../manifolds/engine/environment';
import { sourceUrl } from '../../../lib/scanAssets/screenVideo';
import {
    gradeUniforms, setGradeUniforms, disposeGrade, GRADE_PICTURE_DECL, GRADE_FIELDS,
} from '../../../lib/pictureGrade';

export const BACKDROP_KINDS = [['sky', 'Sky'], ['studio', 'Studio'], ['stripes', 'Bands'], ['room', 'Room'], ['image', 'Picture or HDRI (360°)']];
/** Pictures a background can be: the usual, and HDRIs. */
export const BACKDROP_EXT = /\.(png|jpe?g|webp|avif|bmp|hdr)$/i;
export const BACKDROP_ACCEPT = 'image/png,image/jpeg,image/webp,image/avif,image/bmp,.hdr';

const D2R = Math.PI / 180;

// The grade, keeping what is brighter than white (an HDRI's sun): a colour
// past white is graded as its hue and shade at white, then scaled back up,
// so the grade colours its light without clipping it. What it lights and
// what reflects it see the world graded as it shows.
const GRADE_HDR = /* glsl */`
${GRADE_PICTURE_DECL}
vec3 gradeHdr(vec3 c) {
    if (gOn < 0.5) return c;
    float peak = max(max(c.r, c.g), max(c.b, 1.0));
    return gradePicture(max(c, vec3(0.0)) / peak) * peak;
}`;

/**
 * Scale everything `scene` draws by `k` (its brightness: colours, emissives
 * and the sky shaders' output), then grade it with gradeUniforms `u`
 * (lib/pictureGrade.js, as gradeHdr).
 */
function finish(scene, k, u) {
    scene.traverse((o) => {
        const mats = !o.material ? [] : Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
            if (m.isShaderMaterial) {
                m.uniforms.uBgK = { value: k };
                Object.assign(m.uniforms, u);
                m.fragmentShader = `uniform float uBgK;\n${GRADE_HDR}\n${m.fragmentShader.replace(/gl_FragColor = vec4\((\w+), 1\.0\);/, 'gl_FragColor = vec4(gradeHdr($1 * uBgK), 1.0);')}`;
                m.needsUpdate = true;
                return;
            }
            if (m.color) m.color.multiplyScalar(k);
            if (m.emissive) m.emissive.multiplyScalar(k);
            m.onBeforeCompile = (shader) => {
                Object.assign(shader.uniforms, u);
                shader.fragmentShader = shader.fragmentShader
                    .replace('#include <common>', `#include <common>\n${GRADE_HDR}`)
                    .replace('#include <output_fragment>', '#include <output_fragment>\ngl_FragColor.rgb = gradeHdr(gl_FragColor.rgb);');
            };
            m.customProgramCacheKey = () => 'backdrop-graded';
            m.needsUpdate = true;
        });
    });
}

export default class Backdrop {
    constructor(renderer) {
        this.renderer = renderer;
        this.pmrem = new THREE.PMREMGenerator(renderer);
        this.cam = new THREE.PerspectiveCamera();
        this.scene = null;
        this.key = null;
        this.lightKey = null;
        this.light = null; // the prefiltered copy, while it lights the scene
        this.textures = new Map(); // upload id -> { tex, ready, failed }
        this.onLoad = null;
        // Its grade (the Background grade: gradeOn and the grade's params), on every material it draws with.
        this.grade = gradeUniforms();
    }

    /** A 360° picture by its upload id: loading (null) until it is in. */
    picture(id) {
        let e = this.textures.get(id);
        if (!e) {
            e = { tex: null, ready: false, failed: false };
            this.textures.set(id, e);
            (async () => {
                try {
                    const url = await sourceUrl(id);
                    if (!url) throw new Error('missing');
                    const name = String(id).toLowerCase();
                    let tex;
                    if (/\.hdr(\||$)/.test(name)) {
                        tex = await new RGBELoader().setDataType(THREE.HalfFloatType).loadAsync(url);
                        tex.colorSpace = THREE.LinearSRGBColorSpace;
                    } else {
                        tex = await new THREE.TextureLoader().loadAsync(url);
                        tex.colorSpace = THREE.SRGBColorSpace;
                    }
                    tex.mapping = THREE.UVMapping;
                    e.tex = tex;
                    e.ready = true;
                } catch (err) {
                    e.failed = true;
                }
                this.key = null;
                this.onLoad?.();
            })();
        }
        return e.ready ? e.tex : null;
    }

    /** Whether background params `p` draw a world (or just their colour). */
    static on(p) { return p?.bgMode === 'env'; }

    /** Build (or keep) what params `p` draw; null when it draws nothing yet. */
    sync(p) {
        this.active = false;
        if (!Backdrop.on(p)) { this.key = null; return null; }
        const kind = p.bgEnv || 'sky';
        const img = kind === 'image' ? (p.bgImage ? this.picture(p.bgImage) : null) : null;
        if (kind === 'image' && !img) return null;
        const key = JSON.stringify([kind, kind === 'image' ? p.bgImage : null, p.bgEnvBands, p.bgEnvColorA, p.bgEnvColorB, p.bgEnvIntensity]);
        if (key !== this.key) {
            this.disposeScene();
            const q = {
                envBands: p.bgEnvBands ?? 6, envColorA: p.bgEnvColorA || '#2f6fd6', envColorB: p.bgEnvColorB || '#f3f5f8',
            };
            let scene;
            if (kind === 'room') scene = new RoomEnvironment();
            else if (kind === 'studio') scene = studioScene(q);
            else if (kind === 'stripes') scene = skyScene(q, 1);
            else if (kind === 'image') {
                scene = new THREE.Scene();
                const m = new THREE.Mesh(new THREE.SphereGeometry(50, 64, 32), new THREE.MeshBasicMaterial({ map: img, side: THREE.BackSide }));
                // An equirect seen from inside reads mirrored; flip it back.
                m.scale.x = -1;
                m.userData.keepMap = true;
                scene.add(m);
            } else scene = skyScene(q, 0);
            finish(scene, Math.max(0, Number.isFinite(p.bgEnvIntensity) ? p.bgEnvIntensity : 1), this.grade);
            this.scene = scene;
            this.key = key;
            this.lightKey = null;
        }
        setGradeUniforms(this.grade, p);
        // What it looks like now (its world, turn and grade): its captures are made again when this changes.
        this.look = `${this.key}|${p.bgEnvRotate || 0}|${p.bgEnvTilt || 0}|${p.gradeOn ? JSON.stringify(GRADE_FIELDS.map((f) => p[f.key])) : ''}`;
        this.active = true;
        this.scene.rotation.set((p.bgEnvTilt || 0) * D2R, (p.bgEnvRotate || 0) * D2R, 0, 'YXZ');
        this.scene.updateMatrixWorld(true);
        return this.scene;
    }

    /** Draw it into the bound target, as camera `cam` sees directions (its turn and lens, not where it is). */
    draw(cam) {
        if (!this.scene) return;
        const c = this.cam;
        cam.updateMatrixWorld();
        c.position.set(0, 0, 0);
        c.quaternion.copy(cam.getWorldQuaternion(new THREE.Quaternion()));
        c.updateMatrixWorld(true);
        c.projectionMatrix.copy(cam.projectionMatrix);
        c.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
        // Far enough for its sphere whatever the camera's own planes are.
        if (cam.isPerspectiveCamera || !cam.isOrthographicCamera) {
            const e = c.projectionMatrix.elements;
            // Reproject with far 1000 and near 0.1: keep the frustum's shape (x, y), move its planes.
            const n = 0.1;
            const f = 1000;
            e[10] = -(f + n) / (f - n);
            e[14] = (-2 * f * n) / (f - n);
            c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
        }
        const r = this.renderer;
        const auto = r.autoClear;
        r.autoClear = false;
        r.render(this.scene, c);
        // Behind everything drawn after it, whatever its own depth was.
        r.clearDepth();
        r.autoClear = auto;
    }

    /** Its prefiltered copy, for the scene's shiny objects to reflect and be lit by (params `p`), or null. */
    lighting(p) {
        if (!this.scene || !p?.bgEnvLight) return null;
        // Captured again as it turns or its grade changes: it lights and is reflected as it shows.
        const key = this.look;
        if (key !== this.lightKey) {
            this.light?.dispose();
            this.light = this.pmrem.fromScene(this.scene, 0, 0.1, 100);
            this.lightKey = key;
        }
        return this.light.texture;
    }

    /**
     * It as a cube map, graded as it shows, or null while it draws nothing: what
     * a Manifold reflecting the scene sees where the scene has nothing.
     */
    cube() {
        if (!this.active || !this.scene) return null;
        if (!this.cubeRT) {
            this.cubeRT = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
            this.cubeCam = new THREE.CubeCamera(0.1, 1000, this.cubeRT);
        }
        if (this.cubeKey !== this.look) {
            const r = this.renderer;
            const auto = r.autoClear;
            r.autoClear = true;
            this.cubeCam.update(r, this.scene);
            r.autoClear = auto;
            this.cubeKey = this.look;
        }
        return this.cubeRT.texture;
    }

    disposeScene() {
        if (!this.scene) return;
        this.scene.traverse((o) => {
            if (!o.isMesh) return;
            o.geometry.dispose();
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => { if (!o.userData.keepMap) m.map?.dispose(); m.dispose(); });
        });
        this.scene = null;
    }

    dispose() {
        this.disposeScene();
        this.light?.dispose();
        this.pmrem.dispose();
        this.cubeRT?.dispose();
        disposeGrade(this.grade);
        this.textures.forEach((e) => e.tex?.dispose());
        this.textures.clear();
    }
}
