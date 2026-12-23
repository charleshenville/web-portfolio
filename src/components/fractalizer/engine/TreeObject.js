// A fractal tree as a studio tool object (see studio/Stage.js): { object,
// sync, setEnv, glowLights, hasGlass, drawOverlay, dispose }.
//
// The tree (model/tree.js) is rebuilt when its structure changes; the
// branches' geometry when their look does (tubes, wireframe, lines, glass or
// voxels, every vertex carrying the depth it appears at). Growth, sway,
// colour and glow are uniforms (treeShader.js), so the tree evolves without
// a rebuild. Leaves, text and boxes sit at the sites the growth has reached
// and are laid out every frame.

import * as THREE from 'three';
import {
    buildTree, structKey, growthOf, pointAt, sitesAt, swayAt, basis,
} from '../model/tree';
import {
    schemeOf, schemeS, schemeColor, hexToLinear,
} from '../model/palette';
import {
    makeTreeUniforms, setScheme, patchTree, patchLeafGlow, patchPetal, makeTreeGBuffer, TREE_UNIFORMS_GLSL, TREE_FUNCS_GLSL, TREE_VARY, TUBE_BODY, VOXEL_BODY,
    BLOOM_VERT, BLOOM_FRAG,
} from './treeShader';
import {
    petalGeometry, petalEdges, petalKey, petalPoint, petalHalfWidth, flowerLayout, flowerVolume,
} from './blossom';
import { roundedRectPath } from '../../../lib/blobTracker';
import FatLines from './FatLines';
import { GlyphAtlas, TextLayer } from './glyphs';
import { makeMeshGlass, setMeshGlass } from '../../studio/meshGlass';
import { GLASS_LAYER } from '../../studio/Stage';
import { growAt, voxelBlossom } from '../params';
import { hash, rng, noise3 } from '../../manifolds/model/random';

const TAU = Math.PI * 2;
const D2R = Math.PI / 180;
const MAX_VOXELS = 250000;
const MAX_BLOOM_VOXELS = 150000;
const VOX_O = 1 << 20;
/** A voxel's cell, as one number (the branches' and the blossoms' share it, so a blossom leaves the branch's own cells be). */
const voxKey = (ix, iy, iz) => (ix + VOX_O) * 2097152 * 2097152 + (iy + VOX_O) * 2097152 + (iz + VOX_O);
const PLATONICS = ['tetra', 'cube', 'octa', 'dodeca', 'icosa'];
// A unit leaf's volume, by shape (each geometry at size 1).
const LEAF_VOLUME = {
    tetra: 8 / (9 * Math.sqrt(3)), cube: 1.728, octa: 4 / 3, dodeca: 2.785, icosa: 2.536, sphere: (4 / 3) * Math.PI, dots: 16 * 0.3025 ** 3,
};
const BOX_TEMPLATES = {
    id: '#{id}', depth: 'D{depth}', size: '{w}x{h}x{d}', count: 'N{nodes}', coords: '{x} {y} {z}', volume: '{vol}', net: '{net}', random: '{rnd}',
};

function shapeGeometry(shape) {
    switch (shape) {
        case 'tetra': return new THREE.TetrahedronGeometry(1);
        case 'cube': return new THREE.BoxGeometry(1.2, 1.2, 1.2);
        case 'octa': return new THREE.OctahedronGeometry(1);
        case 'dodeca': return new THREE.DodecahedronGeometry(1);
        case 'icosa': return new THREE.IcosahedronGeometry(1);
        case 'sphere': return new THREE.IcosahedronGeometry(1, 3);
        default: return new THREE.BoxGeometry(1, 1, 1);
    }
}

/** A shape's edges as a flat [ax, ay, az, bx, by, bz, ...] (a sphere's coarser). */
function shapeEdges(shape) {
    const g = shape === 'sphere' ? new THREE.IcosahedronGeometry(1, 1) : shapeGeometry(shape);
    const e = new THREE.EdgesGeometry(g, 1);
    const out = Float32Array.from(e.attributes.position.array);
    g.dispose();
    e.dispose();
    return out;
}

const linearToCss = (c, a = 1) => {
    const s = (x) => {
        const v = Math.max(0, Math.min(1, x));
        return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    };
    return a < 1 ? `rgba(${s(c[0])},${s(c[1])},${s(c[2])},${Math.max(0, a)})` : `rgb(${s(c[0])},${s(c[1])},${s(c[2])})`;
};
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** A volume or length to `dp` places (a small volume to as many figures instead, rather than 0.00). */
const fmtNum = (v, dp) => {
    const a = Math.abs(v);
    if (a > 0 && a < 10 ** -dp) return v.toPrecision(Math.max(1, dp));
    return v.toFixed(dp);
};

export default class TreeObject {
    constructor(stage) {
        this.object = new THREE.Group();
        this.object.name = 'tree';
        this.stage = stage;
        this.u = makeTreeUniforms();
        const u = this.u;

        this.tubeMat = patchTree(new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide }), 'tube', u);
        this.tubeDepth = patchTree(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), 'tube', u);
        this.voxMat = patchTree(new THREE.MeshPhysicalMaterial(), 'voxel', u);
        this.voxDepth = patchTree(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), 'voxel', u);
        // And as a point light's shadow sees them (a host's lamps: the compositor's Lights), grown as drawn.
        this.tubeDist = patchTree(new THREE.MeshDistanceMaterial(), 'tube', u);
        this.voxDist = patchTree(new THREE.MeshDistanceMaterial(), 'voxel', u);
        const head = `attribute vec3 aCenter;\nattribute vec4 aTree;\n${TREE_VARY}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`;
        this.tubeGlass = makeMeshGlass(stage.shared, {
            head,
            body: TUBE_BODY,
            fragHead: `${TREE_VARY}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`,
            fragBody: 'if (vTreeCut > 0.0) discard;\nglassTint = treePal(treeS(vTree, vTreeY));\nglassGlow = glassTint * treeGlow(vTree);',
            extra: u,
        });
        // Glass voxels: each grown, popped in and swayed on its grid as the solid ones are.
        this.voxGlass = makeMeshGlass(stage.shared, {
            head: `attribute vec4 aTree;\n${BLOOM_VERT}${TREE_VARY}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`,
            body: `${VOXEL_BODY}\nvBloom = aBloom;`,
            fragHead: `${TREE_VARY}${BLOOM_FRAG}${TREE_UNIFORMS_GLSL}${TREE_FUNCS_GLSL}`,
            fragBody: 'glassTint = treeColor(vTree, vTreeY, vBloom);\nglassGlow = glassTint * treeGlow(vTree);',
            extra: u,
        });
        this.leafEmit = { value: 0 };
        this.leafMat = patchLeafGlow(new THREE.MeshPhysicalMaterial({ flatShading: true }), this.leafEmit);
        this.leafGlass = makeMeshGlass(stage.shared);
        this.petal = { uLeafEmit: this.leafEmit, uTipCol: { value: new THREE.Color(1, 1, 1) }, uTipMix: { value: 0 } };
        this.petalMat = patchPetal(new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide }), this.petal);
        this.petalGeo = null;
        this.petalGeoKey = '';
        this.petalLines = null;
        this.fillMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });

        this.tube = new THREE.Mesh(new THREE.BufferGeometry(), this.tubeMat);
        this.tube.customDepthMaterial = this.tubeDepth;
        this.tube.customDistanceMaterial = this.tubeDist;
        this.tube.frustumCulled = false;
        this.tube.castShadow = true;
        this.tube.receiveShadow = true;
        // A host's G-buffer and depth-only passes (the compositor's Lines effect, objects at depth) see it grown as it is drawn.
        this.pass = {
            tube: { gbuffer: makeTreeGBuffer('tube', u, true), depth: makeTreeGBuffer('tube', u, false) },
            voxel: { gbuffer: makeTreeGBuffer('voxel', u, true), depth: makeTreeGBuffer('voxel', u, false) },
        };
        this.tube.userData.passMaterials = this.pass.tube;
        this.object.add(this.tube);
        this.voxels = null;
        // The layer its glass is drawn on: the studio's, or a host's (the compositor sets its own).
        this.glassLayer = GLASS_LAYER;

        this.lines = new FatLines(u);
        this.object.add(this.lines.mesh);
        this.leafWire = new FatLines();
        this.object.add(this.leafWire.mesh);
        this.boxLines = new FatLines();
        this.object.add(this.boxLines.mesh);
        this.fill = null;

        this.atlas = new GlyphAtlas();
        this.atlas.onChange = () => stage.onDirty?.();
        this.text = new TextLayer(this.atlas);
        this.object.add(this.text.mesh, this.text.over);

        this.leafMeshes = new Map(); // `${shape}|${kind}` -> InstancedMesh
        this.edges = new Map();
        this.sk = '';
        this.geoKey = '';
        this.tree = null;
        this.samples = null;
        this.scheme = null;
        this.boxList = [];
        this.env = null;
        this.stats = {};
    }

    // ---- Building -----------------------------------------------------------------------

    prepare() {
        const { nodes, levels } = this.tree;
        const L = levels + 1;
        // Each node's ancestor at every depth, and how many nodes are under it.
        this.anc = new Int32Array(nodes.length * L).fill(-1);
        this.under = new Int32Array(nodes.length).fill(1);
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            if (n.parent >= 0) this.anc.set(this.anc.subarray(n.parent * L, n.parent * L + L), i * L);
            this.anc[i * L + n.depth] = i;
        }
        for (let i = nodes.length - 1; i > 0; i--) this.under[nodes[i].parent] += this.under[i];
    }

    buildGeometry(p) {
        const tree = this.tree;
        this.tube.geometry.dispose();
        this.tube.geometry = new THREE.BufferGeometry();
        if (this.voxels) {
            this.object.remove(this.voxels);
            this.voxels.geometry.dispose();
            this.voxels.dispose();
            this.voxels = null;
        }
        this.lines.end(0);
        const mode = p.branchMode;
        if (mode === 'tube' || mode === 'glass') this.buildTubes(p, tree, false);
        else if (mode === 'wire') this.buildTubes(p, tree, true);
        else if (mode === 'line') this.buildLines(p, tree);
        else if (mode === 'voxels') this.buildVoxels(p, tree);
        this.buildGlowSamples(p, tree);
    }

    /** Frames along a branch: tangents, and normals carried along without twisting. */
    frames(b) {
        const n = b.al.length;
        const P = b.pts;
        const T = [];
        const N = [];
        const B = [];
        for (let j = 0; j < n; j++) {
            const a = Math.max(0, j - 1);
            const c = Math.min(n - 1, j + 1);
            const t = new THREE.Vector3(P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]).normalize();
            T.push(t);
            let nn;
            if (j === 0) {
                nn = new THREE.Vector3().fromArray(basis(t.toArray())[0]);
            } else {
                nn = N[j - 1].clone().addScaledVector(t, -N[j - 1].dot(t));
                if (nn.lengthSq() < 1e-8) nn = new THREE.Vector3().fromArray(basis(t.toArray())[0]);
                nn.normalize();
            }
            N.push(nn);
            B.push(new THREE.Vector3().crossVectors(t, nn));
        }
        return { T, N, B };
    }

    treeData(b, a) {
        const { levels, maxDist, nodes } = this.tree;
        return [b.depth - 1 + a, (b.dist0 + a * b.len) / maxDist, (b.depth - 1 + a) / levels, nodes[b.child].rnd];
    }

    buildTubes(p, tree, wire) {
        const R = Math.max(3, Math.round(p.radial));
        const { branches } = tree;
        let nv = 0;
        let ni = 0;
        branches.forEach((b) => { nv += b.al.length * R; ni += (b.al.length - 1) * R * 6; });
        const pos = new Float32Array(nv * 3);
        const nor = new Float32Array(nv * 3);
        const cen = new Float32Array(nv * 3);
        const dat = new Float32Array(nv * 4);
        const idx = new Uint32Array(ni);
        let v = 0;
        let ii = 0;
        const rough = p.roughen;
        const seed = hash(p.seed, 77);
        branches.forEach((b, bi) => {
            const { N, B } = this.frames(b);
            const n = b.al.length;
            const base = v;
            for (let j = 0; j < n; j++) {
                const a = b.al[j];
                const r = b.r0 + (b.r1 - b.r0) * a;
                const d = this.treeData(b, a);
                const cx = b.pts[j * 3];
                const cy = b.pts[j * 3 + 1];
                const cz = b.pts[j * 3 + 2];
                for (let k = 0; k < R; k++) {
                    const th = (TAU * k) / R;
                    const ox = Math.cos(th) * N[j].x + Math.sin(th) * B[j].x;
                    const oy = Math.cos(th) * N[j].y + Math.sin(th) * B[j].y;
                    const oz = Math.cos(th) * N[j].z + Math.sin(th) * B[j].z;
                    let rr = r;
                    if (rough > 0) rr *= Math.max(0.05, 1 + rough * 1.2 * noise3(seed, a * b.len * p.roughenFreq, k * 0.9, bi * 0.37));
                    pos[v * 3] = cx + ox * rr;
                    pos[v * 3 + 1] = cy + oy * rr;
                    pos[v * 3 + 2] = cz + oz * rr;
                    nor[v * 3] = ox; nor[v * 3 + 1] = oy; nor[v * 3 + 2] = oz;
                    cen[v * 3] = cx; cen[v * 3 + 1] = cy; cen[v * 3 + 2] = cz;
                    dat.set(d, v * 4);
                    v += 1;
                }
            }
            for (let j = 0; j < n - 1; j++) {
                for (let k = 0; k < R; k++) {
                    const a0 = base + j * R + k;
                    const b0 = base + j * R + ((k + 1) % R);
                    const c0 = a0 + R;
                    const d0 = b0 + R;
                    idx[ii++] = a0; idx[ii++] = b0; idx[ii++] = c0;
                    idx[ii++] = b0; idx[ii++] = d0; idx[ii++] = c0;
                }
            }
        });
        if (!wire) {
            const g = this.tube.geometry;
            g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
            g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
            g.setAttribute('aCenter', new THREE.BufferAttribute(cen, 3));
            g.setAttribute('aTree', new THREE.BufferAttribute(dat, 4));
            g.setIndex(new THREE.BufferAttribute(idx, 1));
            this.stats.verts = nv;
            return;
        }
        // Wireframe: the rings and the lines along, as fat lines (jagged by Jagged).
        const jag = p.jitter;
        if (jag > 0) {
            const js = hash(p.seed, 78);
            for (let i = 0; i < nv; i++) {
                const k = jag * 0.6 * Math.hypot(pos[i * 3] - cen[i * 3], pos[i * 3 + 1] - cen[i * 3 + 1], pos[i * 3 + 2] - cen[i * 3 + 2]) + jag * 0.01;
                pos[i * 3] += k * noise3(js, i * 0.37, 0.5, 1.5);
                pos[i * 3 + 1] += k * noise3(js, i * 0.37, 3.5, 2.5);
                pos[i * 3 + 2] += k * noise3(js, i * 0.37, 5.5, 4.5);
            }
        }
        let segs = 0;
        branches.forEach((b) => { segs += b.al.length * R + (b.al.length - 1) * R; });
        const extra = p.arrows ? branches.length * 2 : 0;
        const w = this.lines.begin(segs + extra);
        let s = 0;
        const put = (i0, i1) => {
            w.aA.set(pos.subarray(i0 * 3, i0 * 3 + 3), s * 3);
            w.aB.set(pos.subarray(i1 * 3, i1 * 3 + 3), s * 3);
            w.aDA.set(dat.subarray(i0 * 4, i0 * 4 + 4), s * 4);
            w.aDB.set(dat.subarray(i1 * 4, i1 * 4 + 4), s * 4);
            s += 1;
        };
        let v0 = 0;
        branches.forEach((b) => {
            const n = b.al.length;
            for (let j = 0; j < n; j++) {
                for (let k = 0; k < R; k++) {
                    const a0 = v0 + j * R + k;
                    put(a0, v0 + j * R + ((k + 1) % R));
                    if (j < n - 1) put(a0, a0 + R);
                }
            }
            v0 += n * R;
        });
        if (p.arrows) s = this.addArrows(p, tree, w, s);
        this.lines.end(s);
        this.stats.verts = s * 4;
    }

    addArrows(p, tree, w, s) {
        const size = p.arrowSize;
        tree.branches.forEach((b) => {
            const n = b.al.length;
            const ex = b.pts[n * 3 - 3];
            const ey = b.pts[n * 3 - 2];
            const ez = b.pts[n * 3 - 1];
            const t = new THREE.Vector3(ex - b.pts[n * 3 - 6], ey - b.pts[n * 3 - 5], ez - b.pts[n * 3 - 4]).normalize();
            const side = new THREE.Vector3().fromArray(basis(t.toArray())[0]);
            const d = this.treeData(b, 1);
            d[0] = b.depth; // whole when it arrives
            for (let k = -1; k <= 1; k += 2) {
                w.aA[s * 3] = ex - t.x * size + side.x * size * 0.5 * k;
                w.aA[s * 3 + 1] = ey - t.y * size + side.y * size * 0.5 * k;
                w.aA[s * 3 + 2] = ez - t.z * size + side.z * size * 0.5 * k;
                w.aB[s * 3] = ex; w.aB[s * 3 + 1] = ey; w.aB[s * 3 + 2] = ez;
                w.aDA.set(d, s * 4);
                w.aDB.set(d, s * 4);
                s += 1;
            }
        });
        return s;
    }

    buildLines(p, tree) {
        const { branches } = tree;
        let segs = 0;
        branches.forEach((b) => { segs += b.al.length - 1; });
        const w = this.lines.begin(segs + (p.arrows ? branches.length * 2 : 0));
        let s = 0;
        const jag = p.jitter;
        const js = hash(p.seed, 79);
        const P = [0, 0, 0];
        const Q = [0, 0, 0];
        const at = (b, j, bi, out) => {
            out[0] = b.pts[j * 3]; out[1] = b.pts[j * 3 + 1]; out[2] = b.pts[j * 3 + 2];
            if (jag > 0 && j > 0 && j < b.al.length - 1) {
                const k = jag * b.len * 0.08;
                out[0] += k * noise3(js, bi, j * 0.77, 0.5);
                out[1] += k * noise3(js, bi, j * 0.77, 2.5);
                out[2] += k * noise3(js, bi, j * 0.77, 4.5);
            }
            return out;
        };
        branches.forEach((b, bi) => {
            for (let j = 0; j < b.al.length - 1; j++) {
                w.aA.set(at(b, j, bi, P), s * 3);
                w.aB.set(at(b, j + 1, bi, Q), s * 3);
                w.aDA.set(this.treeData(b, b.al[j]), s * 4);
                w.aDB.set(this.treeData(b, b.al[j + 1]), s * 4);
                s += 1;
            }
        });
        if (p.arrows) s = this.addArrows(p, tree, w, s);
        this.lines.end(s);
        this.stats.verts = s * 4;
    }

    buildVoxels(p, tree) {
        const vs = Math.max(0.002, p.voxelSize);
        const map = new Map();
        const seed = hash(p.seed, 80);
        const drop = p.dropout;
        // (bloom: [1 a petal / 2 a blossom's middle, how far along the petal], for their own colours.)
        const put = (x, y, z, d, bloom = null) => {
            const ix = Math.round(x / vs);
            const iy = Math.round(y / vs);
            const iz = Math.round(z / vs);
            const key = voxKey(ix, iy, iz);
            const had = map.get(key);
            if (had) {
                if (d[0] < had[3]) { had[3] = d[0]; had[4] = d[1]; had[5] = d[2]; }
                return;
            }
            if (map.size >= MAX_VOXELS) { this.stats.capped = true; return; }
            if (drop > 0 && hash(seed, ix, iy, iz) / 4294967296 < drop) return;
            map.set(key, [ix * vs, iy * vs, iz * vs, d[0], d[1], d[2], d[3], bloom ? bloom[0] : 0, bloom ? bloom[1] : 0]);
        };
        const c = [0, 0, 0];
        tree.branches.forEach((b, bi) => {
            const r = rng(hash(seed, bi));
            const steps = Math.max(1, Math.ceil(b.len / (vs * 0.5)));
            for (let s = 0; s <= steps; s++) {
                const a = s / steps;
                pointAt(b, a, c);
                const d = this.treeData(b, a);
                const rad = b.r0 + (b.r1 - b.r0) * a;
                if (p.voxelSolid && rad > vs * 0.6) {
                    const n = Math.ceil(rad / vs);
                    for (let dx = -n; dx <= n; dx++) {
                        for (let dy = -n; dy <= n; dy++) {
                            for (let dz = -n; dz <= n; dz++) {
                                if ((dx * dx + dy * dy + dz * dz) * vs * vs <= rad * rad) put(c[0] + dx * vs, c[1] + dy * vs, c[2] + dz * vs, d);
                            }
                        }
                    }
                } else {
                    put(c[0], c[1], c[2], d);
                }
                if (p.scatter > 0 && r() < p.scatter * 0.35) {
                    const o = r.inSphere();
                    const reach = p.scatterRadius * (0.15 + b.len * 0.35);
                    put(c[0] + o[0] * reach, c[1] + o[1] * reach, c[2] + o[2] * reach, d);
                }
            }
        });
        const n = map.size;
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const data = new Float32Array(n * 4);
        const bloomData = new Float32Array(n * 2);
        const mesh = new THREE.InstancedMesh(geo, this.voxMat, Math.max(1, n));
        const m = mesh.instanceMatrix.array;
        let i = 0;
        map.forEach((e) => {
            m.set([vs, 0, 0, 0, 0, vs, 0, 0, 0, 0, vs, 0, e[0], e[1], e[2], 1], i * 16);
            data[i * 4] = e[3]; data[i * 4 + 1] = e[4]; data[i * 4 + 2] = e[5]; data[i * 4 + 3] = e[6];
            bloomData[i * 2] = e[7]; bloomData[i * 2 + 1] = e[8];
            i += 1;
        });
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        geo.setAttribute('aTree', new THREE.InstancedBufferAttribute(data, 4));
        geo.setAttribute('aBloom', new THREE.InstancedBufferAttribute(bloomData, 2));
        mesh.customDepthMaterial = this.voxDepth;
        mesh.customDistanceMaterial = this.voxDist;
        mesh.userData.passMaterials = this.pass.voxel;
        // Cubes, not points (a host's points-only glow leaves them out).
        mesh.userData.solid = true;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        this.voxels = mesh;
        this.voxelData = { map, n };
        this.object.add(mesh);
        this.stats.verts = n * 24;
        this.stats.voxels = n;
    }

    /** A leaf's size before it pops in: `r0` its first random number (rng(hash(seed, id, 5))). */
    leafSizeOf(p, r0, depth) {
        const { levels } = this.tree;
        return Math.max(0, p.leafSize * (1 + p.leafSizeVar * (r0 * 2 - 1)) * (1 + p.leafDepthScale * (1 - (2 * depth) / levels)));
    }

    /** Solid voxels or glass ones (the branches', and the blossoms' on them). */
    voxLook(mesh, p) {
        const vg = p.voxelLook === 'glass';
        mesh.material = vg ? this.voxGlass : this.voxMat;
        mesh.userData.glass = vg;
        mesh.layers.set(vg ? this.glassLayer : 0);
        // Glass casts too (coloured glass still stops light): its shadow is its grown cubes'.
        mesh.castShadow = true;
        mesh.customDepthMaterial = this.voxDepth;
        mesh.customDistanceMaterial = this.voxDist;
    }

    /**
     * Where blossoms are: on the tree's ends as they are now (each growing
     * end, riding it as it grows, and each finished one; Growing tips and
     * Ends alike), or at every node reached and growing.
     */
    blossomSites(tree, G, which) {
        return sitesAt(tree, G, which === 'nodes' ? 'nodes' : 'tips');
    }

    /** How open a blossom is (0 a bud, 1 open): with the tree's growth (Max depth over its levels), or its branch finishing. */
    openOf(p, site) {
        const G = this.G;
        if (p.bloomBy === 'branch') {
            const bt = Math.max(0.05, p.bloomTime ?? 0.6);
            return Math.min(1, Math.max(0, (G - (site.depth - bt)) / bt));
        }
        const from = Math.max(0, Math.min(1, p.bloomFrom ?? 0));
        const to = Math.max(from + 1e-3, Math.min(1, p.bloomTo ?? 1));
        const g = G / Math.max(1, this.tree.levels);
        return Math.min(1, Math.max(0, (g - from) / (to - from)));
    }

    /**
     * Blossoms on voxel branches: each flower, as open as it is and where its
     * end has grown to, sampled onto the voxels' grid (made again as the tree
     * grows; the sway is the shader's, as the branches'). A cell a branch has
     * already is left to the branch.
     */
    updateBloomVoxels(p, list) {
        if (!list.length || p.branchMode !== 'voxels') {
            if (this.bloomVox) this.bloomVox.visible = false;
            return;
        }
        const vs = Math.max(0.002, p.voxelSize);
        const key = [this.G.toFixed(5), this.geoKey, list.length, p.leafAt, p.leafSize, p.leafSizeVar, p.leafDepthScale, p.petals, p.petalRings,
            p.petalLength, p.petalWidth, p.petalOpen, p.petalCurl, p.petalCup, p.petalTwist, p.bloomBy, p.bloomFrom, p.bloomTo, p.bloomTime,
            p.budSize, p.blossomCentre].join('|');
        if (key !== this.bloomKey) {
            this.bloomKey = key;
            this.buildBloomVoxels(p, list, vs);
        }
        if (this.bloomVox) {
            this.bloomVox.visible = this.bloomVox.count > 0;
            this.voxLook(this.bloomVox, p);
        }
    }

    buildBloomVoxels(p, list, vs) {
        const { nodes, branches, levels, maxDist } = this.tree;
        const own = this.voxelData?.map;
        const cells = new Map();
        let capped = false;
        const put = (x, y, z, e) => {
            const ix = Math.round(x / vs);
            const iy = Math.round(y / vs);
            const iz = Math.round(z / vs);
            const k = voxKey(ix, iy, iz);
            if (cells.has(k) || own?.has(k)) return;
            if (cells.size >= MAX_BLOOM_VOXELS) { capped = true; return; }
            cells.set(k, [ix * vs, iy * vs, iz * vs, ...e]);
        };
        const Y = new THREE.Vector3(0, 1, 0);
        const F = new THREE.Matrix4();
        const M = new THREE.Matrix4();
        const Q = new THREE.Quaternion();
        const R = new THREE.Quaternion();
        const P = new THREE.Vector3();
        const S = new THREE.Vector3();
        const q = [0, 0, 0];
        // In an order of their own (not root first), so where the voxels run out it thins them all rather than leaving the outer branches bare.
        const order = list.slice().sort((a, b) => hash(p.seed, nodes[a.site.node].id, 13) - hash(p.seed, nodes[b.site.node].id, 13));
        order.forEach((l) => {
            const { site } = l;
            const n = nodes[site.node];
            // Where its end is now (unswayed: the shader sways the voxels).
            Q.setFromUnitVectors(Y, new THREE.Vector3().fromArray(site.tangent || [0, 1, 0]));
            Q.multiply(R.setFromAxisAngle(Y, (hash(p.seed, n.id, 6) / 4294967296) * TAU));
            F.compose(P.fromArray(site.pos), Q, S.setScalar(l.size));
            const lay = flowerLayout(p, l.open);
            const b = n.branch >= 0 ? branches[n.branch] : null;
            const distN = b ? (b.dist0 + site.f * b.len) / maxDist : 0;
            const depthN = Math.min(1, site.depth / levels);
            // Its middle: a ball.
            const cr = lay.centre * l.size;
            if (cr > vs * 0.3) {
                const k = Math.ceil(cr / vs);
                for (let dx = -k; dx <= k; dx++) {
                    for (let dy = -k; dy <= k; dy++) {
                        for (let dz = -k; dz <= k; dz++) {
                            if ((dx * dx + dy * dy + dz * dz) * vs * vs <= cr * cr) put(site.pos[0] + dx * vs, site.pos[1] + dy * vs, site.pos[2] + dz * vs, [distN, depthN, n.rnd, 2, 0]);
                        }
                    }
                }
            } else if (lay.centre > 0) {
                put(site.pos[0], site.pos[1], site.pos[2], [distN, depthN, n.rnd, 2, 0]);
            }
            // Each petal, its base to its tip.
            lay.petals.forEach((pt) => {
                M.multiplyMatrices(F, pt.m);
                const L = pt.len * l.size;
                const nu = Math.max(2, Math.ceil(L / (vs * 0.5)));
                for (let a = 0; a <= nu; a++) {
                    const u = a / nu;
                    const nv = Math.max(1, Math.ceil((2 * petalHalfWidth(p, u) * L) / (vs * 0.5)));
                    for (let c = 0; c <= nv; c++) {
                        petalPoint(p, u, (c / nv) * 2 - 1, q);
                        P.fromArray(q).applyMatrix4(M);
                        put(P.x, P.y, P.z, [distN, Math.min(1, depthN + (u * 0.5) / levels), n.rnd, 1, u]);
                    }
                }
            });
        });
        this.stats.bloomCapped = capped;
        const n = cells.size;
        let m = this.bloomVox;
        if (!m || m.instanceMatrix.count < n) {
            if (m) { this.object.remove(m); m.geometry.dispose(); m.dispose(); }
            const cap = Math.max(256, Math.ceil(n * 1.4));
            const geo = new THREE.BoxGeometry(1, 1, 1);
            geo.setAttribute('aTree', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
            geo.setAttribute('aBloom', new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage));
            m = new THREE.InstancedMesh(geo, this.voxMat, cap);
            m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            m.userData.passMaterials = this.pass.voxel;
            m.userData.solid = true;
            m.receiveShadow = true;
            m.frustumCulled = false;
            this.bloomVox = m;
            this.object.add(m);
        }
        const mat = m.instanceMatrix.array;
        const tr = m.geometry.attributes.aTree;
        const bl = m.geometry.attributes.aBloom;
        let i = 0;
        cells.forEach((e) => {
            mat.set([vs, 0, 0, 0, 0, vs, 0, 0, 0, 0, vs, 0, e[0], e[1], e[2], 1], i * 16);
            // Always grown (how open it is is its shape): its distance and depth for the sway and colour.
            tr.array[i * 4] = -1e3; tr.array[i * 4 + 1] = e[3]; tr.array[i * 4 + 2] = e[4]; tr.array[i * 4 + 3] = e[5];
            bl.array[i * 2] = e[6]; bl.array[i * 2 + 1] = e[7];
            i += 1;
        });
        m.count = n;
        m.instanceMatrix.needsUpdate = true;
        tr.needsUpdate = true;
        bl.needsUpdate = true;
    }

    /** Where the glow is, for the lights it throws on the room: samples, clustered. */
    buildGlowSamples(p, tree) {
        const s = [];
        const { levels, maxDist, nodes } = tree;
        if (p.branchMode === 'voxels' && this.voxelData) {
            const step = Math.max(1, Math.floor(this.voxelData.n / 4000));
            let i = 0;
            this.voxelData.map.forEach((e) => {
                if (i++ % step) return;
                s.push({
                    x: e[0], y: e[1], z: e[2], g: e[3], dn: e[5], di: e[4], rnd: e[6], w: 1,
                });
            });
        } else if (p.branchMode !== 'none') {
            const c = [0, 0, 0];
            tree.branches.forEach((b) => {
                pointAt(b, 0.5, c);
                s.push({
                    x: c[0], y: c[1], z: c[2], g: b.depth - 0.5, dn: (b.depth - 0.5) / levels, di: (b.dist0 + b.len / 2) / maxDist, rnd: nodes[b.child].rnd, w: b.len,
                });
            });
        }
        // k-means, from points spread far apart.
        const K = Math.max(1, Math.min(6, Math.round(p.glowLights || 4)));
        const centers = [];
        if (s.length) {
            centers.push([s[0].x, s[0].y, s[0].z]);
            while (centers.length < K && centers.length < s.length) {
                let best = 0;
                let bd = -1;
                s.forEach((q, i) => {
                    const d = Math.min(...centers.map((cc) => (q.x - cc[0]) ** 2 + (q.y - cc[1]) ** 2 + (q.z - cc[2]) ** 2));
                    if (d > bd) { bd = d; best = i; }
                });
                centers.push([s[best].x, s[best].y, s[best].z]);
            }
            for (let it = 0; it < 6; it++) {
                const acc = centers.map(() => [0, 0, 0, 0]);
                s.forEach((q) => {
                    let bi = 0;
                    let bd = Infinity;
                    centers.forEach((cc, i) => {
                        const d = (q.x - cc[0]) ** 2 + (q.y - cc[1]) ** 2 + (q.z - cc[2]) ** 2;
                        if (d < bd) { bd = d; bi = i; }
                    });
                    q.k = bi;
                    acc[bi][0] += q.x; acc[bi][1] += q.y; acc[bi][2] += q.z; acc[bi][3] += 1;
                });
                acc.forEach((a, i) => { if (a[3]) centers[i] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
            }
        }
        this.samples = s;
        this.centers = centers;
        this.clusters = centers.length;
        this.totalW = s.reduce((a, q) => a + q.w, 0) || 1;
    }

    // ---- Each frame ------------------------------------------------------------------------

    sync(p, t, ctx) {
        this.p = p;
        this.ctx = ctx;
        const sk = structKey(p);
        if (sk !== this.sk) {
            this.sk = sk;
            this.tree = buildTree(p);
            this.prepare();
            this.geoKey = '';
        }
        const tree = this.tree;
        const gk = [sk, p.branchMode, p.radial, p.roughen, p.roughenFreq, p.jitter, p.voxelSize, p.voxelSolid, p.scatter, p.scatterRadius,
            p.dropout, p.arrows, p.arrowSize, p.glowLights].join('|');
        if (gk !== this.geoKey) {
            this.geoKey = gk;
            this.stats = {};
            this.buildGeometry(p);
        }
        const G = growAt(p, t);
        this.G = G;
        const loop = Math.max(0.05, p.loop);
        const u = this.u;
        u.uGrow.value = G;
        u.uTip.value = p.growTip;
        u.uSway.value = p.sway;
        u.uSwayScale.value = p.swayScale;
        this.swayPhase = TAU * Math.round(p.swayCycles) * (t / loop);
        u.uSwayPhase.value = this.swayPhase;
        this.scheme = schemeOf(p, t, tree);
        setScheme(u, this.scheme);
        u.uEmit.value = p.emit;
        u.uEmitRamp.value = p.emitRamp;
        u.uFlicker.value = p.emitFlicker;
        u.uFlickerRate.value = p.flickerRate;
        u.uTime.value = t;
        u.uVoxel.value = Math.max(0.002, p.voxelSize);
        u.uVoxGap.value = p.voxelGap;
        u.uQuant.value = p.voxelQuant ? 1 : 0;
        const pc = hexToLinear(p.petalColor || '#f6b8d0');
        const pt = hexToLinear(p.petalTip || '#ffffff');
        const cc = hexToLinear(p.blossomCentreColor || '#ffd34d');
        u.uPetalCol.value.setRGB(pc[0], pc[1], pc[2]);
        u.uPetalTip.value.setRGB(pt[0], pt[1], pt[2]);
        u.uTipMix.value = p.petalTipMix ?? 0;
        u.uCentreCol.value.setRGB(cc[0], cc[1], cc[2]);
        u.uBloomScheme.value = p.petalColorMode === 'scheme' ? 1 : 0;

        const mode = p.branchMode;
        const see = p.opacity < 0.999;
        [this.tubeMat, this.voxMat].forEach((m) => {
            m.metalness = p.metalness;
            m.roughness = p.roughness;
            m.clearcoat = p.clearcoat;
            m.envMapIntensity = p.envIntensity;
            m.opacity = p.opacity;
            if (m.transparent !== see) { m.transparent = see; m.needsUpdate = true; }
            m.depthWrite = !see;
        });
        this.tube.visible = mode === 'tube' || mode === 'glass';
        this.tube.material = mode === 'glass' ? this.tubeGlass : this.tubeMat;
        this.tube.userData.glass = mode === 'glass';
        this.tube.layers.set(mode === 'glass' ? this.glassLayer : 0);
        this.tube.castShadow = mode === 'tube' || mode === 'glass';
        if (mode === 'glass') setMeshGlass(this.tubeGlass, p, this.env);
        this.lines.mesh.visible = (mode === 'line' || mode === 'wire') && this.lines.count > 0;
        this.lines.setView(p.lineWidth, ctx, p.opacity);
        if (this.voxels) {
            this.voxels.visible = mode === 'voxels';
            this.voxLook(this.voxels, p);
        }
        if (mode === 'voxels' && p.voxelLook === 'glass') setMeshGlass(this.voxGlass, p, this.env);

        const leafSites = p.leafShape === 'blossom' ? this.blossomSites(tree, G, p.leafAt) : p.leafShape !== 'none' ? sitesAt(tree, G, p.leafAt) : [];
        this.updateLeaves(p, t, leafSites);
        this.updateBloomVoxels(p, voxelBlossom(p) ? this.leafList : []);
        this.updateText(p, t, p.textOn ? (p.textAt === p.leafAt ? leafSites : sitesAt(tree, G, p.textAt)) : []);
        this.updateBoxes(p);

        let shown = 0;
        for (let i = 0; i < tree.nodes.length; i++) if (tree.nodes[i].depth === 0 || growthOf(G, tree.nodes[i].depth) > 0) shown += 1;
        const bits = [`${shown}/${tree.nodes.length} nodes`, `depth ${G.toFixed(2)}`];
        if (this.stats.voxels) bits.push(`${(this.stats.voxels / 1000).toFixed(1)}k voxels`);
        if (tree.capped) bits.push('capped');
        if (this.stats.capped) bits.push(`voxels capped at ${MAX_VOXELS / 1000}k`);
        if (this.stats.bloomCapped) bits.push(`blossom voxels capped at ${MAX_BLOOM_VOXELS / 1000}k: larger voxels or smaller blossoms show them all`);
        return { line: bits.join(' · ') };
    }

    /** A site's position with the sway, and its distance from the root (normalised). */
    placed(site, out) {
        const { nodes, branches, maxDist } = this.tree;
        const n = nodes[site.node];
        const dn = n.branch >= 0 ? (branches[n.branch].dist0 + site.f * branches[n.branch].len) / maxDist : 0;
        const sw = swayAt(this.p, this.swayPhase, site.pos[0], site.pos[1], site.pos[2], dn);
        out[0] = site.pos[0] + sw[0];
        out[1] = site.pos[1] + sw[1];
        out[2] = site.pos[2] + sw[2];
        return dn;
    }

    siteColor(p, mode, hex, site, dn, y) {
        if (mode === 'fixed') return hexToLinear(hex);
        const n = this.tree.nodes[site.node];
        return schemeColor(this.scheme, schemeS(this.scheme, site.depth / this.tree.levels, dn, y, n.rnd));
    }

    leafMesh(shape, kind, n) {
        const key = `${shape}|${kind}`;
        let m = this.leafMeshes.get(key);
        if (m && m.instanceMatrix.count >= n) return m;
        const cap = Math.max(16, Math.ceil(n * 1.5));
        const petal = shape === 'petal';
        const geo = m ? m.geometry : (petal ? this.petalGeo : shape === 'dots' ? new THREE.BoxGeometry(1, 1, 1) : shapeGeometry(shape));
        if (m) { this.object.remove(m); m.dispose(); }
        m = new THREE.InstancedMesh(geo, kind === 'glass' ? this.leafGlass : petal ? this.petalMat : this.leafMat, cap);
        // A surface, not a point cloud (a host's points-only glow leaves it out).
        m.userData.solid = true;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.setColorAt(0, new THREE.Color(1, 1, 1));
        m.frustumCulled = false;
        m.castShadow = kind !== 'glass';
        m.receiveShadow = kind !== 'glass';
        m.userData.glass = kind === 'glass';
        if (kind === 'glass') m.layers.set(this.glassLayer);
        m.count = 0;
        this.leafMeshes.set(key, m);
        this.object.add(m);
        return m;
    }

    /** The petal mesh and outline for these parameters (made again when their shape changes). */
    ensurePetal(p) {
        const key = petalKey(p);
        if (key === this.petalGeoKey && this.petalGeo) return;
        this.petalGeoKey = key;
        const old = this.petalGeo;
        this.petalGeo = petalGeometry(p);
        this.petalLines = petalEdges(p);
        this.leafMeshes.forEach((m, k) => { if (k.startsWith('petal|')) m.geometry = this.petalGeo; });
        old?.dispose();
    }

    updateLeaves(p, t, sites) {
        this.leafMeshes.forEach((m) => { m.count = 0; m.visible = false; });
        this.leafList = [];
        if (!sites.length) { this.leafWire.end(0); return; }
        const { nodes } = this.tree;
        const blossom = p.leafShape === 'blossom';
        const asVoxels = voxelBlossom(p);
        const style = p.leafStyle;
        const glass = style === 'glass' || style === 'glasswire';
        const solid = !glass && (style === 'solid' || style === 'both' || p.leafShape === 'dots');
        const wire = (style === 'wire' || style === 'both' || style === 'glasswire') && p.leafShape !== 'dots';
        const kind = glass ? 'glass' : 'solid';
        this.leafMat.metalness = p.leafMetal;
        this.leafMat.roughness = p.leafRough;
        this.leafMat.envMapIntensity = p.envIntensity;
        this.petalMat.metalness = p.leafMetal;
        this.petalMat.roughness = p.leafRough;
        this.petalMat.envMapIntensity = p.envIntensity;
        this.leafEmit.value = solid ? p.leafEmit : 0;
        const tip = hexToLinear(p.petalTip || '#ffffff');
        this.petal.uTipCol.value.setRGB(tip[0], tip[1], tip[2]);
        this.petal.uTipMix.value = p.petalTipMix ?? 0;
        if (glass) setMeshGlass(this.leafGlass, p, this.env);
        if (blossom && !asVoxels) this.ensurePetal(p);
        const Y = new THREE.Vector3(0, 1, 0);

        // Lay them out, by shape.
        const byShape = new Map();
        const pos = [0, 0, 0];
        const out = [];
        sites.forEach((site) => {
            const n = nodes[site.node];
            const dn = this.placed(site, pos);
            const r = rng(hash(p.seed, n.id, 5));
            const pop = site.depth === 0 ? 1 : Math.min(1, site.f / 0.15);
            const size = this.leafSizeOf(p, r(), site.depth) * pop;
            if (size <= 1e-5) return;
            let q;
            let open = 1;
            if (blossom) {
                // Along its branch, turned about it; a bud opening to a blossom as the tree (or its branch) grows.
                q = new THREE.Quaternion().setFromUnitVectors(Y, new THREE.Vector3().fromArray(site.tangent || [0, 1, 0]));
                q.multiply(new THREE.Quaternion().setFromAxisAngle(Y, (hash(p.seed, n.id, 6) / 4294967296) * TAU + p.leafSpin * t * D2R));
                open = this.openOf(p, site);
            } else {
                const axis = new THREE.Vector3().fromArray(r.unitVector());
                q = new THREE.Quaternion().setFromAxisAngle(axis, r() * TAU + p.leafSpin * t * D2R);
            }
            const shape = p.leafShape === 'mixed' ? PLATONICS[hash(n.id, 9) % 5] : p.leafShape;
            // A blossom has its own colour (or the scheme's); other leaves, the leaves'.
            const col = blossom
                ? this.siteColor(p, p.petalColorMode === 'scheme' ? 'scheme' : 'fixed', p.petalColor || '#f6b8d0', site, dn, pos[1])
                : this.siteColor(p, p.leafColorMode, p.leafColor, site, dn, pos[1]);
            const leaf = {
                pos: pos.slice(), q, size, shape, col, site, open,
            };
            out.push(leaf);
            if (!byShape.has(shape)) byShape.set(shape, []);
            byShape.get(shape).push(leaf);
        });
        this.leafList = out;
        // (Voxel blossoms are drawn with the voxels: these are where they are, for boxes.)
        if (asVoxels) { this.leafWire.end(0); return; }

        // The wire's colour and glow, and the light each leaf throws (what glows lights the room and the tree).
        const wireTwo = style === 'both' || style === 'glasswire';
        const wireGlow = wireTwo ? (p.leafWireGlow || 0) : p.leafEmit;
        const wireFixed = hexToLinear(p.leafWireColor || '#ffffff');
        const wireBase = (l) => {
            if (!wireTwo) return l.col;
            if (p.leafWireColorMode === 'fixed') return wireFixed;
            if (p.leafWireColorMode === 'leaf') return l.col;
            return [l.col[0] * 0.25, l.col[1] * 0.25, l.col[2] * 0.25];
        };
        const solidGlow = solid ? p.leafEmit : 0;
        out.forEach((l) => {
            const wc = wire ? wireBase(l) : null;
            l.wireCol = wc;
            const L = [0, 0, 0];
            // (A wire is thin: it throws less light than a leaf's faces glowing as brightly.)
            for (let c = 0; c < 3; c++) L[c] = l.col[c] * solidGlow * 0.4 + (wc ? wc[c] * wireGlow * 0.15 : 0);
            l.light = L;
        });

        const M = new THREE.Matrix4();
        const F = new THREE.Matrix4();
        const S = new THREE.Vector3();
        const V = new THREE.Vector3();
        const C = new THREE.Color();
        const layouts = blossom ? out.map((l) => flowerLayout(p, l.open)) : null;
        if (solid || glass) {
            if (blossom) {
                // Petals, and each flower's middle.
                let np = 0;
                layouts.forEach((lay) => { np += lay.petals.length; });
                const pm = this.leafMesh('petal', kind, np);
                const cm = p.blossomCentre > 0 ? this.leafMesh('sphere', kind, out.length) : null;
                const cc = hexToLinear(p.blossomCentreColor || '#ffd34d');
                let i = 0;
                let j = 0;
                out.forEach((l, k) => {
                    F.compose(V.fromArray(l.pos), l.q, S.setScalar(l.size));
                    C.setRGB(l.col[0], l.col[1], l.col[2]);
                    layouts[k].petals.forEach((pt) => {
                        pm.setMatrixAt(i, M.multiplyMatrices(F, pt.m));
                        pm.setColorAt(i, C);
                        i += 1;
                    });
                    if (cm && layouts[k].centre > 0) {
                        cm.setMatrixAt(j, M.compose(V.fromArray(l.pos), l.q, S.setScalar(l.size * layouts[k].centre)));
                        cm.setColorAt(j, C.setRGB(cc[0], cc[1], cc[2]));
                        j += 1;
                    }
                });
                [[pm, i], [cm, j]].forEach(([m, count]) => {
                    if (!m) return;
                    m.count = count;
                    m.visible = count > 0;
                    m.instanceMatrix.needsUpdate = true;
                    if (m.instanceColor) m.instanceColor.needsUpdate = true;
                });
            } else {
                byShape.forEach((list, shape) => {
                    const dots = shape === 'dots';
                    const n = dots ? list.length * 16 : list.length;
                    const m = this.leafMesh(shape, kind, n);
                    let i = 0;
                    list.forEach((l) => {
                        C.setRGB(l.col[0], l.col[1], l.col[2]);
                        if (dots) {
                            // A 4×4 grid of squares in the leaf's plane.
                            const pitch = l.size * 0.55;
                            for (let a = 0; a < 4; a++) {
                                for (let b = 0; b < 4; b++) {
                                    V.set((a - 1.5) * pitch, (b - 1.5) * pitch, 0).applyQuaternion(l.q).add(S.fromArray(l.pos));
                                    M.compose(V, l.q, S.setScalar(pitch * 0.55));
                                    m.setMatrixAt(i, M);
                                    m.setColorAt(i, C);
                                    i += 1;
                                }
                            }
                        } else {
                            M.compose(V.fromArray(l.pos), l.q, S.setScalar(l.size));
                            m.setMatrixAt(i, M);
                            m.setColorAt(i, C);
                            i += 1;
                        }
                    });
                    m.count = i;
                    m.visible = i > 0;
                    m.instanceMatrix.needsUpdate = true;
                    if (m.instanceColor) m.instanceColor.needsUpdate = true;
                });
            }
        }

        // Wireframes, as plain fat lines (a blossom's: each petal's outline and midrib).
        if (!wire) { this.leafWire.end(0); return; }
        let segs = 0;
        out.forEach((l, k) => {
            if (blossom) { segs += (this.petalLines.length / 6) * layouts[k].petals.length; return; }
            if (!this.edges.has(l.shape)) this.edges.set(l.shape, shapeEdges(l.shape));
            segs += this.edges.get(l.shape).length / 6;
        });
        const w = this.leafWire.begin(segs);
        const glow = 1 + wireGlow;
        let s = 0;
        const A = new THREE.Vector3();
        const emit = (e, mat, cc) => {
            for (let k = 0; k < e.length; k += 6) {
                A.set(e[k], e[k + 1], e[k + 2]).applyMatrix4(mat);
                w.aA[s * 3] = A.x; w.aA[s * 3 + 1] = A.y; w.aA[s * 3 + 2] = A.z;
                A.set(e[k + 3], e[k + 4], e[k + 5]).applyMatrix4(mat);
                w.aB[s * 3] = A.x; w.aB[s * 3 + 1] = A.y; w.aB[s * 3 + 2] = A.z;
                for (let c = 0; c < 3; c++) { w.aCA[s * 4 + c] = cc[c] * glow; w.aCB[s * 4 + c] = cc[c] * glow; }
                w.aCA[s * 4 + 3] = 1;
                w.aCB[s * 4 + 3] = 1;
                s += 1;
            }
        };
        out.forEach((l, k) => {
            // Just outside a solid or glass leaf, so it shows over it.
            const sc = l.size * (style === 'wire' ? 1 : 1.02);
            F.compose(V.fromArray(l.pos), l.q, S.setScalar(sc));
            if (blossom) layouts[k].petals.forEach((pt) => emit(this.petalLines, M.multiplyMatrices(F, pt.m), l.wireCol));
            else emit(this.edges.get(l.shape), F, l.wireCol);
        });
        this.leafWire.end(s);
        this.leafWire.setView(p.lineWidth, this.ctx, 1);
    }

    labelText(p, t, site, at) {
        const n = this.tree.nodes[site.node];
        const big = Math.max(1, Math.round(p.textMax));
        const dp = Math.max(0, Math.min(4, Math.round(p.textDecimals ?? 2)));
        const dist = () => (n.parent >= 0 ? this.tree.nodes[n.parent].dist + site.f * this.tree.branches[n.branch].len : 0).toFixed(dp);
        const random = () => String(hash(p.seed, n.id, 3) % (big + 1));
        const tick = () => String(hash(p.seed, n.id, 3 + Math.floor(t * p.textRate)) % (big + 1));
        switch (p.textContent) {
            case 'ticker': return tick();
            case 'depth': return String(site.depth);
            case 'index': return String(site.node);
            case 'distance': return dist();
            case 'children': return String(n.children.length);
            case 'custom': {
                const vals = {
                    random, tick, depth: () => site.depth, index: () => site.node, dist, children: () => n.children.length,
                    x: () => at[0].toFixed(dp), y: () => at[1].toFixed(dp), z: () => at[2].toFixed(dp),
                };
                return String(p.textTemplate ?? '').replace(/\{(\w+)\}/g, (m, k) => (vals[k] ? String(vals[k]()) : m));
            }
            default: return random();
        }
    }

    updateText(p, t, sites) {
        if (!sites.length) { this.text.set([], true); return; }
        this.atlas.ensure(p);
        const { levels } = this.tree;
        const labels = [];
        const pos = [0, 0, 0];
        const glow = 1 + p.textGlow;
        const facing = p.textFacing;
        const shift = [p.textOffsetX || 0, p.textOffset || 0, p.textOffsetZ || 0];
        const bgA = Math.max(0, Math.min(1, p.textBg || 0)) * p.textOpacity;
        const bgFixed = hexToLinear(p.textBgColor || '#000000');
        sites.forEach((site) => {
            const dn = this.placed(site, pos);
            const pop = site.depth === 0 ? 1 : Math.min(1, site.f / 0.15);
            const size = p.textSize * (1 + p.textDepthScale * (1 - (2 * site.depth) / levels)) * pop;
            if (size <= 1e-5) return;
            let right = [1, 0, 0];
            let up = [0, 1, 0];
            if (facing === 'side') right = [0, 0, -1];
            else if (facing === 'top') up = [0, 0, -1];
            else if (facing === 'branch') {
                right = site.tangent;
                const ref = Math.abs(right[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
                const bx = new THREE.Vector3().fromArray(right);
                const by = new THREE.Vector3().fromArray(ref).addScaledVector(bx, -bx.dot(new THREE.Vector3().fromArray(ref))).normalize();
                up = by.toArray();
            }
            const c = this.siteColor(p, p.textColorMode, p.textColor, site, dn, pos[1]);
            const text = this.labelText(p, t, site, pos);
            if (!text) return;
            const bg = bgA > 0 ? [...(p.textBgMode === 'scheme' ? c : bgFixed), bgA] : null;
            labels.push({
                pos: pos.slice(), text, color: [c[0] * glow, c[1] * glow, c[2] * glow], alpha: p.textOpacity, size, right, up, shift, bg,
            });
        });
        const oc = hexToLinear(p.textOutlineColor || '#000000');
        this.text.set(labels, facing === 'camera', {
            spacing: p.textSpacing || 0,
            stretch: p.textStretch || 1,
            rotate: p.textRotate || 0,
            align: p.textAlign || 'center',
            outline: p.textOutline || 0,
            outlineColor: [oc[0], oc[1], oc[2], (p.textOutlineOpacity ?? 1) * p.textOpacity],
            padX: p.textBgPadX ?? 0.15,
            padY: p.textBgPadY ?? 0.08,
            radius: p.textBgRadius ?? 0.1,
        });
        this.text.overGlass(this.hasGlass(p), this.glassLayer);
    }

    updateBoxes(p) {
        this.boxList = [];
        if (!p.boxOn) {
            this.boxLines.end(0);
            if (this.fill) this.fill.visible = false;
            return;
        }
        const { nodes, branches, levels } = this.tree;
        const G = this.G;
        const L = levels + 1;
        const pad = p.boxPad;
        const groups = new Map(); // node index -> { min, max, depth }
        const pos = [0, 0, 0];
        const grow = (g, x, y, z) => {
            g.min[0] = Math.min(g.min[0], x); g.min[1] = Math.min(g.min[1], y); g.min[2] = Math.min(g.min[2], z);
            g.max[0] = Math.max(g.max[0], x); g.max[1] = Math.max(g.max[1], y); g.max[2] = Math.max(g.max[2], z);
        };
        // Net volume: what of the tree is in a box (its branches as far as grown, as tapered tubes; its leaves).
        const branchVol = (b, f) => {
            const rf = b.r0 + (b.r1 - b.r0) * f;
            return (Math.PI / 3) * b.len * f * (b.r0 * b.r0 + b.r0 * rf + rf * rf);
        };
        const leafVol = (l) => (l.shape === 'blossom' ? flowerVolume(p, l.size) : (LEAF_VOLUME[l.shape] || 1) * l.size ** 3);
        const startGroup = (i, x, y, z, half = 0) => {
            const g = {
                node: i, depth: nodes[i].depth, min: [x - half, y - half, z - half], max: [x + half, y + half, z + half], net: 0,
            };
            groups.set(i, g);
            return g;
        };
        const maxBoxes = Math.max(1, Math.round(p.boxMax));
        if (p.boxGroup === 'leaves') {
            (this.leafList || []).slice(0, maxBoxes).forEach((l, i) => {
                const h = l.size * (l.shape === 'blossom' ? (p.petalLength || 1) * 0.9 + 0.1 : 1.05);
                groups.set(`leaf${i}`, {
                    node: l.site.node, depth: l.site.depth, min: [l.pos[0] - h, l.pos[1] - h, l.pos[2] - h], max: [l.pos[0] + h, l.pos[1] + h, l.pos[2] + h], net: leafVol(l),
                });
            });
        } else {
            const lo = Math.max(0, Math.round(p.boxLevel));
            const hi = p.boxGroup === 'subtree' ? lo + Math.max(1, Math.round(p.boxNest)) - 1 : lo;
            for (let i = 0; i < nodes.length && groups.size < maxBoxes; i++) {
                const d = nodes[i].depth;
                if (d < lo || d > hi || G < d) continue;
                const site = { node: i, pos: nodes[i].pos, f: 1, depth: d };
                this.placed(site, pos);
                startGroup(i, pos[0], pos[1], pos[2], p.boxGroup === 'nodes' ? 0.04 : 0);
            }
            if (p.boxGroup === 'subtree') {
                for (let bi = 0; bi < branches.length; bi++) {
                    const b = branches[bi];
                    const f = growthOf(G, b.depth);
                    if (f <= 0) continue;
                    const lo2 = lo;
                    let any = false;
                    for (let l = lo2; l <= Math.min(hi, b.depth - 1); l++) if (groups.has(this.anc[b.child * L + l])) { any = true; break; }
                    if (!any) continue;
                    const site = {
                        node: b.child, pos: pointAt(b, f), f, depth: b.depth,
                    };
                    this.placed(site, pos);
                    const bv = branchVol(b, f);
                    for (let l = lo2; l <= Math.min(hi, b.depth - 1); l++) {
                        const g = groups.get(this.anc[b.child * L + l]);
                        if (g) { grow(g, pos[0], pos[1], pos[2]); g.net += bv; }
                    }
                }
            } else {
                // A node's box: the branch into it.
                groups.forEach((g) => {
                    const nb = nodes[g.node].branch;
                    if (nb >= 0) g.net += branchVol(branches[nb], growthOf(G, nodes[g.node].depth));
                });
            }
            // And the leaves in each.
            (this.leafList || []).forEach((l) => {
                const nd = l.site.node;
                const top = p.boxGroup === 'subtree' ? Math.min(hi, l.site.depth) : lo;
                for (let lv = lo; lv <= top; lv++) {
                    const g = groups.get(p.boxGroup === 'subtree' ? this.anc[nd * L + lv] : nd);
                    if (g) g.net += leafVol(l);
                }
            });
        }

        // Padded, coloured, linked.
        const list = [];
        const glow = 1;
        groups.forEach((g) => {
            for (let c = 0; c < 3; c++) { g.min[c] -= pad; g.max[c] += pad; }
            const n = nodes[g.node];
            const col = p.boxColorMode === 'fixed'
                ? hexToLinear(p.boxColor)
                : schemeColor(this.scheme, schemeS(this.scheme, g.depth / levels, n.dist / this.tree.maxDist, (g.min[1] + g.max[1]) / 2, n.rnd));
            g.col = [col[0] * glow, col[1] * glow, col[2] * glow];
            g.count = this.under[g.node];
            g.id = n.id;
            g.rnd = n.rnd;
            list.push(g);
        });
        // A link from each box to its parent's box (nested), else to where its subtree branches off.
        const index = new Map(list.map((g, i) => [g.node, i]));
        list.forEach((g) => {
            const n = nodes[g.node];
            if (p.boxGroup !== 'subtree' || n.parent < 0) { g.link = null; return; }
            const up = this.anc[g.node * L + g.depth - 1];
            const pi = index.get(up);
            if (pi !== undefined) { g.link = { box: pi }; return; }
            const site = {
                node: n.parent, pos: nodes[n.parent].pos, f: 1, depth: nodes[n.parent].depth,
            };
            const q = [0, 0, 0];
            this.placed(site, q);
            g.link = { point: q };
        });
        this.boxList = list;

        // In the scene: wire boxes (and their links), and a fill.
        const wire3d = p.boxStyle === 'wire';
        const links3d = wire3d && p.boxLinks;
        const n = list.length;
        const w = this.boxLines.begin(wire3d ? n * 13 : 0);
        let s = 0;
        if (wire3d) {
            const E = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
            list.forEach((g) => {
                const corner = (k) => [k & 1 ? g.max[0] : g.min[0], k & 2 ? g.max[1] : g.min[1], k & 4 ? g.max[2] : g.min[2]];
                const col = [...g.col, 1];
                E.forEach(([a, b]) => {
                    w.aA.set(corner(a), s * 3);
                    w.aB.set(corner(b), s * 3);
                    w.aCA.set(col, s * 4);
                    w.aCB.set(col, s * 4);
                    s += 1;
                });
                if (links3d && g.link) {
                    const ctr = (h) => [(h.min[0] + h.max[0]) / 2, (h.min[1] + h.max[1]) / 2, (h.min[2] + h.max[2]) / 2];
                    w.aA.set(ctr(g), s * 3);
                    w.aB.set(g.link.box !== undefined ? ctr(list[g.link.box]) : g.link.point, s * 3);
                    w.aCA.set([...g.col, 0.6], s * 4);
                    w.aCB.set([...g.col, 0.6], s * 4);
                    s += 1;
                }
            });
        }
        this.boxLines.end(s);
        this.boxLines.setView(p.lineWidth, this.ctx, p.boxOpacity);

        const fillOn = wire3d && p.boxFill > 0 && n > 0;
        if (fillOn && (!this.fill || this.fill.instanceMatrix.count < n)) {
            if (this.fill) { this.object.remove(this.fill); this.fill.geometry.dispose(); this.fill.dispose(); }
            this.fill = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.fillMat, Math.ceil(n * 1.5) + 8);
            this.fill.setColorAt(0, new THREE.Color());
            this.fill.userData.solid = true;
            this.fill.frustumCulled = false;
            this.fill.renderOrder = 4;
            this.object.add(this.fill);
        }
        if (this.fill) {
            this.fill.visible = fillOn;
            if (fillOn) {
                const M = new THREE.Matrix4();
                const C = new THREE.Color();
                list.forEach((g, i) => {
                    M.makeScale(g.max[0] - g.min[0], g.max[1] - g.min[1], g.max[2] - g.min[2])
                        .setPosition((g.min[0] + g.max[0]) / 2, (g.min[1] + g.max[1]) / 2, (g.min[2] + g.max[2]) / 2);
                    this.fill.setMatrixAt(i, M);
                    this.fill.setColorAt(i, C.setRGB(g.col[0], g.col[1], g.col[2]));
                });
                this.fill.count = n;
                this.fill.instanceMatrix.needsUpdate = true;
                this.fill.instanceColor.needsUpdate = true;
                this.fillMat.opacity = p.boxFill * p.boxOpacity * 0.5;
            }
        }
    }

    /** A box's label: one of the set ones, or the template (BOX_TOKENS), in object units. */
    boxLabel(p, g) {
        const sz = [g.max[0] - g.min[0], g.max[1] - g.min[1], g.max[2] - g.min[2]];
        const dp = Math.max(0, Math.min(5, Math.round(p.boxLabelDecimals ?? 2)));
        const mid = (c) => ((g.min[c] + g.max[c]) / 2).toFixed(dp);
        const vals = {
            id: () => (g.id % 4096).toString(16).toUpperCase().padStart(3, '0'),
            depth: () => g.depth,
            nodes: () => g.count,
            w: () => sz[0].toFixed(dp),
            h: () => sz[1].toFixed(dp),
            d: () => sz[2].toFixed(dp),
            x: () => mid(0),
            y: () => mid(1),
            z: () => mid(2),
            vol: () => fmtNum(sz[0] * sz[1] * sz[2], dp),
            net: () => fmtNum(g.net || 0, dp),
            rnd: () => hash(p.seed, g.id, 11) % 1000,
        };
        const tpl = p.boxLabel === 'custom' ? String(p.boxLabelTemplate ?? '') : (BOX_TEMPLATES[p.boxLabel] || BOX_TEMPLATES.id);
        return tpl.replace(/\{(\w+)\}/g, (m, k) => (vals[k] ? String(vals[k]()) : m));
    }

    /** The glyphs box labels are set in: the text's, or a font of their own. */
    boxAtlasFor(p) {
        const own = p.boxLabelFont && p.boxLabelFont !== 'text';
        if (!own) { this.atlas.ensure(p); return this.atlas; }
        if (!this.boxAtlas) {
            this.boxAtlas = new GlyphAtlas();
            this.boxAtlas.onChange = () => this.stage.onDirty?.();
        }
        this.boxAtlas.ensure({
            glyphFont: p.boxLabelFont, glyphFontCustom: p.boxLabelFontCustom, glyphWeight: p.boxLabelWeight, glyphItalic: false,
        });
        return this.boxAtlas;
    }

    /** Over the frame: 2D boxes or corners, links, and labels, as the Blob Tracker draws them. */
    drawOverlay(ctx, info) {
        const p = this.p;
        if (!p || !p.boxOn || !this.boxList.length) return false;
        const flat = p.boxStyle !== 'wire';
        if (!flat && !p.boxLabels) return false;
        const { camera, width, height, root } = info;
        const u = width / Math.max(1, info.outW);
        const M = root.matrixWorld;
        const v = new THREE.Vector3();
        const rects = this.boxList.map((g) => {
            let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
            // A wire box's label hangs off one of its own corners: the top-left-most of those on screen.
            let ax = 0;
            let ay = 0;
            let best = Infinity;
            for (let k = 0; k < 8; k++) {
                v.set(k & 1 ? g.max[0] : g.min[0], k & 2 ? g.max[1] : g.min[1], k & 4 ? g.max[2] : g.min[2]).applyMatrix4(M).project(camera);
                if (v.z > 1 || v.z < -1) return null;
                const x = (v.x + 1) * 0.5 * width;
                const y = (1 - v.y) * 0.5 * height;
                x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
                const score = y + 0.35 * x;
                if (x >= 0 && x <= width && y >= 0 && y <= height && score < best) { best = score; ax = x; ay = y; }
            }
            return {
                x: x0, y: y0, w: x1 - x0, h: y1 - y0, g, anchor: best < Infinity ? [ax, ay] : null,
            };
        });
        const lw = Math.max(1, p.lineWidth * u);
        ctx.globalAlpha = p.boxOpacity;
        ctx.lineWidth = lw;
        ctx.lineJoin = 'miter';
        if (flat && p.boxLinks) {
            rects.forEach((r) => {
                if (!r || !r.g.link) return;
                let tx;
                let ty;
                if (r.g.link.box !== undefined) {
                    const o = rects[r.g.link.box];
                    if (!o) return;
                    tx = o.x + o.w / 2; ty = o.y + o.h / 2;
                } else {
                    v.fromArray(r.g.link.point).applyMatrix4(M).project(camera);
                    if (v.z > 1) return;
                    tx = (v.x + 1) * 0.5 * width; ty = (1 - v.y) * 0.5 * height;
                }
                ctx.strokeStyle = linearToCss(r.g.col);
                ctx.globalAlpha = p.boxOpacity * 0.6;
                ctx.beginPath();
                ctx.moveTo(r.x + r.w / 2, r.y + r.h / 2);
                ctx.lineTo(tx, ty);
                ctx.stroke();
            });
            ctx.globalAlpha = p.boxOpacity;
        }
        if (flat) {
            rects.forEach((r) => {
                if (!r) return;
                ctx.strokeStyle = linearToCss(r.g.col);
                ctx.beginPath();
                const {
                    x, y, w, h,
                } = r;
                if (p.boxStyle === 'corners') {
                    const cl = Math.max(5 * u, Math.min(w, h) * 0.26);
                    ctx.moveTo(x, y + cl); ctx.lineTo(x, y); ctx.lineTo(x + cl, y);
                    ctx.moveTo(x + w - cl, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + cl);
                    ctx.moveTo(x + w, y + h - cl); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - cl, y + h);
                    ctx.moveTo(x + cl, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - cl);
                } else {
                    ctx.rect(x, y, w, h);
                }
                ctx.stroke();
            });
        }
        if (p.boxLabels) {
            // As the Blob Tracker's: a pill per box (fill, outline, text), placed against it.
            const atlas = this.boxAtlasFor(p);
            const px = Math.max(4, p.boxLabelSize * u);
            const sp = p.boxLabelSpacing || 0;
            const padX = Math.max(0, p.boxLabelPadX ?? 4) * u;
            const padY = Math.max(0, p.boxLabelPadY ?? 2.5) * u;
            const gap = (p.boxLabelGap ?? 1) * u;
            const place = p.boxLabelPlace || 'auto';
            const pills = [];
            rects.forEach((r) => {
                if (!r) return;
                const label = this.boxLabel(p, r.g);
                if (!label) return;
                const bw = atlas.width(label, sp) * px + padX * 2;
                const bh = px * 1.1 + padY * 2;
                let lx;
                let ly;
                if (place === 'centre') {
                    lx = r.x + r.w / 2 - bw / 2;
                    ly = r.y + r.h / 2 - bh / 2;
                } else if (place === 'inside') {
                    lx = r.x + gap;
                    ly = r.y + gap;
                } else if (place === 'below') {
                    lx = r.x;
                    ly = r.y + r.h + gap;
                    if (ly + bh > height) ly = r.y - bh - gap;
                } else if (place === 'above' || flat) {
                    // On the drawn box's top-left corner.
                    lx = r.x;
                    ly = r.y - bh - gap;
                    if (ly < 0) ly = r.y + gap;
                } else {
                    // On the box's own corner (none on screen: no label, rather than one adrift).
                    if (!r.anchor) return;
                    const [cx, cy] = r.anchor;
                    ly = cy - bh - gap;
                    if (ly < 0) ly = cy + gap;
                    lx = cx + bw > width ? cx - bw : cx;
                }
                lx = Math.min(Math.max(0, lx), width - bw);
                pills.push({
                    r, label, lx, ly, bw, bh,
                });
            });
            const rad = Math.max(0, p.boxLabelRadius || 0) * u;
            const fillFixed = hexToLinear(p.boxLabelFill || '#2b4bdf');
            const textFixed = hexToLinear(p.boxLabelTextColor || '#ffffff');
            const glowPx = Math.max(0, p.boxLabelGlow || 0) * u;
            ctx.globalAlpha = 1;
            pills.forEach((pl) => {
                const fill = p.boxLabelFillMode === 'fixed' ? fillFixed : pl.r.g.col;
                pl.fill = fill;
                if (p.boxLabelBg === false || (p.boxLabelFillOpacity ?? 1) <= 0) return;
                ctx.fillStyle = linearToCss(fill, (p.boxLabelFillOpacity ?? 1) * p.boxOpacity);
                ctx.shadowBlur = glowPx;
                ctx.shadowColor = linearToCss(fill);
                roundedRectPath(ctx, pl.lx, pl.ly, pl.bw, pl.bh, Math.min(rad, pl.bh / 2));
                ctx.fill();
            });
            ctx.shadowBlur = 0;
            if (p.boxLabelOutline && (p.boxLabelOutlineWidth ?? 1) > 0) {
                const oc = hexToLinear(p.boxLabelOutlineColor || '#ffffff');
                ctx.strokeStyle = linearToCss(oc, (p.boxLabelOutlineOpacity ?? 0.85) * p.boxOpacity);
                ctx.lineWidth = Math.max(0.5, p.boxLabelOutlineWidth * u);
                ctx.beginPath();
                pills.forEach((pl) => roundedRectPath(ctx, pl.lx, pl.ly, pl.bw, pl.bh, Math.min(rad, pl.bh / 2), false));
                ctx.stroke();
            }
            const filled = p.boxLabelBg !== false && (p.boxLabelFillOpacity ?? 1) > 0.3;
            pills.forEach((pl) => {
                let tc;
                if (p.boxLabelTextMode === 'fixed') tc = textFixed;
                else if (p.boxLabelTextMode === 'box') tc = pl.r.g.col;
                else if (filled) tc = luma(pl.fill) > 0.35 ? [0.006, 0.006, 0.006] : [1, 1, 1];
                else tc = pl.r.g.col;
                ctx.globalAlpha = (p.boxLabelOpacity ?? 1) * p.boxOpacity;
                if (!filled && glowPx > 0) { ctx.shadowBlur = glowPx; ctx.shadowColor = linearToCss(tc); }
                atlas.drawText(ctx, pl.label, pl.lx + padX, pl.ly + padY, px, linearToCss(tc), sp);
                ctx.shadowBlur = 0;
            });
        }
        ctx.globalAlpha = 1;
        return true;
    }

    /**
     * The glow's light on the room (and the tree): the branches' at their
     * clusters, as much of each as has grown (the total the same however many
     * lights carry it), and the leaves' (a glowing leaf or wire) at the same
     * clusters, nearest each.
     */
    glowLights(p, t) {
        const room = Number.isFinite(p.roomGlow) ? p.roomGlow : 1;
        const K = Math.max(1, this.clusters || 0);
        const acc = Array.from({ length: K }, () => ({
            i: 0, x: 0, y: 0, z: 0, r: 0, g: 0, b: 0,
        }));
        const add = (k, x, y, z, c, intensity) => {
            const a = acc[k];
            a.i += intensity; a.x += x * intensity; a.y += y * intensity; a.z += z * intensity;
            a.r += c[0] * intensity; a.g += c[1] * intensity; a.b += c[2] * intensity;
        };
        // The branches'.
        if (p.emit > 0 && room > 0 && this.samples?.length && this.scheme) {
            const G = growAt(p, t);
            const part = Array.from({ length: K }, () => ({
                w: 0, x: 0, y: 0, z: 0, r: 0, g: 0, b: 0,
            }));
            const col = [0, 0, 0];
            this.samples.forEach((q) => {
                if (G < q.g || q.k === undefined) return;
                const w = q.w * Math.min(2, Math.max(0, 1 + p.emitRamp * (2 * q.dn - 1)));
                if (w <= 0) return;
                schemeColor(this.scheme, schemeS(this.scheme, q.dn, q.di, q.y, q.rnd), col);
                const a = part[q.k];
                a.w += w; a.x += q.x * w; a.y += q.y * w; a.z += q.z * w;
                a.r += col[0] * w; a.g += col[1] * w; a.b += col[2] * w;
            });
            part.forEach((a, k) => {
                if (a.w <= 0) return;
                const c = [a.r / a.w, a.g / a.w, a.b / a.w];
                const m = Math.max(c[0], c[1], c[2], 1e-4);
                add(k, a.x / a.w, a.y / a.w, a.z / a.w, c.map((v) => v / m), p.emit * room * 2.4 * (a.w / this.totalW) * m);
            });
        }
        // The leaves': each its share of their mean glow, at the nearest cluster.
        const leafRoom = Number.isFinite(p.leafLight) ? p.leafLight : 1;
        const lit = (this.leafList || []).filter((l) => l.light && (l.light[0] + l.light[1] + l.light[2]) > 0);
        if (leafRoom > 0 && lit.length) {
            const centers = this.centers?.length ? this.centers : [[0, 0, 0].map((_, c) => lit.reduce((s0, l) => s0 + l.pos[c], 0) / lit.length)];
            const all = (this.leafList || []).length || 1;
            lit.forEach((l) => {
                let k = 0;
                let bd = Infinity;
                centers.forEach((cc, i) => {
                    const d = (l.pos[0] - cc[0]) ** 2 + (l.pos[1] - cc[1]) ** 2 + (l.pos[2] - cc[2]) ** 2;
                    if (d < bd) { bd = d; k = i; }
                });
                const m = Math.max(l.light[0], l.light[1], l.light[2], 1e-4);
                add(Math.min(k, K - 1), l.pos[0], l.pos[1], l.pos[2], l.light.map((v) => v / m), leafRoom * 2.4 * (m / all));
            });
        }
        return acc.filter((a) => a.i > 0).map((a) => {
            const c = new THREE.Color(a.r / a.i, a.g / a.i, a.b / a.i);
            const m = Math.max(c.r, c.g, c.b, 1e-4);
            c.multiplyScalar(1 / m);
            return { pos: [a.x / a.i, a.y / a.i, a.z / a.i], color: c, intensity: a.i * m };
        });
    }

    setEnv(texture) {
        this.env = texture;
        [this.tubeMat, this.voxMat, this.leafMat].forEach((m) => {
            if (m.envMap !== texture) { m.envMap = texture; m.needsUpdate = true; }
        });
        [this.petalMat].forEach((m) => {
            if (m.envMap !== texture) { m.envMap = texture; m.needsUpdate = true; }
        });
        if (this.p) {
            if (this.p.branchMode === 'glass') setMeshGlass(this.tubeGlass, this.p, texture);
            if (this.p.branchMode === 'voxels' && this.p.voxelLook === 'glass') setMeshGlass(this.voxGlass, this.p, texture);
            if (this.leafGlassOn(this.p)) setMeshGlass(this.leafGlass, this.p, texture);
        }
    }

    /** Whether its leaves are glass (alone, or with a wire). */
    leafGlassOn(p) { return p.leafShape !== 'none' && !voxelBlossom(p) && (p.leafStyle === 'glass' || p.leafStyle === 'glasswire'); }

    hasGlass(p) { return p.branchMode === 'glass' || (p.branchMode === 'voxels' && p.voxelLook === 'glass') || this.leafGlassOn(p); }

    dispose() {
        this.tube.geometry.dispose();
        if (this.voxels) { this.voxels.geometry.dispose(); this.voxels.dispose(); }
        if (this.bloomVox) { this.bloomVox.geometry.dispose(); this.bloomVox.dispose(); }
        this.leafMeshes.forEach((m) => { m.geometry.dispose(); m.dispose(); });
        if (this.fill) { this.fill.geometry.dispose(); this.fill.dispose(); }
        this.lines.dispose();
        this.leafWire.dispose();
        this.boxLines.dispose();
        this.text.dispose();
        this.atlas.dispose();
        [this.tubeMat, this.tubeDepth, this.tubeDist, this.voxMat, this.voxDepth, this.voxDist, this.tubeGlass, this.voxGlass, this.leafMat, this.leafGlass, this.petalMat, this.fillMat].forEach((m) => m.dispose());
        this.petalGeo?.dispose();
        this.boxAtlas?.dispose();
        Object.values(this.pass).forEach((k) => { k.gbuffer.dispose(); k.depth.dispose(); });
    }

    /** Where it can be, in its object's space (the whole tree, with room for its leaves, text and sway): for a host fitting a shadow map to it. */
    bounds() {
        const box = new THREE.Box3();
        if (!this.tree || !this.p) return box;
        this.tree.nodes.forEach((n) => box.expandByPoint(new THREE.Vector3().fromArray(n.pos)));
        const p = this.p;
        const leaf = p.leafShape === 'blossom' ? p.leafSize * (p.petalLength + 0.3) * 1.6 : p.leafShape !== 'none' ? p.leafSize * 1.5 : 0;
        const text = p.textOn ? p.textSize * 2 + Math.hypot(p.textOffsetX || 0, p.textOffset || 0, p.textOffsetZ || 0) : 0;
        box.expandByScalar(Math.max(p.radius, leaf, text) + p.sway + 0.02);
        return box;
    }
}
