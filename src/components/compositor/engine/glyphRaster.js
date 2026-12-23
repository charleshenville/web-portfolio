// Text made into a bitmap (model/glyphs.js): drawn large on a canvas in any
// font, then each cell of the grid filled where enough of it is ink (its
// share of the cell's area against Threshold). Used by the Glyph object's
// Text source, live, and by the glyph editor's From text (a glyph, or a
// whole bitmap font set, one glyph a character).

import { fontStack } from './textObject';
import { emptyBits, inkBox } from '../model/glyphs';

const SS = 8; // supersampling: each cell is drawn SS x SS pixels

export const fontString = (p, px) => `${p.italic ? 'italic ' : ''}${p.weight || 400} ${Math.max(1, px).toFixed(2)}px ${fontStack(p)}`;

/** Wait for a font (an installed or web font) so it isn't drawn in a fallback. */
export async function fontReady(p) {
    try {
        await document.fonts.load(fontString(p, 64), 'AHgj');
    } catch (e) { /* drawn in whatever there is */ }
}

let shared = null;
const canvasOf = (w, h) => {
    if (!shared) shared = document.createElement('canvas');
    shared.width = Math.max(1, Math.ceil(w));
    shared.height = Math.max(1, Math.ceil(h));
    const ctx = shared.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, shared.width, shared.height);
    return ctx;
};

/** The font's ascent (to the top of an H, or higher letters) and descent (to the foot of a g), at size px. */
function metrics(ctx, p, px) {
    ctx.font = fontString(p, px);
    const up = ctx.measureText('HdlkbÅ');
    const down = ctx.measureText('gjpqy');
    const asc = Math.max(up.actualBoundingBoxAscent || px * 0.75, 1);
    const desc = Math.max(down.actualBoundingBoxDescent || px * 0.2, 0);
    return { asc, desc };
}

/** Cells w x h from an alpha image (iw x ih), each the average of its block, against threshold. */
function cellsFrom(alpha, iw, ih, w, h, threshold, box = { x: 0, y: 0, w: iw, h: ih }) {
    const bits = emptyBits(w, h);
    const sx = box.w / w;
    const sy = box.h / h;
    for (let cy = 0; cy < h; cy++) {
        const y0 = box.y + cy * sy;
        const y1 = y0 + sy;
        for (let cx = 0; cx < w; cx++) {
            const x0 = box.x + cx * sx;
            const x1 = x0 + sx;
            let sum = 0;
            let n = 0;
            for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
                if (y < 0 || y >= ih) continue;
                const wy = Math.min(y + 1, y1) - Math.max(y, y0);
                for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
                    if (x < 0 || x >= iw) continue;
                    const wx = Math.min(x + 1, x1) - Math.max(x, x0);
                    sum += alpha[y * iw + x] * wx * wy;
                    n += wx * wy;
                }
            }
            if (n > 0 && sum / n / 255 >= threshold) bits[cy * w + cx] = 1;
        }
    }
    return bits;
}

function alphaOf(ctx) {
    const { width, height } = ctx.canvas;
    const d = ctx.getImageData(0, 0, width, height).data;
    const a = new Uint8ClampedArray(width * height);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    return a;
}

/**
 * Text as a bitmap `rows` cells high a line (the font's ascent and descent
 * fit in them), as wide as it runs: `spacing` cells more between letters,
 * `lineGap` cells between lines. { w, h, bits } (w = 0 when it draws nothing).
 */
export function rasterText(text, p, {
    rows = 12, threshold = 0.45, spacing = 0, lineGap = 1, align = 'center', trim = true,
} = {}) {
    const lines = String(text ?? '').split('\n');
    const R = Math.max(2, Math.min(256, Math.round(rows)));
    const probe = canvasOf(4, 4);
    const m100 = metrics(probe, p, 100);
    const px = (100 * R * SS) / (m100.asc + m100.desc);
    const { asc } = metrics(probe, p, px);
    probe.font = fontString(p, px);
    const ls = spacing * SS;
    const lineW = lines.map((l) => (l ? probe.measureText(l).width + Math.max(0, [...l].length - 1) * ls : 0));
    const cellW = Math.ceil((Math.max(1, ...lineW) + SS * 2) / SS);
    const gap = Math.max(0, Math.round(lineGap));
    const cellH = lines.length * R + (lines.length - 1) * gap;
    if (cellW * cellH > 400000) return { w: 0, h: 0, bits: emptyBits(0, 0) };
    const ctx = canvasOf(cellW * SS, cellH * SS);
    ctx.font = fontString(p, px);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';
    // Where each letter runs on its line (canvas pixels), for what spins letter by letter.
    const spans = [];
    let id = 0;
    lines.forEach((l, i) => {
        const top = i * (R + gap) * SS;
        const x0 = align === 'left' ? SS : align === 'right' ? cellW * SS - SS - lineW[i] : (cellW * SS - lineW[i]) / 2;
        const chars = [...l];
        const row = [];
        if (!ls) {
            ctx.fillText(l, x0, top + asc);
            chars.forEach((ch, j) => {
                const a = x0 + (j ? ctx.measureText(chars.slice(0, j).join('')).width : 0);
                if (ch.trim()) row.push([a, a + ctx.measureText(ch).width, id++]);
            });
        } else {
            let x = x0;
            chars.forEach((ch) => {
                const cw = ctx.measureText(ch).width;
                ctx.fillText(ch, x, top + asc);
                if (ch.trim()) row.push([x, x + cw, id++]);
                x += cw + ls;
            });
        }
        spans.push(row);
    });
    let bits = cellsFrom(alphaOf(ctx), cellW * SS, cellH * SS, cellW, cellH, threshold);
    // Each cell's letter (the one whose advance its middle is in, or the nearest) and each row's line.
    let letter = new Int32Array(cellW * cellH).fill(-1);
    const lineOfRow = new Int16Array(cellH).fill(-1);
    for (let y = 0; y < cellH; y++) {
        const li = Math.floor(y / (R + gap));
        if (y - li * (R + gap) >= R) continue;
        lineOfRow[y] = li;
        const row = spans[li] || [];
        if (!row.length) continue;
        for (let x = 0; x < cellW; x++) {
            if (!bits[y * cellW + x]) continue;
            const mx = (x + 0.5) * SS;
            let best = row[0][2];
            let bd = Infinity;
            for (const [a, b, n] of row) {
                const d = mx < a ? a - mx : mx > b ? mx - b : 0;
                if (d < bd) { bd = d; best = n; }
                if (!d) break;
            }
            letter[y * cellW + x] = best;
        }
    }
    let w = cellW;
    if (trim) {
        // Empty columns off both ends (the rows are kept: lines stay on their baselines).
        const b = inkBox(bits, cellW, cellH);
        if (!b) return { w: 0, h: 0, bits: emptyBits(0, 0) };
        w = b.x1 - b.x0 + 1;
        const out = emptyBits(w, cellH);
        const outL = new Int32Array(w * cellH);
        for (let y = 0; y < cellH; y++) {
            for (let x = 0; x < w; x++) {
                out[y * w + x] = bits[y * cellW + b.x0 + x];
                outL[y * w + x] = letter[y * cellW + b.x0 + x];
            }
        }
        bits = out;
        letter = outL;
    }
    return {
        w, h: cellH, bits, letter, lineOfRow,
    };
}

/**
 * One character (or a few) fitted into a w x h grid: its ink scaled to fill
 * as much of the grid as it can, its shape kept, in the middle. `margin`
 * cells left clear round it.
 */
export function rasterFit(text, p, w, h, { threshold = 0.45, margin = 0 } = {}) {
    const px = 256;
    const probe = canvasOf(4, 4);
    probe.font = fontString(p, px);
    const width = probe.measureText(text).width;
    const ctx = canvasOf(width + px, px * 2);
    ctx.font = fontString(p, px);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, px / 2, px * 1.4);
    const iw = ctx.canvas.width;
    const ih = ctx.canvas.height;
    const alpha = alphaOf(ctx);
    let x0 = iw; let y0 = ih; let x1 = -1; let y1 = -1;
    for (let y = 0; y < ih; y++) {
        for (let x = 0; x < iw; x++) {
            if (alpha[y * iw + x] < 32) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    if (x1 < 0) return emptyBits(w, h);
    const iwInk = x1 - x0 + 1;
    const ihInk = y1 - y0 + 1;
    const W = Math.max(1, w - 2 * margin);
    const H = Math.max(1, h - 2 * margin);
    // The ink at the scale that fits the grid; the box round it widened to the grid's shape.
    const k = Math.max(iwInk / W, ihInk / H);
    const bw = w * k;
    const bh = h * k;
    const box = { x: x0 + iwInk / 2 - bw / 2, y: y0 + ihInk / 2 - bh / 2, w: bw, h: bh };
    return cellsFrom(alpha, iw, ih, w, h, threshold, box);
}

/**
 * A bitmap font set from a font: a glyph for each character, all `rows`
 * high on one baseline, each as wide as the character's own advance (in
 * cells, at least one). [{ char, w, h, bits }].
 */
export function rasterSet(chars, p, { rows = 12, threshold = 0.45 } = {}) {
    const R = Math.max(2, Math.min(32, Math.round(rows)));
    const out = [];
    const seen = new Set();
    [...String(chars || '')].forEach((ch) => {
        if (ch === ' ' || ch === '\n' || seen.has(ch)) return;
        seen.add(ch);
        const g = rasterText(ch, p, { rows: R, threshold, trim: false, lineGap: 0 });
        if (!g.w) return;
        // Trim the canvas's margin, keeping what the advance gives either side of the ink.
        const b = inkBox(g.bits, g.w, g.h);
        if (!b) return;
        const w = Math.max(1, Math.min(32, b.x1 - b.x0 + 1));
        const bits = emptyBits(w, g.h);
        for (let y = 0; y < g.h; y++) for (let x = 0; x < w; x++) bits[y * w + x] = g.bits[y * g.w + b.x0 + x];
        out.push({ char: ch, w, h: g.h, bits });
    });
    return out;
}

export const PRINTABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?\'"-+=/\\()[]{}<>@#$%&*_~^|';
