// A blossom: petals in rings about the end of a branch, opening as it
// finishes growing. Shared by the leaves drawn as meshes (a petal geometry,
// instanced, its outline for a wire) and the voxel tree (each petal's
// surface sampled onto the voxel grid).
//
// A flower's own frame: its axis +Y (the branch's direction), one unit its
// size. A petal's: it starts at the origin heading +Y, bending outward (+Z)
// along its length by Curl, its edges cupped back towards the axis by Cup,
// pointed at both ends. In the flower it is turned about its own length
// (Twist), tilted out from the axis by its ring's opening, and set round.

import * as THREE from 'three';

const U = 14; // grid along a petal
const V = 6; // across

/** A point of the unit petal at (u along 0..1, v across -1..1). */
export function petalPoint(p, u, v, out = [0, 0, 0]) {
    const k = (p.petalCurl || 0) * 1.6;
    let y;
    let z;
    let ty = 1;
    let tz = 0;
    if (Math.abs(k) < 1e-4) {
        y = u;
        z = 0;
    } else {
        y = Math.sin(k * u) / k;
        z = (1 - Math.cos(k * u)) / k;
        ty = Math.cos(k * u);
        tz = Math.sin(k * u);
    }
    const w = petalHalfWidth(p, u);
    // Cupped: the edges back towards the axis (against the outward normal).
    const cup = (p.petalCup || 0) * w * v * v * 0.9;
    out[0] = v * w;
    out[1] = y + tz * cup;
    out[2] = z - ty * cup;
    return out;
}

/** Half the petal's width at `u`: narrow at its base, widest past the middle, to a point. */
export function petalHalfWidth(p, u) {
    return (p.petalWidth || 0.5) * 0.5 * Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.6 * (1 - 0.2 * u);
}

export const petalKey = (p) => [p.petalWidth, p.petalCurl, p.petalCup].join('|');

/** The unit petal as a mesh (aAlong: how far along each vertex is, for its tip colour). */
export function petalGeometry(p) {
    const pos = new Float32Array((U + 1) * (V + 1) * 3);
    const along = new Float32Array((U + 1) * (V + 1));
    const q = [0, 0, 0];
    let i = 0;
    for (let a = 0; a <= U; a++) {
        for (let b = 0; b <= V; b++) {
            petalPoint(p, a / U, (b / V) * 2 - 1, q);
            pos.set(q, i * 3);
            along[i] = a / U;
            i += 1;
        }
    }
    const idx = [];
    for (let a = 0; a < U; a++) {
        for (let b = 0; b < V; b++) {
            const i0 = a * (V + 1) + b;
            const i1 = i0 + V + 1;
            idx.push(i0, i1, i0 + 1, i0 + 1, i1, i1 + 1);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
}

/** The unit petal's outline and midrib, as segments [ax, ay, az, bx, by, bz, ...]. */
export function petalEdges(p) {
    const out = [];
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    [-1, 0, 1].forEach((v) => {
        for (let k = 0; k < U; k++) {
            petalPoint(p, k / U, v, a);
            petalPoint(p, (k + 1) / U, v, b);
            out.push(...a, ...b);
        }
    });
    return Float32Array.from(out);
}

const D2R = Math.PI / 180;

/**
 * The petals of a flower opened `o` (0 a bud, 1 open), each a matrix in the
 * flower's frame, and the centre's radius there.
 */
export function flowerLayout(p, o) {
    const n = Math.max(2, Math.round(p.petals || 6));
    const rings = Math.max(1, Math.round(p.petalRings || 1));
    const open = Math.max(0, Math.min(1, o));
    // A bud (its petals closed about the axis, Bud size of their length) opening out to the blossom.
    const bud = Math.max(0.05, Math.min(1, p.budSize ?? 0.35));
    const grown = bud + (1 - bud) * open;
    const r0 = 0.02 + 0.12 * (p.blossomCentre || 0);
    const petals = [];
    const Ry = new THREE.Matrix4();
    const T = new THREE.Matrix4();
    const Rx = new THREE.Matrix4();
    const Rt = new THREE.Matrix4();
    const S = new THREE.Matrix4();
    for (let j = 0; j < rings; j++) {
        // Outer rings open widest and are longest; each ring sits between the petals of the one outside it.
        const inner = rings > 1 ? j / (rings - 1) : 0;
        const beta = (3 + ((p.petalOpen ?? 70) * (1 - 0.35 * inner) - 3) * open) * D2R;
        const len = (p.petalLength || 1) * (1 - 0.22 * inner) * grown;
        for (let k = 0; k < n; k++) {
            const phi = ((k + (j % 2) * 0.5) / n) * Math.PI * 2 + j * 0.31;
            const m = new THREE.Matrix4()
                .multiply(Ry.makeRotationY(phi))
                .multiply(T.makeTranslation(0, 0, r0 * (1 - 0.4 * inner)))
                .multiply(Rx.makeRotationX(beta))
                .multiply(Rt.makeRotationY((p.petalTwist || 0) * D2R))
                .multiply(S.makeScale(len, len, len));
            petals.push({ m, ring: j, len });
        }
    }
    return { petals, centre: 0.3 * (p.blossomCentre || 0) * (0.6 + 0.4 * open) };
}

/** About how much a flower of size `s` holds (petals as thin, the centre a ball). */
export function flowerVolume(p, s) {
    const { petals, centre } = flowerLayout(p, 1);
    let v = (4 / 3) * Math.PI * (centre * s) ** 3;
    petals.forEach((pt) => {
        const L = pt.len * s;
        v += L * (p.petalWidth || 0.5) * L * 0.6 * (0.03 * s);
    });
    return v;
}
