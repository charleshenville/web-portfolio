// Picking geometry out of a depth take's real scene (the Take's Scene
// geometry): while it is on, a click on the view grows a plane over the
// surface clicked and a drag fits one to the biggest flat thing in the box
// dragged, each made an invisible stand-in (a plane, or a box behind the
// face) by whoever started it. The ground is fitted across the whole take:
// found by itself (fitGround), or from a click on it (kind 'ground': the
// plane clicked, then every point of the take that lies in it), which holds
// however the camera was held. The maths is engine/sceneFit.js.
//
// It picks from the depth surface of the frame on screen, through whatever
// camera the view is (the take's own, or a free one): each vertex of the
// surface is projected onto the view, and only the nearest at each spot
// counts, so a drag in a free view never takes what is hidden behind the
// thing it was drawn round. What was taken shows for a moment as dots on
// the overlay (never in an export).
//
// One fit and it is done, so what it made can be adjusted straight away (its
// gizmo); with Shift held it goes on picking. Alt-drag still orbits the view;
// Escape (the compositor's keys) stops.

import * as THREE from 'three';
import { LAYER } from '../../../lib/scanAssets/windows';
import {
    growPlane, ransacPlane, largestPiece, rectOnPlane, standInParams, residual, fitPlane,
} from './sceneFit';

const CLICK_PX = 5; // a press that moves less than this is a click
const NEAR_PX = 10; // a click takes the nearest vertex within this
const CELL_PX = 4; // the visibility buffer's cells
const SHOW_MS = 2500; // how long what was taken shows
const UP = [0, 1, 0]; // the take's world is levelled (depth_track.py): up is up

export default class SceneFitTool {
    constructor(engine) {
        this.engine = engine;
        this.active = null; // { sceneId, kind, onFit, onMessage }
        this.onDown = (e) => this.down(e);
        this.band = document.createElement('div');
        Object.assign(this.band.style, {
            position: 'absolute', border: '1px solid #ffb347', background: 'rgba(255, 179, 71, 0.08)',
            pointerEvents: 'none', display: 'none', zIndex: 5,
        });
        this.shown = null;
        this.hideTimer = null;
    }

    mount(stage) {
        this.stage = stage;
        // Capture: ahead of the orbit controls and the engine's own picking.
        stage.addEventListener('pointerdown', this.onDown, true);
        stage.appendChild(this.band);
    }

    dispose() {
        this.stop();
        this.stage?.removeEventListener('pointerdown', this.onDown, true);
        this.band.remove();
        this.clearShown();
    }

    /** Start picking in scene `sceneId`: `kind` 'plane' or 'box'; `onFit({ params, name, note })` for each fit. */
    start(opts) {
        this.active = { ...opts };
        if (this.stage) this.stage.style.cursor = 'crosshair';
    }

    stop() {
        this.active = null;
        if (this.stage) this.stage.style.cursor = '';
        this.band.style.display = 'none';
    }

    say(text) { this.active?.onMessage?.(text); }

    down(e) {
        const A = this.active;
        if (!A || e.button !== 0 || e.altKey) return;
        e.stopPropagation();
        e.preventDefault();
        const box = this.stage.getBoundingClientRect();
        const start = { x: e.clientX, y: e.clientY };
        this.more = e.shiftKey; // held: pick another after this one
        let moved = false;
        const move = (ev) => {
            if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > CLICK_PX) moved = true;
            if (!moved || this.active?.kind === 'area') return;
            const x0 = Math.min(start.x, ev.clientX) - box.left;
            const y0 = Math.min(start.y, ev.clientY) - box.top;
            Object.assign(this.band.style, {
                display: 'block', left: `${x0}px`, top: `${y0}px`,
                width: `${Math.abs(ev.clientX - start.x)}px`, height: `${Math.abs(ev.clientY - start.y)}px`,
            });
        };
        const up = (ev) => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            this.band.style.display = 'none';
            if (!this.active) return;
            try {
                if (moved && this.active.kind !== 'area') this.pickBox(start, { x: ev.clientX, y: ev.clientY });
                else this.pickAt(start);
            } catch (err) {
                this.say(`Couldn’t fit: ${err.message}`);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    }

    /**
     * The depth surface on screen: the grid (rig.fitGrid) and, for each of
     * its vertices, where it lands in client pixels and whether it is the
     * nearest thing there (others hide behind it).
     */
    project() {
        const E = this.engine;
        const A = this.active;
        const S = E.scenes.get(A.sceneId);
        const rig = S?.rig;
        if (!rig?.fitGrid) throw new Error('not a depth take');
        if (E.activeSceneId !== A.sceneId) throw new Error('show this take’s scene in the view first');
        const grid = rig.fitGrid();
        if (!grid) throw new Error('the depth isn’t in yet');
        const cam = E.activeCamera;
        if (!cam) throw new Error('no view');
        S.root.updateMatrixWorld(true);
        cam.updateMatrixWorld();
        const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(S.root.matrixWorld);
        const e = m.elements;
        const rect = E.renderer.domElement.getBoundingClientRect();
        const n = grid.sw * grid.sh;
        const sx = new Float32Array(n);
        const sy = new Float32Array(n);
        const sw = new Float32Array(n).fill(Infinity); // clip w: distance along the view
        const { P, ok } = grid;
        for (let i = 0; i < n; i++) {
            if (!ok[i]) continue;
            const x = P[i * 3]; const y = P[i * 3 + 1]; const z = P[i * 3 + 2];
            const w = e[3] * x + e[7] * y + e[11] * z + e[15];
            if (w <= 1e-6) continue;
            const cx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
            const cy = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
            if (cx < -1 || cx > 1 || cy < -1 || cy > 1) continue;
            sx[i] = rect.left + ((cx + 1) / 2) * rect.width;
            sy[i] = rect.top + ((1 - cy) / 2) * rect.height;
            sw[i] = w;
        }
        // The nearest at each cell; what is much farther than it is hidden.
        const cw = Math.ceil(rect.width / CELL_PX) + 1;
        const ch = Math.ceil(rect.height / CELL_PX) + 1;
        const near = new Float32Array(cw * ch).fill(Infinity);
        const cell = (i) => Math.floor((sy[i] - rect.top) / CELL_PX) * cw + Math.floor((sx[i] - rect.left) / CELL_PX);
        for (let i = 0; i < n; i++) if (sw[i] < Infinity) { const c = cell(i); if (sw[i] < near[c]) near[c] = sw[i]; }
        const seen = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (sw[i] < Infinity && sw[i] <= near[cell(i)] * 1.03 + 0.02) seen[i] = 1;
        return {
            S, grid, sx, sy, seen,
        };
    }

    /** Where client point `p` lands on what is drawn (through any lens warp), or null. */
    unlens(p) {
        return this.engine.unlensEvent({ clientX: p.x, clientY: p.y });
    }

    pickAt(p) {
        const q = this.unlens(p);
        if (!q) return;
        const V = this.project();
        let best = -1;
        let bd = NEAR_PX;
        const n = V.grid.sw * V.grid.sh;
        for (let i = 0; i < n; i++) {
            if (!V.seen[i]) continue;
            const d = Math.hypot(V.sx[i] - q.x, V.sy[i] - q.y);
            if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) { this.say('Nothing of the depth there (sky, or off the depth).'); return; }
        if (this.active.kind === 'area') {
            // Only where and when: the area finds itself from there (engine/litArea.js).
            this.active.onFit?.({
                type: 'area', name: 'Lit area', params: { areaU: ((best % V.grid.sw) + 0.5) / V.grid.sw, areaV: (Math.floor(best / V.grid.sw) + 0.5) / V.grid.sh, areaF: V.grid.frame },
                note: 'Lit area: the scene\u2019s light lands on that surface now. It is being followed through the take.',
            });
            if (!this.more) this.active.onDone?.();
            return;
        }
        const res = growPlane(V.grid, best);
        if (!res) { this.say('That isn’t a surface the depth holds flat; try a drag round it.'); return; }
        this.finish(V, res);
    }

    pickBox(a, b) {
        const qa = this.unlens(a);
        const qb = this.unlens(b);
        if (!qa || !qb) return;
        const V = this.project();
        const x0 = Math.min(qa.x, qb.x); const x1 = Math.max(qa.x, qb.x);
        const y0 = Math.min(qa.y, qb.y); const y1 = Math.max(qa.y, qb.y);
        const idx = [];
        const n = V.grid.sw * V.grid.sh;
        for (let i = 0; i < n; i++) {
            if (V.seen[i] && V.sx[i] >= x0 && V.sx[i] <= x1 && V.sy[i] >= y0 && V.sy[i] <= y1) idx.push(i);
        }
        if (idx.length < 12) { this.say('Too little of the depth in that box.'); return; }
        const found = ransacPlane(V.grid.P, V.grid.z, Int32Array.from(idx));
        if (!found) { this.say('No flat surface in that box.'); return; }
        const piece = largestPiece(V.grid, found.idx);
        this.finish(V, { idx: piece, plane: found.plane });
    }

    finish(V, res) {
        const A = this.active;
        if (A.kind === 'ground') {
            const rig = V.S.rig;
            const off = Math.acos(Math.min(1, Math.abs(res.plane.n[1]))) * (180 / Math.PI);
            // A wall or a post is not the ground (nor is ground the depth has put on edge).
            if (off > 50) {
                this.show(V.S, V.grid.P, res.idx);
                this.say(`That faces sideways (${Math.round(off)}\u00b0 off level), not up: click the ground itself. If the depth has the ground wrong (dark or far), place a plane by hand.`);
                return;
            }
            this.show(V.S, V.grid.P, res.idx);
            this.say('Following that ground through the take\u2026');
            groundFrom(rig, res.plane).then((fit) => {
                A.onFit?.(fit);
                A.onDone?.();
            }, (err) => this.say(`Couldn\u2019t follow the ground: ${err.message}`));
            return;
        }
        const rect = rectOnPlane(V.grid.P, res.idx, res.plane, { eye: V.grid.eye, up: UP });
        if (!rect) { this.say('Couldn’t place a shape on that.'); return; }
        const params = standInParams(rect, A.kind);
        const tilt = Math.acos(Math.min(1, Math.abs(rect.n[1]))) * (180 / Math.PI);
        const what = tilt < 20 ? 'level' : tilt > 70 ? 'upright' : `${Math.round(tilt)}° off level`;
        const rms = residual(V.grid.P, res.idx, res.plane);
        this.show(V.S, V.grid.P, res.idx);
        A.onFit?.({
            params,
            name: A.kind === 'box' ? 'Block' : (tilt < 20 ? 'Floor' : tilt > 70 ? 'Wall' : 'Surface'),
            note: `${A.kind === 'box' ? 'Box' : 'Plane'} fitted: ${rect.w.toFixed(2)} × ${rect.h.toFixed(2)}, ${what}, from ${res.idx.length} points of the depth (${(rms * 100).toFixed(1)} cm off it, RMS).`,
        });
        if (!this.more) A.onDone?.();
    }

    /** What a fit took, as dots on the overlay for a moment. */
    show(S, P, idx) {
        this.clearShown();
        const step = Math.max(1, Math.floor(idx.length / 20000));
        const m = Math.ceil(idx.length / step);
        const pos = new Float32Array(m * 3);
        for (let k = 0, o = 0; k < idx.length; k += step, o++) {
            pos[o * 3] = P[idx[k] * 3]; pos[o * 3 + 1] = P[idx[k] * 3 + 1]; pos[o * 3 + 2] = P[idx[k] * 3 + 2];
        }
        const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({
            color: 0xffb347, size: 3, sizeAttenuation: false, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false,
        }));
        pts.layers.set(LAYER.OVERLAY);
        pts.userData.handle = true;
        pts.renderOrder = 997;
        pts.frustumCulled = false;
        pts.raycast = () => {};
        S.root.add(pts);
        this.shown = pts;
        this.engine.dirty = true;
        this.hideTimer = setTimeout(() => this.clearShown(), SHOW_MS);
    }

    clearShown() {
        clearTimeout(this.hideTimer);
        if (!this.shown) return;
        this.shown.removeFromParent();
        this.shown.geometry.dispose();
        this.shown.material.dispose();
        this.shown = null;
        this.engine.dirty = true;
    }
}

/** The take's points (rig.sampleTake), less those too far off for their depth to hold. */
async function takePoints(rig) {
    const pts = await rig.sampleTake();
    if (!pts || pts.count < 50) throw new Error('not enough of the depth to fit to');
    const reach = pts.zMed * 4;
    let camAvg = 0;
    for (let i = 0; i < pts.count; i++) camAvg += pts.camY[i];
    pts.camAvg = camAvg / pts.count;
    pts.near = (i) => pts.z[i] < reach;
    return pts;
}

const GROUND_TOL = { rel: 0.02, abs: 0.01, cap: 0.12 };

/** A ground plane's stand-in parameters, over all of `idx` in the take's points. */
function groundRect(rig, pts, idx, plane, how) {
    const eye = rig.camGroup.position.toArray();
    const rect = rectOnPlane(pts.P, idx, plane, {
        eye, up: UP, margin: 0.15, lo: 0.01,
    });
    if (!rect) throw new Error('couldn\u2019t place the ground');
    const rms = residual(pts.P, idx, plane);
    const tilt = Math.acos(Math.min(1, Math.abs(rect.n[1]))) * (180 / Math.PI);
    return {
        params: standInParams(rect, 'plane'),
        name: 'Ground',
        note: `Ground ${how}: ${rect.w.toFixed(1)} \u00d7 ${rect.h.toFixed(1)}, ${tilt.toFixed(1)}\u00b0 off the take\u2019s level, ${(pts.camAvg - rect.c[1]).toFixed(2)} below the camera, from ${idx.length} points over ${pts.frames} frames (${(rms * 100).toFixed(1)} cm off it, RMS).`,
    };
}

/**
 * The take's ground, found by itself (rig.sampleTake): of the points below
 * the camera that saw them, and not so far off that their depth is loose,
 * the plane most lie in, below the camera and facing up within 45 degrees
 * (the take's world is levelled for roll, not for the camera's pitch: one
 * that looked up all along has its level tilted by as much). Where that
 * finds the wrong thing, a click on the ground does better (groundFrom).
 */
export async function fitGround(rig) {
    const pts = await takePoints(rig);
    const keep = [];
    for (let i = 0; i < pts.count; i++) {
        if (pts.near(i) && pts.P[i * 3 + 1] < pts.camY[i] - 0.2) keep.push(i);
    }
    if (keep.length < 50) throw new Error('too little of the depth below the camera');
    const eye = rig.camGroup.position;
    const accept = (pl) => {
        const n = pl.n[1] >= 0 ? pl.n : pl.n.map((x) => -x);
        return (eye.x - pl.c[0]) * n[0] + (pts.camAvg - pl.c[1]) * n[1] + (eye.z - pl.c[2]) * n[2] > 0.3;
    };
    const found = ransacPlane(pts.P, pts.z, Int32Array.from(keep), {
        up: UP, maxTilt: Math.PI / 4, iters: 600, accept, tol: GROUND_TOL,
    });
    if (!found || found.idx.length < 30) throw new Error('no ground facing up below the camera');
    return groundRect(rig, pts, found.idx, found.plane, 'found');
}

/**
 * The ground through the whole take from `plane` (picked on one frame):
 * every point of the take that lies in it, the plane refitted to them twice.
 */
export async function groundFrom(rig, plane) {
    const pts = await takePoints(rig);
    let pl = plane;
    let idx = null;
    for (let round = 0; round < 3; round++) {
        const keep = [];
        for (let i = 0; i < pts.count; i++) {
            if (!pts.near(i)) continue;
            const d = (pts.P[i * 3] - pl.c[0]) * pl.n[0] + (pts.P[i * 3 + 1] - pl.c[1]) * pl.n[1] + (pts.P[i * 3 + 2] - pl.c[2]) * pl.n[2];
            if (Math.abs(d) <= Math.min(GROUND_TOL.rel * pts.z[i] + GROUND_TOL.abs, GROUND_TOL.cap)) keep.push(i);
        }
        if (keep.length < 30) throw new Error('the take hardly sees that plane');
        idx = Int32Array.from(keep);
        const next = fitPlane(pts.P, idx, Math.max(1, Math.floor(idx.length / 20000)));
        if (!next?.n) break;
        pl = next;
    }
    return groundRect(rig, pts, idx, pl, 'followed through the take');
}
