// The tree: nodes and the branches between them, grown breadth first from
// the root (the start node, at the object's origin).
//
// Every node's randomness comes from the seed and its own path (its id is a
// hash of its parent's id and which child it is), so more levels, or more
// nodes allowed, keep the branches already there.
//
//   node    { id, depth, pos, dir, parent, children, dist (path length from
//           the root), branch (the one into it), rnd }
//   branch  { parent, child, depth (the child's), pts (flat xyz), al (each
//           point's fraction along it), len, r0, r1 (thickness at each end),
//           dist0 (distance from the root where it starts) }
//
// Growth is drawn, not built: a branch into a node at depth d shows the
// fraction clamp(grow - (d - 1), 0, 1) of its length (see pointAt).
//
// Plain functions: no three, no React.

import { hash, rng, noise3 } from '../../manifolds/model/random';

export const STRUCT_KEYS = [
    'form', 'seed', 'levels', 'branches', 'branchVar', 'rootBranches', 'prune', 'leader', 'length', 'lengthDecay', 'lengthVar',
    'spread', 'spreadVar', 'twist', 'gravity', 'curve', 'gnarl', 'gnarlFreq', 'organic', 'snap', 'maxNodes', 'segments',
    'radius', 'radiusDecay', 'radiusMin',
];
export const structKey = (p) => STRUCT_KEYS.map((k) => p[k]).join('|');

const D2R = Math.PI / 180;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Two unit vectors perpendicular to `d` (and to each other), stable for a given d. */
export function basis(d) {
    const ref = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(d, ref));
    const v = cross(d, u);
    return [u, v];
}

const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const DIAG = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) DIAG.push(norm([x, y, z]));

/** The allowed direction nearest `d`, not straight back, and not one already taken. */
function snapDir(d, set, back, taken) {
    let best = null;
    let bestDot = -2;
    set.forEach((a) => {
        if (dot(a, back) > 0.99) return;
        const k = a.join();
        const dd = dot(a, d) - (taken.has(k) ? 1.5 : 0);
        if (dd > bestDot) { bestDot = dd; best = a; }
    });
    taken.add(best.join());
    return best;
}

/** Evenly spread directions on a sphere (Fibonacci), turned by the seed. */
function sphereDirs(n, r) {
    const out = [];
    const ga = Math.PI * (3 - Math.sqrt(5));
    const off = r() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
        const y = n === 1 ? 1 : 1 - (2 * (i + 0.5)) / n;
        const rad = Math.sqrt(Math.max(0, 1 - y * y));
        const a = i * ga + off;
        out.push([Math.cos(a) * rad, y, Math.sin(a) * rad]);
    }
    return out;
}

function cubic(p0, c1, c2, p3, t) {
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    return [
        a * p0[0] + b * c1[0] + c * c2[0] + d * p3[0],
        a * p0[1] + b * c1[1] + c * c2[1] + d * p3[1],
        a * p0[2] + b * c1[2] + c * c2[2] + d * p3[2],
    ];
}

/** A branch's points from `from` (arriving along `inDir`) heading `dir` for `L`. */
function branchPoints(p, from, inDir, dir, L, r, snapped, seed) {
    const S = Math.max(2, Math.round(p.segments));
    const pts = [];
    if (snapped) {
        // Axis-aligned: straight, or stepped sideways (gnarl) like a circuit trace.
        const steps = p.gnarl > 0 ? 1 + Math.floor(p.gnarl * 3) : 0;
        if (!steps) {
            for (let j = 0; j <= S; j++) pts.push(add(from, mul(dir, (L * j) / S)));
            return pts;
        }
        const side = AXES.filter((a) => Math.abs(dot(a, dir)) < 0.01);
        let at = from;
        pts.push(at);
        const fwd = L / (steps + 1);
        for (let s = 0; s <= steps; s++) {
            at = add(at, mul(dir, fwd));
            pts.push(at);
            if (s < steps) {
                const a = side[Math.floor(r() * side.length)];
                at = add(at, mul(a, fwd * p.gnarl * (0.4 + r() * 0.6)));
                pts.push(at);
            }
        }
        return pts;
    }
    const end = add(from, mul(dir, L));
    const [u, v] = basis(dir);
    const curve = p.curve;
    const wob = p.organic * curve * 0.3 * L;
    const c1 = add(from, mul(inDir, L * curve * 0.5));
    const c2 = add(sub(end, mul(dir, L * curve * 0.3)), add(mul(u, wob * r.signed()), mul(v, wob * r.signed())));
    const g = p.gnarl * L * 0.22;
    for (let j = 0; j <= S; j++) {
        const t = j / S;
        let q = cubic(from, c1, c2, end, t);
        if (g > 0 && j > 0 && j < S) {
            const env = Math.sin(Math.PI * t);
            const f = t * p.gnarlFreq * 3;
            q = add(q, add(mul(u, g * env * noise3(seed, f, 0.5, 1.5)), mul(v, g * env * noise3(seed, f, 7.5, 3.5))));
        }
        pts.push(q);
    }
    return pts;
}

/** Build the tree for these parameters. */
export function buildTree(p) {
    const levels = Math.max(1, Math.round(p.levels));
    const maxNodes = Math.max(2, Math.round(p.maxNodes));
    const org = p.organic;
    const snapSet = p.snap === 'axes' || (p.form === 'circuit' && p.snap === 'free') ? AXES : p.snap === 'diagonals' ? DIAG : null;
    const rootDir = p.form === 'lightning' ? [0, -1, 0] : [0, 1, 0];
    const radiusAt = (d) => Math.max(p.radiusMin, p.radius * p.radiusDecay ** d);

    const nodes = [{
        id: hash(p.seed, 1), depth: 0, pos: [0, 0, 0], dir: rootDir, parent: -1, children: [], dist: 0, branch: -1, rnd: rng(hash(p.seed, 2))(),
    }];
    const branches = [];
    let capped = false;
    let maxDist = 1e-6;
    let minY = 0;
    let maxY = 0;

    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.depth >= levels) continue;
        const r = rng(hash(p.seed, n.id));
        // How many children.
        let k;
        if (n.depth === 0 && p.form === 'burst') k = Math.max(1, Math.round(p.rootBranches));
        else if (n.depth === 0 && (p.form === 'tree' || p.form === 'lightning')) k = 1;
        else {
            k = Math.max(1, Math.round(p.branches));
            if (r() < p.branchVar * org) k = Math.max(1, k + (r() < 0.5 ? -1 : 1));
        }
        const [u0, v0] = basis(n.dir);
        const roll = p.twist * D2R * n.depth + r() * org * Math.PI * 2;
        const dirs = n.depth === 0 && p.form === 'burst' ? sphereDirs(k, r) : null;
        const taken = new Set();
        for (let c = 0; c < k; c++) {
            if (nodes.length >= maxNodes) { capped = true; break; }
            const cr = rng(hash(p.seed, n.id, c + 17));
            const trunk = n.depth === 0 && k === 1;
            const lead = !trunk && !dirs && c === 0 && cr() < (p.form === 'lightning' ? Math.max(0.85, p.leader) : p.leader);
            // A pruned child (never the trunk or a leader); lightning keeps its side forks rare.
            const pruneP = p.form === 'lightning' && !lead ? Math.max(p.prune, 0.55) : p.prune;
            if (!trunk && !lead && n.depth > 0 && cr() < pruneP) continue;
            let dir;
            if (dirs) {
                dir = dirs[c];
            } else if (trunk) {
                dir = norm(add(n.dir, mul([cr.signed(), 0, cr.signed()], 0.15 * org)));
            } else {
                const az = roll + (Math.PI * 2 * c) / k + org * p.spreadVar * cr.signed() * (Math.PI / k);
                let polar = p.spread * D2R * (1 + org * p.spreadVar * cr.signed() * 0.8);
                if (lead) polar *= 0.18;
                if (k === 1) polar *= 0.5 * cr.signed();
                const side = add(mul(u0, Math.cos(az)), mul(v0, Math.sin(az)));
                dir = norm(add(mul(n.dir, Math.cos(polar)), mul(side, Math.sin(polar))));
            }
            if (p.gravity) dir = norm(add(dir, [0, p.gravity * 0.6, 0]));
            if (snapSet) dir = snapDir(dir, snapSet, mul(n.dir, -1), taken);
            let L = p.length * p.lengthDecay ** n.depth * Math.max(0.15, 1 + p.lengthVar * org * cr.soft());
            if (lead) L *= 1.08;
            const pts = branchPoints(p, n.pos, n.dir, dir, L, cr, !!snapSet, hash(p.seed, n.id, c, 99));
            // Each point's fraction along it.
            const al = [0];
            let total = 0;
            for (let j = 1; j < pts.length; j++) {
                total += len(sub(pts[j], pts[j - 1]));
                al.push(total);
            }
            for (let j = 0; j < al.length; j++) al[j] = total > 0 ? al[j] / total : j / (al.length - 1);
            const end = pts[pts.length - 1];
            const last = norm(sub(end, pts[pts.length - 2]));
            const child = {
                id: hash(n.id, c + 1),
                depth: n.depth + 1,
                pos: end,
                dir: last,
                parent: i,
                children: [],
                dist: n.dist + total,
                branch: branches.length,
                rnd: cr(),
            };
            const flat = new Float32Array(pts.length * 3);
            for (let j = 0; j < pts.length; j++) {
                const q = pts[j];
                flat[j * 3] = q[0]; flat[j * 3 + 1] = q[1]; flat[j * 3 + 2] = q[2];
                if (q[1] < minY) minY = q[1];
                if (q[1] > maxY) maxY = q[1];
            }
            branches.push({
                parent: i, child: nodes.length, depth: child.depth, pts: flat, al, len: total, r0: radiusAt(n.depth), r1: radiusAt(child.depth), dist0: n.dist,
            });
            n.children.push(nodes.length);
            nodes.push(child);
            maxDist = Math.max(maxDist, child.dist);
        }
        if (capped) break;
    }
    return {
        nodes, branches, levels, maxDist, minY, maxY, capped,
    };
}

/** How much of the branch into a node at `depth` shows at growth `g`. */
export const growthOf = (g, depth) => Math.min(1, Math.max(0, g - (depth - 1)));

/** The point a fraction `f` along a branch (into `out`, [x, y, z]). */
export function pointAt(b, f, out = [0, 0, 0]) {
    const { al, pts } = b;
    const n = al.length;
    if (f <= 0) { out[0] = pts[0]; out[1] = pts[1]; out[2] = pts[2]; return out; }
    if (f >= 1) { out[0] = pts[n * 3 - 3]; out[1] = pts[n * 3 - 2]; out[2] = pts[n * 3 - 1]; return out; }
    let j = 1;
    while (j < n - 1 && al[j] < f) j++;
    const t = (f - al[j - 1]) / Math.max(1e-9, al[j] - al[j - 1]);
    for (let c = 0; c < 3; c++) out[c] = pts[(j - 1) * 3 + c] + (pts[j * 3 + c] - pts[(j - 1) * 3 + c]) * t;
    return out;
}

/** The direction a fraction `f` along a branch. */
export function tangentAt(b, f) {
    const { al, pts } = b;
    const n = al.length;
    let j = 1;
    while (j < n - 1 && al[j] < f) j++;
    return norm([pts[j * 3] - pts[(j - 1) * 3], pts[j * 3 + 1] - pts[(j - 1) * 3 + 1], pts[j * 3 + 2] - pts[(j - 1) * 3 + 2]]);
}

/**
 * The sites at growth g: growing tips, ends, or every node reached.
 * Each { node, pos, depth, f (how grown its branch is), tangent }.
 */
export function sitesAt(tree, g, which) {
    const out = [];
    const { nodes, branches } = tree;
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (i === 0) {
            if (which === 'nodes' && g >= 0) out.push({ node: 0, pos: n.pos.slice(), depth: 0, f: 1, tangent: n.dir });
            continue;
        }
        const b = branches[n.branch];
        const f = growthOf(g, n.depth);
        if (f <= 0) continue;
        const leaf = !n.children.length;
        const atTip = leaf || g <= n.depth;
        if (which === 'tips' && !atTip) continue;
        if (which === 'ends' && !(leaf && f >= 1)) continue;
        if (which === 'nodes' && f < 1 && !atTip) continue;
        out.push({
            node: i, pos: pointAt(b, f), depth: n.depth, f, tangent: tangentAt(b, f),
        });
    }
    return out;
}

/** The sway offset of a point (object space) whose distance from the root, normalised, is w. Mirrors the shaders' treeSway. */
export function swayAt(p, phase, x, y, z, w, out = [0, 0, 0]) {
    if (p.sway <= 0) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
    const k = p.sway * w * w;
    const qx = x * p.swayScale;
    const qy = y * p.swayScale;
    const qz = z * p.swayScale;
    out[0] = k * Math.sin(qy * 1.7 + qz * 0.9 + phase);
    out[1] = k * 0.6 * Math.sin(qz * 1.3 + qx * 1.1 + phase + 1.7);
    out[2] = k * Math.sin(qx * 1.5 + qy * 0.7 + phase + 3.1);
    return out;
}
