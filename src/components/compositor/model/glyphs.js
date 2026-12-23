// Glyphs: little bitmaps (4x4 to 32x32) drawn in the glyph editor, kept in
// sets in a library (model/glyphLibrary.js), and made into voxels by the
// Glyph and Glyph swarm objects (engine/glyphObject.js). Plain data and pure
// functions: no three, no React.
//
//   glyph   { id, name, char?, w, h, rows: ['0110', ...] }   (rows top first)
//   set     { name, glyphs: [glyph, ...] }   a set whose glyphs have `char`s
//           is a bitmap font: text can be typed in it
//
// An object keeps its own copy of the glyphs it draws (params.glyph, a
// swarm's params.glyphs, a bitmap font's params.glyphSet), so a project
// opens the same whatever the library holds now.

/** A voxel's shape (engine/glyphObject.js voxelGeometry). */
export const VOXEL_SHAPES = [
    ['cube', 'Cube (rounded by Radius)'], ['sphere', 'Sphere'], ['tetra', 'Tetrahedron'], ['octa', 'Octahedron'],
    ['dodeca', 'Dodecahedron'], ['icosa', 'Icosahedron'], ['tile', 'Flat square (in its plane)'], ['dot', 'Flat disc (in its plane)'],
    ['square', 'Flat square (facing the camera)'], ['disc', 'Flat disc (facing the camera)'],
];

export const MIN_SIZE = 4;
export const MAX_SIZE = 32;

const clampSize = (v) => Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(Number(v) || 8)));

/** An empty bitmap of w x h. */
export const emptyBits = (w, h) => new Uint8Array(w * h);

let idCounter = 0;
export const glyphId = () => `g${Date.now().toString(36)}${(idCounter++).toString(36)}`;

/** A glyph from bits (or rows), sized w x h. */
export function makeGlyph({ name = 'Glyph', char, w = 8, h = 8, bits, rows, id } = {}) {
    const g = { id: id || glyphId(), name, w, h, rows: rows || bitsToRows(bits || emptyBits(w, h), w, h) };
    if (char) g.char = char;
    return g;
}

export function bitsToRows(bits, w, h) {
    const rows = [];
    for (let y = 0; y < h; y++) {
        let s = '';
        for (let x = 0; x < w; x++) s += bits[y * w + x] ? '1' : '0';
        rows.push(s);
    }
    return rows;
}

/** A glyph's bitmap as a Uint8Array, w x h (a broken one is empty where it is short). */
export function rowsToBits(g) {
    const w = g?.w | 0;
    const h = g?.h | 0;
    const bits = new Uint8Array(Math.max(0, w * h));
    const rows = Array.isArray(g?.rows) ? g.rows : [];
    for (let y = 0; y < h; y++) {
        const r = rows[y] || '';
        for (let x = 0; x < w; x++) bits[y * w + x] = r[x] === '1' ? 1 : 0;
    }
    return bits;
}

/** A glyph as read from a file: sizes in range, rows of 0s and 1s, nothing else. */
export function cleanGlyph(g) {
    if (!g || typeof g !== 'object') return null;
    const w = Math.max(1, Math.min(256, g.w | 0));
    const h = Math.max(1, Math.min(256, g.h | 0));
    if (!w || !h) return null;
    const bits = rowsToBits({ ...g, w, h });
    const out = { id: typeof g.id === 'string' && g.id ? g.id : glyphId(), name: String(g.name || 'Glyph').slice(0, 80), w, h, rows: bitsToRows(bits, w, h) };
    if (typeof g.char === 'string' && g.char) out.char = [...g.char][0];
    return out;
}

export function cleanSet(s) {
    if (!s || typeof s !== 'object') return null;
    const glyphs = (Array.isArray(s.glyphs) ? s.glyphs : []).map(cleanGlyph).filter(Boolean);
    return { name: String(s.name || 'Glyphs').slice(0, 80), glyphs };
}

/** How many cells are filled. */
export const filledCount = (g) => (g?.rows || []).reduce((n, r) => n + (r.match(/1/g) || []).length, 0);

/** The filled cells, [x, y] (y down), in reading order. */
export function cellsOf(g) {
    const out = [];
    const rows = g?.rows || [];
    for (let y = 0; y < (g?.h | 0); y++) {
        const r = rows[y] || '';
        for (let x = 0; x < (g?.w | 0); x++) if (r[x] === '1') out.push([x, y]);
    }
    return out;
}

// ---- Edits: each takes bits (w x h) and returns new bits -------------------------------

/** Resized to w2 x h2, the drawing kept centred (cut where it no longer fits). */
export function resizeBits(bits, w, h, w2, h2) {
    w2 = clampSize(w2);
    h2 = clampSize(h2);
    const out = emptyBits(w2, h2);
    const ox = Math.floor((w2 - w) / 2);
    const oy = Math.floor((h2 - h) / 2);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const X = x + ox;
            const Y = y + oy;
            if (X >= 0 && Y >= 0 && X < w2 && Y < h2) out[Y * w2 + X] = bits[y * w + x];
        }
    }
    return { bits: out, w: w2, h: h2 };
}

/** Moved by dx, dy, wrapping round. */
export function shiftBits(bits, w, h, dx, dy) {
    const out = emptyBits(w, h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            out[(((y + dy) % h) + h) % h * w + ((((x + dx) % w) + w) % w)] = bits[y * w + x];
        }
    }
    return out;
}

export function flipBits(bits, w, h, across = true) {
    const out = emptyBits(w, h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) out[y * w + x] = across ? bits[y * w + (w - 1 - x)] : bits[(h - 1 - y) * w + x];
    }
    return out;
}

/** A quarter turn clockwise: w and h swap. */
export function rotateBits(bits, w, h) {
    const out = emptyBits(h, w);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) out[x * h + (h - 1 - y)] = bits[y * w + x];
    }
    return { bits: out, w: h, h: w };
}

export const invertBits = (bits) => bits.map((b) => (b ? 0 : 1));

/** The cells of a line from (x0, y0) to (x1, y1) (Bresenham). */
export function lineCells(x0, y0, x1, y1) {
    const out = [];
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (let guard = 0; guard < 4096; guard++) {
        out.push([x, y]);
        if (x === x1 && y === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x += sx; }
        if (e2 <= dx) { err += dx; y += sy; }
    }
    return out;
}

/** The cells of a rectangle's outline (or all of it, filled). */
export function rectCells(x0, y0, x1, y1, filled) {
    const out = [];
    const [ax, bx] = x0 < x1 ? [x0, x1] : [x1, x0];
    const [ay, by] = y0 < y1 ? [y0, y1] : [y1, y0];
    for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
            if (filled || x === ax || x === bx || y === ay || y === by) out.push([x, y]);
        }
    }
    return out;
}

/** The cells of an ellipse in the box (outline, or filled). */
export function ellipseCells(x0, y0, x1, y1, filled) {
    const [ax, bx] = x0 < x1 ? [x0, x1] : [x1, x0];
    const [ay, by] = y0 < y1 ? [y0, y1] : [y1, y0];
    const cx = (ax + bx) / 2;
    const cy = (ay + by) / 2;
    const rx = (bx - ax) / 2 + 0.5;
    const ry = (by - ay) / 2 + 0.5;
    const inside = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    const out = [];
    for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
            if (!inside(x, y)) continue;
            if (filled || !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) out.push([x, y]);
        }
    }
    return out;
}

/** The cells joined to (x, y) that are as it is (4-way): what a fill changes. */
export function floodCells(bits, w, h, x, y) {
    if (x < 0 || y < 0 || x >= w || y >= h) return [];
    const want = bits[y * w + x];
    const seen = new Uint8Array(w * h);
    const out = [];
    const stack = [[x, y]];
    while (stack.length) {
        const [cx, cy] = stack.pop();
        if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
        const i = cy * w + cx;
        if (seen[i] || bits[i] !== want) continue;
        seen[i] = 1;
        out.push([cx, cy]);
        stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
    return out;
}

/** `cells` and their mirrors (across the middle, up and down, or both). */
export function mirrored(cells, w, h, mx, my) {
    if (!mx && !my) return cells;
    const out = [...cells];
    cells.forEach(([x, y]) => {
        if (mx) out.push([w - 1 - x, y]);
        if (my) out.push([x, h - 1 - y]);
        if (mx && my) out.push([w - 1 - x, h - 1 - y]);
    });
    return out;
}

export function setCells(bits, w, h, cells, v) {
    const out = bits.slice();
    cells.forEach(([x, y]) => { if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = v; });
    return out;
}

/** The bitmap's filled box: { x0, y0, x1, y1 } (inclusive), or null when empty. */
export function inkBox(bits, w, h) {
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!bits[y * w + x]) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Its drawing moved to the middle. */
export function centreBits(bits, w, h) {
    const b = inkBox(bits, w, h);
    if (!b) return bits;
    const dx = Math.floor((w - (b.x1 - b.x0 + 1)) / 2) - b.x0;
    const dy = Math.floor((h - (b.y1 - b.y0 + 1)) / 2) - b.y0;
    return shiftBits(bits, w, h, dx, dy);
}

// ---- A bitmap font: text typed in a set's glyphs ----------------------------------------

/** A set's glyphs by character. */
export function charMap(set) {
    const m = new Map();
    (set?.glyphs || []).forEach((g) => { if (g.char && !m.has(g.char)) m.set(g.char, g); });
    return m;
}

/**
 * Text laid out in a bitmap font: one bitmap of the lines, each glyph at its
 * ink's width (`mono` keeps every glyph's full width), `spacing` cells
 * between letters, `lineGap` between lines, a space as wide as the font's
 * typical letter. Characters the set lacks are tried in the other case,
 * then left as a space. { w, h, bits } (empty: w = h = 0).
 */
export function layoutBitmapText(text, set, {
    spacing = 1, lineGap = 1, align = 'center', mono = false,
} = {}) {
    const map = charMap(set);
    if (!map.size) return { w: 0, h: 0, bits: emptyBits(0, 0) };
    const cellH = Math.max(...[...map.values()].map((g) => g.h));
    const widths = [...map.values()].map((g) => g.w);
    const spaceW = Math.max(1, Math.round(widths.reduce((a, b) => a + b, 0) / widths.length / 2));
    const lookup = (c) => map.get(c) || map.get(c.toUpperCase()) || map.get(c.toLowerCase()) || null;
    // Each glyph's bits and the columns of it to keep.
    const pieces = (line) => [...line].map((c) => {
        const g = c === ' ' ? null : lookup(c);
        if (!g) return { w: spaceW, g: null };
        const bits = rowsToBits(g);
        let x0 = 0;
        let x1 = g.w - 1;
        if (!mono) {
            const b = inkBox(bits, g.w, g.h);
            if (!b) return { w: spaceW, g: null };
            x0 = b.x0;
            x1 = b.x1;
        }
        return { w: x1 - x0 + 1, g, bits, x0 };
    });
    const lines = String(text ?? '').split('\n').map(pieces);
    const lineW = lines.map((ps) => ps.reduce((a, p, i) => a + p.w + (i ? Math.max(0, spacing) : 0), 0));
    const W = Math.max(0, ...lineW);
    const gap = Math.max(0, Math.round(lineGap));
    const H = lines.length * cellH + (lines.length - 1) * gap;
    if (!W || !H) return { w: 0, h: 0, bits: emptyBits(0, 0) };
    const bits = emptyBits(W, H);
    // Which letter each cell is of, and which line each row is (for what spins letter by letter).
    const letter = new Int32Array(W * H).fill(-1);
    const lineOfRow = new Int16Array(H).fill(-1);
    let id = 0;
    lines.forEach((ps, li) => {
        let x = align === 'left' ? 0 : align === 'right' ? W - lineW[li] : Math.floor((W - lineW[li]) / 2);
        const top = li * (cellH + gap);
        for (let y = 0; y < cellH; y++) lineOfRow[top + y] = li;
        ps.forEach((p, i) => {
            if (i) x += Math.max(0, spacing);
            if (p.g) {
                // Glyphs stand on the line: shorter ones sit at its foot.
                const oy = top + (cellH - p.g.h);
                for (let y = 0; y < p.g.h; y++) {
                    for (let cx = 0; cx < p.w; cx++) {
                        if (p.bits[y * p.g.w + p.x0 + cx]) {
                            bits[(oy + y) * W + x + cx] = 1;
                            letter[(oy + y) * W + x + cx] = id;
                        }
                    }
                }
                id++;
            }
            x += p.w;
        });
    });
    return {
        w: W, h: H, bits, letter, lineOfRow,
    };
}

// ---- Curves: density and size across depth ---------------------------------------------

/** A curve's points as given: [[x, y], ...], x from 0 to 1 increasing, y 0..1; never fewer than two. */
export function cleanCurve(pts, def = [[0, 1], [1, 1]]) {
    const list = (Array.isArray(pts) ? pts : [])
        .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([x, y]) => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))])
        .sort((a, b) => a[0] - b[0]);
    if (list.length < 2) return def.map((p) => [...p]);
    list[0][0] = 0;
    list[list.length - 1][0] = 1;
    return list;
}

/**
 * The curve at x (0..1): monotone cubic through its points (Fritsch-Carlson),
 * so it never overshoots between them and stays in 0..1.
 */
export function curveAt(pts, x) {
    const c = cleanCurve(pts);
    const n = c.length;
    if (x <= 0) return c[0][1];
    if (x >= 1) return c[n - 1][1];
    let i = 0;
    while (i < n - 2 && x > c[i + 1][0]) i++;
    const [x0, y0] = c[i];
    const [x1, y1] = c[i + 1];
    const hh = x1 - x0;
    if (hh <= 1e-9) return y1;
    const slope = (a, b) => (c[b][1] - c[a][1]) / Math.max(1e-9, c[b][0] - c[a][0]);
    const d = slope(i, i + 1);
    const tangent = (k) => {
        if (k === 0) return slope(0, 1);
        if (k === n - 1) return slope(n - 2, n - 1);
        const a = slope(k - 1, k);
        const b = slope(k, k + 1);
        if (a * b <= 0) return 0;
        return (2 * a * b) / (a + b);
    };
    let m0 = tangent(i);
    let m1 = tangent(i + 1);
    if (d === 0) { m0 = 0; m1 = 0; }
    const t = (x - x0) / hh;
    const t2 = t * t;
    const t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * hh * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * hh * m1;
    return Math.max(0, Math.min(1, y));
}

/** A curve sampled at n points from 0 to 1, for drawing and for fast lookups. */
export function curveTable(pts, n = 256) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = curveAt(pts, i / (n - 1));
    return out;
}

export const tableAt = (tab, x) => {
    const n = tab.length;
    const f = Math.max(0, Math.min(1, x)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    const t = f - i;
    return tab[i] * (1 - t) + tab[i + 1] * t;
};

export const CURVE_PRESETS = [
    ['Flat', [[0, 1], [1, 1]]],
    ['More far', [[0, 0.08], [0.45, 0.45], [1, 1]]],
    ['More near', [[0, 1], [0.55, 0.45], [1, 0.08]]],
    ['Middle', [[0, 0.05], [0.5, 1], [1, 0.05]]],
    ['Ends', [[0, 1], [0.5, 0.1], [1, 1]]],
];

// ---- Seeded randomness --------------------------------------------------------------

/** A small seeded PRNG (mulberry32). */
export function rng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A number from 0 to 1 for an integer key and a seed, the same every time. */
export function hash01(i, seed = 0) {
    let h = Math.imul((i | 0) ^ 0x27d4eb2d, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca77);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae3d);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---- Reveal order ----------------------------------------------------------------------

export const REVEAL_ORDERS = [
    ['random', 'At random'], ['rows', 'Row by row (top first)'], ['columns', 'Column by column (left first)'],
    ['centre', 'From the middle out'], ['edges', 'From the edges in'], ['front', 'Front layer first'],
];

/**
 * Where each voxel comes in its Reveal (0 first, 1 last), for voxels at
 * cells (x, y) of a w x h glyph and layer l of L.
 */
export function revealRank(order, x, y, l, w, h, L, key, seed = 0) {
    const r = hash01(key, seed + 17);
    const jit = 0.02 * r;
    switch (order) {
        case 'rows': return Math.min(1, (y + (x + 0.5) / w) / Math.max(1, h) + jit);
        case 'columns': return Math.min(1, (x + (y + 0.5) / h) / Math.max(1, w) + jit);
        case 'centre':
        case 'edges': {
            const dx = (x + 0.5) / w - 0.5;
            const dy = (y + 0.5) / h - 0.5;
            const d = Math.min(1, Math.sqrt(dx * dx + dy * dy) / 0.7072);
            return Math.min(1, (order === 'centre' ? d : 1 - d) * 0.96 + jit);
        }
        case 'front': return Math.min(1, (l + r) / Math.max(1, L));
        case 'random':
        default: return r;
    }
}

// ---- Starter set (in the code, never saved over) ----------------------------------------

const G = (name, rows) => ({ id: `starter-${name.toLowerCase().replace(/\s+/g, '-')}`, name, w: rows[0].length, h: rows.length, rows });

export const STARTER_SET = {
    name: 'Starter',
    builtIn: true,
    glyphs: [
        G('Heart', [
            '01101100',
            '11111110',
            '11111110',
            '11111110',
            '01111100',
            '00111000',
            '00010000',
            '00000000',
        ]),
        G('Star', [
            '00010000',
            '00010000',
            '00111000',
            '11111110',
            '01111100',
            '00111000',
            '01101100',
            '01000100',
        ]),
        G('Smile', [
            '00111100',
            '01000010',
            '10100101',
            '10000001',
            '10100101',
            '10011001',
            '01000010',
            '00111100',
        ]),
        G('Diamond', [
            '00011000',
            '00111100',
            '01111110',
            '11111111',
            '11111111',
            '01111110',
            '00111100',
            '00011000',
        ]),
        G('Cross', [
            '00111100',
            '00111100',
            '11111111',
            '11111111',
            '11111111',
            '11111111',
            '00111100',
            '00111100',
        ]),
        G('Arrow', [
            '00011000',
            '00111100',
            '01111110',
            '11111111',
            '00111100',
            '00111100',
            '00111100',
            '00111100',
        ]),
        G('Note', [
            '00011111',
            '00011111',
            '00010001',
            '00010001',
            '00010001',
            '01110111',
            '11111111',
            '01100110',
        ]),
        G('Ring', [
            '00111100',
            '01111110',
            '11100111',
            '11000011',
            '11000011',
            '11100111',
            '01111110',
            '00111100',
        ]),
        G('Bolt', [
            '00001110',
            '00011100',
            '00111000',
            '01111110',
            '00011100',
            '00111000',
            '00110000',
            '01000000',
        ]),
        G('Eye', [
            '0000000000',
            '0011111100',
            '0110000110',
            '1100110011',
            '1101111011',
            '1100110011',
            '0110000110',
            '0011111100',
        ]),
    ],
};

/** The default glyph an object starts with: the sketch's heart. */
export const DEFAULT_GLYPH = STARTER_SET.glyphs[0];
