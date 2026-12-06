// A Manifold in the compositor: the Manifolds tool's object
// (components/manifolds/engine/ManifoldObject) placed, spun and drawn in a
// scene like any other 3D object.
//
//   object > spinNode > group > the manifold's own object
//
// The group carries its position, rotation and scale, and its Move on top
// (xfMove…, what a controller animates); the spin node turns it about its
// middle by the spin (model/spin.js, as splines turn). The gizmo holds a
// handle at its Transform alone, so a drag never takes in the Move.
//
// What it reflects: its own sky (studio, sky, bands, room), or the scene
// around it: a cube map captured from its middle every frame, of the take's
// scan (the unlit copy on ENV_LAYER, the one the models reflect) and the 3D
// in front of the footage, over the Background's world (a sky, an HDRI:
// engine/backdrop.js, graded as it shows) or else its own sky where the
// scene has nothing.
// three prefilters that capture for the rough metal by itself.
//
// Its defining points are edited through the engine's corner handles:
// pointsOf gives a strand's points where they are drawn now and at rest.

import * as THREE from 'three';
import ManifoldObject from '../../manifolds/engine/ManifoldObject';
import Environments from '../../manifolds/engine/environment';
import { posePoints } from '../../manifolds/model/strands';
import { spinAt } from '../model/spin';
import { LAYER } from '../../../lib/scanAssets/windows';
import { ENV_LAYER } from './takeRig';

const D2R = Math.PI / 180;

// Reflection maps (one set per renderer), shared by every manifold drawn with it.
const ENVS = new WeakMap();
export function envsFor(renderer) {
    let e = ENVS.get(renderer);
    if (!e) {
        e = new Environments(renderer);
        ENVS.set(renderer, e);
    }
    return e;
}

export default class ManifoldAdapter {
    constructor(obj, parent) {
        this.isManifold = true;
        this.object = new THREE.Group();
        this.object.userData.objectId = obj.id;
        this.spinNode = new THREE.Group();
        this.group = new THREE.Group();
        this.object.add(this.spinNode);
        this.spinNode.add(this.group);
        this.manifold = new ManifoldObject({ envs: null });
        this.group.add(this.manifold.object);
        // What the gizmo moves: its Transform (the group adds the Move to it).
        this.handle = new THREE.Object3D();
        this.object.add(this.handle);
        this.gizmoTarget = this.handle;
        this.moveQ = new THREE.Quaternion();
        this.moveE = new THREE.Euler();
        this.p = null;
        this.t = 0;
        this.cube = null;
        this.cubeCam = null;
        parent.add(this.object);
    }

    sync(obj, p, f) {
        this.obj = obj;
        this.object.userData.objectId = obj.id;
        this.p = p;
        this.t = f?.time ?? 0;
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
        const shown = p.visible !== false && (p.opacity ?? 1) > 0.002;
        this.object.visible = shown;
        if (!shown) return;
        if (f?.renderer) this.manifold.envs = envsFor(f.renderer);
        // (Held as it is while its points are dragged, so they go where they're pulled.)
        if (f?.holdSpin !== obj.id) this.applySpin(f?.frame ? spinAt(obj, f.time, f.frame.project, f.frame.analysis) : null);
        const sceneMap = p.reflect === 'scene' && this.cube ? this.cube.texture : null;
        this.manifold.sync(p, this.t, { envMap: sceneMap });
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
        if (!this.object.visible || this.p?.reflect !== 'scene' || !f?.renderer || !f.scene) return;
        this.captureScene(f);
    }

    /** The scene around it, into its cube map. */
    captureScene(f) {
        const r = f.renderer;
        const scene = f.scene;
        const p = this.p;
        const size = Math.max(16, Math.round(p.reflectSize || 256));
        if (!this.cube || this.cube.width !== size) {
            this.cube?.dispose();
            this.cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
            this.cubeCam = new THREE.CubeCamera(0.01, 2000, this.cube);
            this.cubeCam.children.forEach((c) => {
                c.layers.set(ENV_LAYER);
                c.layers.enable(LAYER.FRONT);
            });
        }
        this.group.getWorldPosition(this.cubeCam.position);
        this.cubeCam.updateMatrixWorld(true);

        // Left out: itself, what is laid over the frame, and (where the
        // scan's unlit copy stands in for it) the scan as it is drawn.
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
        // Where the scene has nothing: the take's (or stage's) Background world, graded as it shows, else its own sky.
        scene.background = f.backdropCube?.() || (this.manifold.envs ? this.manifold.envs.get(p).texture : null);
        r.autoClear = true;
        this.cubeCam.update(r, scene);
        scene.background = prevBg;
        r.autoClear = prevAuto;
        r.setRenderTarget(prevTarget);
        hide.forEach((o, i) => { o.visible = was[i]; });
        // Captured after it synced: reflect it from now on.
        if (this.manifold.surface.envMap !== this.cube.texture) this.manifold.surface.envMap = this.cube.texture;
    }

    /** The strand `id`'s points: where they are drawn now and at rest, in the mesh's own frame; or null. */
    pointsOf(id) {
        const st = this.manifold.strands.find((s) => s.id === id);
        if (!st || !this.p) return null;
        return { rest: st.points, posed: posePoints(st.points, this.p, this.t) };
    }

    /** The mesh the points are in (its world matrix takes them to the scene). */
    get mesh() { return this.manifold.mesh; }

    /** The strand a picked vertex of the mesh belongs to, or null. */
    strandAtVertex(v) {
        const st = this.manifold.strands[this.manifold.geo.strandOfVertex(v)];
        return st ? st.id : null;
    }

    dispose() {
        this.manifold.dispose();
        this.cube?.dispose();
        this.object.removeFromParent();
    }
}
