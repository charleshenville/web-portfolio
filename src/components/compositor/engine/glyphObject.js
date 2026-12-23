// Glyphs in the scene: a bitmap (model/glyphs.js) made of voxels, one per
// filled cell, Depth layers deep. Two objects share this:
//
//   glyph        one glyph (from the library), text in any font (each line
//                rasterised to cells: engine/glyphRaster.js) or text typed in
//                a bitmap font set
//   glyphSwarm   many glyphs placed through a box, a sphere or a depth
//                take's real scene (its points across the whole take,
//                DepthRig.sampleTake), how many where by a Density curve from
//                near to far (and how big by a Size curve)
//
// Every voxel is an instance of one small geometry (a cube rounded by
// Radius, from sharp to a sphere; a sphere; the platonic solids; a flat
// square or disc, in the glyph's plane or facing the camera). Its place,
// turn and size are worked out on the CPU each frame from the resolved
// parameters and the timeline's time only (Reveal, Ripple, Scatter, Spin,
// the flow field), so the preview and an export agree, and every material
// three has (lit, flat, normals, the compositor's glass, the shadow and
// G-buffer passes) draws them as they are with nothing patched but the
// glow. A glyph that doesn't move is written once, when it changes.
//
// The flow field is engine/flowField.js's curled waves, evaluated here on
// the CPU: it can move the voxels (or a swarm's glyphs, swaying about their
// place or streaming off and re-forming), and, each on its own amount,
// swell and shrink them, turn them and shift their colour.
//
// Spin turns a glyph as a whole (a swarm: each glyph; text: as a whole, or
// each letter or line on its own) about its own axes, by how far each rate
// has carried it by now (model/spin.js integralsAt: a linked rate eases), a
// rock and a tumble on top, about a pivot in it. A whole glyph turns on a
// node between its group and the mesh, so turning alone writes nothing;
// letters, lines and a swarm's glyphs are turned voxel by voxel.

import * as THREE from 'three';
import { VoxelMesh, FACING_SHAPES as FACING } from './surfaceLook';
import { makeFieldUniforms } from './flowField';
import { glowLevel } from './emission';
import { seenOver } from './surfaceFit';
import { integralsAt } from '../model/spin';
import { gradientT, schemeAt, stopCount } from '../model/gradient';
import { GLYPH_SPIN_RATES } from '../model/schema';
import {
    cellsOf, layoutBitmapText, rowsToBits, revealRank, hash01, rng, curveTable, tableAt, DEFAULT_GLYPH,
} from '../model/glyphs';
import {
    rasterText, rasterSet, fontReady, fontString,
} from './glyphRaster';

export { VOXEL_SHAPES } from '../model/glyphs';
export { roundedBox, voxelGeometry } from './surfaceLook';

const D2R = Math.PI / 180;
const TAU = Math.PI * 2;
export const MAX_VOXELS = 400000;
const EMIT_MAX = 3000;
const GLYPH_LIGHTS = 40; // a swarm of up to this many lights glyph by glyph; past it, in clusters

// ---- The flow field, on the CPU (flowField.js's waves) ----------------------------------

class Field {
    constructor(seed = 7) {
        const u = makeFieldUniforms(seed);
        this.K = u.uFK.value.map((k) => [k.x, k.y, k.z]);
        this.C = u.uFC.value.map((c) => [c.x, c.y, c.z]);
        this.PW = u.uFPW.value.map((w) => [w.x, w.y]);
        this.out = [0, 0, 0];
    }

    /** The field at (x, y, z) at time t, into this.out (about unit size on average). */
    at(x, y, z, t) {
        let vx = 0;
        let vy = 0;
        let vz = 0;
        const { K, C, PW } = this;
        for (let i = 0; i < K.length; i++) {
            const k = K[i];
            const c = Math.cos(k[0] * x + k[1] * y + k[2] * z + PW[i][0] + PW[i][1] * t);
            vx += c * C[i][0];
            vy += c * C[i][1];
            vz += c * C[i][2];
        }
        const o = this.out;
        o[0] = vx;
        o[1] = vy;
        o[2] = vz;
        return o;
    }
}

// ---- Small maths, written straight into the instance arrays -----------------------------

/** Instance matrix at a[o..o+15]: at (px, py, pz), turned by q, scaled s (or sx, sy, sz). */
function writeTRS(a, o, px, py, pz, q, sx, sy, sz) {
    const [x, y, z, w] = q;
    const x2 = x + x; const y2 = y + y; const z2 = z + z;
    const xx = x * x2; const xy = x * y2; const xz = x * z2;
    const yy = y * y2; const yz = y * z2; const zz = z * z2;
    const wx = w * x2; const wy = w * y2; const wz = w * z2;
    a[o] = (1 - (yy + zz)) * sx; a[o + 1] = (xy + wz) * sx; a[o + 2] = (xz - wy) * sx; a[o + 3] = 0;
    a[o + 4] = (xy - wz) * sy; a[o + 5] = (1 - (xx + zz)) * sy; a[o + 6] = (yz + wx) * sy; a[o + 7] = 0;
    a[o + 8] = (xz + wy) * sz; a[o + 9] = (yz - wx) * sz; a[o + 10] = (1 - (xx + yy)) * sz; a[o + 11] = 0;
    a[o + 12] = px; a[o + 13] = py; a[o + 14] = pz; a[o + 15] = 1;
}

const qMul = (a, b, out) => {
    const [ax, ay, az, aw] = a;
    const [bx, by, bz, bw] = b;
    out[0] = ax * bw + aw * bx + ay * bz - az * by;
    out[1] = ay * bw + aw * by + az * bx - ax * bz;
    out[2] = az * bw + aw * bz + ax * by - ay * bx;
    out[3] = aw * bw - ax * bx - ay * by - az * bz;
    return out;
};
const qAxis = (x, y, z, ang, out) => {
    const l = Math.hypot(x, y, z) || 1;
    const s = Math.sin(ang / 2) / l;
    out[0] = x * s; out[1] = y * s; out[2] = z * s; out[3] = Math.cos(ang / 2);
    return out;
};
/** v turned by q, into out. */
const qRot = (q, x, y, z, out) => {
    const [qx, qy, qz, qw] = q;
    const ix = qw * x + qy * z - qz * y;
    const iy = qw * y + qz * x - qx * z;
    const iz = qw * z + qx * y - qy * x;
    const iw = -qx * x - qy * y - qz * z;
    out[0] = ix * qw + iw * -qx + iy * -qz - iz * -qy;
    out[1] = iy * qw + iw * -qy + iz * -qx - ix * -qz;
    out[2] = iz * qw + iw * -qz + ix * -qy - iy * -qx;
    return out;
};
/** A unit direction from two numbers 0..1. */
const sphereDir = (u, v, out) => {
    const z = u * 2 - 1;
    const a = v * TAU;
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    out[0] = s * Math.cos(a); out[1] = s * Math.sin(a); out[2] = z;
    return out;
};
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const fin = (v, d) => (Number.isFinite(v) ? v : d);
const ID_Q = [0, 0, 0, 1];

// ---- Spin ---------------------------------------------------------------------------

const ROCK_AXES = { face: [0, 0, 1], up: [0, 1, 0], width: [1, 0, 0] };
const VOXEL_AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
// Every key of the Spin group: for a whole glyph they only turn its node.
const SPIN_KEYS = new Set([...GLYPH_SPIN_RATES, 'rockAmt', 'rockAxis', 'pivot', 'spinStep', 'spinVar', 'spinBoth', 'spinStart', 'spinStagger']);

/** An angle (degrees) ticking round S degrees at a time, each tick eased over the last 30% of it. */
const stepped = (a, S) => {
    if (!(S > 0)) return a;
    const x = a / S;
    const n = Math.floor(x);
    return S * (n + smooth((x - n - 0.7) / 0.3));
};

/**
 * The spin's settings from the resolved params (and the object's links):
 * which rates turn it (a linked one does, even at 0 for now), the step, the
 * rock, and the pivot. null when nothing turns it.
 */
function spinSettings(obj, p) {
    const on = (k) => !!fin(p[k], 0) || !!obj?.links?.[k];
    const flags = [on('spinRate'), on('turnRate'), on('tiltRate'), on('tumbleRate'), on('rockAmt')];
    if (!flags.some(Boolean)) return null;
    return {
        on: flags,
        step: Math.max(0, fin(p.spinStep, 0)),
        rockAmt: fin(p.rockAmt, 0),
        rockAxis: ROCK_AXES[p.rockAxis] || ROCK_AXES.face,
        pivot: p.pivot || 'middle',
        vary: Math.max(0, Math.min(1, fin(p.spinVar, 0))),
        both: !!p.spinBoth,
        start: p.spinStart || 'random',
        stagger: fin(p.spinStagger, 180),
    };
}

const SQ = [0, 0, 0, 1];
/**
 * The turn into out: turn (about up) · tilt (about width) · spin (about the
 * face) · rock · tumble, each from its integral I (degrees; the rock's in
 * swings) times k, plus its phase ph[0..4] (degrees).
 */
function spinTurn(I, k, ph, sp, tdir, out) {
    out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1;
    const { on } = sp;
    if (on[1]) qMul(out, qAxis(0, 1, 0, stepped(I[1] * k + ph[1], sp.step) * D2R, SQ), out);
    if (on[2]) qMul(out, qAxis(1, 0, 0, stepped(I[2] * k + ph[2], sp.step) * D2R, SQ), out);
    if (on[0]) qMul(out, qAxis(0, 0, 1, stepped(I[0] * k + ph[0], sp.step) * D2R, SQ), out);
    if (on[4] && sp.rockAmt) {
        const a = sp.rockAmt * Math.sin(TAU * I[4] * k + ph[4] * D2R);
        const [ax, ay, az] = sp.rockAxis;
        qMul(out, qAxis(ax, ay, az, a * D2R, SQ), out);
    }
    if (on[3]) qMul(out, qAxis(tdir[0], tdir[1], tdir[2], (I[3] * k + ph[3]) * D2R, SQ), out);
    return out;
}

/** Where in a box (cell units, x0..x1 across, y0..y1 up, its depth's middle zm) it turns about, into out. */
function pivotIn(pivot, x0, x1, y0, y1, zm, out) {
    out[0] = pivot === 'left' ? x0 : pivot === 'right' ? x1 : (x0 + x1) / 2;
    out[1] = pivot === 'bottom' ? y0 : pivot === 'top' ? y1 : (y0 + y1) / 2;
    out[2] = zm;
    return out;
}

/**
 * One of many's speed (k: faster, slower, backwards) and phases (degrees)
 * from Speeds vary, Some the other way and Start angles; u is where it is
 * along the wave (0..1) and key its own random.
 */
function eachSpin(sp, key, seed, u, ph) {
    let k = 1 + sp.vary * (2 * hash01(key, seed + 201) - 1);
    if (sp.both && hash01(key, seed + 203) < 0.5) k = -k;
    for (let a = 0; a < 5; a++) {
        ph[a] = sp.start === 'random' ? 360 * hash01(key, seed + 211 + a * 2)
            : sp.start === 'together' ? 0 : sp.stagger * u;
    }
    return k;
}

// What changing doesn't make it written again: where it is (the group's), and how it's lit.
const PLACE_KEYS = new Set([
    'posX', 'posY', 'posZ', 'rotX', 'rotY', 'rotZ', 'scale', 'stretchX', 'stretchY', 'stretchZ',
    'xfMoveX', 'xfMoveY', 'xfMoveZ', 'xfTurn', 'xfTilt', 'xfSpin', 'xfScale', 'visible', 'opacity', 'depthLayer', 'matteHold',
    'shading', 'roughness', 'metalness', 'specular', 'clearcoat', 'reflect', 'glow', 'castShadow', 'receiveShadow',
    'emitOn', 'emitIntensity', 'emitReach', 'emitFalloff', 'emitColorMode', 'emitColor', 'emitOnHidden',
    'emitFrom', 'emitTint', 'emitSelf', 'emitShadows', 'emitSoft',
]);
const sameParams = (a, b, skip = null) => {
    if (!a || !b) return false;
    for (const k in a) if (!PLACE_KEYS.has(k) && !skip?.has(k) && a[k] !== b[k]) return false;
    for (const k in b) if (!PLACE_KEYS.has(k) && !skip?.has(k) && !(k in a)) return false;
    return true;
};

/**
 * A glyph's filled cells, ready to place: offsets from its middle in cells
 * (y up). Text's also knows each cell's letter and line (`parts`: its
 * letter map and line of each row), for spinning them one by one.
 */
function prepGlyph(g, parts = null) {
    const cells = cellsOf(g);
    const n = cells.length;
    const xs = new Float32Array(n);
    const ys = new Float32Array(n);
    const ix = new Uint16Array(n);
    const iy = new Uint16Array(n);
    const letter = parts?.letter ? new Int32Array(n) : null;
    const line = parts?.lineOfRow ? new Int32Array(n) : null;
    cells.forEach(([x, y], i) => {
        xs[i] = x - (g.w - 1) / 2;
        ys[i] = (g.h - 1) / 2 - y;
        ix[i] = x;
        iy[i] = y;
        if (letter) letter[i] = parts.letter[y * g.w + x];
        if (line) line[i] = parts.lineOfRow[y];
    });
    return {
        n, xs, ys, ix, iy, w: g.w, h: g.h, letter, line, partsBy: {},
    };
}

/**
 * Its letters or lines as parts: each cell's part (pid), how many, and each
 * one's box (cell units) and where it is across and up (0..1), worked out once.
 */
function partsOf(G, by) {
    if (G.partsBy[by]) return G.partsBy[by];
    const src = by === 'line' ? G.line : G.letter;
    const pid = new Int32Array(G.n);
    const ids = new Map();
    for (let c = 0; c < G.n; c++) {
        let id = src ? src[c] : 0;
        if (id < 0 && G.line) id = by === 'line' ? 0 : -1 - G.line[c]; // a stray cell: with its line
        if (!ids.has(id)) ids.set(id, ids.size);
        pid[c] = ids.get(id);
    }
    const count = Math.max(1, ids.size);
    const box = new Float32Array(count * 4).fill(NaN);
    for (let c = 0; c < G.n; c++) {
        const j = pid[c] * 4;
        const x = G.xs[c];
        const y = G.ys[c];
        if (!(box[j] <= x - 0.5)) box[j] = x - 0.5;
        if (!(box[j + 1] >= x + 0.5)) box[j + 1] = x + 0.5;
        if (!(box[j + 2] <= y - 0.5)) box[j + 2] = y - 0.5;
        if (!(box[j + 3] >= y + 0.5)) box[j + 3] = y + 0.5;
    }
    const ua = new Float32Array(count);
    const uu = new Float32Array(count);
    for (let j = 0; j < count; j++) {
        ua[j] = Math.max(0, Math.min(1, ((box[j * 4] + box[j * 4 + 1]) / 2 + G.w / 2) / Math.max(1, G.w)));
        uu[j] = Math.max(0, Math.min(1, ((box[j * 4 + 2] + box[j * 4 + 3]) / 2 + G.h / 2) / Math.max(1, G.h)));
    }
    G.partsBy[by] = {
        pid, count, box, ua, uu,
    };
    return G.partsBy[by];
}

const fromBits = ({ w, h, bits }) => ({ w, h, rows: Array.from({ length: h }, (_, y) => Array.from(bits.subarray(y * w, y * w + w)).join('')) });

export default class GlyphAdapter {
    constructor(obj, parent, ctx = {}) {
        this.ctx = ctx;
        this.swarm = obj.type === 'glyphSwarm';
        this.group = new THREE.Group();
        this.object = this.group;
        this.group.userData.objectId = obj.id;
        parent.add(this.group);
        // A whole glyph's spin: turned about its pivot, between the group and the mesh.
        this.spinNode = new THREE.Group();
        this.group.add(this.spinNode);
        this.spinI = [0, 0, 0, 0, 0];
        this.spin = null;
        // What the sun reads to decide whether this casts.
        this.model = { op: { castShadow: false, hideBehindScan: false } };
        // Its voxels, and their look (engine/surfaceLook.js, shared with curves drawn as voxels or tubes).
        this.vox = new VoxelMesh(this.spinNode, obj.id);
        this.field = new Field(7);
        this.colA = new THREE.Color();
        this.colB = new THREE.Color();
        this.colT = new THREE.Color();
        this.camQ = new THREE.Quaternion();
        this.camP = new THREE.Vector3();
        this.tmpQ = new THREE.Quaternion();
        this.moveQ = new THREE.Quaternion();
        this.moveE = new THREE.Euler();
        this.op = {};
        this.stats = { voxels: 0, glyphs: 0, capped: false };
        this.emitPos = new Float32Array(EMIT_MAX * 3);
        this.emitCol = new Float32Array(EMIT_MAX * 3);
        this.emitRest = new Float32Array(EMIT_MAX * 3); // where each sample's voxel (a swarm: its glyph) rests
        this.restBase = null; // all of those places, for grouping the samples into lights
        this.emitN = 0;
        this.v0 = new THREE.Vector3();
        this.v1 = new THREE.Vector3();
        this.invNode = new THREE.Matrix4();
        this.texts = new Map(); // text rasterised, by its settings
        this.fontsAsked = new Set();
    }

    get mesh() { return this.vox.mesh; }

    get cap() { return this.vox.cap; }

    setLook(p, f) {
        this.model.op.castShadow = this.vox.setLook(p, f) && p.visible !== false;
    }

    /** The instanced mesh, big enough for `n` voxels (made again only to grow). */
    ensureMesh(n, geo) {
        if (this.vox.ensure(n, geo)) this.written = null;
    }

    geometryFor(p, voxels) { return this.vox.geometryFor(p, voxels); }

    // ---- What it draws ----------------------------------------------------------------

    /** Text in a font, rasterised (once per setting: a font still loading is tried again when it has). */
    textBits(p) {
        const key = [p.text, fontString(p, 10), p.textRows, p.threshold, p.textSpacing, p.lineGap, p.align].join('|');
        let got = this.texts.get(key);
        if (got) return got;
        const fk = fontString(p, 64);
        if (!this.fontsAsked.has(fk)) {
            this.fontsAsked.add(fk);
            fontReady(p).then(() => {
                if (this.disposed) return;
                this.texts.clear();
                this.glyphKey = null;
                this.ctx.changed?.();
            });
        }
        got = rasterText(p.text, p, {
            rows: fin(p.textRows, 12), threshold: fin(p.threshold, 0.45), spacing: fin(p.textSpacing, 0), lineGap: fin(p.lineGap, 1), align: p.align || 'center',
        });
        if (this.texts.size > 24) this.texts.clear();
        this.texts.set(key, got);
        return got;
    }

    /** The glyphs it draws (one for a Glyph; a swarm's list), prepared. */
    glyphsOf(p) {
        const key = this.swarm
            ? [p.glyphFrom, p.glyphs, p.chars, fontString(p, 10), p.textRows, p.threshold].map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)).join('|')
            : [p.source, p.glyph, p.glyphSet, p.text, fontString(p, 10), p.textRows, p.threshold, p.textSpacing, p.setSpacing, p.lineGap, p.align, p.mono]
                .map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)).join('|');
        if (key === this.glyphKey && this.prepped) return this.prepped;
        this.glyphKey = key;
        let list;
        if (this.swarm) {
            if (p.glyphFrom === 'font') {
                const fk = fontString(p, 64);
                if (!this.fontsAsked.has(fk)) {
                    this.fontsAsked.add(fk);
                    fontReady(p).then(() => { if (!this.disposed) { this.glyphKey = null; this.ctx.changed?.(); } });
                }
                list = rasterSet(p.chars || 'ABC', p, { rows: fin(p.textRows, 12), threshold: fin(p.threshold, 0.45) }).map(fromBits);
            } else {
                list = (Array.isArray(p.glyphs) ? p.glyphs : []).filter((g) => g && g.rows);
            }
            if (!list.length) list = [DEFAULT_GLYPH];
        } else if (p.source === 'text' || p.source === 'set') {
            const t = p.source === 'text' ? this.textBits(p) : layoutBitmapText(p.text, p.glyphSet, {
                spacing: Math.round(fin(p.setSpacing, 1)), lineGap: fin(p.lineGap, 1), align: p.align || 'center', mono: !!p.mono,
            });
            this.prepped = [t.w ? prepGlyph(fromBits(t), t) : prepGlyph(DEFAULT_GLYPH)];
            this.written = null;
            return this.prepped;
        } else {
            list = [p.glyph && p.glyph.rows ? p.glyph : DEFAULT_GLYPH];
        }
        this.prepped = list.map((g) => prepGlyph(g));
        this.written = null;
        return this.prepped;
    }

    // ---- Each frame -------------------------------------------------------------------

    sync(obj, p, f) {
        this.op = p;
        this.group.userData.objectId = obj.id;
        const mv = (k, d) => fin(p[k], d);
        const g = this.group;
        const placed = !(this.swarm && p.source === 'depth');
        if (placed) {
            g.position.set(mv('posX', 0) + mv('xfMoveX', 0), mv('posY', 0) + mv('xfMoveY', 0), mv('posZ', 0) + mv('xfMoveZ', 0));
            g.rotation.set(mv('rotX', 0) * D2R, mv('rotY', 0) * D2R, mv('rotZ', 0) * D2R);
            if (mv('xfTilt', 0) || mv('xfTurn', 0) || mv('xfSpin', 0)) {
                g.quaternion.multiply(this.moveQ.setFromEuler(this.moveE.set(mv('xfTilt', 0) * D2R, mv('xfTurn', 0) * D2R, mv('xfSpin', 0) * D2R, 'YXZ')));
            }
            g.scale.setScalar(Math.max(1e-4, mv('scale', 1) * Math.max(1e-3, mv('xfScale', 1))));
            // Turned square on to the camera, whatever its Rot (its Move's turn still on top).
            if (!this.swarm && p.faceCamera && f?.camera && g.parent) {
                g.parent.updateWorldMatrix(true, false);
                f.camera.updateMatrixWorld();
                g.quaternion.copy(g.parent.getWorldQuaternion(this.tmpQ).invert().multiply(f.camera.getWorldQuaternion(new THREE.Quaternion())));
                if (mv('xfTilt', 0) || mv('xfTurn', 0) || mv('xfSpin', 0)) g.quaternion.multiply(this.moveQ);
            }
        } else {
            // On the take's real scene: where its points are, in the scene's own frame.
            g.position.set(0, 0, 0);
            g.quaternion.identity();
            g.scale.setScalar(1);
        }
        g.visible = p.visible !== false;
        if (!g.visible) { this.model.op.castShadow = false; return; }

        const glyphs = this.glyphsOf(p);
        const L = Math.max(1, Math.min(64, Math.round(fin(p.layers, 1))));
        const t = fin(f?.time, 0);

        // How far its spin has carried it by now (linked rates integrated, so they ease).
        this.obj = obj;
        this.spin = spinSettings(obj, p);
        if (this.spin) {
            const I = integralsAt(obj, GLYPH_SPIN_RATES, t, f?.frame?.project, f?.frame?.analysis);
            for (let i = 0; i < 5; i++) this.spinI[i] = fin(I[i], 0);
        }
        this.placeSpinNode(p, glyphs[0], L);

        // The camera, as the voxels see it (for what faces it): through the spin node.
        const node = this.spinNode;
        node.updateWorldMatrix(true, false);
        if (f?.camera) {
            f.camera.updateMatrixWorld();
            const inv = this.tmpQ.setFromRotationMatrix(new THREE.Matrix4().extractRotation(node.matrixWorld)).invert();
            this.camQ.setFromRotationMatrix(new THREE.Matrix4().extractRotation(f.camera.matrixWorld)).premultiply(inv);
            this.camP.setFromMatrixPosition(f.camera.matrixWorld);
            node.worldToLocal(this.camP);
        }

        let need;
        if (this.swarm) {
            const inst = this.instances(p);
            const maxCells = Math.max(1, ...glyphs.map((x) => x.n));
            const per = maxCells * L;
            const shown = inst ? Math.min(inst.count, Math.floor(MAX_VOXELS / per)) : 0;
            this.stats.capped = !!inst && shown < inst.count;
            this.stats.glyphs = shown;
            need = shown * per;
            this.ensureMesh(need, this.geometryFor(p, need));
            this.setLook(p, f);
            // Kept in front of the real surfaces it is among, which move against it (Engine.placeOnSurface).
            const fronts = p.keepFront !== false ? this.frontsOf(f) : null;
            if (this.animated(p) || fronts || this.hadFronts || !sameParams(this.written, p) || this.written?.inst !== inst) {
                this.hadFronts = !!fronts;
                this.writeSwarm(p, glyphs, inst, shown, L, t, fronts);
                this.written = { ...p, inst };
            }
        } else {
            const cells = glyphs[0].n * L;
            need = Math.min(cells, MAX_VOXELS);
            this.stats.capped = cells > MAX_VOXELS;
            this.stats.glyphs = 1;
            this.ensureMesh(need, this.geometryFor(p, need));
            this.setLook(p, f);
            const whole = this.spinMode(p) === 'whole';
            if (this.animated(p) || !sameParams(this.written, p, whole ? SPIN_KEYS : null)) {
                this.writeGlyph(p, glyphs[0], L, t);
                this.written = { ...p };
            }
        }
    }

    /** How a Glyph spins: as a whole, or (text) each letter or line. A swarm's glyphs each spin. */
    spinMode(p) {
        if (this.swarm) return 'each';
        if (p.source !== 'text' && p.source !== 'set') return 'whole';
        return p.spinEach === 'letter' || p.spinEach === 'line' ? p.spinEach : 'whole';
    }

    /** Its layers' middle, in cells (what a pivot turns about in depth). */
    layerMid(p, L) {
        const gap = Math.max(0, fin(p.layerGap, 1));
        const grow = p.layersGo || 'back';
        return grow === 'front' ? ((L - 1) / 2) * gap : grow === 'both' ? 0 : (-(L - 1) / 2) * gap;
    }

    /** A whole glyph's spin, on the node: about its pivot (the node at the pivot, the mesh back from it). */
    placeSpinNode(p, G, L) {
        const node = this.spinNode;
        const sp = this.spin;
        if (this.swarm || !sp || this.spinMode(p) !== 'whole' || !G) {
            node.position.set(0, 0, 0);
            node.quaternion.identity();
            this.vox.setOffset(0, 0, 0);
            return;
        }
        const pitch = Math.max(1e-5, fin(p.pitch, 0.05));
        const seed = Math.round(fin(p.seed, 0));
        const P = pivotIn(sp.pivot, -G.w / 2, G.w / 2, -G.h / 2, G.h / 2, this.layerMid(p, L), [0, 0, 0]);
        const tdir = sphereDir(hash01(1, seed + 71), hash01(2, seed + 73), [0, 0, 0]);
        const q = spinTurn(this.spinI, 1, [0, 0, 0, 0, 0], sp, tdir, [0, 0, 0, 1]);
        node.position.set(P[0] * pitch, P[1] * pitch, P[2] * pitch);
        node.quaternion.set(q[0], q[1], q[2], q[3]);
        this.vox.setOffset(-P[0] * pitch, -P[1] * pitch, -P[2] * pitch);
    }

    /**
     * Each letter's (or line's) turn and pivot now: { pid, q (4 a part),
     * pv (3 a part, cells) }, from the Spin settings (their speeds, phases
     * and the wave across or up the text).
     */
    partTurns(p, G, by, L) {
        const sp = this.spin;
        const parts = partsOf(G, by);
        const { count, box } = parts;
        if (!this.partQ || this.partQ.length < count * 4) {
            this.partQ = new Float32Array(count * 4);
            this.partV = new Float32Array(count * 3);
        }
        const seed = Math.round(fin(p.seed, 0));
        const zm = this.layerMid(p, L);
        const ph = [0, 0, 0, 0, 0];
        const q = [0, 0, 0, 1];
        const pv = [0, 0, 0];
        const tdir = [0, 0, 0];
        for (let j = 0; j < count; j++) {
            const u = sp.start === 'up' ? parts.uu[j] : parts.ua[j];
            const k = eachSpin(sp, j, seed, u, ph);
            sphereDir(hash01(j, seed + 71), hash01(j, seed + 73), tdir);
            spinTurn(this.spinI, k, ph, sp, tdir, q);
            this.partQ.set(q, j * 4);
            pivotIn(sp.pivot, box[j * 4], box[j * 4 + 1], box[j * 4 + 2], box[j * 4 + 3], zm, pv);
            this.partV.set(pv, j * 3);
        }
        return { pid: parts.pid, q: this.partQ, pv: this.partV };
    }

    /** Whether anything about it moves with time (else it is written only when it changes). */
    animated(p) {
        const flow = !!p.flowOn && (fin(p.flowMove, 0) || fin(p.flowFill, 0) || fin(p.flowTurn, 0) || fin(p.flowColor, 0) || (this.swarm && p.flowMode === 'stream'));
        if (flow || fin(p.voxelSpin, 0) || FACING.has(p.voxelShape)) return true;
        if (fin(p.rippleAmt, 0) && fin(p.rippleSpeed, 0)) return true;
        if (this.swarm && (p.orient === 'camera' || p.orient === 'upright' || fin(p.glyphRate, 0))) return true;
        // Spinning letters, lines or a swarm's glyphs (a whole glyph turns on its node).
        if (this.spin && this.spinMode(p) !== 'whole') return true;
        return false;
    }

    /** A voxel's colour (linear) into out, for colour mode at u (0..1 along its gradient). */
    colourAt(p, u, out) {
        if (p.colorMode === 'gradient' || p.colorMode === 'random' || p.colorMode === 'depth') return schemeAt(this.scheme, u, out);
        return out.copy(this.colA);
    }

    /** Its colour scheme (A, the middle ones, B) for this write. */
    setScheme(p) {
        const n = stopCount(p);
        const mids = this.mids || (this.mids = [new THREE.Color(), new THREE.Color()]);
        this.scheme = [this.colA, ...(n >= 3 ? [mids[0].set(p.colorMidA || '#ffffff')] : []), ...(n >= 4 ? [mids[1].set(p.colorMidB || '#ffffff')] : []), this.colB];
    }

    // ---- One glyph ----------------------------------------------------------------------

    /** A glyph's voxels' places (at most EMIT_MAX of them, evenly), made again only when they change. */
    glyphBase(p, G, L, pitch, zOf) {
        const key = [this.glyphKey, pitch, L, p.layersGo, p.layerGap].join('|');
        if (this.baseKey === key && this.restBase) return;
        this.baseKey = key;
        const total = G.n * L;
        const every = Math.max(1, Math.ceil(total / EMIT_MAX));
        const base = new Float32Array(Math.ceil(total / every) * 3);
        let b = 0;
        for (let o = 0; o < total; o += every) {
            const c = Math.floor(o / L);
            base[b++] = G.xs[c] * pitch;
            base[b++] = G.ys[c] * pitch;
            base[b++] = zOf(o % L) * pitch;
        }
        this.restBase = base.subarray(0, b);
    }

    writeGlyph(p, G, L, t) {
        const mesh = this.mesh;
        const M = mesh.instanceMatrix.array;
        const C = mesh.instanceColor.array;
        const pitch = Math.max(1e-5, fin(p.pitch, 0.05));
        const fill = Math.max(0, fin(p.fill, 0.9));
        const gap = Math.max(0, fin(p.layerGap, 1));
        const grow = p.layersGo || 'back';
        const zOf = (l) => (grow === 'front' ? l : grow === 'both' ? l - (L - 1) / 2 : -l) * gap;
        this.glyphBase(p, G, L, pitch, zOf);
        const reveal = Math.max(0, Math.min(1, fin(p.reveal, 1)));
        const soft = Math.max(0, Math.min(1, fin(p.revealSoft, 0.15)));
        const order = p.revealOrder || 'random';
        const seed = Math.round(fin(p.seed, 0));
        const rAmt = fin(p.rippleAmt, 0);
        const rLen = Math.max(0.1, fin(p.rippleLen, 8));
        const rSpeed = fin(p.rippleSpeed, 1);
        const rDir = p.rippleDir || 'across';
        const scatter = fin(p.scatter, 0) * Math.max(G.w, G.h);
        const spin = fin(p.voxelSpin, 0) * D2R;
        const vAxis = VOXEL_AXES[p.voxelSpinAxis] || null;
        const vTogether = !!p.voxelSpinTogether;
        // Letters or lines spinning each on its own.
        const by = this.spinMode(p);
        const parts = this.spin && by !== 'whole' ? this.partTurns(p, G, by, L) : null;
        const qP = [0, 0, 0, 1];
        const pr = [0, 0, 0];
        const qV = [0, 0, 0, 1];
        const flowOn = !!p.flowOn;
        const fScale = Math.max(0.05, fin(p.flowScale, 6));
        const fChange = fin(p.flowChange, 0.4);
        const fMove = fin(p.flowMove, 0);
        const fFill = fin(p.flowFill, 0);
        const fTurn = fin(p.flowTurn, 0);
        const fCol = fin(p.flowColor, 0);
        const fade = Math.max(0, Math.min(1, fin(p.layerFade, 0)));
        const facing = FACING.has(p.voxelShape);
        const camQ = [this.camQ.x, this.camQ.y, this.camQ.z, this.camQ.w];
        this.colA.set(p.color || '#ffffff');
        this.colB.set(p.colorB || '#ff4fa3');
        this.setScheme(p);
        const mode = p.colorMode || 'solid';
        const qS = [0, 0, 0, 1];
        const qA = [0, 0, 0, 1];
        const qT = [0, 0, 0, 1];
        const qU = [0, 0, 0, 1];
        const dir = [0, 0, 0];
        const col = this.colT;
        const emitEvery = Math.max(1, Math.ceil((G.n * L) / EMIT_MAX));
        let en = 0;
        let o = 0;
        for (let c = 0; c < G.n && o < this.cap; c++) {
            const cx = G.xs[c];
            const cy = G.ys[c];
            for (let l = 0; l < L && o < this.cap; l++) {
                const key = c * 64 + l;
                const cz = zOf(l);
                const rank = revealRank(order, G.ix[c], G.iy[c], l, G.w, G.h, L, key, seed);
                const a = soft > 0 ? smooth((reveal * (1 + soft) - rank) / soft) : (reveal > rank ? 1 : 0);
                let s = fill * a;
                let px = cx;
                let py = cy;
                let pz = cz;
                if (rAmt) {
                    const u = rDir === 'up' ? cy : rDir === 'out' ? Math.hypot(cx, cy) : rDir === 'depth' ? -cz : cx;
                    s *= Math.max(0, 1 - rAmt * (0.5 + 0.5 * Math.sin(TAU * (u / rLen - rSpeed * t))));
                }
                let rq = ID_Q;
                if (scatter) {
                    sphereDir(hash01(key, seed + 3), hash01(key, seed + 5), dir);
                    // Mostly outward from the middle, each its own way.
                    const ol = Math.hypot(cx, cy, cz) || 1;
                    const k = scatter * (0.4 + 0.6 * hash01(key, seed + 7));
                    px += (dir[0] * 0.6 + (cx / ol) * 0.8) * k;
                    py += (dir[1] * 0.6 + (cy / ol) * 0.8) * k;
                    pz += (dir[2] * 0.6 + (cz / ol) * 0.8) * k;
                    rq = qAxis(dir[1], dir[2], dir[0], fin(p.scatter, 0) * TAU * hash01(key, seed + 9), qS);
                }
                let u = 0;
                if (mode === 'gradient') {
                    const ax = p.gradientAxis || 'up';
                    u = gradientT(p, ax === 'across' ? (G.ix[c] + 0.5) / G.w : ax === 'depth' ? (l + 0.5) / L : ax === 'out' ? Math.min(1, Math.hypot(cx / G.w, cy / G.h) * 1.42) : 1 - (G.iy[c] + 0.5) / G.h);
                } else if (mode === 'random') u = hash01(key, seed + 11);
                if (flowOn) {
                    const F = this.field.at(cx / fScale, cy / fScale, cz / fScale, t * fChange);
                    px += F[0] * fMove;
                    py += F[1] * fMove;
                    pz += F[2] * fMove;
                    if (fFill) s *= Math.max(0, 1 + fFill * F[0] * 0.8);
                    if (fTurn) rq = qMul(qAxis(F[0], F[1], F[2], fTurn * Math.PI * Math.hypot(F[0], F[1], F[2]) * 0.6, qA), rq, qT);
                    if (fCol) u = mode === 'solid' ? Math.max(0, Math.min(1, (0.5 + 0.5 * F[2]) * fCol)) : u + (0.5 * F[2]) * fCol;
                }
                if (spin) {
                    if (vAxis) { dir[0] = vAxis[0]; dir[1] = vAxis[1]; dir[2] = vAxis[2]; } else sphereDir(hash01(key, seed + 13), hash01(key, seed + 15), dir);
                    rq = qMul(qAxis(dir[0], dir[1], dir[2], spin * t + (vTogether ? 0 : TAU * hash01(key, seed + 17)), qA), rq, qU);
                }
                if (parts) {
                    // Its letter's (or line's) turn, about that one's pivot.
                    const j = parts.pid[c];
                    qP[0] = parts.q[j * 4]; qP[1] = parts.q[j * 4 + 1]; qP[2] = parts.q[j * 4 + 2]; qP[3] = parts.q[j * 4 + 3];
                    const vx = parts.pv[j * 3];
                    const vy = parts.pv[j * 3 + 1];
                    const vz = parts.pv[j * 3 + 2];
                    qRot(qP, px - vx, py - vy, pz - vz, pr);
                    px = vx + pr[0];
                    py = vy + pr[1];
                    pz = vz + pr[2];
                    rq = qMul(qP, rq, qV);
                }
                if (facing) rq = camQ;
                writeTRS(M, o * 16, px * pitch, py * pitch, pz * pitch, rq, s * pitch, s * pitch, s * pitch);
                if (mode === 'solid' && fCol && flowOn) col.copy(this.colA).lerp(this.colB, u);
                else this.colourAt(p, u, col);
                if (fade && L > 1) col.multiplyScalar(1 - fade * (l / (L - 1)));
                C[o * 3] = col.r;
                C[o * 3 + 1] = col.g;
                C[o * 3 + 2] = col.b;
                if (o % emitEvery === 0 && en < EMIT_MAX && s > 0.01) {
                    this.emitPos[en * 3] = px * pitch; this.emitPos[en * 3 + 1] = py * pitch; this.emitPos[en * 3 + 2] = pz * pitch;
                    this.emitRest[en * 3] = cx * pitch; this.emitRest[en * 3 + 1] = cy * pitch; this.emitRest[en * 3 + 2] = cz * pitch;
                    this.emitCol[en * 3] = col.r; this.emitCol[en * 3 + 1] = col.g; this.emitCol[en * 3 + 2] = col.b;
                    en++;
                }
                o++;
            }
        }
        // It lights as much as is drawn of it.
        this.emitShown = en / Math.max(1, Math.min(EMIT_MAX, Math.ceil((G.n * L) / emitEvery)));
        this.finish(o, en);
    }

    finish(o, en) {
        this.vox.finish(o);
        this.stats.voxels = o;
        this.emitN = en;
    }

    // ---- A swarm ------------------------------------------------------------------------

    /**
     * Where its glyphs are: { count, x, y, z, r, d (0 near .. 1 far, for the
     * depth curves), size } in its own frame. Box and sphere are seeded and
     * prefix-stable (more glyphs keep the ones there); a depth take's are
     * drawn from its points (sampled once) by the Density curve.
     */
    instances(p) {
        const n = Math.max(0, Math.min(50000, Math.round(fin(p.count, 300))));
        const src = p.source || 'box';
        const seed = Math.round(fin(p.seed, 0));
        const sizeVar = Math.max(0, Math.min(1, fin(p.sizeVar, 0.3)));
        if (src === 'depth') {
            const rig = this.ctx.rig?.();
            if (!rig?.isDepth || !rig.track) { this.depthNote = rig?.isDepth ? 'loading' : 'none'; return null; }
            const sk = `${rig.amount ?? 1}`;
            if (this.sampleKey !== sk && !this.sampling) {
                this.sampling = true;
                const want = sk;
                rig.sampleTake({ stepS: 0.5, per: 5000, maxFrames: 48 }).then((res) => {
                    this.sampling = false;
                    if (this.disposed || !res) return;
                    this.samples = res;
                    this.sampleKey = want;
                    this.instKey = null;
                    this.ctx.changed?.();
                }).catch(() => { this.sampling = false; });
            }
            if (!this.samples) { this.depthNote = 'sampling'; return null; }
            this.depthNote = null;
            const S = this.samples;
            const auto = p.rangeAuto !== false && rig.zRange;
            const near = auto ? rig.zRange[0] : fin(p.near, 1);
            const far = auto ? rig.zRange[1] : fin(p.far, 20);
            const key = [n, seed, sizeVar, near, far, JSON.stringify(p.densityCurve), JSON.stringify(p.sizeCurve), p.density, p.spread, this.sampleKey].join('|');
            if (key === this.instKey && this.inst) return this.inst;
            this.instKey = key;
            const dTab = curveTable(p.densityCurve || [[0, 1], [1, 1]], 128);
            const sTab = curveTable(p.sizeCurve || [[0, 1], [1, 1]], 128);
            const dens = Math.max(0, fin(p.density, 1));
            const spread = Math.max(0, fin(p.spread, 0));
            const N = S.count;
            const out = this.blankInst(n);
            // The take's points in a fixed shuffled order; each kept as its depth's density says.
            const R = rng(seed * 7919 + 1);
            const order = new Uint32Array(N);
            for (let i = 0; i < N; i++) order[i] = i;
            for (let i = N - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); const tmp = order[i]; order[i] = order[j]; order[j] = tmp; }
            // Depth on a log scale (as the eye takes distance): equal steps of the curve are equal ratios of distance.
            const ln0 = Math.log(Math.max(1e-3, near));
            const span = Math.max(1e-3, Math.log(Math.max(near * 1.001, far)) - ln0);
            const dir = [0, 0, 0];
            let k = 0;
            for (let oi = 0; oi < N && k < n; oi++) {
                const i = order[oi];
                const d = Math.max(0, Math.min(1, (Math.log(Math.max(1e-3, S.z[i])) - ln0) / span));
                if (hash01(i, seed + 101) >= tableAt(dTab, d) * dens) continue;
                sphereDir(hash01(i, seed + 103), hash01(i, seed + 105), dir);
                const j = spread * Math.cbrt(hash01(i, seed + 107));
                out.x[k] = S.P[i * 3] + dir[0] * j;
                out.y[k] = S.P[i * 3 + 1] + dir[1] * j;
                out.z[k] = S.P[i * 3 + 2] + dir[2] * j;
                out.d[k] = d;
                out.r[k] = hash01(i, seed + 109);
                out.size[k] = tableAt(sTab, d) * (1 - sizeVar * hash01(i, seed + 111));
                k++;
            }
            out.count = k;
            this.inst = this.spreadOf(out);
            return out;
        }
        const key = [src, n, seed, sizeVar, p.boxW, p.boxH, p.boxD, p.sphereR, p.shell].join('|');
        if (key === this.instKey && this.inst) return this.inst;
        this.instKey = key;
        const out = this.blankInst(n);
        const R = rng(seed * 7919 + 2);
        const dir = [0, 0, 0];
        for (let i = 0; i < n; i++) {
            if (src === 'sphere') {
                sphereDir(R(), R(), dir);
                const rad = Math.max(0, fin(p.sphereR, 1)) * (p.shell ? 1 : Math.cbrt(R()));
                out.x[i] = dir[0] * rad;
                out.y[i] = dir[1] * rad;
                out.z[i] = dir[2] * rad;
                out.d[i] = Math.max(0, Math.min(1, 0.5 - dir[2] * 0.5));
            } else {
                out.x[i] = (R() - 0.5) * fin(p.boxW, 2);
                out.y[i] = (R() - 0.5) * fin(p.boxH, 1);
                out.z[i] = (R() - 0.5) * fin(p.boxD, 2);
                out.d[i] = 0.5 - out.z[i] / Math.max(1e-6, fin(p.boxD, 2));
            }
            out.r[i] = R();
            out.size[i] = 1 - sizeVar * R();
        }
        out.count = n;
        this.inst = this.spreadOf(out);
        return out;
    }

    blankInst(n) {
        return {
            count: 0,
            x: new Float32Array(n),
            y: new Float32Array(n),
            z: new Float32Array(n),
            d: new Float32Array(n),
            r: new Float32Array(n),
            size: new Float32Array(n),
            ax: new Float32Array(n),
            ay: new Float32Array(n),
        };
    }

    /** Where each is across (x) and up (y) its whole spread, 0..1 (for spins in a wave); and all their places together. */
    spreadOf(out) {
        out.base = new Float32Array(out.count * 3);
        for (let i = 0; i < out.count; i++) {
            out.base[i * 3] = out.x[i];
            out.base[i * 3 + 1] = out.y[i];
            out.base[i * 3 + 2] = out.z[i];
        }
        let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
        for (let i = 0; i < out.count; i++) {
            if (out.x[i] < x0) x0 = out.x[i];
            if (out.x[i] > x1) x1 = out.x[i];
            if (out.y[i] < y0) y0 = out.y[i];
            if (out.y[i] > y1) y1 = out.y[i];
        }
        const sx = Math.max(1e-9, x1 - x0);
        const sy = Math.max(1e-9, y1 - y0);
        for (let i = 0; i < out.count; i++) {
            out.ax[i] = (out.x[i] - x0) / sx;
            out.ay[i] = (out.y[i] - y0) / sy;
        }
        return out;
    }

    /** This frame's real surfaces, from this swarm's own frame: null with none. */
    frontsOf(f) {
        if (!f?.surfaces?.length) return null;
        const m = this.spinNode.matrixWorld;
        return f.surfaces.map((s) => ({ ...s, to: new THREE.Matrix4().multiplyMatrices(s.inv, m), scale: m.getMaxScaleOnAxis() }));
    }

    /**
     * How far a glyph at x, y, z (`r` from its middle to its edge) has to come
     * along the camera's ray (a share of its way, 1 none) to clear the surfaces
     * it is over in the picture, with the camera's place in `eye`.
     */
    clearOf(fronts, x, y, z, r, eye) {
        let k = 1;
        fronts.forEach((s) => {
            const q = this.v0.set(x, y, z).applyMatrix4(s.to);
            const at = seenOver(s, q);
            if (!at) return;
            // (Smaller as it comes, so it looks the same size: its edge's reach shrinks with it.)
            const need = 1 / (at.L + 1.05 * r * s.scale * at.slope);
            if (need < k) { k = need; eye.setFromMatrixPosition(s.cam); }
        });
        return k;
    }

    writeSwarm(p, glyphs, inst, shown, L, t, fronts = null) {
        if (!inst || !shown) { this.finish(0, 0); this.emitRows = null; return; }
        const eye = this.v1;
        const invNode = fronts ? this.invNode.copy(this.spinNode.matrixWorld).invert() : null;
        // Each glyph its own light, where there aren't too many: { at, color, share, size }.
        const rows = shown <= GLYPH_LIGHTS ? [] : null;
        let lightAll = 0;
        this.restBase = inst.base;
        const mesh = this.mesh;
        const M = mesh.instanceMatrix.array;
        const C = mesh.instanceColor.array;
        const maxH = Math.max(1, ...glyphs.map((x) => x.h));
        const size = Math.max(1e-5, fin(p.glyphSize, 0.2));
        const pitch0 = size / maxH; // every glyph's voxels the same size: the tallest glyph is Size high
        const fill = Math.max(0, fin(p.fill, 0.9));
        const gapZ = Math.max(0, fin(p.layerGap, 1));
        const grow = p.layersGo || 'back';
        const zOf = (l) => (grow === 'front' ? l : grow === 'both' ? l - (L - 1) / 2 : -l) * gapZ;
        const seed = Math.round(fin(p.seed, 0));
        const nG = glyphs.length;
        const pick = p.glyphOrder || 'random';
        const rate = Math.max(0, fin(p.glyphRate, 0));
        const orient = p.orient || 'camera';
        const sp = this.spin;
        const zm = this.layerMid(p, L);
        const ph = [0, 0, 0, 0, 0];
        const qs = [0, 0, 0, 1];
        const qo = [0, 0, 0, 1];
        const P = [0, 0, 0];
        const pw = [0, 0, 0];
        const tdir = [0, 0, 0];
        const vSpin = fin(p.voxelSpin, 0) * D2R;
        const vAxis = VOXEL_AXES[p.voxelSpinAxis] || null;
        const vTogether = !!p.voxelSpinTogether;
        const reveal = Math.max(0, Math.min(1, fin(p.reveal, 1)));
        const soft = Math.max(0, Math.min(1, fin(p.revealSoft, 0.15)));
        const revealBy = p.revealOrder || 'random';
        const flowOn = !!p.flowOn;
        const stream = flowOn && p.flowMode === 'stream';
        const fScale = Math.max(0.01, fin(p.flowScale, 1));
        const fChange = fin(p.flowChange, 0.4);
        const fMove = fin(p.flowMove, 0);
        const fFill = fin(p.flowFill, 0);
        const fTurn = fin(p.flowTurn, 0);
        const fCol = fin(p.flowColor, 0);
        const life = Math.max(0.05, fin(p.flowLife, 4));
        const drift = fin(p.drift, 0);
        const DRIFT = {
            up: [0, 1, 0], down: [0, -1, 0], right: [1, 0, 0], left: [-1, 0, 0], toward: [0, 0, 1], away: [0, 0, -1],
        }[p.driftDir || 'up'] || [0, 1, 0];
        const facing = FACING.has(p.voxelShape);
        const camQ = [this.camQ.x, this.camQ.y, this.camQ.z, this.camQ.w];
        const cam = this.camP;
        const fade = Math.max(0, Math.min(1, fin(p.layerFade, 0)));
        this.colA.set(p.color || '#ffffff');
        this.colB.set(p.colorB || '#ff4fa3');
        this.setScheme(p);
        const mode = p.colorMode || 'solid';
        const col = this.colT;
        const gq = [0, 0, 0, 1];
        const tq = [0, 0, 0, 1];
        const vq = [0, 0, 0, 1];
        const sq = [0, 0, 0, 1];
        const v = [0, 0, 0];
        const dir = [0, 0, 0];
        const total = glyphs.reduce((a, g) => a + g.n, 0) / nG * L * shown;
        const emitEvery = Math.max(1, Math.ceil(total / EMIT_MAX));
        let en = 0;
        let o = 0;
        for (let i = 0; i < shown; i++) {
            const r = inst.r[i];
            // In or out with Shown: in order at random, nearest first or farthest first.
            const rank = revealBy === 'near' ? inst.d[i] : revealBy === 'far' ? 1 - inst.d[i] : hash01(i, seed + 23);
            let a = soft > 0 ? smooth((reveal * (1 + soft) - rank) / soft) : (reveal > rank ? 1 : 0);
            if (a <= 0) continue;
            let px = inst.x[i];
            let py = inst.y[i];
            let pz = inst.z[i];
            let F = null;
            if (stream) {
                // Streaming: it leaves its place and re-forms, a life at a time, traced along the flow.
                const ph = (((t / life + r) % 1) + 1) % 1;
                const steps = 6;
                const h = (ph * life) / steps;
                const t0 = t - ph * life;
                for (let k = 0; k < steps; k++) {
                    F = this.field.at(px / fScale, py / fScale, pz / fScale, (t0 + k * h) * fChange);
                    px += (F[0] * fMove + DRIFT[0] * drift) * h;
                    py += (F[1] * fMove + DRIFT[1] * drift) * h;
                    pz += (F[2] * fMove + DRIFT[2] * drift) * h;
                }
                a *= smooth(ph / 0.12) * smooth((1 - ph) / 0.2);
                if (a <= 0) continue;
            } else if (flowOn) {
                F = this.field.at(px / fScale, py / fScale, pz / fScale, t * fChange);
                px += F[0] * fMove;
                py += F[1] * fMove;
                pz += F[2] * fMove;
            }
            // Which glyph: at random or in turn, changing Rate times a second (each at its own moment).
            const base = pick === 'order' ? i : Math.floor(hash01(i, seed + 29) * nG);
            const gi = (base + (rate > 0 ? Math.floor(t * rate + r * 3.7) : 0)) % nG;
            const G = glyphs[gi];
            let k = pitch0 * inst.size[i];
            if (fronts) {
                const c = this.clearOf(fronts, px, py, pz, 0.5 * Math.hypot(G.w, G.h) * k, eye);
                if (c < 1) {
                    // Along the ray from the camera, and smaller by as much: where it was in the picture, and as big.
                    eye.applyMatrix4(invNode);
                    px = eye.x + (px - eye.x) * c;
                    py = eye.y + (py - eye.y) * c;
                    pz = eye.z + (pz - eye.z) * c;
                    k *= c;
                }
            }
            // How it faces (qo), then its own spin (qs) about its pivot: gq = qo · qs.
            if (orient === 'camera') { qo[0] = camQ[0]; qo[1] = camQ[1]; qo[2] = camQ[2]; qo[3] = camQ[3]; }
            else if (orient === 'upright') qAxis(0, 1, 0, Math.atan2(cam.x - px, cam.z - pz), qo);
            else if (orient === 'random') {
                sphereDir(hash01(i, seed + 31), hash01(i, seed + 37), dir);
                qAxis(dir[0], dir[1], dir[2], TAU * hash01(i, seed + 41), qo);
            } else { qo[0] = 0; qo[1] = 0; qo[2] = 0; qo[3] = 1; }
            if (F && fTurn) qMul(qAxis(F[0], F[1], F[2], fTurn * Math.PI * 0.6 * Math.hypot(F[0], F[1], F[2]), tq), qo, qo);
            if (sp) {
                const u = sp.start === 'across' ? inst.ax[i] : sp.start === 'up' ? inst.ay[i] : inst.d[i];
                const ks = eachSpin(sp, i, seed, u, ph);
                sphereDir(hash01(i, seed + 43), hash01(i, seed + 47), tdir);
                spinTurn(this.spinI, ks, ph, sp, tdir, qs);
                qMul(qo, qs, gq);
                // Its pivot (in its own cells), where the facing puts it.
                pivotIn(sp.pivot, -G.w / 2, G.w / 2, -G.h / 2, G.h / 2, zm, P);
                P[0] *= k; P[1] *= k; P[2] *= k;
                qRot(qo, P[0], P[1], P[2], pw);
            } else {
                gq[0] = qo[0]; gq[1] = qo[1]; gq[2] = qo[2]; gq[3] = qo[3];
                P[0] = 0; P[1] = 0; P[2] = 0;
                pw[0] = 0; pw[1] = 0; pw[2] = 0;
            }
            let s = fill * a;
            if (F && fFill) s *= Math.max(0, 1 + fFill * F[0] * 0.8);
            // Its colour.
            let u = mode === 'random' ? hash01(i, seed + 53) : mode === 'depth' ? gradientT(p, inst.d[i]) : 0;
            if (F && fCol) u = mode === 'solid' ? Math.max(0, Math.min(1, (0.5 + 0.5 * F[2]) * fCol)) : u + 0.5 * F[2] * fCol;
            const gradUp = mode === 'gradient';
            if (!gradUp) {
                if (mode === 'solid' && !(F && fCol)) col.copy(this.colA);
                else if (mode === 'solid') col.copy(this.colA).lerp(this.colB, Math.max(0, Math.min(1, u)));
                else schemeAt(this.scheme, u, col);
            }
            const lit = [0, 0, 0, 0, 0, 0, 0, 0]; // its voxels' places, colours, how many, how spread
            lightAll += G.n * L;
            for (let c = 0; c < G.n && o < this.cap; c++) {
                for (let l = 0; l < L && o < this.cap; l++) {
                    qRot(gq, G.xs[c] * k - P[0], G.ys[c] * k - P[1], zOf(l) * k - P[2], v);
                    v[0] += pw[0]; v[1] += pw[1]; v[2] += pw[2];
                    let rq = gq;
                    if (facing) rq = camQ;
                    else if (vSpin) {
                        const key = i * 4096 + c * 64 + l;
                        if (vAxis) { dir[0] = vAxis[0]; dir[1] = vAxis[1]; dir[2] = vAxis[2]; } else sphereDir(hash01(key, seed + 59), hash01(key, seed + 61), dir);
                        rq = qMul(gq, qAxis(dir[0], dir[1], dir[2], vSpin * t + (vTogether ? 0 : TAU * hash01(key, seed + 67)), vq), sq);
                    }
                    const vs = s * k;
                    writeTRS(M, o * 16, px + v[0], py + v[1], pz + v[2], rq, vs, vs, vs);
                    if (gradUp) schemeAt(this.scheme, gradientT(p, 1 - (G.iy[c] + 0.5) / G.h), col);
                    const dim = fade && L > 1 ? 1 - fade * (l / (L - 1)) : 1;
                    C[o * 3] = col.r * dim;
                    C[o * 3 + 1] = col.g * dim;
                    C[o * 3 + 2] = col.b * dim;
                    if (rows) {
                        lit[0] += v[0]; lit[1] += v[1]; lit[2] += v[2]; lit[3] += col.r * dim; lit[4] += col.g * dim; lit[5] += col.b * dim; lit[6]++;
                        lit[7] += v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
                    }
                    if (o % emitEvery === 0 && en < EMIT_MAX) {
                        this.emitPos[en * 3] = px + v[0]; this.emitPos[en * 3 + 1] = py + v[1]; this.emitPos[en * 3 + 2] = pz + v[2];
                        this.emitRest[en * 3] = inst.x[i]; this.emitRest[en * 3 + 1] = inst.y[i]; this.emitRest[en * 3 + 2] = inst.z[i];
                        this.emitCol[en * 3] = col.r; this.emitCol[en * 3 + 1] = col.g; this.emitCol[en * 3 + 2] = col.b;
                        en++;
                    }
                    o++;
                }
            }
            if (rows && lit[6]) {
                const n = lit[6];
                const m = [lit[0] / n, lit[1] / n, lit[2] / n];
                rows.push({
                    at: [px + m[0], py + m[1], pz + m[2]],
                    color: [lit[3] / n, lit[4] / n, lit[5] / n],
                    // By how many voxels it has, and how far in it is: a small glyph far off lights its own surroundings as a near one does.
                    share: n * Math.min(1, s / Math.max(1e-6, fill)) ** 2,
                    size: Math.sqrt(Math.max(0, lit[7] / n - m[0] * m[0] - m[1] * m[1] - m[2] * m[2])),
                });
            }
        }
        // (Its strength is the whole swarm's, as any emitter's is.)
        if (rows) rows.forEach((r) => { r.share /= Math.max(1e-12, lightAll); });
        this.emitRows = rows;
        this.finish(o, en);
    }

    update() {}

    /** Its voxels as light sources for Emission (a sample of them, where they are now). */
    emitPoints() {
        if (!this.mesh || !this.group.visible || !this.emitN) return null;
        // A swarm of not too many: each glyph lights from where it is.
        if (this.swarm && this.emitRows) return { rows: this.emitRows, count: this.emitRows.length, matrixWorld: this.mesh.matrixWorld, level: glowLevel(this.op || {}) };
        return {
            // Grouped by where they rest (a swarm's glyphs are scattered, so runs of them in
            // order would put every light at their middle), each light where its group is now.
            pos: this.emitPos, col: this.emitCol, count: this.emitN, matrixWorld: this.mesh.matrixWorld, rest: this.emitRest, restBase: this.restBase,
            level: glowLevel(this.op || {}) * (this.emitShown ?? 1),
        };
    }

    /** What the inspector says about it (how many voxels; a swarm on a depth take still sampling). */
    status() {
        return { ...this.stats, depthNote: this.depthNote || null, rows: this.prepped?.[0] ? [this.prepped[0].w, this.prepped[0].h] : null };
    }

    dispose() {
        this.disposed = true;
        this.vox.dispose();
        this.group.removeFromParent();
    }
}

export { rowsToBits };
