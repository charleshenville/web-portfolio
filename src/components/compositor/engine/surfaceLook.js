// A surface's look, shared by what the compositor draws as solid 3D of its
// own making: glyph voxels (glyphObject.js) and curves drawn as tubes or
// voxels (curveObject.js); its lit settings (applySurface) by shapes,
// models, dots and lit text too. One set of parameters, as the Fractalizer's
// branches have them:
//
//   shading     lit (Roughness, Metalness, Specular, Clear coat, Reflections
//               of the Background's world or a plain studio), flat colour,
//               normals, or the compositor's glass (glass.js: IOR, Bend,
//               Fringe, Frost, Tint, Reflect, Shine)
//   glow        lit: it shines in its own colours (each voxel's, each
//               vertex's: three's emissive is one colour, so it is patched);
//               flat: its colour pushed past white, for a Glow effect to bloom;
//               glass: light of its own in its colours. Each voxel (vertex)
//               also has an amount of it (instanceGlow / aGlow: a curve's
//               Glow toward the end), as a Fractal tree's glow ramps to its tips
//   glassColors glass tinted by its own colours (each voxel's, each vertex's),
//               as a Fractal tree's glass takes its colour scheme
//   opacity     the whole of it; instanced voxels also take an alpha each
//               (a curve's fade along it)
//
// And the voxels themselves: a unit cube rounded by Radius from sharp to a
// sphere, a sphere, the platonic solids, or a flat square or disc (in their
// own plane, or turned to the camera by whoever places them), one
// InstancedMesh, its capacity grown as needed.

import * as THREE from 'three';
import { glassMaterial, setGlass } from './glass';
import { metalEnvironment } from '../../../lib/protagonist/rig';

const fin = (v, d) => (Number.isFinite(v) ? v : d);
const clamp01 = (v, d) => Math.max(0, Math.min(1, fin(v, d)));

export const FACING_SHAPES = new Set(['square', 'disc']);
export const FLAT_SHAPES = new Set(['square', 'disc', 'tile', 'dot']);

// ---- Voxel geometry ---------------------------------------------------------------------

/**
 * A unit cube with its edges and corners rounded by rr (0..0.5: at 0.5 a
 * sphere). Each face is a grid whose rows run round its share of the arcs
 * (45° each way) and across its flat middle: every vertex is a core point
 * (the corner of the inner box, ±h on the face's axes) plus rr along its
 * normal, so the faces meet seamlessly whatever rr is.
 */
export function roundedBox(rr, k = 4) {
    const h = 0.5 - rr;
    const seq = [];
    for (let i = 0; i <= k; i++) seq.push([-1, Math.tan((-Math.PI / 4) * (1 - i / k))]);
    for (let i = 0; i <= k; i++) seq.push([1, Math.tan((Math.PI / 4) * (i / k))]);
    const n = seq.length;
    const pos = [];
    const nor = [];
    const idx = [];
    const v = new THREE.Vector3();
    for (let a = 0; a < 3; a++) {
        for (const s of [1, -1]) {
            const [b, c] = s > 0 ? [(a + 1) % 3, (a + 2) % 3] : [(a + 2) % 3, (a + 1) % 3];
            const base = pos.length / 3;
            for (let i = 0; i < n; i++) {
                for (let j = 0; j < n; j++) {
                    const core = [0, 0, 0];
                    const nn = [0, 0, 0];
                    core[a] = s;
                    core[b] = seq[i][0];
                    core[c] = seq[j][0];
                    nn[a] = s;
                    nn[b] = seq[i][1];
                    nn[c] = seq[j][1];
                    v.set(nn[0], nn[1], nn[2]).normalize();
                    pos.push(core[0] * h + v.x * rr, core[1] * h + v.y * rr, core[2] * h + v.z * rr);
                    nor.push(v.x, v.y, v.z);
                }
            }
            for (let i = 0; i < n - 1; i++) {
                for (let j = 0; j < n - 1; j++) {
                    const p00 = base + i * n + j;
                    const p10 = base + (i + 1) * n + j;
                    const p01 = base + i * n + j + 1;
                    const p11 = base + (i + 1) * n + j + 1;
                    idx.push(p00, p10, p11, p00, p11, p01);
                }
            }
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    return g;
}

/** A voxel's geometry, a unit across (a cell at Fill 1). `detail` 1..6. */
export function voxelGeometry(shape, radius, detail) {
    const d = Math.max(1, Math.min(6, Math.round(detail)));
    switch (shape) {
        case 'sphere': return new THREE.SphereGeometry(0.5, 6 + d * 4, 4 + d * 3);
        case 'tetra': return new THREE.TetrahedronGeometry(0.62);
        case 'octa': return new THREE.OctahedronGeometry(0.58);
        case 'dodeca': return new THREE.DodecahedronGeometry(0.56);
        case 'icosa': return new THREE.IcosahedronGeometry(0.55);
        case 'tile':
        case 'square': return new THREE.PlaneGeometry(1, 1);
        case 'dot':
        case 'disc': return new THREE.CircleGeometry(0.5, 8 + d * 6);
        case 'cube':
        default: {
            const r = Math.max(0, Math.min(1, radius || 0));
            if (r < 0.005) return new THREE.BoxGeometry(1, 1, 1);
            return roundedBox(r * 0.5, d);
        }
    }
}

// ---- Materials ----------------------------------------------------------------------------

/**
 * A lit surface's own settings (model/schema.js surfaceParams) onto three
 * material `m` (Physical), the same for everything lit: voxels, tubes, dots,
 * shapes, models and text. `glows`: whether its Glow is the material's
 * (in `color`, its own; white where its colours are each part's).
 */
export function applySurface(m, p, f, { color = null, glows = true } = {}) {
    m.roughness = clamp01(p.roughness, 0.4);
    m.metalness = clamp01(p.metalness, 0);
    m.specularIntensity = clamp01(p.specular, 0.5);
    m.clearcoat = clamp01(p.clearcoat, 0);
    if (glows) {
        if (color) m.emissive.set(color); else m.emissive.setScalar(1);
        m.emissiveIntensity = Math.max(0, fin(p.glow, 0));
    }
    // Something to reflect: the Background's world when it has one, else a plain studio.
    const reflect = Math.max(0, fin(p.reflect, 0.6));
    const env = reflect > 0 ? (f?.backdropCube?.() || metalEnvironment()) : null;
    if (m.envMap !== env) { m.envMap = env; m.needsUpdate = true; }
    m.envMapIntensity = reflect;
}

/** Which material a look is: lit, flat, normal or glass. */
export const lookKind = (p) => (['flat', 'normal', 'glass'].includes(p.shading) ? p.shading : 'lit');

/**
 * The materials of one look, made as asked for: `instanced` ones read an
 * alpha per instance (instanceAlpha) and their colour from instanceColor;
 * the others take vertex colours (rgba).
 */
export class LookMaterials {
    constructor({ instanced = true } = {}) {
        this.instanced = instanced;
        this.mats = {};
    }

    get(kind) {
        if (this.mats[kind]) return this.mats[kind];
        const inst = this.instanced;
        let m;
        if (kind === 'glass') {
            m = glassMaterial();
            // Its own colours and glow amounts: each instance's, or each vertex's.
            if (inst) m.defines = { OWN_INST: '', GLOW_INST: '' };
            else { m.defines = { OWN_VTX: '', GLOW_VTX: '' }; m.vertexColors = true; }
        } else if (kind === 'normal') m = new THREE.MeshNormalMaterial();
        else {
            m = kind === 'flat'
                ? new THREE.MeshBasicMaterial({ color: 0xffffff })
                : new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.4 });
            if (!inst) { m.vertexColors = true; m.transparent = true; }
            m.onBeforeCompile = (sh) => {
                // Glow in each one's own colour (three's emissive is one colour for all), as much as each one's amount.
                const glowAttr = inst ? 'instanceGlow' : 'aGlow';
                sh.vertexShader = sh.vertexShader
                    .replace('#include <common>', `#include <common>\nattribute float ${glowAttr};\nvarying float vGlowAmt;`)
                    .replace('#include <begin_vertex>', `#include <begin_vertex>\nvGlowAmt = ${glowAttr};`);
                sh.fragmentShader = sh.fragmentShader
                    .replace('#include <common>', '#include <common>\nvarying float vGlowAmt;')
                    .replace(
                        'vec3 totalEmissiveRadiance = emissive;',
                        '#ifdef USE_COLOR\n\tvec3 totalEmissiveRadiance = emissive * vColor.rgb * vGlowAmt;\n#else\n\tvec3 totalEmissiveRadiance = emissive * vGlowAmt;\n#endif',
                    );
                if (inst) {
                    // An alpha each (a fade along what they make up).
                    sh.vertexShader = sh.vertexShader
                        .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstAlpha;')
                        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstAlpha = instanceAlpha;');
                    sh.fragmentShader = sh.fragmentShader
                        .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
                        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;\nif (diffuseColor.a <= 0.002) discard;');
                }
            };
            m.customProgramCacheKey = () => `surfaceLook-${kind}-${inst ? 'inst' : 'vtx'}`;
        }
        this.mats[kind] = m;
        return m;
    }

    /**
     * `mesh` drawn in look `p` (the shared keys above): its material set and
     * tuned. `doubleSided` for flat things (a square or a disc voxel, an open
     * tube's inside); `faded` when some of it is see-through on its own (an
     * instance's or a vertex's alpha below 1). Returns whether it casts a shadow.
     */
    apply(mesh, p, f, { doubleSided = false, faded = false } = {}) {
        const kind = lookKind(p);
        const m = this.get(kind);
        if (mesh.material !== m) mesh.material = m;
        mesh.userData.glass = kind === 'glass';
        if (kind === 'glass') {
            setGlass(m, p, { glow: p.glow });
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            return false;
        }
        const side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
        if (m.side !== side) { m.side = side; m.needsUpdate = true; }
        if (kind === 'lit') {
            applySurface(m, p, f);
        }
        // Flat colour glows by going past white (a Glow effect blooms it).
        if (kind === 'flat') m.color.setScalar(1 + Math.max(0, fin(p.glow, 0)));
        const op = clamp01(p.opacity, 1);
        const tr = op < 1 || faded;
        if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
        m.opacity = op;
        m.depthWrite = !tr;
        mesh.castShadow = p.castShadow !== false;
        mesh.receiveShadow = kind === 'lit' && p.receiveShadow !== false;
        return mesh.castShadow;
    }

    dispose() {
        Object.values(this.mats).forEach((m) => m.dispose());
        this.mats = {};
    }
}

// ---- Instanced voxels ---------------------------------------------------------------------

/**
 * One InstancedMesh of voxels under `parent`: its capacity grown (by a
 * quarter) only as needed, its geometry made again only when its shape
 * changes, each instance with a colour and an alpha. Whoever uses it writes
 * mesh.instanceMatrix / instanceColor / alpha and calls finish(count).
 */
export class VoxelMesh {
    constructor(parent, objectId = null) {
        this.parent = parent;
        this.objectId = objectId;
        this.looks = new LookMaterials({ instanced: true });
        this.mesh = null;
        this.cap = 0;
        this.geo = null;
        this.geoKey = null;
        this.offset = [0, 0, 0];
    }

    /** The geometry for `p` (voxelShape, radius, voxelDetail; fewer facets the more there are). */
    geometryFor(p, voxels) {
        const auto = voxels > 120000 ? 1 : voxels > 40000 ? 2 : voxels > 8000 ? 3 : 4;
        const detail = p.voxelDetail > 0 ? p.voxelDetail : auto;
        const shape = p.voxelShape || 'cube';
        const r = shape === 'cube' ? Math.round(clamp01(p.radius, 0) * 200) / 200 : 0;
        const key = `${shape}|${r}|${detail}`;
        if (key !== this.geoKey) {
            const old = this.geo;
            this.geo = voxelGeometry(shape, r, detail);
            this.geo.setAttribute('instanceAlpha', this.alpha || new THREE.InstancedBufferAttribute(new Float32Array(1).fill(1), 1));
            this.geo.setAttribute('instanceGlow', this.glow || new THREE.InstancedBufferAttribute(new Float32Array(1).fill(1), 1));
            this.geoKey = key;
            if (this.mesh) this.mesh.geometry = this.geo;
            old?.dispose();
        }
        return this.geo;
    }

    /** Room for `n` voxels of geometry `geo` (made again only to grow). Returns whether it was made anew. */
    ensure(n, geo) {
        if (this.mesh && this.cap >= n) {
            if (this.mesh.geometry !== geo) {
                this.mesh.geometry = geo;
                geo.setAttribute('instanceAlpha', this.alpha);
                geo.setAttribute('instanceGlow', this.glow);
            }
            return false;
        }
        const cap = Math.max(64, Math.ceil(n * 1.25));
        const old = this.mesh;
        const mesh = new THREE.InstancedMesh(geo, old?.material || this.looks.get('lit'), cap);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1), 1);
        this.alpha.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('instanceAlpha', this.alpha);
        // How much each glows (of Glow): 1 unless its maker says.
        this.glow = new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1), 1);
        this.glow.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('instanceGlow', this.glow);
        mesh.frustumCulled = false;
        mesh.count = 0;
        // A surface, not points: the points-only glow leaves it be.
        mesh.userData.solid = true;
        mesh.userData.objectId = this.objectId;
        mesh.position.fromArray(this.offset);
        if (old) {
            mesh.castShadow = old.castShadow;
            mesh.receiveShadow = old.receiveShadow;
            mesh.userData.glass = old.userData.glass;
            mesh.layers.mask = old.layers.mask;
            old.removeFromParent();
            old.dispose();
        }
        this.parent.add(mesh);
        this.mesh = mesh;
        this.cap = cap;
        return true;
    }

    /** Where the mesh sits in its parent (a pivot's offset). */
    setOffset(x, y, z) {
        this.offset = [x, y, z];
        this.mesh?.position.set(x, y, z);
    }

    /** Its look (surfaceLook's keys); `faded` when some alpha is below 1. Returns whether it casts. */
    setLook(p, f, faded = false) {
        if (!this.mesh) return false;
        return this.looks.apply(this.mesh, p, f, { doubleSided: FLAT_SHAPES.has(p.voxelShape), faded });
    }

    /** Draw the first `count` written instances. */
    finish(count) {
        const mesh = this.mesh;
        if (!mesh) return;
        mesh.count = count;
        mesh.visible = count > 0;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
        this.alpha.needsUpdate = true;
        this.glow.needsUpdate = true;
    }

    hide() { if (this.mesh) this.mesh.visible = false; }

    dispose() {
        if (this.mesh) { this.mesh.removeFromParent(); this.mesh.dispose(); }
        this.mesh = null;
        this.geo?.dispose();
        this.looks.dispose();
    }
}
