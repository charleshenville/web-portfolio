// A studio tool's object in the compositor: a Bulb (components/bulbs) or a
// Fractal tree (components/fractalizer), placed, spun and drawn in a scene
// like any other 3D object. The tool's own object does the drawing; this
// gives it what the studio's Stage would:
//
//   object > spinNode > group > the tool's object
//
// The group carries its position, rotation and scale, and its Move on top
// (xfMove…, what a controller animates); the spin node turns it about its
// middle by the spin (model/spin.js). The gizmo holds a handle at its
// Transform alone, so a drag never takes in the Move.
//
//   light        the scene's sun and ambient, for what it shades by hand
//                (a Bulb's ray march); its meshes take the scene's lights
//   glass        flagged on its nodes (userData.glass): the engine draws them
//                in its glass pass, over a copy of the frame (GLASS_SHARED)
//   reflections  its own sky (the Manifolds skies), or the scene around it:
//                a cube map captured from its middle every frame (as a
//                Manifold's), prefiltered for the rough and the glass
//   shadow       cast as props and models cast theirs: its bounds fit a map
//   emission     its glow lights the scene through the compositor's Emission
//                (emitPoints: where the glow is, in its colours)
//   2D overlay   what the tool draws over the frame (a tree's 2D boxes and
//                labels): a canvas laid over whatever camera draws it
//   passes       its meshes bring G-buffer and depth materials of their own
//                (userData.passMaterials), so the Lines effect and objects at
//                depth see a Bulb's field and a tree as far as it has grown

import * as THREE from 'three';
import { spinAt } from '../model/spin';
import { LAYER } from '../../../lib/scanAssets/windows';
import { ENV_LAYER } from './takeRig';
import { GLASS_SHARED } from './glass';
import { LIGHT_LIST_GLSL, lightListUniforms } from './lighting';
import { envsFor } from './manifoldAdapter';

const D2R = Math.PI / 180;

// One prefilter per renderer, for scene captures.
const PMREMS = new WeakMap();
function pmremFor(renderer) {
    let g = PMREMS.get(renderer);
    if (!g) {
        g = new THREE.PMREMGenerator(renderer);
        PMREMS.set(renderer, g);
    }
    return g;
}

const OVERLAY_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const OVERLAY_FRAG = /* glsl */`
uniform sampler2D tOv;
uniform float uOn;
varying vec2 vUv;
void main() {
    if (uOn < 0.5) discard;
    vec4 c = texture2D(tOv, vUv);
    if (c.a < 0.003) discard;
    gl_FragColor = c;
    #include <encodings_fragment>
}`;

export default class StudioAdapter {
    /** `make({ shared, onDirty })` makes the tool's object. */
    constructor(obj, parent, make) {
        this.isStudio = true;
        this.object = new THREE.Group();
        this.object.userData.objectId = obj.id;
        this.spinNode = new THREE.Group();
        this.group = new THREE.Group();
        this.object.add(this.spinNode);
        this.spinNode.add(this.group);
        // What its hand-written shaders read: the frame behind its glass (the engine's), and the light.
        this.shared = {
            tBg: GLASS_SHARED.tBg,
            uBgRes: GLASS_SHARED.bgRes,
            uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
            uKeyCol: { value: new THREE.Color(1, 1, 1) },
            uFillCol: { value: new THREE.Color(0.3, 0.3, 0.3) },
            uEnvInt: { value: 1 },
            // The scene's Lights and emitters, as everything else takes them (lighting.js).
            lightList: { glsl: LIGHT_LIST_GLSL, uniforms: lightListUniforms },
        };
        this.tool = make({ shared: this.shared, onDirty: () => {} });
        this.tool.glassLayer = LAYER.GLASS;
        this.group.add(this.tool.object);
        // What the gizmo moves: its Transform (the group adds the Move to it).
        this.handle = new THREE.Object3D();
        this.object.add(this.handle);
        this.gizmoTarget = this.handle;
        this.moveQ = new THREE.Quaternion();
        this.moveE = new THREE.Euler();
        // As props and models say whether they cast (Engine.placeSun).
        this.model = { op: { castShadow: false } };
        this.op = null;
        this.t = 0;
        this.cube = null;
        this.cubeCam = null;
        this.envRT = null;
        this.overlay = this.tool.drawOverlay ? this.makeOverlay() : null;
        parent.add(this.object);
    }

    sync(obj, p, f) {
        this.obj = obj;
        this.object.userData.objectId = obj.id;
        this.op = p;
        this.t = f?.time ?? 0;
        this.outW = f?.outW || 1440;
        const h = this.handle;
        if (!h.userData.dragging) {
            h.position.set(p.posX || 0, p.posY || 0, p.posZ || 0);
            h.rotation.set((p.rotX || 0) * D2R, (p.rotY || 0) * D2R, (p.rotZ || 0) * D2R);
            h.scale.setScalar(p.scale ?? 1);
        }
        const mv = (k, d) => (Number.isFinite(p[k]) ? p[k] : d);
        const g = this.group;
        g.position.set((p.posX || 0) + mv('xfMoveX', 0), (p.posY || 0) + mv('xfMoveY', 0), (p.posZ || 0) + mv('xfMoveZ', 0));
        g.rotation.set((p.rotX || 0) * D2R, (p.rotY || 0) * D2R, (p.rotZ || 0) * D2R);
        if (mv('xfTilt', 0) || mv('xfTurn', 0) || mv('xfSpin', 0)) {
            g.quaternion.multiply(this.moveQ.setFromEuler(this.moveE.set(mv('xfTilt', 0) * D2R, mv('xfTurn', 0) * D2R, mv('xfSpin', 0) * D2R, 'YXZ')));
        }
        g.scale.setScalar((p.scale ?? 1) * Math.max(1e-3, mv('xfScale', 1)));
        const shown = p.visible !== false;
        this.object.visible = shown;
        if (!shown) return;
        if (f?.holdSpin !== obj.id) this.applySpin(f?.frame ? spinAt(obj, f.time, f.frame.project, f.frame.analysis) : null);
        this.object.updateMatrixWorld(true);

        // The scene's light, for what it shades itself.
        const s = this.shared;
        if (f?.sun) {
            s.uKeyDir.value.copy(f.sun.position).sub(f.sun.target.position).normalize();
            s.uKeyCol.value.copy(f.sun.color).multiplyScalar(f.sun.intensity);
        }
        if (f?.ambient) s.uFillCol.value.copy(f.ambient.color).multiplyScalar(f.ambient.intensity);
        s.uEnvInt.value = Number.isFinite(p.envIntensity) ? p.envIntensity : 1;

        const ds = f?.drawSize;
        this.tool.sync(p, this.t, {
            width: ds?.x || 1, height: ds?.y || 1, outW: this.outW, shared: s, exact: !!f?.exporting,
        });
        // What it reflects: the scene (once captured), else its own sky.
        const sky = f?.renderer ? envsFor(f.renderer).get(p).texture : null;
        const env = p.reflect === 'scene' && this.envRT ? this.envRT.texture : sky;
        if (env) this.tool.setEnv(env);
        this.model.op.castShadow = p.castShadow !== false;
    }

    /** Turned by `q` (or not) about its middle, in its parent's frame. */
    applySpin(q) {
        const sn = this.spinNode;
        if (!q) { sn.position.set(0, 0, 0); sn.quaternion.identity(); return; }
        const c = this.group.position;
        const R = new THREE.Quaternion(q[0], q[1], q[2], q[3]);
        sn.quaternion.copy(R);
        sn.position.copy(c).sub(c.clone().applyQuaternion(R));
    }

    update(dt, f) {
        if (!this.object.visible || this.op?.reflect !== 'scene' || !f?.renderer || !f.scene) return;
        this.captureScene(f);
    }

    /** The scene around it, into a cube map, prefiltered (as a Manifold's, but for rough metal and glass by hand too). */
    captureScene(f) {
        const r = f.renderer;
        const scene = f.scene;
        const p = this.op;
        const size = Math.max(16, Math.round(p.reflectSize || 256));
        if (!this.cube || this.cube.width !== size) {
            this.cube?.dispose();
            this.envRT?.dispose();
            this.envRT = null;
            this.cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
            this.cubeCam = new THREE.CubeCamera(0.01, 2000, this.cube);
            this.cubeCam.children.forEach((c) => {
                c.layers.set(ENV_LAYER);
                c.layers.enable(LAYER.FRONT);
            });
        }
        this.group.getWorldPosition(this.cubeCam.position);
        this.cubeCam.updateMatrixWorld(true);
        // Left out: itself, what is laid over the frame, and (where the scan's unlit copy stands in for it) the scan as drawn.
        const hide = [this.object];
        scene.traverseVisible((o) => {
            if (o === this.object) return;
            if (o.userData.frame2D) hide.push(o);
            else if (f.envReady && (o.layers.isEnabled(LAYER.SCAN_FRONT) || o.layers.isEnabled(LAYER.SCAN_BEHIND))) hide.push(o);
        });
        const was = hide.map((o) => o.visible);
        hide.forEach((o) => { o.visible = false; });
        const prevBg = scene.background;
        const prevAuto = r.autoClear;
        const prevTarget = r.getRenderTarget();
        scene.background = f.backdropCube?.() || envsFor(r).get(p).texture;
        r.autoClear = true;
        this.cubeCam.update(r, scene);
        scene.background = prevBg;
        r.autoClear = prevAuto;
        hide.forEach((o, i) => { o.visible = was[i]; });
        this.envRT = pmremFor(r).fromCubemap(this.cube.texture, this.envRT);
        r.setRenderTarget(prevTarget);
        this.tool.setEnv(this.envRT.texture);
    }

    /** Where its shadow comes from, in the world: the tool's bounds (its proxy box and instances aren't its real extent). */
    shadowBox() {
        if (!this.object.visible || !this.tool.bounds) return undefined;
        const b = this.tool.bounds();
        if (b.isEmpty()) return null;
        this.tool.object.updateWorldMatrix(true, false);
        return b.applyMatrix4(this.tool.object.matrixWorld);
    }

    /** Its glow, for the compositor's Emission: where it is (its object's space), in what colours and how strong, as it glows now. */
    emitPoints() {
        const p = this.op;
        if (!p?.emitOn || !this.object.visible || !this.tool.glowLights) return null;
        // (A light of no sure strength would turn every lit surface near it black.)
        const lights = (this.tool.glowLights(p, this.t) || []).filter((l) => Number.isFinite(l.intensity) && l.intensity > 0);
        if (!lights.length) return null;
        // Each as wide as what it stands for: half the way to the next, or half the thing itself.
        const b = this.tool.bounds?.();
        const whole = b && !b.isEmpty() ? b.getSize(new THREE.Vector3()).length() * 0.2 : 0.2;
        const size = (l) => Math.min(whole, 0.5 * lights.reduce((m, o) => (o === l ? m : Math.min(m, Math.hypot(o.pos[0] - l.pos[0], o.pos[1] - l.pos[1], o.pos[2] - l.pos[2]))), Infinity));
        return {
            // The tools' lights are for a room of theirs: a glow of 1 is about 2.6 there, 1 here.
            rows: lights.map((l) => ({ at: l.pos, color: [l.color.r, l.color.g, l.color.b], share: l.intensity / 2.6, size: size(l) })),
            count: lights.length,
            matrixWorld: this.tool.object.matrixWorld,
        };
    }

    /** A canvas over the frame, drawn by the tool for whichever camera draws the scene (not reflections). */
    makeOverlay() {
        const canvas = document.createElement('canvas');
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        const mat = new THREE.ShaderMaterial({
            vertexShader: OVERLAY_VERT,
            fragmentShader: OVERLAY_FRAG,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            uniforms: { tOv: { value: tex }, uOn: { value: 0 } },
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 1e6;
        mesh.userData.frame2D = true;
        const size = new THREE.Vector2();
        mesh.onBeforeRender = (r, scene, cam) => {
            const u = mat.uniforms;
            u.uOn.value = 0;
            if (!this.op || cam.parent?.isCubeCamera || cam.parent?.type === 'CubeCamera') return;
            const t = r.getRenderTarget();
            if (t) size.set(t.width, t.height); else r.getDrawingBufferSize(size);
            const w = Math.max(2, Math.round(size.x));
            const h = Math.max(2, Math.round(size.y));
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
                tex.dispose(); // its storage is the old size: made again at this one
            }
            const ctx = canvas.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, w, h);
            const drew = this.tool.drawOverlay(ctx, {
                camera: cam, width: w, height: h, outW: this.outW, root: this.tool.object, p: this.op, t: this.t,
            });
            if (drew) { tex.needsUpdate = true; u.uOn.value = 1; }
        };
        this.tool.object.add(mesh);
        return { mesh, tex, mat };
    }

    dispose() {
        this.tool.dispose();
        this.cube?.dispose();
        this.envRT?.dispose();
        if (this.overlay) {
            this.overlay.mesh.geometry.dispose();
            this.overlay.mat.dispose();
            this.overlay.tex.dispose();
        }
        this.object.removeFromParent();
    }
}
