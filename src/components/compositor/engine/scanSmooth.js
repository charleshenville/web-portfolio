// A scan's mesh drawn smoother than it was published (the Scan mesh's
// Surface): its pieces' normals joined across their seams, its bumps
// relaxed, and its triangles subdivided into a rounder surface.
//
// The scan as edited (model/meshEdits applyEdits) is what this works from,
// and the mesh editor still edits that: this makes the copy that is drawn
// (and that hides, catches shadows and glow in its place).
//
//   normals   'scan': each piece of the scan (between its texture seams)
//             smooth on its own, so the seams show as creases (as it was);
//             'smooth': across the seams too, every point where pieces meet
//             one normal; 'faceted' is the material's (flat shading).
//   relax     rounds of Taubin smoothing (a step in, a slightly bigger step
//             out, so it does not shrink), the open edges held still.
//   levels    times each triangle is split in four, the new points lifted
//             onto the curved surface the normals describe (Phong
//             tessellation): the scan's own points stay where they are, so
//             it still sits on the footage, and its outline rounds.

import * as THREE from 'three';
import { weld } from '../model/meshEdits';

// How far the new points go onto the curve (Phong tessellation's alpha).
const LIFT = 0.75;
// The most triangles subdividing makes; fewer levels are used past it.
export const MAX_SMOOTH_FACES = 3_000_000;

export const isPlainSurface = (o) => (o.normals || 'scan') !== 'smooth' && !(o.relax > 0) && !(o.levels > 0);

/** Area-weighted normals of welded points `wid` (count W), from triangles `index` over `pos`. */
function weldedNormals(pos, index, wid, W) {
    const N = new Float32Array(W * 3);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3;
        const b = index[t + 1] * 3;
        const c = index[t + 2] * 3;
        const ux = pos[b] - pos[a]; const uy = pos[b + 1] - pos[a + 1]; const uz = pos[b + 2] - pos[a + 2];
        const vx = pos[c] - pos[a]; const vy = pos[c + 1] - pos[a + 1]; const vz = pos[c + 2] - pos[a + 2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        for (let k = 0; k < 3; k++) {
            const w = wid[index[t + k]] * 3;
            N[w] += nx; N[w + 1] += ny; N[w + 2] += nz;
        }
    }
    for (let w = 0; w < W; w++) {
        const l = Math.hypot(N[w * 3], N[w * 3 + 1], N[w * 3 + 2]) || 1;
        N[w * 3] /= l; N[w * 3 + 1] /= l; N[w * 3 + 2] /= l;
    }
    return N;
}

/** Taubin smoothing of the welded points, `rounds` times; points on open edges stay. */
function relax(pos, index, welded, rounds) {
    const { id: wid, count: W, start, members } = welded;
    // Each welded point's neighbours (an edge per triangle side, both ways) and the open edges.
    const edges = new Map();
    const deg = new Int32Array(W);
    for (let t = 0; t < index.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = wid[index[t + k]];
            const b = wid[index[t + ((k + 1) % 3)]];
            if (a === b) continue;
            const key = a < b ? a * W + b : b * W + a;
            const n = edges.get(key);
            if (n === undefined) { edges.set(key, 1); deg[a]++; deg[b]++; } else edges.set(key, n + 1);
        }
    }
    const off = new Int32Array(W + 1);
    for (let w = 0; w < W; w++) off[w + 1] = off[w] + deg[w];
    const nb = new Int32Array(off[W]);
    const fill = off.slice(0, W);
    const fixed = new Uint8Array(W);
    edges.forEach((n, key) => {
        const a = Math.floor(key / W);
        const b = key - a * W;
        nb[fill[a]++] = b;
        nb[fill[b]++] = a;
        if (n === 1) { fixed[a] = 1; fixed[b] = 1; }
    });
    let P = new Float32Array(W * 3);
    for (let w = 0; w < W; w++) {
        const v = members[start[w]] * 3;
        P[w * 3] = pos[v]; P[w * 3 + 1] = pos[v + 1]; P[w * 3 + 2] = pos[v + 2];
    }
    let Q = new Float32Array(W * 3);
    const step = (f) => {
        for (let w = 0; w < W; w++) {
            const i = w * 3;
            const n = off[w + 1] - off[w];
            if (fixed[w] || !n) { Q[i] = P[i]; Q[i + 1] = P[i + 1]; Q[i + 2] = P[i + 2]; continue; }
            let x = 0; let y = 0; let z = 0;
            for (let j = off[w]; j < off[w + 1]; j++) { const o = nb[j] * 3; x += P[o]; y += P[o + 1]; z += P[o + 2]; }
            Q[i] = P[i] + f * (x / n - P[i]);
            Q[i + 1] = P[i + 1] + f * (y / n - P[i + 1]);
            Q[i + 2] = P[i + 2] + f * (z / n - P[i + 2]);
        }
        [P, Q] = [Q, P];
    };
    for (let r = 0; r < rounds; r++) { step(0.5); step(-0.53); }
    for (let w = 0; w < W; w++) {
        for (let m = start[w]; m < start[w + 1]; m++) {
            const v = members[m] * 3;
            pos[v] = P[w * 3]; pos[v + 1] = P[w * 3 + 1]; pos[v + 2] = P[w * 3 + 2];
        }
    }
}

/** One round of subdivision: every triangle in four, the new points lifted onto the curve. */
function subdivide(g) {
    const { pos, uv, index } = g;
    const nv = pos.length / 3;
    const { id: wid, count: W } = weld(pos);
    const N = weldedNormals(pos, index, wid, W);
    const edges = new Map();
    const extra = [];
    const extraUv = [];
    const mid = (a, b) => {
        const key = a < b ? a * nv + b : b * nv + a;
        let v = edges.get(key);
        if (v !== undefined) return v;
        v = nv + extra.length / 3;
        edges.set(key, v);
        const ax = pos[a * 3]; const ay = pos[a * 3 + 1]; const az = pos[a * 3 + 2];
        const bx = pos[b * 3]; const by = pos[b * 3 + 1]; const bz = pos[b * 3 + 2];
        const mx = (ax + bx) / 2; const my = (ay + by) / 2; const mz = (az + bz) / 2;
        const na = wid[a] * 3;
        const nB = wid[b] * 3;
        // The midpoint pressed onto each end's tangent plane, the two averaged.
        const da = (mx - ax) * N[na] + (my - ay) * N[na + 1] + (mz - az) * N[na + 2];
        const db = (mx - bx) * N[nB] + (my - by) * N[nB + 1] + (mz - bz) * N[nB + 2];
        const px = mx - 0.5 * (da * N[na] + db * N[nB]);
        const py = my - 0.5 * (da * N[na + 1] + db * N[nB + 1]);
        const pz = mz - 0.5 * (da * N[na + 2] + db * N[nB + 2]);
        extra.push(mx + LIFT * (px - mx), my + LIFT * (py - my), mz + LIFT * (pz - mz));
        if (uv) extraUv.push((uv[a * 2] + uv[b * 2]) / 2, (uv[a * 2 + 1] + uv[b * 2 + 1]) / 2);
        return v;
    };
    const out = new Uint32Array(index.length * 4);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t]; const b = index[t + 1]; const c = index[t + 2];
        const ab = mid(a, b); const bc = mid(b, c); const ca = mid(c, a);
        out.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], t * 4);
    }
    const P = new Float32Array(pos.length + extra.length);
    P.set(pos);
    P.set(extra, pos.length);
    let U = null;
    if (uv) {
        U = new Float32Array(uv.length + extraUv.length);
        U.set(uv);
        U.set(extraUv, uv.length);
    }
    const faceIds = g.faceIds ? new Int32Array(g.faceIds.length * 4) : null;
    if (faceIds) for (let f = 0; f < g.faceIds.length; f++) faceIds.fill(g.faceIds[f], f * 4, f * 4 + 4);
    return {
        pos: P, uv: U, index: out, faceIds, groups: g.groups.map((gr) => ({ ...gr, start: gr.start * 4, count: gr.count * 4 })),
    };
}

/**
 * The drawn copy of scan geometry `src` (as edited), made smoother as
 * `opts` asks ({ normals, relax, levels }): a new geometry.
 */
export function smoothScan(src, opts) {
    const idx = src.index.array;
    let g = {
        pos: Float32Array.from(src.getAttribute('position').array),
        uv: src.getAttribute('uv') ? Float32Array.from(src.getAttribute('uv').array) : null,
        index: Uint32Array.from(idx),
        groups: src.groups.map((gr) => ({ ...gr })),
        faceIds: src.userData.faceIds || null,
    };
    const rounds = Math.max(0, Math.min(50, Math.round(opts.relax || 0)));
    if (rounds) relax(g.pos, g.index, weld(g.pos), rounds);
    let levels = Math.max(0, Math.min(3, Math.round(opts.levels || 0)));
    while (levels > 0 && (g.index.length / 3) * 4 ** levels > MAX_SMOOTH_FACES) levels--;
    for (let l = 0; l < levels; l++) g = subdivide(g);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
    if (g.uv) geo.setAttribute('uv', new THREE.BufferAttribute(g.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(g.index, 1));
    g.groups.forEach((gr) => geo.addGroup(gr.start, gr.count, gr.materialIndex));
    if ((opts.normals || 'scan') === 'smooth') {
        const { id: wid, count: W } = weld(g.pos);
        const N = weldedNormals(g.pos, g.index, wid, W);
        const nrm = new Float32Array(g.pos.length);
        for (let v = 0; v < wid.length; v++) nrm.set(N.subarray(wid[v] * 3, wid[v] * 3 + 3), v * 3);
        geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    } else {
        geo.computeVertexNormals();
    }
    geo.computeBoundingSphere();
    geo.userData.faceIds = g.faceIds;
    geo.userData.levels = levels;
    return geo;
}
