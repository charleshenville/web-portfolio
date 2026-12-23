// The glyph library and its bitmap editor (a dialog over the compositor):
// the sets on the left (the Starter set, and your own, kept by the dev
// server in glyph-library/ or, without one, in this browser), the grid in
// the middle (4 to 32 cells each way), and on the right a voxel preview and
// From text: a character of any font fitted into the grid, or a whole
// bitmap font set made from a font, one glyph a character.
//
// Drawing: the pencil fills a cell, or clears it when the stroke starts on a
// filled one (right-drag always clears); line, box, ellipse (with Shift:
// filled) and fill; mirror across and up and down; move, flip, turn,
// invert, centre; undo and redo. Keys: B pencil, E eraser, L line,
// R box, O ellipse, G fill, M mirror, I invert, arrows move,
// Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z redo.

import React, {
    useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
    Pencil, Eraser, Minus, Square, Circle, PaintBucket, FlipHorizontal2, FlipVertical2, RotateCw, Contrast,
    Undo2, Redo2, Trash2, Plus, Download, Upload, Move, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, X,
} from 'lucide-react';
import {
    MIN_SIZE, MAX_SIZE, makeGlyph, rowsToBits, bitsToRows, emptyBits, resizeBits, shiftBits, flipBits, rotateBits,
    invertBits, lineCells, rectCells, ellipseCells, floodCells, mirrored, setCells, centreBits, glyphId,
} from '../model/glyphs';
import {
    loadAll, saveSet, removeSet, downloadSet, readSetFile, whereKept,
} from '../model/glyphLibrary';
import {
    rasterFit, rasterSet, fontReady, PRINTABLE,
} from '../engine/glyphRaster';
import { FONTS } from '../engine/textObject';
import styles from '../compositor.module.css';

const INK = '#ecebe6';
const PAPER = '#0d0d0c';

/** A glyph drawn small onto a canvas (for the library's thumbnails and the inspector). */
export function GlyphThumb({ glyph, size = 40, title, onClick, on, children }) {
    const ref = useRef(null);
    useEffect(() => {
        const c = ref.current;
        if (!c || !glyph) return;
        const dpr = window.devicePixelRatio || 1;
        c.width = size * dpr;
        c.height = size * dpr;
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size, size);
        const w = glyph.w || 1;
        const h = glyph.h || 1;
        const cell = (size - 4) / Math.max(w, h);
        const ox = (size - cell * w) / 2;
        const oy = (size - cell * h) / 2;
        ctx.fillStyle = INK;
        const bits = rowsToBits(glyph);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (bits[y * w + x]) ctx.fillRect(ox + x * cell, oy + y * cell, Math.max(1, cell - (cell > 3 ? 0.5 : 0)), Math.max(1, cell - (cell > 3 ? 0.5 : 0)));
            }
        }
    }, [glyph, size]);
    return (
        <button type="button" className={`${styles.glyphThumb} ${on ? styles.glyphThumbOn : ''}`} title={title || glyph?.name} onClick={onClick} style={{ width: size + 2, height: size + 2 }}>
            <canvas ref={ref} style={{ width: size, height: size, display: 'block' }} />
            {children}
        </button>
    );
}

/** The voxels in a small three-quarter view: each filled cell a cube, `layers` deep. */
function VoxelPreview({ w, h, bits, layers }) {
    const ref = useRef(null);
    useEffect(() => {
        const c = ref.current;
        if (!c) return;
        const W = 220;
        const H = 200;
        const dpr = window.devicePixelRatio || 1;
        c.width = W * dpr;
        c.height = H * dpr;
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const L = Math.max(1, layers);
        // Each layer back is drawn up and to the right (an oblique view): top and right faces show.
        const kx = 0.55;
        const ky = 0.45;
        const s = Math.min((W - 16) / (w + L * kx), (H - 16) / (h + L * ky));
        const ox = (W - s * (w + L * kx)) / 2;
        const oy = (H - s * (h + L * ky)) / 2 + L * ky * s;
        const front = INK;
        const top = '#ffffff';
        const side = '#8d8c88';
        const edge = 'rgba(0,0,0,0.55)';
        const quad = (pts, fill) => {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.closePath();
            ctx.fillStyle = fill;
            ctx.fill();
            ctx.strokeStyle = edge;
            ctx.lineWidth = Math.max(0.5, s * 0.06);
            ctx.stroke();
        };
        const at = (x, y, d) => [ox + (x + d * kx) * s, oy + (y - d * ky) * s];
        const filled = (x, y) => x >= 0 && y >= 0 && x < w && y < h && bits[y * w + x];
        for (let d = L - 1; d >= 0; d--) {
            for (let y = h - 1; y >= 0; y--) {
                for (let x = 0; x < w; x++) {
                    if (!bits[y * w + x]) continue;
                    // Faces another voxel covers are left out.
                    if (!filled(x, y - 1)) quad([at(x, y, d), at(x + 1, y, d), at(x + 1, y, d + 1), at(x, y, d + 1)], top);
                    if (!filled(x + 1, y)) quad([at(x + 1, y, d), at(x + 1, y + 1, d), at(x + 1, y + 1, d + 1), at(x + 1, y, d + 1)], side);
                    if (d === 0) quad([at(x, y, d), at(x + 1, y, d), at(x + 1, y + 1, d), at(x, y + 1, d)], front);
                }
            }
        }
    }, [w, h, bits, layers]);
    return <canvas ref={ref} className={styles.glyphPreview} style={{ width: 220, height: 200 }} />;
}

const TOOLS = [
    ['pencil', Pencil, 'Pencil (B): fills, or clears when the stroke starts on a filled cell. Right-drag clears.'],
    ['eraser', Eraser, 'Eraser (E)'],
    ['line', Minus, 'Line (L)'],
    ['rect', Square, 'Box (R): Shift for a filled one'],
    ['ellipse', Circle, 'Ellipse (O): Shift for a filled one'],
    ['fill', PaintBucket, 'Fill (G): fills the empty area clicked, or clears the filled one'],
];

const toEdit = (g) => ({
    w: g.w, h: g.h, bits: rowsToBits(g), name: g.name || 'Glyph', char: g.char || '', id: g.id || null,
});

export default function GlyphEditor({
    onClose, start = null, onUseGlyph = null, onUseSet = null, useGlyphLabel = 'Use this glyph', useSetLabel = 'Use this set',
}) {
    const [sets, setSets] = useState(null);
    const [kept, setKept] = useState(null);
    const [setName, setSetName] = useState('Starter');
    // What is being drawn, with its undo and redo (one state, so every update is pure).
    const [hist, setHist] = useState(() => ({ ed: toEdit(start || { w: 8, h: 8, rows: bitsToRows(emptyBits(8, 8), 8, 8), name: 'Glyph' }), undo: [], redo: [] }));
    const { ed, undo, redo } = hist;
    /** A change that isn't its own undo step (a stroke under way, the name typed). */
    const setEd = useCallback((fn) => setHist((h) => ({ ...h, ed: typeof fn === 'function' ? fn(h.ed) : fn })), []);
    const [tool, setTool] = useState('pencil');
    const [mirrorX, setMirrorX] = useState(false);
    const [mirrorY, setMirrorY] = useState(false);
    const [hover, setHover] = useState(null);
    const [preview, setPreview] = useState(null); // cells a line / box / ellipse would set
    const [layers, setLayers] = useState(2);
    const [msg, setMsg] = useState('');
    // From text.
    const [txt, setTxt] = useState('A');
    const [font, setFont] = useState({ fontFamily: 'grotesk', fontCustom: '', weight: 700, italic: false });
    const [threshold, setThreshold] = useState(0.45);
    const [margin, setMargin] = useState(0);
    const [chars, setChars] = useState(PRINTABLE);
    const [fontRows, setFontRows] = useState(12);
    const [fontSetName, setFontSetName] = useState('');
    const canvasRef = useRef(null);
    const drag = useRef(null);
    const rootRef = useRef(null);
    const fileRef = useRef(null);

    const refresh = useCallback(async (keep) => {
        const all = await loadAll();
        setSets(all);
        if (keep) setSetName(keep);
        return all;
    }, []);
    useEffect(() => { refresh(); whereKept().then(setKept); }, [refresh]);
    useEffect(() => { rootRef.current?.focus(); }, []);

    const set = sets?.find((s) => s.name === setName) || sets?.[0] || null;

    // ---- Edits (each undoable) -----------------------------------------------------------

    const change = useCallback((next) => setHist((h) => {
        const n = typeof next === 'function' ? next(h.ed) : next;
        return n === h.ed ? h : { ed: n, undo: [...h.undo.slice(-99), h.ed], redo: [] };
    }), []);
    const doUndo = () => setHist((h) => (h.undo.length ? { ed: h.undo[h.undo.length - 1], undo: h.undo.slice(0, -1), redo: [...h.redo, h.ed] } : h));
    const doRedo = () => setHist((h) => (h.redo.length ? { ed: h.redo[h.redo.length - 1], redo: h.redo.slice(0, -1), undo: [...h.undo, h.ed] } : h));
    const bitsOp = (fn) => change((cur) => ({ ...cur, bits: fn(cur.bits, cur.w, cur.h) }));
    const resize = (w2, h2) => change((cur) => {
        const r = resizeBits(cur.bits, cur.w, cur.h, w2, h2);
        return { ...cur, ...r };
    });

    // ---- The grid ----------------------------------------------------------------------

    const cellPx = Math.max(8, Math.min(40, Math.floor(Math.min(520 / ed.w, 480 / ed.h))));
    const cvW = cellPx * ed.w + 1;
    const cvH = cellPx * ed.h + 1;
    useEffect(() => {
        const c = canvasRef.current;
        if (!c) return;
        const dpr = window.devicePixelRatio || 1;
        c.width = cvW * dpr;
        c.height = cvH * dpr;
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = PAPER;
        ctx.fillRect(0, 0, cvW, cvH);
        const { w, h, bits } = ed;
        const prev = preview ? new Map(preview.cells.map(([x, y]) => [y * w + x, preview.v])) : null;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = y * w + x;
                const v = prev?.has(i) ? prev.get(i) : bits[i];
                if (prev?.has(i)) {
                    ctx.fillStyle = v ? 'rgba(236,235,230,0.65)' : 'rgba(255,80,80,0.35)';
                    ctx.fillRect(x * cellPx + 1, y * cellPx + 1, cellPx - 1, cellPx - 1);
                } else if (v) {
                    ctx.fillStyle = INK;
                    ctx.fillRect(x * cellPx + 1, y * cellPx + 1, cellPx - 1, cellPx - 1);
                }
            }
        }
        // Grid lines, the middle lines stronger (for symmetric glyphs), and every fourth.
        for (let x = 0; x <= w; x++) {
            const mid = x * 2 === w;
            ctx.fillStyle = mid ? 'rgba(127,227,255,0.45)' : x % 4 === 0 ? 'rgba(236,235,230,0.22)' : 'rgba(236,235,230,0.09)';
            ctx.fillRect(x * cellPx, 0, 1, cvH);
        }
        for (let y = 0; y <= h; y++) {
            const mid = y * 2 === h;
            ctx.fillStyle = mid ? 'rgba(127,227,255,0.45)' : y % 4 === 0 ? 'rgba(236,235,230,0.22)' : 'rgba(236,235,230,0.09)';
            ctx.fillRect(0, y * cellPx, cvW, 1);
        }
        if (hover && !preview) {
            const cells = mirrored([hover], w, h, mirrorX, mirrorY);
            ctx.strokeStyle = 'rgba(127,227,255,0.9)';
            ctx.lineWidth = 1.5;
            cells.forEach(([x, y]) => ctx.strokeRect(x * cellPx + 1.5, y * cellPx + 1.5, cellPx - 2, cellPx - 2));
        }
    }, [ed, cellPx, cvW, cvH, hover, preview, mirrorX, mirrorY]);

    const cellAt = (e) => {
        const r = canvasRef.current.getBoundingClientRect();
        const x = Math.floor(((e.clientX - r.left) / r.width) * ed.w);
        const y = Math.floor(((e.clientY - r.top) / r.height) * ed.h);
        return [Math.max(0, Math.min(ed.w - 1, x)), Math.max(0, Math.min(ed.h - 1, y))];
    };
    const shapeCells = (kind, a, b, filled) => (kind === 'line' ? lineCells(a[0], a[1], b[0], b[1])
        : kind === 'rect' ? rectCells(a[0], a[1], b[0], b[1], filled)
            : ellipseCells(a[0], a[1], b[0], b[1], filled));

    const onDown = (e) => {
        e.preventDefault();
        canvasRef.current.setPointerCapture(e.pointerId);
        const at = cellAt(e);
        const erase = e.button === 2 || tool === 'eraser';
        const { w, h, bits } = ed;
        if (tool === 'fill') {
            const was = bits[at[1] * w + at[0]];
            const v = erase ? 0 : was ? 0 : 1;
            change((cur) => ({ ...cur, bits: setCells(cur.bits, w, h, mirrored(floodCells(cur.bits, w, h, at[0], at[1]), w, h, mirrorX, mirrorY), v) }));
            return;
        }
        if (tool === 'pencil' || tool === 'eraser') {
            const v = erase ? 0 : bits[at[1] * w + at[0]] ? 0 : 1;
            drag.current = { kind: 'paint', v, last: at, before: ed };
            setEd((cur) => ({ ...cur, bits: setCells(cur.bits, w, h, mirrored([at], w, h, mirrorX, mirrorY), v) }));
            return;
        }
        drag.current = { kind: tool, v: erase ? 0 : 1, from: at };
        setPreview({ cells: mirrored(shapeCells(tool, at, at, e.shiftKey), w, h, mirrorX, mirrorY), v: erase ? 0 : 1 });
    };
    const onMove = (e) => {
        const at = cellAt(e);
        setHover((hv) => (hv && hv[0] === at[0] && hv[1] === at[1] ? hv : at));
        const d = drag.current;
        if (!d) return;
        const { w, h } = ed;
        if (d.kind === 'paint') {
            if (d.last[0] === at[0] && d.last[1] === at[1]) return;
            const cells = mirrored(lineCells(d.last[0], d.last[1], at[0], at[1]), w, h, mirrorX, mirrorY);
            d.last = at;
            setEd((cur) => ({ ...cur, bits: setCells(cur.bits, w, h, cells, d.v) }));
            return;
        }
        setPreview({ cells: mirrored(shapeCells(d.kind, d.from, at, e.shiftKey), w, h, mirrorX, mirrorY), v: d.v });
    };
    const onUp = (e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        if (d.kind === 'paint') {
            // One undo step for the whole stroke.
            setHist((h) => ({ ...h, undo: [...h.undo.slice(-99), d.before], redo: [] }));
            return;
        }
        const at = cellAt(e);
        const { w, h } = ed;
        const cells = mirrored(shapeCells(d.kind, d.from, at, e.shiftKey), w, h, mirrorX, mirrorY);
        setPreview(null);
        change((cur) => ({ ...cur, bits: setCells(cur.bits, w, h, cells, d.v) }));
    };

    // ---- Keys --------------------------------------------------------------------------

    const onKey = (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { onClose(); return; }
        const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
        if (typing) return;
        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
        if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
        if (mod) return;
        const k = e.key.toLowerCase();
        const pick = { b: 'pencil', p: 'pencil', e: 'eraser', l: 'line', r: 'rect', o: 'ellipse', g: 'fill' }[k];
        if (pick) { setTool(pick); return; }
        if (k === 'm') { setMirrorX((v) => !v); return; }
        if (k === 'i') { bitsOp(invertBits); return; }
        const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
        if (arrows) { e.preventDefault(); bitsOp((b, w, h) => shiftBits(b, w, h, arrows[0], arrows[1])); }
    };

    // ---- The library ---------------------------------------------------------------------

    const glyphNow = () => makeGlyph({
        id: ed.id || glyphId(), name: ed.name.trim() || 'Glyph', char: ed.char || undefined, w: ed.w, h: ed.h, bits: ed.bits,
    });
    const ownSetName = () => (set && !set.builtIn ? set.name : 'My glyphs');
    const saveGlyph = async (asNew) => {
        try {
            const g = glyphNow();
            if (asNew) g.id = glyphId();
            const target = ownSetName();
            const into = sets.find((s) => s.name === target) || { name: target, glyphs: [] };
            const has = into.glyphs.some((x) => x.id === g.id);
            const glyphs = has ? into.glyphs.map((x) => (x.id === g.id ? g : x)) : [...into.glyphs, g];
            const where = await saveSet({ name: target, glyphs });
            setEd((cur) => ({ ...cur, id: g.id }));
            await refresh(target);
            setMsg(`${has ? 'Saved over' : 'Added'} ${g.name} in ${target} (${where}).${set?.builtIn ? ' The Starter set stays as it is.' : ''}`);
        } catch (err) { setMsg(err.message); }
    };
    const deleteGlyph = async () => {
        if (!set || set.builtIn || !ed.id) return;
        try {
            await saveSet({ name: set.name, glyphs: set.glyphs.filter((x) => x.id !== ed.id) });
            setEd((cur) => ({ ...cur, id: null }));
            await refresh(set.name);
            setMsg(`Took ${ed.name} out of ${set.name}.`);
        } catch (err) { setMsg(err.message); }
    };
    const newSet = async () => {
        const name = window.prompt('A name for the new set', 'My glyphs');
        if (!name) return;
        if (sets.some((s) => s.name === name.trim())) { setSetName(name.trim()); return; }
        try {
            await saveSet({ name: name.trim(), glyphs: [] });
            await refresh(name.trim());
            setMsg(`Made ${name.trim()}. Glyphs you save go into it.`);
        } catch (err) { setMsg(err.message); }
    };
    const renameSet = async () => {
        if (!set || set.builtIn) return;
        const name = window.prompt('Rename the set', set.name);
        if (!name || name.trim() === set.name) return;
        try {
            await saveSet({ ...set, name: name.trim() });
            await removeSet(set.file || set.name);
            await refresh(name.trim());
        } catch (err) { setMsg(err.message); }
    };
    const deleteSet = async () => {
        if (!set || set.builtIn) return;
        if (!window.confirm(`Delete the set ${set.name} and its ${set.glyphs.length} glyphs?`)) return;
        try {
            await removeSet(set.file || set.name);
            await refresh('Starter');
            setMsg(`Deleted ${set.name}.`);
        } catch (err) { setMsg(err.message); }
    };
    const importSet = async (file) => {
        try {
            const s = await readSetFile(file);
            const taken = new Set(sets.map((x) => x.name));
            let name = s.name;
            while (taken.has(name)) name = `${name} 2`;
            await saveSet({ ...s, name });
            await refresh(name);
            setMsg(`Added ${name} (${s.glyphs.length} glyphs).`);
        } catch (err) { setMsg(err.message); }
    };

    // ---- From text -----------------------------------------------------------------------

    const fromText = async () => {
        if (!txt) return;
        await fontReady(font);
        const bits = rasterFit(txt, font, ed.w, ed.h, { threshold, margin });
        change((cur) => ({ ...cur, bits, name: cur.id ? cur.name : (txt.length === 1 ? txt : txt.slice(0, 12)), char: txt.length === 1 ? txt : cur.char }));
    };
    const fontLabel = (FONTS.find(([id]) => id === font.fontFamily)?.[1] || font.fontCustom || 'Font').replace(/\s*\(.*\)$/, '');
    const makeFontSet = async () => {
        await fontReady(font);
        const name = (fontSetName.trim() || `${font.fontFamily === 'custom' ? font.fontCustom || 'Font' : fontLabel} ${fontRows}px`).slice(0, 60);
        const made = rasterSet(chars, font, { rows: fontRows, threshold });
        if (!made.length) { setMsg('That font drew nothing for those characters.'); return; }
        try {
            const glyphs = made.map((g) => makeGlyph({
                name: g.char, char: g.char, w: g.w, h: g.h, bits: g.bits,
            }));
            const where = await saveSet({ name, glyphs });
            await refresh(name);
            setMsg(`Made the bitmap font ${name}: ${glyphs.length} glyphs, ${fontRows} cells high (${where}). Edit any of them here; type text in it with a Glyph's Text in a bitmap font.`);
        } catch (err) { setMsg(err.message); }
    };

    const count = useMemo(() => ed.bits.reduce((n, b) => n + (b ? 1 : 0), 0), [ed]);
    const isFont = !!set?.glyphs.some((g) => g.char);

    const dialog = (
        <div className={styles.modal} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
            <div ref={rootRef} tabIndex={0} className={`${styles.dialog} ${styles.glyphDialog}`} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
                <div className={styles.glyphHead}>
                    <h2 className={styles.dialogTitle} style={{ margin: 0 }}>Glyph library</h2>
                    <span className={styles.hint} style={{ margin: 0 }}>
                        {kept === 'repo' ? 'Sets are kept in glyph-library/ (the dev server’s).' : kept === 'browser' ? 'No dev server: sets are kept in this browser.' : ''}
                    </span>
                    <button type="button" className={styles.olToggle} title="Close (Esc)" onClick={onClose}><X size={14} /></button>
                </div>
                <div className={styles.glyphBody}>
                    {/* ---- The sets ---- */}
                    <div className={styles.glyphCol}>
                        <div className={styles.glyphLabel}>Set</div>
                        <select className={styles.select} value={set?.name || ''} onChange={(e) => setSetName(e.target.value)}>
                            {(sets || []).map((s) => <option key={s.name} value={s.name}>{`${s.name} (${s.glyphs.length})${s.builtIn ? ' · built in' : ''}`}</option>)}
                        </select>
                        <div className={styles.wideRow}>
                            <button type="button" className={styles.btn} title="A new set of your own" onClick={newSet}><Plus size={12} />New</button>
                            <button type="button" className={styles.btn} disabled={!set || set.builtIn} onClick={renameSet}>Rename</button>
                            <button type="button" className={styles.btn} title="Download the set as a file" disabled={!set} onClick={() => downloadSet(set)}><Download size={12} /></button>
                            <button type="button" className={styles.btn} title="Add a set from a file" onClick={() => fileRef.current.click()}><Upload size={12} /></button>
                            <button type="button" className={styles.btn} title="Delete the set" disabled={!set || set.builtIn} onClick={deleteSet}><Trash2 size={12} /></button>
                        </div>
                        <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importSet(f); }} />
                        <div className={styles.glyphGrid}>
                            {set?.glyphs.map((g) => (
                                <GlyphThumb
                                    key={g.id}
                                    glyph={g}
                                    on={g.id === ed.id}
                                    title={`${g.name}${g.char && g.char !== g.name ? ` (${g.char})` : ''} · ${g.w}×${g.h}`}
                                    onClick={() => change(() => toEdit(g))}
                                />
                            ))}
                            {set && !set.glyphs.length && <p className={styles.hint}>Empty. Draw a glyph and Save it here, or make a bitmap font from a font (right).</p>}
                            {!sets && <p className={styles.hint}>Loading…</p>}
                        </div>
                        {(onUseSet && set) && (
                            <button type="button" className={`${styles.btn} ${styles.btnOn} ${styles.glyphUse}`} disabled={!set.glyphs.length} onClick={() => onUseSet(set)}>
                                {useSetLabel}
                                {isFont ? ' (a bitmap font)' : ''}
                            </button>
                        )}
                    </div>

                    {/* ---- The editor ---- */}
                    <div className={styles.glyphMain}>
                        <div className={styles.glyphTools}>
                            {TOOLS.map(([id, Icon, title]) => (
                                <button key={id} type="button" className={`${styles.btn} ${tool === id ? styles.btnOn : ''}`} title={title} onClick={() => setTool(id)}><Icon size={14} /></button>
                            ))}
                            <span className={styles.glyphSep} />
                            <button type="button" className={`${styles.btn} ${mirrorX ? styles.btnOn : ''}`} title="Mirror across (M): what you draw is drawn on the other side too" onClick={() => setMirrorX((v) => !v)}>⇹</button>
                            <button type="button" className={`${styles.btn} ${mirrorY ? styles.btnOn : ''}`} title="Mirror up and down" onClick={() => setMirrorY((v) => !v)}>⤒</button>
                            <span className={styles.glyphSep} />
                            <button type="button" className={styles.btn} title="Undo (Cmd/Ctrl+Z)" disabled={!undo.length} onClick={doUndo}><Undo2 size={14} /></button>
                            <button type="button" className={styles.btn} title="Redo (Shift+Cmd/Ctrl+Z)" disabled={!redo.length} onClick={doRedo}><Redo2 size={14} /></button>
                        </div>
                        <div className={styles.glyphTools}>
                            <button type="button" className={styles.btn} title="Move left (←)" onClick={() => bitsOp((b, w, h) => shiftBits(b, w, h, -1, 0))}><ArrowLeft size={13} /></button>
                            <button type="button" className={styles.btn} title="Move right (→)" onClick={() => bitsOp((b, w, h) => shiftBits(b, w, h, 1, 0))}><ArrowRight size={13} /></button>
                            <button type="button" className={styles.btn} title="Move up (↑)" onClick={() => bitsOp((b, w, h) => shiftBits(b, w, h, 0, -1))}><ArrowUp size={13} /></button>
                            <button type="button" className={styles.btn} title="Move down (↓)" onClick={() => bitsOp((b, w, h) => shiftBits(b, w, h, 0, 1))}><ArrowDown size={13} /></button>
                            <button type="button" className={styles.btn} title="Centre the drawing" onClick={() => bitsOp(centreBits)}><Move size={13} /></button>
                            <span className={styles.glyphSep} />
                            <button type="button" className={styles.btn} title="Flip across" onClick={() => bitsOp((b, w, h) => flipBits(b, w, h, true))}><FlipHorizontal2 size={13} /></button>
                            <button type="button" className={styles.btn} title="Flip up and down" onClick={() => bitsOp((b, w, h) => flipBits(b, w, h, false))}><FlipVertical2 size={13} /></button>
                            <button type="button" className={styles.btn} title="Turn a quarter clockwise" onClick={() => change((cur) => ({ ...cur, ...rotateBits(cur.bits, cur.w, cur.h) }))}><RotateCw size={13} /></button>
                            <button type="button" className={styles.btn} title="Invert (I)" onClick={() => bitsOp(invertBits)}><Contrast size={13} /></button>
                            <button type="button" className={styles.btn} title="Clear" onClick={() => bitsOp((b) => b.map(() => 0))}><Trash2 size={13} /></button>
                        </div>
                        <div className={styles.glyphCanvasWrap}>
                            <canvas
                                ref={canvasRef}
                                className={styles.glyphCanvas}
                                style={{ width: cvW, height: cvH }}
                                onPointerDown={onDown}
                                onPointerMove={onMove}
                                onPointerUp={onUp}
                                onPointerCancel={onUp}
                                onPointerLeave={() => setHover(null)}
                            />
                        </div>
                        <div className={styles.glyphMeta}>
                            <label className={styles.glyphField}>
                                <span>Size</span>
                                <input className={styles.num} type="number" min={MIN_SIZE} max={MAX_SIZE} value={ed.w} onChange={(e) => resize(+e.target.value, ed.h)} />
                                <span>×</span>
                                <input className={styles.num} type="number" min={MIN_SIZE} max={MAX_SIZE} value={ed.h} onChange={(e) => resize(ed.w, +e.target.value)} />
                            </label>
                            {[8, 12, 16, 24, 32].map((n) => (
                                <button key={n} type="button" className={`${styles.btn} ${ed.w === n && ed.h === n ? styles.btnOn : ''}`} onClick={() => resize(n, n)}>{n}</button>
                            ))}
                            <span className={styles.hint} style={{ margin: 0 }}>{`${count} filled`}</span>
                        </div>
                        <div className={styles.glyphMeta}>
                            <label className={styles.glyphField} style={{ flex: 1 }}>
                                <span>Name</span>
                                <input className={styles.num} style={{ textAlign: 'left', flex: 1 }} value={ed.name} spellCheck={false} onChange={(e) => { const v = e.target.value; setEd((c) => ({ ...c, name: v })); }} />
                            </label>
                            <label className={styles.glyphField} title="The character it is in a bitmap font (typed text uses it)">
                                <span>Char</span>
                                <input className={styles.num} style={{ width: 34, textAlign: 'center' }} maxLength={2} value={ed.char} onChange={(e) => { const v = [...e.target.value].slice(-1).join(''); setEd((c) => ({ ...c, char: v })); }} />
                            </label>
                        </div>
                        <div className={styles.wideRow}>
                            <button type="button" className={styles.btn} title={`Into ${ownSetName()}${ed.id && set?.glyphs.some((g) => g.id === ed.id) && !set.builtIn ? ', over the glyph it was' : ''}`} disabled={!sets} onClick={() => saveGlyph(false)}>
                                {ed.id && set && !set.builtIn && set.glyphs.some((g) => g.id === ed.id) ? 'Save' : `Save to ${ownSetName()}`}
                            </button>
                            <button type="button" className={styles.btn} disabled={!sets} onClick={() => saveGlyph(true)}>Save as new</button>
                            <button type="button" className={styles.btn} disabled={!set || set.builtIn || !set.glyphs.some((g) => g.id === ed.id)} onClick={deleteGlyph}>Delete from set</button>
                        </div>
                        {onUseGlyph && (
                            <button type="button" className={`${styles.btn} ${styles.btnOn} ${styles.glyphUse}`} onClick={() => onUseGlyph(glyphNow())}>{useGlyphLabel}</button>
                        )}
                        {msg && <p className={styles.hint} style={{ marginTop: 6 }}>{msg}</p>}
                    </div>

                    {/* ---- Preview and From text ---- */}
                    <div className={styles.glyphCol}>
                        <div className={styles.glyphLabel}>Voxels</div>
                        <VoxelPreview w={ed.w} h={ed.h} bits={ed.bits} layers={layers} />
                        <label className={styles.glyphField}>
                            <span>Depth</span>
                            <input type="range" min={1} max={8} value={layers} onChange={(e) => setLayers(+e.target.value)} style={{ flex: 1 }} />
                            <span>{layers}</span>
                        </label>

                        <div className={styles.glyphLabel} style={{ marginTop: 10 }}>From text</div>
                        <select className={styles.select} value={font.fontFamily} onChange={(e) => setFont((f) => ({ ...f, fontFamily: e.target.value }))}>
                            {FONTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        </select>
                        {font.fontFamily === 'custom' && (
                            <input className={styles.num} style={{ textAlign: 'left', marginTop: 4 }} placeholder="An installed font's name" value={font.fontCustom} onChange={(e) => setFont((f) => ({ ...f, fontCustom: e.target.value }))} />
                        )}
                        <div className={styles.glyphMeta}>
                            <select className={styles.select} style={{ width: 70 }} value={font.weight} onChange={(e) => setFont((f) => ({ ...f, weight: +e.target.value }))}>
                                {[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => <option key={w} value={w}>{w}</option>)}
                            </select>
                            <label className={styles.glyphField}><input type="checkbox" checked={font.italic} onChange={(e) => setFont((f) => ({ ...f, italic: e.target.checked }))} /><span>Italic</span></label>
                        </div>
                        <label className={styles.glyphField} title="How much of a cell must be ink for it to be filled">
                            <span>Threshold</span>
                            <input type="range" min={0.05} max={0.95} step={0.01} value={threshold} onChange={(e) => setThreshold(+e.target.value)} style={{ flex: 1 }} />
                            <span>{threshold.toFixed(2)}</span>
                        </label>
                        <div className={styles.glyphMeta}>
                            <input className={styles.num} style={{ textAlign: 'left', flex: 1 }} value={txt} placeholder="A character" onChange={(e) => setTxt(e.target.value)} />
                            <label className={styles.glyphField} title="Cells left clear round it"><span>Margin</span><input className={styles.num} type="number" min={0} max={8} style={{ width: 38 }} value={margin} onChange={(e) => setMargin(Math.max(0, +e.target.value || 0))} /></label>
                        </div>
                        <button type="button" className={styles.btn} style={{ border: '1px solid var(--line)', width: '100%' }} onClick={fromText}>Fit into the grid</button>

                        <div className={styles.glyphLabel} style={{ marginTop: 10 }}>Bitmap font from it</div>
                        <textarea className={styles.num} style={{ textAlign: 'left', height: 54, resize: 'vertical', width: '100%' }} value={chars} onChange={(e) => setChars(e.target.value)} spellCheck={false} />
                        <div className={styles.glyphMeta}>
                            <label className={styles.glyphField} title="Every glyph this many cells high, on one baseline"><span>Height</span><input className={styles.num} type="number" min={4} max={32} style={{ width: 42 }} value={fontRows} onChange={(e) => setFontRows(Math.max(4, Math.min(32, +e.target.value || 12)))} /></label>
                            <input className={styles.num} style={{ textAlign: 'left', flex: 1 }} placeholder={`${fontLabel} ${fontRows}px`} value={fontSetName} onChange={(e) => setFontSetName(e.target.value)} />
                        </div>
                        <button type="button" className={styles.btn} style={{ border: '1px solid var(--line)', width: '100%' }} onClick={makeFontSet}>Make the set</button>
                    </div>
                </div>
            </div>
        </div>
    );
    return createPortal(dialog, document.body);
}
