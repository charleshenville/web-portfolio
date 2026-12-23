// What the object sits in: a white room, a model of your own, or nothing.
//
//   room    a rounded box seen from inside (a cove where the floor meets the
//           walls, so there are no hard corners to light), matte white so it
//           catches the key light's shadows and the glow lights' colour, with
//           Blender's monkey on a plinth for something to look at. The floor
//           is FLOOR_Y below the origin, where the object floats.
//   model   a GLB / glTF / OBJ / FBX / STL / PLY file, its bounds centred on
//           the origin, in its own materials or white clay or dark.
//
// Both move, turn and scale together (bdPos*, bdRotY, bdScale): the gizmo
// moves the group. Walls never cast shadows: the key light is outside them.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader';

export const FLOOR_Y = -1.6;
export const MODEL_ACCEPT = '.glb,.gltf,.obj,.fbx,.stl,.ply';
const ROOM = { w: 16, h: 9, d: 16, r: 1.8 };
const MONKEY_URL = `${process.env.PUBLIC_URL || ''}/models/suzanne.glb`;

function fitTo(obj, size) {
    const box = new THREE.Box3().setFromObject(obj);
    const s = box.getSize(new THREE.Vector3());
    const k = size / Math.max(1e-6, s.x, s.y, s.z);
    obj.scale.multiplyScalar(k);
}

export default class Backdrop {
    constructor() {
        this.group = new THREE.Group();
        this.group.name = 'backdrop';

        this.wall = new THREE.MeshStandardMaterial({ color: 0xf1f0ec, roughness: 0.82, metalness: 0, side: THREE.BackSide });
        this.clay = new THREE.MeshStandardMaterial({ color: 0xf4f3f0, roughness: 0.5, metalness: 0 });
        this.dark = new THREE.MeshStandardMaterial({ color: 0x1a1b1e, roughness: 0.55, metalness: 0.1 });
        this.white = new THREE.MeshStandardMaterial({ color: 0xf4f3f0, roughness: 0.5, metalness: 0 }); // a model's 'white clay'

        this.room = new THREE.Group();
        const box = new THREE.Mesh(new RoundedBoxGeometry(ROOM.w, ROOM.h, ROOM.d, 8, ROOM.r), this.wall);
        box.position.y = FLOOR_Y + ROOM.h / 2;
        box.receiveShadow = true;
        this.room.add(box);

        // The plinth and the monkey, off to one side, turned to face the middle.
        this.props = new THREE.Group();
        this.props.position.set(-1.55, FLOOR_Y, -3.1);
        this.props.rotation.y = 0.3;
        const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.05, 1.2), this.clay);
        plinth.position.y = 0.525;
        plinth.castShadow = true;
        plinth.receiveShadow = true;
        this.props.add(plinth);
        this.monkey = new THREE.Group();
        this.monkey.position.y = 1.05 + 0.5;
        this.props.add(this.monkey);
        this.room.add(this.props);
        this.group.add(this.room);

        this.model = null;
        this.modelName = '';
        this.modelMaterials = new Map(); // mesh -> its own material(s)
        this.modelLook = 'own';
        this.version = 0;
        this.onLoad = null;
        this.loadMonkey();
    }

    loadMonkey() {
        new GLTFLoader().load(MONKEY_URL, (g) => {
            const m = g.scene;
            m.traverse((o) => {
                if (o.isMesh) {
                    o.material = this.clay;
                    o.castShadow = true;
                    o.receiveShadow = true;
                }
            });
            fitTo(m, 1.05);
            // Its chin on the plinth: Suzanne's bounds start below her middle.
            const b = new THREE.Box3().setFromObject(m);
            m.position.y -= b.min.y + 0.5;
            this.monkey.add(m);
            this.version += 1;
            this.onLoad?.();
        }, undefined, () => { /* the room stands without it */ });
    }

    /** Open a model file. Resolves to its name, or throws. */
    async loadModel(file) {
        const name = file.name;
        const ext = (name.split('.').pop() || '').toLowerCase();
        const url = URL.createObjectURL(file);
        let obj;
        try {
            if (ext === 'glb' || ext === 'gltf') {
                obj = (await new GLTFLoader().loadAsync(url)).scene;
            } else if (ext === 'obj') {
                const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader');
                obj = await new OBJLoader().loadAsync(url);
            } else if (ext === 'fbx') {
                const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader');
                obj = await new FBXLoader().loadAsync(url);
            } else if (ext === 'stl' || ext === 'ply') {
                const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader');
                const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader');
                const geo = await (ext === 'stl' ? new STLLoader() : new PLYLoader()).loadAsync(url);
                if (!geo.attributes.normal) geo.computeVertexNormals();
                obj = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.6, vertexColors: !!geo.attributes.color }));
            } else {
                throw new Error(`Can’t open .${ext} (GLB, glTF, OBJ, FBX, STL or PLY).`);
            }
        } finally {
            URL.revokeObjectURL(url);
        }
        if (!obj) throw new Error(`Nothing in ${name}.`);
        // Centred on the origin.
        const wrap = new THREE.Group();
        wrap.add(obj);
        const box = new THREE.Box3().setFromObject(obj);
        if (!box.isEmpty()) obj.position.sub(box.getCenter(new THREE.Vector3()));
        this.clearModel();
        this.modelMaterials = new Map();
        wrap.traverse((o) => {
            if (o.isMesh) {
                o.castShadow = true;
                o.receiveShadow = true;
                this.modelMaterials.set(o, o.material);
            }
        });
        this.model = wrap;
        this.modelName = name;
        this.modelLook = '';
        this.group.add(wrap);
        this.version += 1;
        return name;
    }

    clearModel() {
        if (!this.model) return;
        this.group.remove(this.model);
        this.model.traverse((o) => {
            if (o.isMesh) {
                o.geometry.dispose();
                const own = this.modelMaterials.get(o);
                (Array.isArray(own) ? own : [own]).forEach((m) => {
                    if (!m) return;
                    Object.values(m).forEach((v) => { if (v && v.isTexture) v.dispose(); });
                    m.dispose();
                });
            }
        });
        this.model = null;
        this.modelName = '';
    }

    /** Set what shows and how it looks; `envMap` lights it (null when the backdrop itself is what is reflected). */
    sync(p, envMap) {
        const room = p.backdrop === 'room';
        this.room.visible = room;
        this.monkey.visible = !!p.monkey;
        this.props.visible = !!p.monkey;
        if (this.model) this.model.visible = p.backdrop === 'model';
        this.group.visible = p.backdrop !== 'none';
        this.group.position.set(p.bdPosX, p.bdPosY, p.bdPosZ);
        this.group.rotation.set(0, (p.bdRotY * Math.PI) / 180, 0);
        this.group.scale.setScalar(Math.max(1e-3, p.bdScale));
        this.room.scale.setScalar(Math.max(0.05, p.roomSize));

        this.wall.color.set(p.roomColor);
        // The plinth and the monkey in the walls' colour, a shade lighter.
        this.clay.color.set(p.roomColor).lerp(new THREE.Color(1, 1, 1), 0.12);
        this.wall.roughness = p.roomRough;
        const envI = p.envIntensity * 0.6;
        [this.wall, this.clay, this.dark, this.white].forEach((m) => {
            if (m.envMap !== envMap) { m.envMap = envMap; m.needsUpdate = true; }
            m.envMapIntensity = envI;
        });
        if (this.model && this.modelLook !== p.modelLook) {
            this.modelLook = p.modelLook;
            this.model.traverse((o) => {
                if (!o.isMesh) return;
                o.material = p.modelLook === 'clay' ? this.white : p.modelLook === 'dark' ? this.dark : this.modelMaterials.get(o);
            });
        }
        if (this.model && p.modelLook === 'own') {
            this.modelMaterials.forEach((own) => {
                (Array.isArray(own) ? own : [own]).forEach((m) => {
                    if (!m || !('envMap' in m)) return;
                    if (m.envMap !== envMap) { m.envMap = envMap; m.needsUpdate = true; }
                    m.envMapIntensity = envI;
                });
            });
        }
    }

    dispose() {
        this.clearModel();
        this.room.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
        this.monkey.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
        this.wall.dispose();
        this.clay.dispose();
        this.dark.dispose();
        this.white.dispose();
    }
}
