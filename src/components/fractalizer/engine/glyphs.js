// Text: glyphs that stay sharp at any size, and an instanced layer of glyph
// quads, each label set at a point in the tree, facing the camera or set in
// the scene like a sign.
//
// Fonts: any CSS font (quadtree/fonts.js, the site's and the system's, or one
// by name), or two drawn here: seven-segment (LCD digits and the letters
// they can make) and a 5×7 dot matrix. Characters a drawn font lacks fall
// back to the site's mono.
//
// Nothing is a stretched bitmap:
//   drawn fonts  worked out per pixel in the shader from the glyph's shape
//                (which segments, which dots), so edges are exact however
//                close the camera gets
//   CSS fonts    a signed distance field atlas (each glyph rasterised large,
//                four times its cell, then the distance to its edge at every
//                texel; made for each character when first needed), so edges are
//                re-drawn sharp when magnified rather than blurred
//   2D labels    drawn as vectors at their size (drawText)

import * as THREE from 'three';
import { glyphFont } from '../../quadtree/fonts';
import { GLASS_STENCIL } from '../../studio/meshGlass';

const CELL = 128; // atlas px per glyph cell
const EM = 92; // font px in a cell
const RADIUS = 14; // the distance field's reach, atlas px
const COLS = 16;
const FIRST = 32;
const LAST = 126;
const ROWS = Math.ceil((LAST - FIRST + 1) / COLS);
const CELL_EM = CELL / EM;
const SUPER = 4; // a glyph is rasterised this many times its cell for its field
const HI = CELL * SUPER;

// Seven segments: a top, b upper right, c lower right, d bottom, e lower left, f upper left, g middle.
const SEG = {
    0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg',
    A: 'abcefg', B: 'cdefg', C: 'adef', D: 'bcdeg', E: 'adefg', F: 'aefg', G: 'acdef', H: 'bcefg', I: 'ef', J: 'bcde',
    L: 'def', N: 'ceg', O: 'abcdef', P: 'abefg', Q: 'abcfg', R: 'eg', S: 'acdfg', T: 'defg', U: 'bcdef', Y: 'bcdfg', Z: 'abdeg',
    '-': 'g', _: 'd', '=': 'dg', '"': 'bf', "'": 'f', '°': 'abfg',
};
// Segment geometry, in ems about the glyph's middle (the shader's SEG_* are these).
const SEG_W = 0.5;
const SEG_H = 0.86;
const SEG_T = 0.11;
const SEG_GAP = SEG_T * 0.18;

// A 5×7 dot matrix, rows top down, 5 bits each.
const DOTS = {
    0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14],
    4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14], 6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8],
    8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
    A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28],
    E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
    I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
    M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
    Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
    U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
    Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
    '-': [0, 0, 0, 31, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12], ':': [0, 12, 12, 0, 12, 12, 0], '+': [0, 4, 4, 31, 4, 4, 0],
    '/': [0, 1, 2, 4, 8, 16, 0], '#': [10, 10, 31, 10, 31, 10, 10], '=': [0, 0, 31, 0, 31, 0, 0], _: [0, 0, 0, 0, 0, 0, 31],
    '%': [24, 25, 2, 4, 8, 19, 3], '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8], '[': [14, 8, 8, 8, 8, 8, 14],
    ']': [14, 2, 2, 2, 2, 2, 14], '<': [2, 4, 8, 16, 8, 4, 2], '>': [8, 4, 2, 1, 2, 4, 8], '!': [4, 4, 4, 4, 4, 0, 4],
    '?': [14, 17, 1, 2, 4, 0, 4], '*': [0, 4, 21, 14, 21, 4, 0], ',': [0, 0, 0, 0, 12, 4, 8], x: [0, 0, 17, 10, 4, 10, 17],
};
const DOT_PITCH = 0.9 / 7;
const DOT_SIZE = DOT_PITCH * 0.78;

const SEG_BITS = {
    a: 1, b: 2, c: 4, d: 8, e: 16, f: 32, g: 64,
};

/** A character's segments as bits (a = 1 ... g = 64), or -1 where seven segments can't draw it. */
export function segMask(ch) {
    const s = SEG[ch] ?? SEG[ch.toUpperCase()];
    if (s === undefined) return -1;
    let m = 0;
    for (const c of s) m |= SEG_BITS[c];
    return m;
}

/** A character's dots as two numbers (rows 0-3, rows 4-6; 5 bits a row), or null where the matrix lacks it. */
export function dotMask(ch) {
    const rows = DOTS[ch] ?? DOTS[ch.toUpperCase()];
    if (!rows) return null;
    let lo = 0;
    let hi = 0;
    rows.forEach((b, r) => {
        if (r < 4) lo |= b << (5 * r);
        else hi |= b << (5 * (r - 4));
    });
    return [lo, hi];
}

/** Seven segments centred on (cx, cy), `em` px to the em (y down). */
function drawSegments(g, mask, cx, cy, em) {
    const w = SEG_W * em;
    const hh = SEG_H * em;
    const t = SEG_T * em;
    const gap = SEG_GAP * em;
    const left = cx - w / 2;
    const top = cy - hh / 2;
    const H = (x, y, len) => {
        g.moveTo(x + gap, y);
        g.lineTo(x + t / 2 + gap, y - t / 2);
        g.lineTo(x + len - t / 2 - gap, y - t / 2);
        g.lineTo(x + len - gap, y);
        g.lineTo(x + len - t / 2 - gap, y + t / 2);
        g.lineTo(x + t / 2 + gap, y + t / 2);
        g.closePath();
    };
    const V = (x, y, len) => {
        g.moveTo(x, y + gap);
        g.lineTo(x + t / 2, y + t / 2 + gap);
        g.lineTo(x + t / 2, y + len - t / 2 - gap);
        g.lineTo(x, y + len - gap);
        g.lineTo(x - t / 2, y + len - t / 2 - gap);
        g.lineTo(x - t / 2, y + t / 2 + gap);
        g.closePath();
    };
    const hl = hh / 2;
    g.beginPath();
    if (mask & 1) H(left, top, w);
    if (mask & 64) H(left, cy, w);
    if (mask & 8) H(left, top + hh, w);
    if (mask & 32) V(left, top, hl);
    if (mask & 2) V(left + w, top, hl);
    if (mask & 16) V(left, cy, hl);
    if (mask & 4) V(left + w, cy, hl);
    g.fill();
}

/** A dot-matrix glyph centred on (cx, cy). */
function drawDots(g, rows, cx, cy, em) {
    const pitch = DOT_PITCH * em;
    const dot = DOT_SIZE * em;
    const left = cx - (pitch * 5) / 2;
    const top = cy - (pitch * 7) / 2;
    rows.forEach((bits, r) => {
        for (let c = 0; c < 5; c++) {
            if (bits & (1 << (4 - c))) g.fillRect(left + c * pitch, top + r * pitch, dot, dot);
        }
    });
}

// ---- The distance field (Felzenszwalb & Huttenlocher's exact Euclidean distance transform) ----

const INF = 1e20;

function edt1d(grid, offset, stride, length, f, v, z) {
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    f[0] = grid[offset];
    for (let q = 1, k = 0, s = 0; q < length; q++) {
        f[q] = grid[offset + q * stride];
        const q2 = q * q;
        do {
            const r = v[k];
            s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2;
        } while (s <= z[k] && --k > -1);
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
    }
    for (let q = 0, k = 0; q < length; q++) {
        while (z[k + 1] < q) k++;
        const r = v[k];
        const qr = q - r;
        grid[offset + q * stride] = f[r] + qr * qr;
    }
}

function edt(grid, size, f, v, z) {
    for (let x = 0; x < size; x++) edt1d(grid, x, size, size, f, v, z);
    for (let y = 0; y < size; y++) edt1d(grid, y * size, 1, size, f, v, z);
}

export class GlyphAtlas {
    constructor() {
        this.W = CELL * COLS;
        this.H = CELL * ROWS;
        this.data = new Uint8Array(this.W * this.H);
        this.texture = new THREE.DataTexture(this.data, this.W, this.H, THREE.RedFormat, THREE.UnsignedByteType);
        this.texture.generateMipmaps = true;
        this.texture.minFilter = THREE.LinearMipmapLinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.unpackAlignment = 1;
        this.texture.anisotropy = 4;
        this.adv = new Float32Array(LAST + 1).fill(0.6);
        this.ready = new Uint8Array(LAST + 1);
        this.key = '';
        this.font = 'mono';
        this.css = glyphFont({ glyphFont: 'mono', glyphWeight: 500 }, EM);
        this.onChange = null;
        this.cellEm = CELL_EM;
        // Each glyph is rasterised SUPER times larger than its cell before its distance field is taken.
        this.hi = document.createElement('canvas');
        this.hi.width = HI;
        this.hi.height = HI;
        const n = HI * HI;
        this.outer = new Float64Array(n);
        this.inner = new Float64Array(n);
        this.f = new Float64Array(HI);
        this.v = new Uint16Array(HI);
        this.z = new Float64Array(HI + 1);
    }

    /** Set up for these parameters' font (glyphFont, glyphFontCustom, glyphWeight, glyphItalic) if it changed. */
    ensure(p) {
        const key = [p.glyphFont, p.glyphFontCustom, p.glyphWeight, p.glyphItalic].join('|');
        if (key === this.key) return;
        this.key = key;
        this.reset(p);
        // A web font may arrive later: start again once it has.
        if (!this.drawn && document.fonts?.load) {
            document.fonts.load(glyphFont(p, EM), '0123456789').then(() => {
                if (this.key !== key) return;
                this.reset(p);
                this.onChange?.();
            }).catch(() => {});
        }
    }

    get drawn() { return this.font === 'segment' || this.font === 'pixel'; }

    /** How a character is drawn: 1 segments, 2 dots (mask), else 0 (the atlas). */
    shapeOf(ch) {
        if (this.font === 'segment') {
            const m = segMask(ch);
            if (m >= 0) return [1, m, 0];
        } else if (this.font === 'pixel') {
            const d = dotMask(ch);
            if (d) return [2, d[0], d[1]];
        }
        return [0, 0, 0];
    }

    /** A new font: advances measured, every glyph's field to be made again when it is first needed. */
    reset(p) {
        this.font = p.glyphFont;
        // Drawn fonts' own characters are worked out in the shader; the atlas holds the rest, in mono.
        this.css = this.drawn ? glyphFont({ glyphFont: 'mono', glyphWeight: 500 }, EM) : glyphFont(p, EM);
        const fixed = this.font === 'segment' ? 0.68 : this.font === 'pixel' ? 0.78 : 0;
        const g = this.hi.getContext('2d', { willReadFrequently: true });
        g.font = this.css;
        for (let code = FIRST; code <= LAST; code++) {
            this.adv[code] = fixed || Math.max(0.2, g.measureText(String.fromCharCode(code)).width / EM);
        }
        this.ready.fill(0);
        this.data.fill(0);
        this.texture.needsUpdate = true;
    }

    /** Make sure every character in these strings that the atlas draws has its field. */
    need(strings) {
        let made = false;
        strings.forEach((s) => {
            for (const ch of s) {
                const code = ch.charCodeAt(0);
                if (ch === ' ' || code < FIRST || code > LAST || this.ready[code]) continue;
                if (this.shapeOf(ch)[0] === 0) this.makeGlyph(code);
                this.ready[code] = 1;
                made = true;
            }
        });
        if (made) this.texture.needsUpdate = true;
    }

    /** One glyph's distance field (0.5 at the edge), from a rasterisation SUPER times its cell. */
    makeGlyph(code) {
        const g = this.hi.getContext('2d', { willReadFrequently: true });
        g.clearRect(0, 0, HI, HI);
        g.fillStyle = '#fff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = this.css.replace(`${EM}px`, `${EM * SUPER}px`);
        g.fillText(String.fromCharCode(code), HI / 2, HI / 2 + EM * SUPER * 0.04);
        const img = g.getImageData(0, 0, HI, HI).data;
        const {
            outer, inner, f, v, z,
        } = this;
        for (let k = 0; k < HI * HI; k++) {
            const a = img[k * 4 + 3] / 255;
            if (a >= 1) { outer[k] = 0; inner[k] = INF; } else if (a <= 0) { outer[k] = INF; inner[k] = 0; } else {
                const d = 0.5 - a;
                outer[k] = d > 0 ? d * d : 0;
                inner[k] = d < 0 ? d * d : 0;
            }
        }
        edt(outer, HI, f, v, z);
        edt(inner, HI, f, v, z);
        // Down to the cell: each texel the distance at its middle, in cell px.
        const i = code - FIRST;
        const x0 = (i % COLS) * CELL;
        const y0 = Math.floor(i / COLS) * CELL;
        const h = SUPER / 2;
        for (let y = 0; y < CELL; y++) {
            for (let x = 0; x < CELL; x++) {
                const hx = x * SUPER + h;
                const hy = y * SUPER + h;
                let d = 0;
                for (let oy = -1; oy <= 0; oy++) {
                    for (let ox = -1; ox <= 0; ox++) {
                        const k = (hy + oy) * HI + hx + ox;
                        d += Math.sqrt(outer[k]) - Math.sqrt(inner[k]);
                    }
                }
                d = d / 4 / SUPER;
                const val = Math.round(255 * (0.5 - d / (2 * RADIUS)));
                this.data[(y0 + y) * this.W + x0 + x] = val < 0 ? 0 : val > 255 ? 255 : val;
            }
        }
    }

    /** uv rect of a character in the atlas: [u0, v at its bottom, u1, v at its top] (rows run down the texture). */
    uv(code) {
        const c = code < FIRST || code > LAST ? 63 : code; // '?'
        const i = c - FIRST;
        const x0 = (i % COLS) * CELL;
        const y0 = Math.floor(i / COLS) * CELL;
        return [x0 / this.W, (y0 + CELL) / this.H, (x0 + CELL) / this.W, y0 / this.H];
    }

    advance(code) { return code < FIRST || code > LAST ? 0.6 : this.adv[code]; }

    /** A label's width in ems (`spacing` ems between letters). */
    width(text, spacing = 0) {
        const chars = [...text];
        return chars.reduce((a, ch) => a + this.advance(ch.charCodeAt(0)), 0) + spacing * Math.max(0, chars.length - 1);
    }

    /**
     * Draw `text` on a 2D context, its top-left at (x, y), `px` to the em, in
     * `color` (`spacing` ems between letters): vectors and text at their
     * size, never a scaled bitmap.
     */
    drawText(ctx, text, x, y, px, color, spacing = 0) {
        const h = px * 1.1;
        const cy = y + h / 2;
        ctx.save();
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = this.css.replace(`${EM}px`, `${px}px`);
        let cx = x;
        for (const ch of text) {
            const a = this.advance(ch.charCodeAt(0)) * px;
            const [kind, m0] = this.shapeOf(ch);
            if (kind === 1) drawSegments(ctx, m0, cx + a / 2, cy, px);
            else if (kind === 2) drawDots(ctx, (DOTS[ch] ?? DOTS[ch.toUpperCase()]), cx + a / 2, cy, px);
            else if (ch !== ' ') ctx.fillText(ch, cx + a / 2, cy + px * 0.04);
            cx += a + spacing * px;
        }
        ctx.restore();
        return { w: cx - x - spacing * px, h };
    }

    dispose() { this.texture.dispose(); }
}

const TEXT_VERT = /* glsl */`
attribute vec3 iAnchor;
attribute vec2 iOff;
attribute vec2 iQuad;
attribute vec4 iUv;
attribute vec4 iCol;
attribute float iSize;
attribute vec3 iRight;
attribute vec3 iUp;
attribute vec3 iShift;
attribute vec3 iShape;
uniform float uFaceCam;
uniform vec2 uRot;
uniform float uStretch;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vEm;
varying vec2 vQuad;
varying vec3 vShape;
void main() {
    vec2 corner = position.xy;
    vEm = corner * iQuad;
    vQuad = iQuad;
    // Where on the label, in ems: stretched across, then turned.
    vec2 em = iOff + vEm;
    em.x *= uStretch;
    em = vec2(em.x * uRot.x - em.y * uRot.y, em.x * uRot.y + em.y * uRot.x);
    vUv = mix(iUv.xy, iUv.zw, corner + 0.5);
    vCol = iCol;
    vShape = iShape;
    if (uFaceCam > 0.5) {
        vec4 mv = modelViewMatrix * vec4(iAnchor, 1.0);
        float sc = length(modelMatrix[0].xyz);
        // Across and up the screen, and out towards the camera.
        mv.xyz += iShift * sc;
        mv.xy += em * iSize * sc;
        gl_Position = projectionMatrix * mv;
    } else {
        vec3 out_ = normalize(cross(iRight, iUp));
        vec3 p = iAnchor + iRight * (em.x * iSize + iShift.x) + iUp * (em.y * iSize + iShift.y) + out_ * iShift.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    }
}`;

const f = (x) => x.toFixed(6);
const TEXT_FRAG = /* glsl */`
uniform sampler2D tAtlas;
uniform float uSdfEm;
uniform float uOutline;
uniform vec4 uOutlineCol;
varying vec2 vUv;
varying vec4 vCol;
varying vec2 vEm;
varying vec2 vQuad;
varying vec3 vShape;

// A segment: a bar with pointed ends, centred on c, half-length l along x (or y), half-thickness h.
float segH(vec2 p, vec2 c, float l, float h) { vec2 q = abs(p - c); return max(q.y - h, q.x + q.y - l); }
float segV(vec2 p, vec2 c, float l, float h) { vec2 q = abs(p - c); return max(q.x - h, q.x + q.y - l); }
bool bit(int m, int b) { return ((m >> b) & 1) == 1; }

float segments(vec2 p, int m) {
    const float W = ${f(SEG_W)};
    const float HH = ${f(SEG_H)};
    const float T = ${f(SEG_T)};
    const float GAP = ${f(SEG_GAP)};
    float lh = W * 0.5 - GAP;
    float lv = HH * 0.25 - GAP;
    float h = T * 0.5;
    float d = 1e3;
    if (bit(m, 0)) d = min(d, segH(p, vec2(0.0, HH * 0.5), lh, h));
    if (bit(m, 6)) d = min(d, segH(p, vec2(0.0, 0.0), lh, h));
    if (bit(m, 3)) d = min(d, segH(p, vec2(0.0, -HH * 0.5), lh, h));
    if (bit(m, 5)) d = min(d, segV(p, vec2(-W * 0.5, HH * 0.25), lv, h));
    if (bit(m, 1)) d = min(d, segV(p, vec2(W * 0.5, HH * 0.25), lv, h));
    if (bit(m, 4)) d = min(d, segV(p, vec2(-W * 0.5, -HH * 0.25), lv, h));
    if (bit(m, 2)) d = min(d, segV(p, vec2(W * 0.5, -HH * 0.25), lv, h));
    return d;
}

float dots(vec2 p, int lo, int hi) {
    const float P = ${f(DOT_PITCH)};
    const float S = ${f(DOT_SIZE)};
    int c = int(floor((p.x + 2.5 * P) / P));
    int r = int(floor((3.5 * P - p.y) / P));
    if (c < 0 || c > 4 || r < 0 || r > 6) return 1e3;
    int m = r < 4 ? lo : hi;
    int shift = 5 * (r < 4 ? r : r - 4) + 4 - c;
    if (!bit(m, shift)) return 1e3;
    vec2 ctr = vec2(-2.5 * P + float(c) * P + S * 0.5, 3.5 * P - float(r) * P - S * 0.5);
    vec2 q = abs(p - ctr) - S * 0.5;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}

void main() {
    // The distance to the shape's edge, in ems (negative inside), against a pixel's size in ems.
    float px = max(length(fwidth(vEm)) * 0.7071, 1e-6);
    float d;
    if (vShape.x > 2.5) {
        // A label's backing: a rounded box the quad's size.
        float r = min(vShape.y, min(vQuad.x, vQuad.y) * 0.5);
        vec2 q = abs(vEm) - (vQuad * 0.5 - r);
        d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
        float a = clamp(0.5 - d / px, 0.0, 1.0) * vCol.a;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vCol.rgb, a);
        #include <encodings_fragment>
        return;
    }
    if (vShape.x > 0.5) {
        // Exact: the glyph's own shape (segments, dots).
        d = vShape.x > 1.5 ? dots(vEm, int(vShape.y + 0.5), int(vShape.z + 0.5)) : segments(vEm, int(vShape.y + 0.5));
    } else {
        // The distance field: its edge (0.5) redrawn at this size.
        d = (0.5 - texture2D(tAtlas, vUv).r) * uSdfEm;
    }
    float fill = clamp(0.5 - d / px, 0.0, 1.0);
    vec3 col = vCol.rgb;
    float a = fill * vCol.a;
    if (uOutline > 0.0) {
        // An outline about it: the fill over it.
        float o = clamp(0.5 - (d - uOutline) / px, 0.0, 1.0);
        float oa = o * uOutlineCol.a;
        float outA = a + oa * (1.0 - a);
        col = outA > 1e-4 ? (col * a + uOutlineCol.rgb * oa * (1.0 - a)) / outA : col;
        a = outA;
    }
    if (a < 0.01) discard;
    gl_FragColor = vec4(col, a);
    #include <encodings_fragment>
}`;

/** Labels in the scene, as instanced glyph quads. */
export class TextLayer {
    constructor(atlas) {
        this.atlas = atlas;
        const g = new THREE.InstancedBufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], 3));
        g.setIndex([0, 1, 2, 2, 1, 3]);
        this.geometry = g;
        this.capacity = 0;
        this.material = new THREE.ShaderMaterial({
            vertexShader: TEXT_VERT,
            fragmentShader: TEXT_FRAG,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
                tAtlas: { value: atlas.texture },
                uFaceCam: { value: 1 },
                uRot: { value: new THREE.Vector2(1, 0) },
                uStretch: { value: 1 },
                uSdfEm: { value: (2 * RADIUS) / EM },
                uOutline: { value: 0 },
                uOutlineCol: { value: new THREE.Vector4(0, 0, 0, 1) },
            },
        });
        this.mesh = new THREE.Mesh(g, this.material);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 20;
        this.mesh.userData.frame2D = true; // not a surface: a host's depth passes leave it out
        // Text writes no depth (so labels blend over each other), so glass drawn after it would cover it even where the
        // text is in front. This copy is drawn with the glass, after it, only where glass was drawn (its stencil bit)
        // and only where the text is nearer: in front of the glass again. (Text behind glass is in the frame the glass
        // reads, so it bends through it as anything does.)
        this.over = new THREE.Mesh(g, new THREE.ShaderMaterial({
            vertexShader: TEXT_VERT,
            fragmentShader: TEXT_FRAG,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: this.material.uniforms,
            stencilWrite: true,
            stencilRef: GLASS_STENCIL,
            stencilFuncMask: GLASS_STENCIL,
            stencilWriteMask: 0,
            stencilFunc: THREE.EqualStencilFunc,
        }));
        this.over.frustumCulled = false;
        this.over.renderOrder = 1000;
        this.over.userData.frame2D = true;
        this.over.userData.glass = true;
        this.over.visible = false;
        this.reserve(256);
    }

    reserve(n) {
        if (n <= this.capacity) return;
        const cap = Math.max(n, Math.ceil(this.capacity * 1.5));
        const mk = (k) => new THREE.InstancedBufferAttribute(new Float32Array(cap * k), k).setUsage(THREE.DynamicDrawUsage);
        const g = this.geometry;
        g.setAttribute('iAnchor', mk(3));
        g.setAttribute('iOff', mk(2));
        g.setAttribute('iQuad', mk(2));
        g.setAttribute('iShift', mk(3));
        g.setAttribute('iUv', mk(4));
        g.setAttribute('iCol', mk(4));
        g.setAttribute('iSize', mk(1));
        g.setAttribute('iRight', mk(3));
        g.setAttribute('iUp', mk(3));
        g.setAttribute('iShape', mk(3));
        g._maxInstanceCount = undefined; // three counts the buffers once, when it first binds them
        this.capacity = cap;
    }

    /**
     * labels: [{ pos, text, color: [r, g, b] linear, alpha, size, right, up,
     * shift: [across, up, out], bg: [r, g, b, a] or null }] (right / up: the
     * sign's axes, when not facing the camera; shift in object units).
     * style: { spacing, stretch, rotate (°), align, outline (ems),
     * outlineColor: [r, g, b, a], padX, padY, radius (ems, the backings) }.
     */
    set(labels, faceCam, style = {}) {
        const spacing = style.spacing || 0;
        const align = style.align || 'center';
        let n = 0;
        labels.forEach((l) => { n += l.text.length + (l.bg ? 1 : 0); });
        this.reserve(n);
        this.atlas.need(labels.map((l) => l.text));
        const g = this.geometry;
        const A = g.attributes;
        const cell = this.atlas.cellEm;
        let k = 0;
        const put = (l, x, y, qw, qh, uv, col, shape) => {
            A.iAnchor.array.set(l.pos, k * 3);
            A.iOff.array[k * 2] = x;
            A.iOff.array[k * 2 + 1] = y;
            A.iQuad.array[k * 2] = qw;
            A.iQuad.array[k * 2 + 1] = qh;
            A.iUv.array.set(uv, k * 4);
            A.iCol.array.set(col, k * 4);
            A.iSize.array[k] = l.size;
            A.iRight.array.set(l.right || [1, 0, 0], k * 3);
            A.iUp.array.set(l.up || [0, 1, 0], k * 3);
            A.iShift.array.set(l.shift || [0, 0, 0], k * 3);
            A.iShape.array.set(shape, k * 3);
            k += 1;
        };
        const NO_UV = [0, 0, 0, 0];
        labels.forEach((l) => {
            const w = this.atlas.width(l.text, spacing);
            const x0 = align === 'left' ? 0 : align === 'right' ? -w : -w / 2;
            // Its backing first, so the letters draw over it.
            if (l.bg) {
                const pw = w + 2 * (style.padX || 0);
                const ph = 1 + 2 * (style.padY || 0);
                put(l, x0 + w / 2, 0, pw, ph, NO_UV, l.bg, [3, style.radius || 0, 0]);
            }
            let x = x0;
            const col = [l.color[0], l.color[1], l.color[2], l.alpha];
            for (const ch of l.text) {
                const code = ch.charCodeAt(0);
                const adv = this.atlas.advance(code);
                if (ch !== ' ') put(l, x + adv / 2, 0, cell, cell, this.atlas.uv(code), col, this.atlas.shapeOf(ch));
                x += adv + spacing;
            }
        });
        Object.values(A).forEach((a) => {
            if (a.isInstancedBufferAttribute) {
                a.needsUpdate = true;
                a.updateRange.offset = 0;
                a.updateRange.count = k * a.itemSize;
            }
        });
        g.instanceCount = k;
        this.mesh.visible = k > 0;
        if (!k) this.over.visible = false;
        const u = this.material.uniforms;
        u.uFaceCam.value = faceCam ? 1 : 0;
        const r = ((style.rotate || 0) * Math.PI) / 180;
        u.uRot.value.set(Math.cos(r), Math.sin(r));
        u.uStretch.value = style.stretch || 1;
        u.uOutline.value = Math.max(0, Math.min(0.14, style.outline || 0));
        const oc = style.outlineColor || [0, 0, 0, 1];
        u.uOutlineCol.value.set(oc[0], oc[1], oc[2], oc[3]);
    }

    /** Draw the copy in front of glass (on `layer`, the glass's) or not. */
    overGlass(on, layer) {
        this.over.visible = on && this.mesh.visible;
        this.over.layers.set(layer);
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
        this.over.material.dispose();
    }
}
