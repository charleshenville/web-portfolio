// A character set drawn once into one texture (a square grid of cells, a
// glyph centred in each, white on clear), so a curve's points can each be a
// little glyph: instanced squares that read their own cell of it.

import * as THREE from 'three';
import { fontStack } from './textObject';
import { registerCmuFonts } from '../../../lib/cmuFonts';

const CELL = 96; // pixels a glyph's cell is across
const MAX_GLYPHS = 1024;

/** The distinct characters of a set (emoji and accented letters kept whole), in order. */
export function glyphList(chars) {
    const s = String(chars ?? '').replace(/[\r\n\t]/g, '');
    let parts;
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
    } else {
        parts = Array.from(s);
    }
    const out = [];
    const seen = new Set();
    for (const g of parts) {
        if (g === ' ' || seen.has(g)) continue;
        seen.add(g);
        out.push(g);
        if (out.length >= MAX_GLYPHS) break;
    }
    return out.length ? out : ['·'];
}

export default class GlyphAtlas {
    constructor() {
        this.canvas = document.createElement('canvas');
        this.texture = null;
        this.key = null;
        this.glyphs = ['·'];
        this.cols = 1;
        this.fontTick = 0;
    }

    /** Draw `chars` in a font (`p.glyphFont`, `p.glyphFontCustom`, `p.glyphWeight`, `p.glyphItalic`); only when they change. */
    update(p) {
        const glyphs = glyphList(p.glyphChars);
        const family = fontStack({ fontFamily: p.glyphFont || 'grotesk', fontCustom: p.glyphFontCustom });
        const weight = p.glyphWeight || 600;
        const font = `${p.glyphItalic ? 'italic ' : ''}${weight} ${Math.round(CELL * 0.78)}px ${family}`;
        const key = `${glyphs.join('\u0000')}|${font}|${this.fontTick}`;
        if (key === this.key) return;
        this.key = key;
        this.glyphs = glyphs;
        this.draw(glyphs, font);
        // A font still loading is drawn in a stand-in now and again once it is in.
        if (typeof document !== 'undefined' && document.fonts && !document.fonts.check(font, glyphs.join(''))) {
            registerCmuFonts();
            document.fonts.load(font, glyphs.join('')).then(() => {
                if (this.key === key) { this.fontTick++; this.key = null; }
            }).catch(() => {});
        }
    }

    draw(glyphs, font) {
        const cols = Math.max(1, Math.ceil(Math.sqrt(glyphs.length)));
        this.cols = cols;
        const c = this.canvas;
        // A texture's size is fixed once it is on the GPU: a new one for a new size.
        if (c.width !== cols * CELL || !this.texture) {
            this.texture?.dispose();
            c.width = cols * CELL;
            c.height = cols * CELL;
            const t = new THREE.CanvasTexture(c);
            t.colorSpace = THREE.SRGBColorSpace;
            t.anisotropy = 4;
            t.minFilter = THREE.LinearMipmapLinearFilter;
            this.texture = t;
        }
        const g = c.getContext('2d');
        g.clearRect(0, 0, c.width, c.height);
        g.fillStyle = '#ffffff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = font;
        const room = CELL * 0.9;
        glyphs.forEach((ch, i) => {
            const x = (i % cols) * CELL + CELL / 2;
            const y = Math.floor(i / cols) * CELL + CELL / 2;
            // Centred on its ink, and shrunk to fit its cell if it is wide.
            const m = g.measureText(ch);
            const w = (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || m.width);
            const h = (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0);
            const k = Math.min(1, room / Math.max(1, w), room / Math.max(1, h));
            g.save();
            g.translate(x, y);
            g.scale(k, k);
            const dx = ((m.actualBoundingBoxLeft || 0) - (m.actualBoundingBoxRight || 0)) / 2;
            const dy = ((m.actualBoundingBoxAscent || 0) - (m.actualBoundingBoxDescent || 0)) / 2;
            g.fillText(ch, Number.isFinite(dx) ? dx : 0, Number.isFinite(dy) ? dy : 0);
            g.restore();
        });
        this.texture.needsUpdate = true;
    }

    dispose() { this.texture?.dispose(); }
}
