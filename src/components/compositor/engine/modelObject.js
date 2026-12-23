// A 3D model of your own, imported: a GLB or glTF, FBX, OBJ (with its .mtl),
// STL, PLY, USDZ, Collada (.dae), 3MF or 3DS file, kept in this browser with
// the project's other uploads (lib/scanAssets/screenVideo.js storeUpload),
// placed in a take or a stage as any object is (or as a stage of its own:
// Compositor importModels).
//
// A model that refers to other files (a glTF's .bin and textures, an OBJ's
// .mtl and its pictures, an FBX's textures) finds them among the files
// uploaded with it, by name, whatever folder it says they were in: `files`
// maps each one's name to its upload.
//
//   src          the model's upload id
//   files        { name: upload id } of the files it refers to
//   fitSize      sized so its largest side is `size` (scene units), or as it was made
//   origin       base (stands on the origin, its footprint centred on it),
//                centre (its middle on the origin), or its own
//   look         its own materials, or lit / flat / normals / glass in one colour
//   anim         the animation it plays (its clips by name; '' the first),
//                on the timeline's clock: animRate, animOffset, animLoop
//
// Every instance is a clone of the one loaded copy: its own materials (so
// each can have its own look and opacity), its bones its own (SkeletonUtils).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { USDZLoader } from 'three/examples/jsm/loaders/USDZLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { sourceUrl } from '../../../lib/scanAssets/screenVideo';
import { glassMaterial, setGlass } from './glass';
import { surfacePoints, glowLevel } from './emission';
import { applySurface } from './surfaceLook';
import { MODEL_LOOKS, uploadName } from './modelFormats';

export { MODEL_EXT, MODEL_SIDE_EXT, MODEL_ACCEPT, MODEL_LOOKS, uploadName } from './modelFormats';

const D2R = Math.PI / 180;
// Draco-compressed glTFs are decoded by Google's hosted decoder (fetched only when one is opened).
const DRACO_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/';

const baseName = (u) => decodeURIComponent(String(u).split('?')[0].split(/[\\/]/).pop() || '').toLowerCase();

let draco = null;
const loaded = new Map(); // key -> Promise<{ scene, animations, info }>

async function readModel(id, files) {
    const name = uploadName(id);
    const ext = (name.split('.').pop() || '').toLowerCase();
    const url = await sourceUrl(id);
    if (!url) throw new Error(`${name} is not in this browser`);
    const side = new Map();
    await Promise.all(Object.entries(files || {}).map(async ([n, fid]) => {
        const u = await sourceUrl(fid);
        if (u) side.set(n.toLowerCase(), u);
    }));
    // What it refers to, by name, from among the files uploaded with it.
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((u) => {
        if (u === url || u.startsWith('data:')) return u;
        return side.get(baseName(u)) || u;
    });
    let scene;
    let animations = [];
    if (ext === 'glb' || ext === 'gltf') {
        const loader = new GLTFLoader(manager);
        if (!draco) draco = new DRACOLoader().setDecoderPath(DRACO_PATH);
        loader.setDRACOLoader(draco);
        loader.setMeshoptDecoder(MeshoptDecoder);
        const g = await loader.loadAsync(url);
        scene = g.scene || g.scenes?.[0];
        animations = g.animations || [];
    } else if (ext === 'fbx') {
        scene = await new FBXLoader(manager).loadAsync(url);
        animations = scene.animations || [];
    } else if (ext === 'obj') {
        const loader = new OBJLoader(manager);
        const mtl = Array.from(side.keys()).find((k) => k.endsWith('.mtl'));
        if (mtl) {
            const mats = await new MTLLoader(manager).loadAsync(side.get(mtl));
            mats.preload();
            loader.setMaterials(mats);
        }
        scene = await loader.loadAsync(url);
    } else if (ext === 'stl' || ext === 'ply') {
        const geo = await (ext === 'stl' ? new STLLoader(manager) : new PLYLoader(manager)).loadAsync(url);
        const colors = !!geo.getAttribute('color');
        if (!geo.getAttribute('normal') && geo.index) geo.computeVertexNormals();
        scene = new THREE.Group();
        // A PLY of points alone (a scan's cloud) is drawn as points.
        if (ext === 'ply' && !geo.index) {
            scene.add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.01, vertexColors: colors, color: colors ? 0xffffff : 0xd8d8d8 })));
        } else {
            if (!geo.getAttribute('normal')) geo.computeVertexNormals();
            scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : 0xd8d8d8, vertexColors: colors, roughness: 0.6 })));
        }
    } else if (ext === 'usdz') {
        scene = await new USDZLoader(manager).loadAsync(url);
    } else if (ext === 'dae') {
        const c = await new ColladaLoader(manager).loadAsync(url);
        scene = c.scene;
        animations = c.scene?.animations || [];
    } else if (ext === '3mf') {
        scene = await new ThreeMFLoader(manager).loadAsync(url);
    } else if (ext === '3ds') {
        scene = await new TDSLoader(manager).loadAsync(url);
    } else {
        throw new Error(`${name}: not a model this opens`);
    }
    if (!scene) throw new Error(`${name} has nothing in it`);
    scene.updateMatrixWorld(true);
    let tris = 0;
    let meshes = 0;
    scene.traverse((o) => {
        if (!o.isMesh) return;
        meshes++;
        const g = o.geometry;
        tris += g.index ? g.index.count / 3 : (g.getAttribute('position')?.count || 0) / 3;
    });
    const box = new THREE.Box3().setFromObject(scene);
    return {
        scene, animations, box, info: { tris: Math.round(tris), meshes, clips: animations.map((a, i) => a.name || `Clip ${i + 1}`) },
    };
}

/** The model (`id`, with the files it refers to) loaded once and kept. */
export function loadModel(id, files) {
    const key = JSON.stringify([id, files || {}]);
    if (!loaded.has(key)) {
        const p = readModel(id, files);
        p.catch(() => loaded.delete(key));
        loaded.set(key, p);
    }
    return loaded.get(key);
}

const num = (v, d) => (Number.isFinite(v) ? v : d);

export default class ModelAdapter {
    constructor(obj, parent, ctx = {}) {
        this.changed = ctx.changed || (() => {});
        this.object = new THREE.Group();
        this.object.userData.objectId = obj.id;
        parent.add(this.object);
        // Sized and centred (as fitSize and origin say), then the file's own.
        this.norm = new THREE.Group();
        this.object.add(this.norm);
        this.model = { op: {} }; // what the sun reads to decide whether this casts
        this.inst = null;
        this.key = null;
        this.status = 'empty'; // empty | loading | ready | failed
        this.error = '';
        this.info = null;
        this.mixer = null;
        this.action = null;
        this.mats = {};
        this.last = null;
    }

    /** A material for a look other than its own, shared by all its meshes. */
    material(kind) {
        if (!this.mats[kind]) {
            const side = THREE.DoubleSide;
            this.mats[kind] = kind === 'normal' ? new THREE.MeshNormalMaterial({ side })
                : kind === 'flat' ? new THREE.MeshBasicMaterial({ side })
                    : kind === 'glass' ? glassMaterial()
                        : new THREE.MeshPhysicalMaterial({ side, metalness: 0 });
        }
        return this.mats[kind];
    }

    load(p) {
        const key = JSON.stringify([p.src || null, p.files || {}]);
        if (key === this.key) return;
        this.key = key;
        this.clear();
        if (!p.src) { this.status = 'empty'; return; }
        this.status = 'loading';
        loadModel(p.src, p.files).then((m) => {
            if (this.key !== key || this.disposed) return;
            this.place(m);
            this.status = 'ready';
            this.changed();
        }, (err) => {
            if (this.key !== key || this.disposed) return;
            this.status = 'failed';
            this.error = err?.message || String(err);
            this.changed();
        });
    }

    place(m) {
        const inst = cloneSkinned(m.scene);
        // Its own materials, so its look and opacity are its own.
        inst.traverse((o) => {
            if (!o.isMesh && !o.isPoints && !o.isLine) return;
            const own = Array.isArray(o.material) ? o.material.map((x) => x.clone()) : o.material.clone();
            (Array.isArray(own) ? own : [own]).forEach((x) => { x.userData.baseOpacity = x.opacity ?? 1; x.userData.baseTransparent = !!x.transparent; });
            o.material = own;
            o.userData.ownMaterial = own;
            o.frustumCulled = !o.isSkinnedMesh;
        });
        this.inst = inst;
        this.box = m.box.clone();
        this.info = m.info;
        this.animations = m.animations;
        this.norm.add(inst);
        if (m.animations.length) this.mixer = new THREE.AnimationMixer(inst);
        this.last = null;
        this.clipName = null;
    }

    clear() {
        if (!this.inst) return;
        this.mixer?.stopAllAction();
        this.mixer = null;
        this.action = null;
        this.inst.traverse((o) => {
            const own = o.userData.ownMaterial;
            if (own) (Array.isArray(own) ? own : [own]).forEach((x) => x.dispose());
        });
        this.inst.removeFromParent();
        this.inst = null;
        this.info = null;
    }

    sync(obj, p, f) {
        this.op = p;
        this.object.userData.objectId = obj.id;
        this.load(p);
        this.object.position.set(p.posX || 0, p.posY || 0, p.posZ || 0);
        this.object.rotation.set((p.rotX || 0) * D2R, (p.rotY || 0) * D2R, (p.rotZ || 0) * D2R);
        this.object.scale.setScalar(Math.max(1e-4, num(p.scale, 1)));
        this.object.visible = p.visible !== false;
        this.model.op = { castShadow: p.castShadow !== false && p.look !== 'glass', hideBehindScan: false };
        if (!this.inst) return;
        // Sized and stood on the origin, as asked.
        const b = this.box;
        const sz = b.getSize(new THREE.Vector3());
        const k = p.fitSize !== false ? Math.max(1e-4, num(p.size, 1)) / Math.max(1e-9, sz.x, sz.y, sz.z) : 1;
        const c = b.getCenter(new THREE.Vector3());
        const o = p.origin || 'base';
        this.norm.scale.setScalar(k);
        if (o === 'own') this.norm.position.set(0, 0, 0);
        else this.norm.position.set(-c.x * k, (o === 'base' ? -b.min.y : -c.y) * k, -c.z * k);

        const look = MODEL_LOOKS.some(([v]) => v === p.look) ? p.look : 'own';
        const op = Math.max(0, Math.min(1, num(p.opacity, 1)));
        let shared = null;
        if (look !== 'own') {
            shared = this.material(look);
            if (look === 'glass') setGlass(shared, p, { glow: p.glow });
            else {
                if (shared.color) shared.color.set(p.color || '#d8d8d8');
                if (look === 'lit') applySurface(shared, p, f, { color: p.color || '#d8d8d8' });
                // (Flat colour glows by going past white.)
                if (look === 'flat') shared.color.multiplyScalar(1 + Math.max(0, num(p.glow, 0)));
                const tr = op < 1;
                if (shared.transparent !== tr) { shared.transparent = tr; shared.needsUpdate = true; }
                shared.opacity = op;
                shared.depthWrite = !tr;
            }
            shared.wireframe = !!p.wireframe;
        }
        this.inst.traverse((m) => {
            const own = m.userData.ownMaterial;
            if (!own) return;
            if (m.isPoints) {
                // Points keep their own (their size, in scene units, follows Point size).
                (Array.isArray(own) ? own : [own]).forEach((x) => { if (x.isPointsMaterial) x.size = Math.max(1e-4, num(p.pointSize, 0.01)) / Math.max(1e-6, k); });
                m.material = own;
                return;
            }
            m.material = shared || own;
            m.userData.glass = look === 'glass';
            m.castShadow = this.model.op.castShadow;
            m.receiveShadow = look !== 'glass' && look !== 'flat' && look !== 'normal' && p.receiveShadow !== false;
            if (!shared) {
                (Array.isArray(own) ? own : [own]).forEach((x) => {
                    const a = (x.userData.baseOpacity ?? 1) * op;
                    const tr = x.userData.baseTransparent || a < 1;
                    if (x.transparent !== tr) { x.transparent = tr; x.needsUpdate = true; }
                    x.opacity = a;
                    if (x.wireframe !== undefined) x.wireframe = !!p.wireframe;
                    if (x.side !== undefined && p.doubleSided && x.side !== THREE.DoubleSide) { x.side = THREE.DoubleSide; x.needsUpdate = true; }
                });
            }
        });
        this.pickClip(p);
    }

    /** Its surface as a light source, in its colour, when it emits (engine/emission.js). */
    emitPoints() {
        const p = this.op;
        if (!this.inst || !this.object.visible) return null;
        if (this.emitFor !== this.inst) {
            this.emitFor = this.inst;
            this.emitPts = null;
            this.object.updateWorldMatrix(true, true);
            const inv = new THREE.Matrix4().copy(this.norm.matrixWorld).invert();
            const meshes = [];
            this.inst.traverse((m) => { if (m.isMesh) meshes.push({ geometry: m.geometry, matrix: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) }); });
            this.emitPts = surfacePoints(meshes);
        }
        if (!this.emitPts) return null;
        const own = (p.look || 'own') === 'own';
        const c = this.emitCol || (this.emitCol = new THREE.Color());
        c.set(own ? '#ffffff' : p.look === 'glass' ? p.glassTint || '#ffffff' : p.color || '#d8d8d8');
        const key = c.getHexString();
        if (this.emitPts.key !== key) {
            const col = new Float32Array(this.emitPts.count * 3);
            for (let i = 0; i < this.emitPts.count; i++) col.set([c.r, c.g, c.b], i * 3);
            this.emitPts = { ...this.emitPts, col, key };
        }
        // (In its own materials it has no Glow of ours: it lights by its Intensity.)
        return { pos: this.emitPts.pos, col: this.emitPts.col, count: this.emitPts.count, matrixWorld: this.norm.matrixWorld, level: own ? 1 : glowLevel(p) };
    }

    /** The clip it plays (by name; the first when none is named), set going. */
    pickClip(p) {
        if (!this.mixer) return;
        const clips = this.animations;
        const want = p.animOn === false ? null : (clips.find((c, i) => (c.name || `Clip ${i + 1}`) === p.anim) || clips[0]);
        const name = want ? want.name || `#${clips.indexOf(want)}` : null;
        const loop = p.animLoop !== false;
        if (name === this.clipName && loop === this.clipLoop) return;
        this.mixer.stopAllAction();
        this.action = null;
        this.clipName = name;
        this.clipLoop = loop;
        if (!want) { this.mixer.setTime(0); return; }
        const a = this.mixer.clipAction(want);
        a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        a.clampWhenFinished = true;
        a.play();
        this.action = a;
    }

    update(dt, f) {
        if (!this.mixer || !this.action) return;
        const p = this.op || {};
        // On the timeline's clock, so a frame exports as it previews.
        const t = Math.max(0, num(f.time, 0) * num(p.animRate, 1) + num(p.animOffset, 0));
        this.mixer.setTime(t);
    }

    dispose() {
        this.disposed = true;
        this.clear();
        Object.values(this.mats).forEach((m) => m.dispose());
        this.object.removeFromParent();
    }
}
