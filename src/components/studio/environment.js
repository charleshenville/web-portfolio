// What the studio tools reflect and are lit by: a prefiltered environment
// (PMREM, cube-uv) built from
//
//   room     the backdrop itself, captured from where the object is (the
//            Stage does the capture: it hides the object and shifts the world)
//   studio   Manifolds' grey cyclorama with strip lights
//   sky      Manifolds' sky
//   hdri     an equirectangular picture of your own (.hdr, .exr, or any image)
//
// and the sphere behind everything when the background is the environment.
// Maps are cached by their settings (a change builds a new one: a few ms).

import * as THREE from 'three';
import { skyScene, studioScene } from '../manifolds/engine/environment';
import { EQUIRECT_GLSL, setEnvMap } from './glsl';

export const HDRI_ACCEPT = '.hdr,.exr,.jpg,.jpeg,.png,.webp';

const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vDir = wp.xyz - cameraPosition;
    gl_Position = projectionMatrix * viewMatrix * wp;
    gl_Position.z = gl_Position.w; // on the far plane, behind everything
}`;

const SKY_FRAG = /* glsl */`
uniform int uMode;            // 0 equirect picture, 1 cube-uv environment
uniform sampler2D tEquirect;
uniform float uRot;
uniform sampler2D envMap;
uniform float uBlur;
uniform float uIntensity;
varying vec3 vDir;
${EQUIRECT_GLSL}
#include <cube_uv_reflection_fragment>
void main() {
    vec3 d = normalize(vDir);
    vec3 c;
    if (uMode == 0) {
        c = texture2D(tEquirect, stEquirectUv(stRotY(d, -uRot))).rgb;
    } else {
#ifdef ENVMAP_TYPE_CUBE_UV
        c = textureCubeUV(envMap, d, uBlur).rgb;
#else
        c = vec3(0.0);
#endif
    }
    gl_FragColor = vec4(c * uIntensity, 1.0);
}`;

/** A sphere of the environment around whatever camera draws it. */
export function skySphere() {
    const mat = new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
            uMode: { value: 1 },
            tEquirect: { value: null },
            uRot: { value: 0 },
            envMap: { value: null },
            uBlur: { value: 0 },
            uIntensity: { value: 1 },
        },
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1000;
    mesh.name = 'sky';
    // Centred on whichever camera is drawing (the view, or a capture's cube camera).
    const at = new THREE.Vector3();
    mesh.onBeforeRender = (r, s, cam) => {
        cam.getWorldPosition(at);
        mesh.matrixWorld.makeTranslation(at.x, at.y, at.z);
    };
    return mesh;
}

/** Point a sky sphere at an environment: the HDRI itself when it can be sharp, else the prefiltered map. */
export function setSky(mesh, envs, p, texture) {
    const u = mesh.material.uniforms;
    const sharp = p.env === 'hdri' && envs.hdri && p.envBlur <= 0.001;
    u.uMode.value = sharp ? 0 : 1;
    u.tEquirect.value = sharp ? envs.hdri : null;
    u.uRot.value = (p.envRotate * Math.PI) / 180;
    u.uBlur.value = p.envBlur;
    u.uIntensity.value = p.envIntensity;
    setEnvMap(mesh.material, texture);
}

function equirectScene(texture, rotate) {
    const scene = new THREE.Scene();
    const mesh = skySphere();
    mesh.onBeforeRender = () => {};
    const u = mesh.material.uniforms;
    u.uMode.value = 0;
    u.tEquirect.value = texture;
    u.uRot.value = rotate;
    scene.add(mesh);
    return scene;
}

export default class StudioEnvironments {
    constructor(renderer) {
        this.renderer = renderer;
        this.pmrem = new THREE.PMREMGenerator(renderer);
        this.cache = new Map();
        this.hdri = null;
        this.hdriName = '';
        this.hdriVersion = 0;
        this.live = null; // the backdrop's capture
    }

    /** Open an equirectangular file. Resolves to its name. */
    async loadHdri(file) {
        const name = file.name;
        const ext = (name.split('.').pop() || '').toLowerCase();
        const url = URL.createObjectURL(file);
        let tex;
        try {
            if (ext === 'hdr') {
                const { RGBELoader } = await import('three/examples/jsm/loaders/RGBELoader');
                tex = await new RGBELoader().loadAsync(url);
            } else if (ext === 'exr') {
                const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader');
                tex = await new EXRLoader().loadAsync(url);
            } else {
                tex = await new THREE.TextureLoader().loadAsync(url);
                tex.colorSpace = THREE.SRGBColorSpace;
            }
        } finally {
            URL.revokeObjectURL(url);
        }
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        this.hdri?.dispose();
        this.hdri = tex;
        this.hdriName = name;
        this.hdriVersion += 1;
        return name;
    }

    key(p) {
        const k = [p.env, p.envRotate, p.envBands, p.envColorA, p.envColorB].join('|');
        return p.env === 'hdri' ? `${k}|${this.hdriVersion}` : k;
    }

    /** The prefiltered map for a built environment (not 'room': see capture). */
    get(p) {
        const env = p.env === 'hdri' && !this.hdri ? 'studio' : p.env === 'room' ? 'studio' : p.env;
        const key = this.key({ ...p, env });
        if (this.cache.has(key)) return this.cache.get(key).texture;
        const rot = (p.envRotate * Math.PI) / 180;
        let scene;
        if (env === 'sky') scene = skyScene(p, 0);
        else if (env === 'hdri') scene = equirectScene(this.hdri, rot);
        else scene = studioScene(p);
        if (env !== 'hdri') {
            scene.rotation.set(0, rot, 0);
            scene.updateMatrixWorld(true);
        }
        const rt = this.pmrem.fromScene(scene, 0, 0.1, 100);
        scene.traverse((o) => {
            if (o.isMesh) {
                o.geometry.dispose();
                o.material.dispose();
            }
        });
        if (this.cache.size >= 6) {
            const [oldKey, old] = this.cache.entries().next().value;
            this.cache.delete(oldKey);
            old.dispose();
        }
        this.cache.set(key, rt);
        return rt.texture;
    }

    /** Capture a scene into the live map (the backdrop as seen from the origin). */
    capture(scene) {
        const rt = this.pmrem.fromScene(scene, 0, 0.05, 200);
        this.live?.dispose();
        this.live = rt;
        return rt.texture;
    }

    dispose() {
        this.cache.forEach((rt) => rt.dispose());
        this.cache.clear();
        this.live?.dispose();
        this.pmrem.dispose();
        this.hdri?.dispose();
    }
}
