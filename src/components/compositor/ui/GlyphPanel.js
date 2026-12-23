// The Glyph and Glyph swarm objects' own panels (inspector custom groups):
//
//   glyphSource  a Glyph's glyph (or bitmap font set), opening the library
//                (ui/GlyphEditor.js) to draw, pick or edit one
//   glyphList    a swarm's glyphs: thumbnails, each taken out with a click,
//                more added from the library (one, or a whole set)
//   glyphDepth   a swarm on a depth take: its Density and Size across depth,
//                curves from near to far, dragged by their points
//
// An object keeps its own copies of the glyphs it draws (model/glyphs.js).

import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import GlyphEditor, { GlyphThumb } from './GlyphEditor';
import { cleanCurve, curveAt, CURVE_PRESETS, cleanGlyph } from '../model/glyphs';
import { useComp, useTick } from './context';
import styles from '../compositor.module.css';

/** What the object's adapter says now: its voxels, and a swarm still sampling its take. */
function GlyphStatus({ obj }) {
    const comp = useComp();
    const [st, setSt] = useState(null);
    const last = useRef(0);
    useTick(() => {
        const now = performance.now();
        if (now - last.current < 400) return;
        last.current = now;
        const s = comp.modelOf?.(obj.id)?.status?.() || null;
        setSt((cur) => (JSON.stringify(cur) === JSON.stringify(s) ? cur : s));
    });
    if (!st) return null;
    const notes = [];
    if (st.depthNote === 'none') notes.push('Not on a depth take: put it in a depth take’s scene to place it on the real scene.');
    if (st.depthNote === 'loading') notes.push('The take is still loading…');
    if (st.depthNote === 'sampling') notes.push('Reading the take’s points from all along it…');
    const what = obj.type === 'glyphSwarm' ? `${st.glyphs} glyphs, ${st.voxels.toLocaleString()} voxels` : `${st.rows ? `${st.rows[0]}×${st.rows[1]} cells, ` : ''}${st.voxels.toLocaleString()} voxels`;
    return (
        <p className={styles.hint}>
            {what}
            {st.capped ? ' (as many as it can draw: fewer glyphs, cells or layers would show them all)' : ''}
            {notes.length ? ` · ${notes.join(' ')}` : ''}
        </p>
    );
}

export function GlyphSource({ obj }) {
    const comp = useComp();
    const p = obj.params;
    const [open, setOpen] = useState(null); // null, or { start }
    const src = p.source || 'glyph';
    const set = (patch) => comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, ...patch } }), true);
    const fontSet = p.glyphSet;
    return (
        <>
            {src === 'glyph' && (
                <div className={styles.glyphPanelRow}>
                    <GlyphThumb glyph={p.glyph} size={52} title="Edit in the library" onClick={() => setOpen({ start: p.glyph })} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <div className={styles.olName}>{p.glyph?.name || 'Glyph'}</div>
                        <div className={styles.hint} style={{ margin: 0 }}>{p.glyph ? `${p.glyph.w}×${p.glyph.h}` : ''}</div>
                        <div className={styles.wideRow}>
                            <button type="button" className={styles.btn} onClick={() => setOpen({ start: p.glyph })}>Library…</button>
                        </div>
                    </div>
                </div>
            )}
            {src === 'set' && (
                <div className={styles.glyphPanelRow}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <div className={styles.olName}>{fontSet ? fontSet.name : 'No bitmap font yet'}</div>
                        <div className={styles.hint} style={{ margin: 0 }}>
                            {fontSet ? `${fontSet.glyphs.filter((g) => g.char).length} characters` : 'Pick a set whose glyphs have characters (make one from a font in the library).'}
                        </div>
                    </div>
                    <button type="button" className={styles.btn} style={{ border: '1px solid var(--line)' }} onClick={() => setOpen({ start: null })}>{fontSet ? 'Change…' : 'Pick a set…'}</button>
                </div>
            )}
            <GlyphStatus obj={obj} />
            {open && (
                <GlyphEditor
                    start={open.start}
                    onClose={() => setOpen(null)}
                    onUseGlyph={(g) => { set({ source: 'glyph', glyph: cleanGlyph(g) }); setOpen(null); }}
                    useGlyphLabel={`Use on ${obj.name}`}
                    onUseSet={(s) => {
                        set({ source: 'set', glyphSet: { name: s.name, glyphs: s.glyphs.map(cleanGlyph) } });
                        setOpen(null);
                    }}
                    useSetLabel={`Type ${obj.name}’s text in this set`}
                />
            )}
        </>
    );
}

export function GlyphList({ obj }) {
    const comp = useComp();
    const p = obj.params;
    const [open, setOpen] = useState(false);
    const list = Array.isArray(p.glyphs) ? p.glyphs : [];
    const put = (glyphs) => comp.setParam(obj.id, 'glyphs', glyphs, true);
    if (p.glyphFrom === 'font') return <GlyphStatus obj={obj} />;
    return (
        <>
            <div className={styles.glyphList}>
                {list.map((g, i) => (
                    <GlyphThumb key={`${g.id}:${i}`} glyph={g} size={34} title={`${g.name}: click to take it out`} onClick={() => put(list.filter((_, j) => j !== i))}>
                        <span className={styles.glyphX}><X size={9} /></span>
                    </GlyphThumb>
                ))}
            </div>
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => setOpen(true)}>Add from the library…</button>
                {list.length > 1 && <button type="button" className={styles.btn} onClick={() => put(list.slice(0, 1))}>Keep only the first</button>}
            </div>
            <GlyphStatus obj={obj} />
            {open && (
                <GlyphEditor
                    start={list[0] || null}
                    onClose={() => setOpen(false)}
                    onUseGlyph={(g) => { put([...list, cleanGlyph({ ...g, id: `${g.id}-${list.length}` })]); comp.setStatus?.(`Added ${g.name} to ${obj.name}`); }}
                    useGlyphLabel={`Add to ${obj.name}`}
                    onUseSet={(s) => { put([...list, ...s.glyphs.map(cleanGlyph)]); setOpen(false); }}
                    useSetLabel="Add the whole set"
                />
            )}
        </>
    );
}

/**
 * A curve from 0 to 1 across and 0 to 1 up, its points dragged (the ends
 * only up and down), a double-click adding a point or taking one away.
 */
export function CurveEditor({
    value, onChange, onCommit, left = 'near', right = 'far', mid = '', bottom = '', top = '', color = 'var(--acc)',
}) {
    const ref = useRef(null);
    const drag = useRef(null);
    const pts = cleanCurve(value);
    const W = 260;
    const H = 110;
    const pad = 8;
    const X = (x) => pad + x * (W - 2 * pad);
    const Y = (y) => H - pad - y * (H - 2 * pad);
    const toCurve = (e) => {
        const r = ref.current.getBoundingClientRect();
        const x = (((e.clientX - r.left) / r.width) * W - pad) / (W - 2 * pad);
        const y = (H - pad - ((e.clientY - r.top) / r.height) * H) / (H - 2 * pad);
        return [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))];
    };
    const path = Array.from({ length: 81 }, (_, i) => {
        const x = i / 80;
        return `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(curveAt(pts, x)).toFixed(1)}`;
    }).join(' ');
    const nearest = (c) => {
        let best = -1;
        let bd = 0.06;
        pts.forEach(([x, y], i) => {
            const d = Math.hypot((x - c[0]) * 2.4, y - c[1]);
            if (d < bd) { bd = d; best = i; }
        });
        return best;
    };
    const onDown = (e) => {
        const c = toCurve(e);
        const i = nearest(c);
        if (i < 0) return;
        e.preventDefault();
        ref.current.setPointerCapture(e.pointerId);
        drag.current = i;
    };
    const onMove = (e) => {
        const i = drag.current;
        if (i == null) return;
        const c = toCurve(e);
        const next = pts.map((q) => [...q]);
        const lo = i === 0 ? 0 : next[i - 1][0] + 0.01;
        const hi = i === next.length - 1 ? 1 : next[i + 1][0] - 0.01;
        next[i] = [i === 0 ? 0 : i === next.length - 1 ? 1 : Math.max(lo, Math.min(hi, c[0])), c[1]];
        onChange(next.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]));
    };
    const onUp = () => {
        if (drag.current == null) return;
        drag.current = null;
        onCommit?.();
    };
    const onDouble = (e) => {
        const c = toCurve(e);
        const i = nearest(c);
        if (i > 0 && i < pts.length - 1) onChange(pts.filter((_, j) => j !== i));
        else if (i < 0) onChange(cleanCurve([...pts, [c[0], c[1]]]));
        onCommit?.();
    };
    return (
        <div className={styles.curveBox}>
            <svg
                ref={ref}
                viewBox={`0 0 ${W} ${H}`}
                className={styles.curveSvg}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onDoubleClick={onDouble}
            >
                {[0.25, 0.5, 0.75].map((g) => (
                    <g key={g}>
                        <line x1={X(g)} x2={X(g)} y1={Y(0)} y2={Y(1)} stroke="rgba(236,235,230,0.08)" />
                        <line x1={X(0)} x2={X(1)} y1={Y(g)} y2={Y(g)} stroke="rgba(236,235,230,0.08)" />
                    </g>
                ))}
                <rect x={X(0)} y={Y(1)} width={X(1) - X(0)} height={Y(0) - Y(1)} fill="none" stroke="rgba(236,235,230,0.2)" />
                <path d={`${path} L${X(1)},${Y(0)} L${X(0)},${Y(0)} Z`} fill={color} opacity={0.12} />
                <path d={path} fill="none" stroke={color} strokeWidth={1.5} />
                {pts.map(([x, y], i) => (
                    // eslint-disable-next-line react/no-array-index-key
                    <rect key={i} x={X(x) - 4} y={Y(y) - 4} width={8} height={8} fill="var(--bg)" stroke={color} strokeWidth={1.5} style={{ cursor: 'grab' }} />
                ))}
            </svg>
            <div className={styles.curveAxis}>
                <span>{left}</span>
                <span>{mid || (bottom && top ? `${bottom} → ${top} (up)` : '')}</span>
                <span>{right}</span>
            </div>
        </div>
    );
}

export function GlyphDepth({ obj }) {
    const comp = useComp();
    const p = obj.params;
    const [which, setWhich] = useState('densityCurve');
    const rig = comp.rig(obj.sceneId);
    const r = (v) => (v < 10 ? +v.toFixed(2) : +v.toFixed(1));
    const near = p.rangeAuto !== false && rig?.zRange ? rig.zRange[0] : p.near;
    const far = p.rangeAuto !== false && rig?.zRange ? rig.zRange[1] : p.far;
    const value = p[which];
    return (
        <>
            <div className={styles.tabs} style={{ marginBottom: 6 }}>
                {[['densityCurve', 'Density'], ['sizeCurve', 'Size']].map(([k, label]) => (
                    <button key={k} type="button" className={`${styles.tab} ${which === k ? styles.tabOn : ''}`} onClick={() => setWhich(k)}>{label}</button>
                ))}
            </div>
            <CurveEditor
                value={value}
                onChange={(v) => comp.setParam(obj.id, which, v)}
                onCommit={comp.commit}
                left={Number.isFinite(near) ? `near ${r(near)} m` : 'near'}
                mid={Number.isFinite(near) && Number.isFinite(far) && near > 0 ? `${r(Math.sqrt(near * far))} m` : ''}
                right={Number.isFinite(far) ? `far ${r(far)} m` : 'far'}
                bottom={which === 'densityCurve' ? 'sparse' : 'small'}
                top={which === 'densityCurve' ? 'dense' : 'full size'}
            />
            <div className={styles.wideRow}>
                {CURVE_PRESETS.map(([label, pts]) => (
                    <button key={label} type="button" className={styles.btn} onClick={() => comp.setParam(obj.id, which, pts.map((q) => [...q]), true)}>{label}</button>
                ))}
            </div>
            {!rig?.isDepth && <p className={styles.hint}>This scene isn&apos;t a depth take&apos;s: the swarm needs one to stand on its real scene.</p>}
        </>
    );
}
