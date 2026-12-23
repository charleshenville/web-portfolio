// The Grade panel: the one colour grade (lib/pictureGrade.js) wherever
// something grades (the Grade effect, the footage, a video track, a screen),
// in four parts:
//
//   Basic     exposure, contrast, shadows and highlights, saturation...
//   Wheels    lift, gamma and gain: a colour (dragged on the wheel) and a
//             level for each of the shadows, midtones and highlights
//   Curves    a master curve, then red, green and blue
//   Isolate   colour isolation: a colour picked off the frame (or on the hue
//             bar), and what is done to it and to the rest (a colour
//             splash: the rest in grey)
//
// Every number is still a parameter like any other (right-click to link it
// to a controller); the wheels' show under "Values".

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    ClipboardPaste, Copy, Pipette, RotateCcw,
} from 'lucide-react';
import { ParamRow } from './Params';
import { useComp } from './context';
import { holdEscape } from './keys';
import {
    GRADE_SECTIONS, CURVE_CHANNELS, curvePoints, curveFn, sectionChanged,
} from '../../../lib/gradeParams';
import { rgbToHsv, hsvToRgb, rgbToHex } from '../../ui/ColorPicker';
import { useFinding } from './Finder';
import styles from '../compositor.module.css';

// The grade last copied (Copy), to paste onto another.
let copied = null;
// The part each grade was last left on, by owner.
const lastPart = new Map();

const hueHex = (h, s = 1, v = 1) => rgbToHex(hsvToRgb([((h % 360) + 360) % 360, s, v]));

// ---- Wheels ----------------------------------------------------------------------

const WHEELS = [
    ['sh', 'Lift', 'shadows'],
    ['md', 'Gamma', 'midtones'],
    ['hl', 'Gain', 'highlights'],
];

function Wheel({
    label, sub, hue, amt, lum, onChange, onCommit,
}) {
    const ref = useRef(null);
    const drag = (e) => {
        const r = ref.current.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
        const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
        const a = Math.min(1, Math.hypot(dx, dy));
        let h = (Math.atan2(dx, -dy) * 180) / Math.PI;
        if (h < 0) h += 360;
        onChange({ hue: Math.round(h), amt: Math.round(a * 100) / 100 });
    };
    const down = (e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag(e);
    };
    const rad = ((hue || 0) * Math.PI) / 180;
    const k = Math.max(0, Math.min(1, amt || 0));
    return (
        <div className={styles.wheel}>
            <div className={styles.wheelName}>
                {label}
                <span className={styles.olTag}>{sub}</span>
            </div>
            <div
                ref={ref}
                className={styles.wheelDisc}
                title="Drag toward a colour to push it in; double-click to clear"
                onPointerDown={down}
                onPointerMove={(e) => { if (e.buttons & 1) drag(e); }}
                onPointerUp={() => onCommit()}
                onDoubleClick={() => { onChange({ hue: 0, amt: 0 }); onCommit(); }}
            >
                <span className={styles.wheelCross} />
                <span
                    className={styles.wheelPuck}
                    style={{
                        left: `${50 + Math.sin(rad) * k * 50}%`,
                        top: `${50 - Math.cos(rad) * k * 50}%`,
                        background: hueHex(hue || 0, k, 1),
                    }}
                />
            </div>
            <input
                className={styles.slider}
                type="range"
                min={-1}
                max={1}
                step={0.01}
                value={Number.isFinite(lum) ? lum : 0}
                title={`${label} level: ${(lum || 0).toFixed(2)} (double-click to clear)`}
                onChange={(e) => onChange({ lum: parseFloat(e.target.value) })}
                onPointerUp={onCommit}
                onKeyUp={onCommit}
                onDoubleClick={() => { onChange({ lum: 0 }); onCommit(); }}
            />
            <div className={styles.wheelVal}>
                {k > 0 ? `${Math.round(hue || 0)}° · ${Math.round(k * 100)}%` : 'neutral'}
                {lum ? ` · ${lum > 0 ? '+' : ''}${lum.toFixed(2)}` : ''}
            </div>
        </div>
    );
}

function Wheels({
    values, patch, commit, rows,
}) {
    const [showValues, setShowValues] = useState(false);
    return (
        <>
            <div className={styles.wheels}>
                {WHEELS.map(([k, label, sub]) => (
                    <Wheel
                        key={k}
                        label={label}
                        sub={sub}
                        hue={values[`${k}Hue`]}
                        amt={values[`${k}Amt`]}
                        lum={values[`${k}Lum`]}
                        onCommit={commit}
                        onChange={({ hue, amt, lum }) => patch({
                            ...(hue !== undefined ? { [`${k}Hue`]: hue } : {}),
                            ...(amt !== undefined ? { [`${k}Amt`]: amt } : {}),
                            ...(lum !== undefined ? { [`${k}Lum`]: lum } : {}),
                        }, `wheel:${k}`)}
                    />
                ))}
            </div>
            <button type="button" className={styles.gradeLink} onClick={() => setShowValues(!showValues)}>
                {showValues ? 'Hide values' : 'Values (to link to a controller)'}
            </button>
            {showValues && rows}
        </>
    );
}

// ---- Curves ----------------------------------------------------------------------

const CH = {
    m: ['Master', 'var(--fg)'], r: ['Red', '#ff5f5f'], g: ['Green', '#5fd36a'], b: ['Blue', '#6a9bff'],
};
const W = 240;
const H = 160;

function Curves({ value, onChange, onCommit }) {
    const [ch, setCh] = useState('m');
    const ref = useRef(null);
    const dragging = useRef(null);
    const pts = curvePoints(value, ch);
    const put = (next) => onChange({ ...(value || {}), [ch]: next });
    const at = (e) => {
        const r = ref.current.getBoundingClientRect();
        return [
            Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
            Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)),
        ];
    };
    const path = (p) => {
        const f = curveFn(p);
        const out = [];
        for (let i = 0; i <= 64; i++) {
            const x = i / 64;
            out.push(`${(x * W).toFixed(1)},${((1 - Math.max(0, Math.min(1, f(x)))) * H).toFixed(1)}`);
        }
        return out.join(' ');
    };
    const move = (e) => {
        const i = dragging.current;
        if (i === null) return;
        const [x, y] = at(e);
        const next = pts.map((p) => [...p]);
        const last = next.length - 1;
        // The ends stay at the edges; the rest between their neighbours.
        const nx = i === 0 ? 0 : i === last ? 1 : Math.max(next[i - 1][0] + 0.01, Math.min(next[i + 1][0] - 0.01, x));
        next[i] = [Math.round(nx * 1000) / 1000, Math.round(y * 1000) / 1000];
        put(next);
    };
    const downBox = (e) => {
        if (e.target.dataset.point !== undefined) return;
        e.preventDefault();
        const [x, y] = at(e);
        const next = [...pts.map((p) => [...p]), [x, y]].sort((a, c) => a[0] - c[0]);
        const i = next.findIndex((p) => p[0] === x && p[1] === y);
        put(next);
        dragging.current = i;
        ref.current.setPointerCapture(e.pointerId);
    };
    const downPoint = (e, i) => {
        e.preventDefault();
        e.stopPropagation();
        dragging.current = i;
        ref.current.setPointerCapture(e.pointerId);
    };
    const up = () => {
        if (dragging.current !== null) onCommit();
        dragging.current = null;
    };
    const remove = (i) => {
        if (i === 0 || i === pts.length - 1) return;
        put(pts.filter((_, j) => j !== i));
        onCommit();
    };
    return (
        <>
            <div className={styles.curveTabs}>
                {CURVE_CHANNELS.map((c) => (
                    <button
                        key={c}
                        type="button"
                        className={`${styles.curveTab} ${ch === c ? styles.curveTabOn : ''}`}
                        style={{ '--ch': CH[c][1] }}
                        onClick={() => setCh(c)}
                    >
                        {CH[c][0]}
                        {!sameLine(curvePoints(value, c)) && <span className={styles.gradeDot} />}
                    </button>
                ))}
                <button type="button" className={styles.olToggle} title={`Straighten ${CH[ch][0].toLowerCase()}`} onClick={() => { put([[0, 0], [1, 1]]); onCommit(); }}>
                    <RotateCcw size={12} />
                </button>
            </div>
            <svg
                ref={ref}
                className={styles.curveBox}
                viewBox={`0 0 ${W} ${H}`}
                onPointerDown={downBox}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
            >
                {[0.25, 0.5, 0.75].map((g) => (
                    <g key={g} className={styles.curveGrid}>
                        <line x1={g * W} y1={0} x2={g * W} y2={H} />
                        <line x1={0} y1={g * H} x2={W} y2={g * H} />
                    </g>
                ))}
                <line className={styles.curveGrid} x1={0} y1={H} x2={W} y2={0} strokeDasharray="3 3" />
                {CURVE_CHANNELS.filter((c) => c !== ch).map((c) => (
                    <polyline key={c} points={path(curvePoints(value, c))} fill="none" stroke={CH[c][1]} strokeOpacity={0.25} strokeWidth={1} />
                ))}
                <polyline points={path(pts)} fill="none" stroke={CH[ch][1]} strokeWidth={1.6} />
                {pts.map(([x, y], i) => (
                    <circle
                        // eslint-disable-next-line react/no-array-index-key
                        key={i}
                        data-point={i}
                        cx={x * W}
                        cy={(1 - y) * H}
                        r={4.5}
                        className={styles.curvePoint}
                        style={{ stroke: CH[ch][1] }}
                        onPointerDown={(e) => downPoint(e, i)}
                        onDoubleClick={() => remove(i)}
                    />
                ))}
            </svg>
            <p className={styles.hint}>Click to add a point, drag to bend, double-click a point to take it out.</p>
        </>
    );
}

const sameLine = (pts) => pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1;

// ---- Isolate ---------------------------------------------------------------------

/** How much a hue (degrees, fully saturated) is in the selection: as the shader keys it. */
function hueKey(h, p) {
    const d = Math.abs((((h - (p.isoHue || 0)) / 360 + 0.5) % 1 + 1) % 1 - 0.5);
    const half = Math.max(0, p.isoRange ?? 40) / 720;
    const soft = Math.max(1e-4, (p.isoSoft ?? 20) / 360);
    const t = Math.max(0, Math.min(1, (d - half) / soft));
    const k = 1 - t * t * (3 - 2 * t);
    return p.isoInvert ? 1 - k : k;
}

function HueBar({ values, patch, commit }) {
    const ref = useRef(null);
    const key = JSON.stringify([values.isoHue, values.isoRange, values.isoSoft, values.isoInvert]);
    useLayoutEffect(() => {
        const c = ref.current;
        if (!c) return;
        const g = c.getContext('2d');
        for (let x = 0; x < c.width; x++) {
            const h = (x / c.width) * 360;
            const k = hueKey(h, values);
            g.fillStyle = hueHex(h, 1, 1);
            g.fillRect(x, 0, 1, c.height);
            g.fillStyle = `rgba(0,0,0,${(1 - k) * 0.78})`;
            g.fillRect(x, 0, 1, c.height);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const set = (e) => {
        const r = ref.current.getBoundingClientRect();
        const h = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 360;
        patch({ isoHue: Math.round(h) }, 'isoHue');
    };
    return (
        <div className={styles.hueBarWrap}>
            <canvas
                ref={ref}
                width={360}
                height={1}
                className={styles.hueBar}
                title="Drag along it to choose the colour"
                onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); set(e); }}
                onPointerMove={(e) => { if (e.buttons & 1) set(e); }}
                onPointerUp={commit}
            />
            <span className={styles.hueMark} style={{ left: `${((values.isoHue || 0) / 360) * 100}%` }} />
        </div>
    );
}

/** Pick a colour off the frame (as it comes into this grade); `onPick([r, g, b])`, 0 to 1. */
function usePicker(owner, onPick) {
    const comp = useComp();
    const [picking, setPicking] = useState(false);
    const stop = useRef(null);
    useEffect(() => () => stop.current?.(), []);
    const start = () => {
        if (stop.current) { stop.current(); return; }
        const canvas = comp.engineCanvas?.();
        if (!canvas) return;
        const was = canvas.style.cursor;
        canvas.style.cursor = 'crosshair';
        const letGo = holdEscape();
        const done = () => {
            letGo();
            canvas.style.cursor = was;
            window.removeEventListener('pointerdown', down, true);
            window.removeEventListener('keydown', key, true);
            stop.current = null;
            setPicking(false);
        };
        function down(e) {
            // On the frame: on the canvas, or on what is laid over it there
            // (a selected track's outline, the phone's UI).
            const b = canvas.getBoundingClientRect();
            const onFrame = e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
            if (!onFrame) { done(); return; }
            e.preventDefault();
            e.stopPropagation();
            const rgb = comp.pickColor(e.clientX, e.clientY, owner);
            done();
            if (rgb) onPick(rgb);
        }
        function key(e) {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            done();
        }
        // Next click (on the frame) picks; anywhere else, or Escape, gives up.
        setTimeout(() => {
            window.addEventListener('pointerdown', down, true);
            window.addEventListener('keydown', key, true);
        }, 0);
        stop.current = done;
        setPicking(true);
        comp.setStatus?.('Click the colour to isolate on the frame (Esc to stop)');
    };
    return [picking, start];
}

function Isolate({
    values, patch, commit, row, defs, owner,
}) {
    const [picked, setPicked] = useState(null);
    const [picking, pick] = usePicker(owner, (rgb) => {
        const [h, s, v] = rgbToHsv(rgb.map((c) => c * 255));
        setPicked(rgbToHex(rgb.map((c) => c * 255)));
        // Its hue; and the saturation it needs, so a pale pick is still in.
        const satMin = values.isoSatMin ?? 0.15;
        patch({
            isoOn: true,
            isoHue: Math.round(h),
            ...(s < satMin * 1.3 ? { isoSatMin: Math.round(s * 0.6 * 100) / 100 } : {}),
            ...(v < (values.isoLumLo ?? 0) ? { isoLumLo: 0 } : {}),
        }, 'isoPick');
        commit();
    });
    const on = !!values.isoOn;
    const of = (part) => defs.filter((d) => d.section === 'isolate' && d.on && (d.part || 'key') === part);
    return (
        <>
            {defs.filter((d) => d.key === 'isoOn').map(row)}
            <div className={styles.isoTools}>
                <button
                    type="button"
                    className={`${styles.btn} ${picking ? styles.btnOn : ''}`}
                    title="Pick the colour off the frame, as it comes into this grade"
                    onClick={pick}
                >
                    <Pipette size={13} />
                    {picking ? 'Click the frame…' : 'Pick from the frame'}
                </button>
                <span
                    className={styles.isoSwatch}
                    title={picked ? `Picked ${picked}` : 'The colour isolated'}
                    style={{ background: picked || hueHex(values.isoHue || 0, 0.85, 0.9) }}
                />
            </div>
            {on && (
                <>
                    <HueBar values={values} patch={patch} commit={commit} />
                    <div className={styles.isoTools}>
                        <button
                            type="button"
                            className={styles.btn}
                            title="Everything else in grey"
                            onClick={() => { patch({ isoOutSat: 0, isoOutExposure: 0 }, 'isoPreset'); commit(); }}
                        >
                            Colour splash
                        </button>
                        <button
                            type="button"
                            className={styles.btn}
                            title="Leave everything else as it is, to change only this colour"
                            onClick={() => { patch({ isoOutSat: 1, isoOutExposure: 0 }, 'isoPreset'); commit(); }}
                        >
                            Change just it
                        </button>
                    </div>
                    {of('key').map(row)}
                    <div className={styles.subTitle}>The colour</div>
                    {of('inside').map(row)}
                    <div className={styles.subTitle}>The rest</div>
                    {of('outside').map(row)}
                </>
            )}
        </>
    );
}

// ---- The panel -------------------------------------------------------------------

/**
 * A grade's controls. `defs` are its parameter definitions (the schema's, a
 * grade's and whatever goes above it: Visible, Grade on); `values` its
 * params; `patch(changes, tag)` changes some (`tag` coalesces a drag into one
 * undo step), `commit` ends the step; `setLink(key, link)`. `owner` is the
 * object's or track's id (the eyedropper picks with its grade left out).
 */
export default function GradePanel({
    defs, values, links, patch, setLink, commit, owner,
}) {
    const [part, setPart0] = useState(() => lastPart.get(owner) || 'basic');
    const setPart = (p) => { lastPart.set(owner, p); setPart0(p); };
    const [, bump] = useState(0);
    const finding = useFinding();
    const shown = defs.filter((d) => !d.when || d.when(values));
    const top = shown.filter((d) => !d.section);
    const graded = shown.filter((d) => d.section);
    const row = (d) => (
        <ParamRow
            key={d.key}
            def={d}
            value={values[d.key] ?? d.def}
            link={links?.[d.key]}
            onChange={(v) => patch({ [d.key]: v }, d.key)}
            onLink={(l) => setLink(d.key, l)}
            onCommit={commit}
        />
    );
    // Searched, its tabs' settings are all there at once.
    if (!graded.length || finding) return <>{shown.map(row)}</>;
    const parts = GRADE_SECTIONS.filter(([id]) => graded.some((d) => d.section === id));
    const cur = parts.some(([id]) => id === part) ? part : parts[0][0];
    const gradeKeys = defs.filter((d) => d.section).map((d) => d.key);
    const resetPart = () => {
        patch(Object.fromEntries(defs.filter((d) => d.section === cur).map((d) => [d.key, d.def])), `reset:${cur}`);
        commit();
    };
    const copy = () => {
        copied = Object.fromEntries(gradeKeys.map((k) => [k, values[k] ?? defs.find((d) => d.key === k).def]));
    };
    const paste = () => {
        if (!copied) return;
        patch(Object.fromEntries(Object.entries(copied).filter(([k]) => gradeKeys.includes(k))), 'paste');
        commit();
    };
    return (
        <>
            {top.map(row)}
            <div className={styles.gradeTabs}>
                {parts.map(([id, label]) => (
                    <button
                        key={id}
                        type="button"
                        className={`${styles.gradeTab} ${cur === id ? styles.gradeTabOn : ''}`}
                        onClick={() => setPart(id)}
                    >
                        {label}
                        {sectionChanged(values, id) && <span className={styles.gradeDot} title="Changed" />}
                    </button>
                ))}
                <span className={styles.spacer} />
                <button type="button" className={styles.olToggle} title="Copy this grade" onClick={() => { copy(); bump((n) => n + 1); }}><Copy size={12} /></button>
                <button type="button" className={styles.olToggle} title={copied ? 'Paste the grade copied' : 'Nothing copied yet'} disabled={!copied} onClick={paste}><ClipboardPaste size={12} /></button>
                <button type="button" className={styles.olToggle} title={`Reset ${parts.find(([id]) => id === cur)[1].toLowerCase()}`} onClick={resetPart}><RotateCcw size={12} /></button>
            </div>
            {cur === 'basic' && graded.filter((d) => d.section === 'basic').map(row)}
            {cur === 'wheels' && (
                <Wheels values={values} patch={patch} commit={commit} rows={graded.filter((d) => d.section === 'wheels').map(row)} />
            )}
            {cur === 'curves' && (
                <Curves value={values.curves} onChange={(c) => patch({ curves: c }, 'curves')} onCommit={commit} />
            )}
            {cur === 'isolate' && (
                <Isolate values={values} patch={patch} commit={commit} row={row} defs={graded} owner={owner} />
            )}
        </>
    );
}
