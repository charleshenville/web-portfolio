// The timeline: video tracks (top first), audio tracks, and a lane per
// controller. Clips move and trim by dragging; media drops in from the
// outliner. Keyframe lanes take keys, Switch lanes take cuts, and the audio
// controllers draw what they hear so a link can be lined up against it.

import React, {
    useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import {
    Eye, EyeOff, Plus, ZoomIn, ZoomOut, Scissors, Magnet, Activity, LocateFixed,
    ChevronDown, ChevronRight, FolderPlus, Ungroup, ChevronsDownUp, ChevronsUpDown, Grid3x3, Ruler, Settings2,
} from 'lucide-react';
import { Film, Music } from './icons';
import { clipEnd, fits, sourceSpan } from '../model/timeline';
import {
    CONTROLLER_TYPES, controllerEnvelope, traceHz, kickTimes, logicCuts, isCut, musicFor, stateColor, exprFree,
} from '../model/controllers';
import { createPortal } from 'react-dom';
import { useComp, useTick } from './context';
import { projectTempo, withTempo } from '../model/tempo';
import { controllerRows, groupsOf, groupOf } from '../model/controllerGroups';
import BreakdownLanes from './BreakdownLanes';
import {
    EASES, BEZIER_PRESETS, DEFAULT_BEZIER, ease, segmentEase, paramsBezier,
} from '../model/easing';
import { NumberBox } from './Params';
import EaseCurve from './EaseCurve';
import {
    gridOf, gridSnaps, snapToGrid, gridLines, barBeatAt, GRID_DIVS, GRID_TARGETS,
} from '../model/grid';
import styles from '../compositor.module.css';

const HEAD_W = 132;
// The ruler's seconds, and the bars under them.
const RULER_H = 22;
const BARS_H = 16;

// Whether the view follows the playhead: the viewer's own choice, kept in the browser.
const FOLLOW_KEY = 'compositor.followPlayhead';
const readFollow = () => { try { return window.localStorage.getItem(FOLLOW_KEY) !== '0'; } catch (e) { return true; } };
const writeFollow = (on) => { try { window.localStorage.setItem(FOLLOW_KEY, on ? '1' : '0'); } catch (e) { /* not kept */ } };
// Whether bars and the tempo grid are shown: the same, on unless turned off.
const BARS_KEY = 'compositor.barsView';
const readBars = () => { try { return window.localStorage.getItem(BARS_KEY) !== '0'; } catch (e) { return true; } };
const writeBars = (on) => { try { window.localStorage.setItem(BARS_KEY, on ? '1' : '0'); } catch (e) { /* not kept */ } };

/** The lanes' visible stretch, in pixels from their start: `{ l, w }`, kept up as they scroll. */
function useScrollView(scrollRef) {
    const [view, setView] = useState({ l: 0, w: 1600 });
    useEffect(() => {
        const sc = scrollRef.current;
        if (!sc) return undefined;
        let raf = 0;
        const update = () => {
            raf = 0;
            setView((v) => {
                const l = sc.scrollLeft;
                const w = sc.clientWidth;
                return Math.abs(v.l - l) < 1 && v.w === w ? v : { l, w };
            });
        };
        const later = () => { if (!raf) raf = requestAnimationFrame(update); };
        update();
        sc.addEventListener('scroll', later, { passive: true });
        const ro = new ResizeObserver(later);
        ro.observe(sc);
        return () => { sc.removeEventListener('scroll', later); ro.disconnect(); if (raf) cancelAnimationFrame(raf); };
    }, [scrollRef]);
    return view;
}

/**
 * The tempo grid behind the lanes: bar lines, beats, and the snapping
 * division's lines when finer, each level left out where it would crowd.
 * Only what's in view is drawn.
 */
function GridLayer({
    grid, pps, width, scrollRef, top,
}) {
    const view = useScrollView(scrollRef);
    const t0 = Math.max(0, (view.l - HEAD_W - 40) / pps);
    const t1 = (view.l + view.w) / pps;
    const lines = gridLines(grid, t0, t1, 6 / pps);
    return (
        <div className={styles.gridLayer} style={{ left: HEAD_W, width, top }} aria-hidden="true">
            <svg width="100%" height="100%" shapeRendering="crispEdges">
                {lines.map((l) => {
                    const x = Math.round(l.t * pps) + 0.5;
                    return <line key={l.t} x1={x} x2={x} y1="0" y2="100%" className={l.level === 'bar' ? styles.gridBar : l.level === 'beat' ? styles.gridBeat : styles.gridSub} />;
                })}
            </svg>
        </div>
    );
}

/** The ruler's bar numbers (and beats, zoomed in: 5.2), under its seconds. */
function BarRuler({ grid, pps, scrollRef }) {
    const view = useScrollView(scrollRef);
    const t0 = Math.max(0, (view.l - HEAD_W - 60) / pps);
    const t1 = (view.l + view.w) / pps;
    // Labels no closer than about 30px: every beat, every bar, or every few bars.
    const marks = gridLines({ ...grid, step: grid.beat }, t0, t1, 30 / pps);
    return (
        <div className={styles.barRow}>
            {marks.map((m) => (
                <span key={m.t} className={m.level === 'bar' ? styles.barMark : styles.beatMark} style={{ left: m.t * pps }}>
                    {m.level === 'bar' ? m.bar : `${m.bar}.${m.beat}`}
                </span>
            ))}
        </div>
    );
}

/** The grid's settings: tempo, where bar 1 starts (to the hundredth of a millisecond), bar length, what snaps. */
function GridMenu({
    at, grid, onClose,
}) {
    const comp = useComp();
    const ref = useRef(null);
    useEffect(() => {
        const away = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.('[data-grid-menu-button]')) onClose(); };
        const esc = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
    }, [onClose]);
    const row = (label, control, title) => (
        <div className={styles.gridMenuRow} title={title}>
            <span>{label}</span>
            {control}
        </div>
    );
    // Bar 1 on the playhead (or the downbeat before it, a bar or more in).
    const downbeatHere = () => {
        const t = comp.now();
        const ms = ((t % grid.bar) + grid.bar) % grid.bar;
        comp.setGrid({ offsetMs: Math.round(ms * 1e9) / 1e6 });
    };
    return createPortal(
        <div ref={ref} className={`${styles.menu} ${styles.gridMenu}`} style={{ left: Math.min(at.x, window.innerWidth - 290), bottom: Math.max(8, window.innerHeight - at.y + 4) }}>
            <div className={styles.menuTitle}>Tempo grid</div>
            {row('Tempo (BPM)', <NumberBox value={grid.bpm} step={0.001} onCommit={(v) => { if (v > 0) comp.setTempo(Math.min(999, v)); }} />, "The project's tempo (as in Output): tempo fields follow it too")}
            {row('Bar 1 at (ms)', <NumberBox value={grid.offsetMs} step={0.01} onCommit={(v) => comp.setGrid({ offsetMs: v }, 'grid:offset')} />, "Where the first downbeat is: the silence a render starts with, if any")}
            <div className={styles.gridMenuBtns}>
                {[-1, -0.1, 0.1, 1].map((d) => (
                    <button key={d} type="button" className={styles.btn} title={`Move bar 1 ${d > 0 ? 'later' : 'earlier'} by ${Math.abs(d)} ms`} onClick={() => comp.setGrid({ offsetMs: Math.round((grid.offsetMs + d) * 100) / 100 }, 'grid:offset')}>
                        {d > 0 ? `+${d}` : d}
                    </button>
                ))}
                <button type="button" className={styles.btn} title="Put a downbeat on the playhead (hold Alt while scrubbing to place it freely)" onClick={downbeatHere}>At playhead</button>
            </div>
            {row('Beats a bar', <NumberBox value={grid.beatsPerBar} step={1} onCommit={(v) => { if (v >= 1) comp.setGrid({ beatsPerBar: Math.min(32, Math.round(v)) }); }} />)}
            <div className={styles.menuSep} />
            <div className={styles.menuTitle}>What snaps to it</div>
            {GRID_TARGETS.map(([key, label]) => (
                <button
                    key={key}
                    type="button"
                    className={styles.menuItem}
                    onClick={() => comp.setGrid({ [key]: grid[key] === false })}
                >
                    <span className={`${styles.check} ${grid[key] !== false ? styles.checkOn : ''}`} style={{ gridColumn: 'auto', display: 'inline-block', flex: 'none' }} />
                    {label}
                </button>
            ))}
            <p className={styles.hint} style={{ padding: '4px 10px 2px', margin: 0 }}>Hold Alt while dragging to place something off the grid.</p>
        </div>,
        document.body,
    );
}

function niceStep(pps) {
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    return steps.find((s) => s * pps >= 70) || 600;
}

const fmtT = (s) => {
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return m ? `${m}:${r.toFixed(0).padStart(2, '0')}` : `${r.toFixed(r % 1 ? 1 : 0)}s`;
};

// Controller lanes are drawn as SVG in timeline seconds (the viewBox spans
// the lane's whole length, stretched to its width), so zooming only rescales
// the vectors: they stay sharp, and nothing is re-sampled per zoom level.
// Each lane's signal is cut into slices about two pixels wide (in steps of
// a power of two, so zooming only works it out again an octave at a time)
// and drawn as the lowest and highest it reaches in each: an LFO faster
// than the slices fills a band rather than aliasing into a slow false wave.
const TRACE_RATE = 64; // the fewest slices a second
const TRACE_MAX = 60000; // the most slices across a lane
const TRACE_PER_CYCLE = 24; // looks a cycle of the fastest LFO gets
const traceRate = (pps) => Math.max(TRACE_RATE, 2 ** Math.ceil(Math.log2(Math.max(1, pps / 2))));

// A Logic's lane, kept until the controllers, the music or the length change
// (one comparing an Expression or the music is looked at all along it).
const logicLanes = new WeakMap();
function logicLane(ctrl, controllers, analysis, tempo, end) {
    const hit = logicLanes.get(ctrl);
    if (hit && hit.controllers === controllers && hit.analysis === analysis && hit.tempo === tempo && hit.end === end) return hit.cuts;
    const lookup = (id) => controllers.find((c) => c.id === id);
    lookup.ctx = withTempo(analysis, tempo);
    const cuts = logicCuts(ctrl, lookup, { end });
    logicLanes.set(ctrl, {
        controllers, analysis, tempo, end, cuts,
    });
    return cuts;
}

/** An audio or LFO controller's signal across its lane. */
function TraceSvg({
    ctrl, seconds, width, height, analysis, controllers, pps,
}) {
    // An Expression reads the controllers it combines, so it is redrawn as they change.
    const reads = ctrl.type === 'expr' ? controllers : null;
    // A tempo LFO with no tempo of its own runs at the project's.
    const tempo = projectTempo(useComp().project);
    const rate = traceRate(pps);
    const {
        line, area, hits, guides,
    } = useMemo(() => {
        if (!musicFor(ctrl, analysis) && (ctrl.type === 'kick' || ctrl.type === 'band')) return { line: '', area: '', hits: [], guides: [] };
        const lookup = (id) => reads?.find((c) => c.id === id);
        // (A Logic it reads may compare the music.)
        lookup.ctx = withTempo(analysis, tempo);
        const n = Math.max(2, Math.min(TRACE_MAX, Math.ceil(seconds * rate)));
        const hz = traceHz(ctrl, lookup, tempo);
        // Enough looks inside a slice to catch an LFO's peaks and troughs.
        // (Held to a million looks a lane, for an Expression that also reads the music.)
        const sub = hz > 0 ? Math.max(1, Math.min(64, Math.ceil((TRACE_PER_CYCLE * hz * seconds) / n), Math.floor(1e6 / n))) : 1;
        const env = controllerEnvelope(ctrl, 0, seconds, n, sub, withTempo(analysis, tempo), lookup);
        // An unclipped Expression's lane spans 0..1 and as far past it as it goes.
        let lo = 0;
        let hi = 1;
        if (exprFree(ctrl)) for (let i = 1; i < env.length; i += 2) { lo = Math.min(lo, env[i]); hi = Math.max(hi, env[i]); }
        const y = (v) => (hi - v) / (hi - lo);
        const pts = [];
        for (let i = 0; i < env.length; i += 2) pts.push(`${env[i].toFixed(4)},${y(env[i + 1]).toFixed(4)}`);
        const l = pts.join(' ');
        const base = y(0).toFixed(4);
        return {
            line: l,
            area: `0,${base} ${l} ${seconds},${base}`,
            guides: lo < 0 || hi > 1 ? [y(0), y(1)] : [],
            hits: ctrl.type === 'kick' && musicFor(ctrl, analysis) ? kickTimes(ctrl, musicFor(ctrl, analysis)).filter((t) => t <= seconds) : [],
        };
    }, [ctrl, seconds, analysis, reads, tempo, rate]);
    return (
        <svg className={styles.trace} width={width} height={height} viewBox={`0 -0.06 ${seconds} 1.1`} preserveAspectRatio="none">
            {guides.map((g) => <line key={g} x1={0} x2={seconds} y1={g} y2={g} stroke={ctrl.color} strokeOpacity="0.45" strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
            <polygon points={area} fill={ctrl.color} fillOpacity="0.3" />
            <polyline points={line} fill="none" stroke={ctrl.color} strokeWidth="1" vectorEffect="non-scaling-stroke" />
            {hits.map((t) => <line key={t} x1={t} x2={t} y1={-0.06} y2={0.08} stroke="#e9f2fb" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        </svg>
    );
}

/**
 * A keyframe controller's curve, exactly through its keys: each stretch by
 * its own transition (the key's, or the controller's `interp`), held to the
 * lane's 0..1 as the value is.
 */
function keysPath(keys, interp, seconds, params) {
    if (!keys.length) return '';
    const y = (v) => (1 - Math.max(0, Math.min(1, v))).toFixed(4);
    const pts = [`0,${y(keys[0].v)}`];
    keys.forEach((k, i) => {
        if (i > 0) {
            const a = keys[i - 1];
            const { kind, bez } = segmentEase(a, interp, params);
            if (kind === 'hold') pts.push(`${k.t},${y(a.v)}`);
            else if (kind !== 'linear') {
                for (let j = 1; j < 32; j++) {
                    const f = j / 32;
                    pts.push(`${(a.t + (k.t - a.t) * f).toFixed(4)},${y(a.v + (k.v - a.v) * ease(kind, f, bez))}`);
                }
            }
        }
        pts.push(`${k.t},${y(k.v)}`);
    });
    pts.push(`${seconds},${y(keys[keys.length - 1].v)}`);
    return pts.join(' ');
}

/**
 * A key's transition into the next: the controller's (its Between keys) or
 * one of its own, a cubic bezier with its four numbers and CSS's presets.
 */
function KeyEaseMenu({
    at, ctrl, keyObj, isLast, onSet, onClose,
}) {
    const ref = useRef(null);
    useEffect(() => {
        const away = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
        const esc = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
    }, [onClose]);
    const own = keyObj.ease || null;
    const fallback = EASES.find(([v]) => v === (ctrl.params?.interp || 'linear'))?.[1] || 'Linear';
    const { kind, bez } = segmentEase(keyObj, ctrl.params?.interp, ctrl.params);
    const ownBez = Array.isArray(keyObj.bezier) ? keyObj.bezier : paramsBezier(ctrl.params) || DEFAULT_BEZIER;
    const setBez = (i, v) => { const b = [...ownBez]; b[i] = (i % 2 === 0) ? Math.max(0, Math.min(1, v)) : v; onSet({ ease: 'bezier', bezier: b }); };
    return createPortal(
        <div ref={ref} className={styles.menu} style={{ left: Math.min(at.x, window.innerWidth - 270), top: Math.max(8, Math.min(at.y, window.innerHeight - 520)), maxWidth: 260 }}>
            <div className={styles.menuTitle}>{isLast ? 'Last key: nothing after it' : 'Into the next key'}</div>
            <div style={{ display: 'flex', justifyContent: 'center', padding: '2px 0 6px' }}><EaseCurve kind={kind} bez={bez} /></div>
            <button type="button" className={`${styles.menuItem} ${!own ? styles.menuItemOn : ''}`} onClick={() => onSet({ ease: undefined, bezier: undefined })}>
                {`The controller\u2019s (${fallback})`}
            </button>
            {EASES.map(([v, label]) => (
                <button
                    key={v}
                    type="button"
                    className={`${styles.menuItem} ${own === v ? styles.menuItemOn : ''}`}
                    onClick={() => onSet(v === 'bezier' ? { ease: 'bezier', bezier: ownBez } : { ease: v, bezier: undefined })}
                >
                    {label}
                </button>
            ))}
            {own === 'bezier' && (
                <>
                    <div className={styles.menuSep} />
                    <div className={styles.menuTitle}>cubic-bezier(x1, y1, x2, y2)</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, padding: '0 8px 6px' }}>
                        {ownBez.map((v, i) => (
                            // eslint-disable-next-line react/no-array-index-key
                            <NumberBox key={i} value={v} step={0.01} onCommit={(n) => setBez(i, n)} />
                        ))}
                    </div>
                    <div className={styles.menuGrid}>
                        {BEZIER_PRESETS.map(([id, label, b]) => (
                            <button key={id} type="button" className={styles.menuItem} title={`cubic-bezier(${b.join(', ')})`} onClick={() => onSet({ ease: 'bezier', bezier: b })}>{label}</button>
                        ))}
                    </div>
                </>
            )}
        </div>,
        document.body,
    );
}

/** Peaks of an audio buffer section, drawn across a clip. */
function WaveCanvas({
    buffer, clip, media, width, height, muted = false,
}) {
    const ref = useRef(null);
    useEffect(() => {
        const c = ref.current;
        if (!c || !buffer) return;
        const w = Math.max(1, Math.min(3000, Math.round(width)));
        c.width = w;
        c.height = height;
        const g = c.getContext('2d');
        g.clearRect(0, 0, w, height);
        const ch = buffer.getChannelData(0);
        const sr = buffer.sampleRate;
        const span = Math.min(sourceSpan(clip, media), buffer.duration - clip.in);
        g.fillStyle = 'rgba(255,255,255,0.7)';
        for (let x = 0; x < w; x++) {
            const tl = (x / w) * clip.dur * (clip.rate || 1);
            let s0 = tl;
            if (clip.loop !== 'off' && span > 0) s0 = tl % span;
            else if (tl > span) continue;
            const a = Math.floor((clip.in + s0) * sr);
            const b = Math.min(ch.length, a + Math.max(1, Math.floor((clip.dur * sr) / w)));
            let m = 0;
            for (let i = a; i < b; i += 4) { const v = Math.abs(ch[i]); if (v > m) m = v; }
            const h = m * (height - 4);
            g.fillRect(x, (height - h) / 2, 1, Math.max(1, h));
        }
    }, [buffer, clip, media, width, height]);
    return <canvas ref={ref} className={`${styles.clipWave} ${muted ? styles.clipWaveMuted : ''}`} style={{ width, height }} />;
}

export default function Timeline() {
    const comp = useComp();
    const { project } = comp;
    const [pps, setPps] = useState(60); // pixels per second
    const [snap, setSnap] = useState(true);
    const [bars, setBarsState] = useState(readBars);
    const setBars = (on) => { setBarsState(on); writeBars(on); };
    const [gridMenu, setGridMenu] = useState(null);
    const grid = useMemo(() => gridOf(project), [project]);
    const bbRef = useRef(null);
    const [follow, setFollowState] = useState(readFollow);
    const followRef = useRef(follow);
    followRef.current = follow;
    const setFollow = (on) => { setFollowState(on); writeFollow(on); };
    const cueRef = useRef(null);
    // Scrolled by hand (the wheel, the scrollbar) a moment ago: following waits.
    const handScroll = useRef(-1e9);
    const [drop, setDrop] = useState(null);
    // A key's transition menu (right-click on a key): { x, y, ctrl, key }.
    const [easeMenu, setEaseMenu] = useState(null);
    // Controller lanes dragged by their heads: into a group, or to a new place.
    const dragCtl = useRef(null);
    const [ctlDrop, setCtlDrop] = useState(null); // { id, after } a lane, or { group } a group's head
    const dragTrk = useRef(null); // the track being dragged by its head: { id, kind }
    const [trkDrop, setTrkDrop] = useState(null); // { id, after } the lane it would land by
    const [renaming, setRenaming] = useState(null); // a group's id
    const scrollRef = useRef(null);
    // How wide the lanes' window is, for a breakdown's originals (drawn across it, not in time).
    const [viewW, setViewW] = useState(800);
    useEffect(() => {
        const sc = scrollRef.current;
        if (!sc) return undefined;
        const ro = new ResizeObserver(() => setViewW(sc.clientWidth));
        ro.observe(sc);
        setViewW(sc.clientWidth);
        return () => ro.disconnect();
    }, []);
    const playheadRef = useRef(null);
    const timeRef = useRef(0);
    const duration = comp.duration;
    const width = Math.max((duration + 10) * pps, 600);

    const videoTracks = project.tracks.filter((t) => t.kind === 'video');
    const audioTracks = project.tracks.filter((t) => t.kind === 'audio');
    const media = useMemo(() => new Map(project.media.map((m) => [m.id, m])), [project.media]);

    useTick((t) => {
        timeRef.current = t;
        if (bbRef.current) {
            const b = barBeatAt(t, grid);
            const s = b.bar < 1 ? '–' : `${b.bar}.${b.beat}.${b.sixteenth}`;
            if (bbRef.current.textContent !== s) bbRef.current.textContent = s;
        }
        const x = HEAD_W + t * pps;
        if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`;
        if (cueRef.current) {
            const c = comp.cue ?? 0;
            cueRef.current.style.transform = `translateX(${HEAD_W + c * pps}px)`;
            cueRef.current.style.opacity = Math.abs(c - t) * pps > 2 ? 1 : 0;
        }
        const sc = scrollRef.current;
        if (!sc || !comp.playing || !followRef.current || performance.now() - handScroll.current < 1500) return;
        // Smooth: once the playhead is past the middle of the view, the view
        // moves with it, so it stays put and the lanes slide under it. When
        // it jumps out of sight (a loop, a seek) the view glides to it.
        const view = sc.clientWidth - HEAD_W;
        const on = x - sc.scrollLeft;
        const max = sc.scrollWidth - sc.clientWidth;
        const centred = Math.max(0, Math.min(max, x - HEAD_W - view / 2));
        if (on >= HEAD_W && on <= sc.clientWidth) {
            if (centred > sc.scrollLeft) sc.scrollLeft = centred;
        } else {
            const d = centred - sc.scrollLeft;
            sc.scrollLeft += Math.abs(d) < 1 ? d : d * 0.22;
        }
    });

    // A scroll of the user's own pauses following for a moment, so it is not fought.
    useEffect(() => {
        const sc = scrollRef.current;
        if (!sc) return undefined;
        const mark = () => { handScroll.current = performance.now(); };
        // Only a sideways one (a trackpad's, or shift + wheel); ctrl + wheel zooms.
        const onWheel = (e) => { if (!e.ctrlKey && !e.metaKey && (e.deltaX || e.shiftKey)) mark(); };
        // The scrollbar: a press below or beside the lanes' content.
        const onDown = (e) => { if (e.offsetX > sc.clientWidth || e.offsetY > sc.clientHeight) mark(); };
        sc.addEventListener('wheel', onWheel, { passive: true });
        sc.addEventListener('pointerdown', onDown);
        return () => { sc.removeEventListener('wheel', onWheel); sc.removeEventListener('pointerdown', onDown); };
    }, []);

    // Zoom about the pointer with ctrl / cmd + wheel.
    useEffect(() => {
        const sc = scrollRef.current;
        if (!sc) return undefined;
        const onWheel = (e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            const box = sc.getBoundingClientRect();
            const x = e.clientX - box.left - HEAD_W + sc.scrollLeft;
            const t = x / pps;
            const next = Math.max(4, Math.min(800, pps * Math.exp(-e.deltaY * 0.0025)));
            setPps(next);
            requestAnimationFrame(() => { sc.scrollLeft = t * next - (e.clientX - box.left - HEAD_W); });
        };
        sc.addEventListener('wheel', onWheel, { passive: false });
        return () => sc.removeEventListener('wheel', onWheel);
    }, [pps]);

    const timeAt = useCallback((clientX) => {
        const sc = scrollRef.current;
        const box = sc.getBoundingClientRect();
        return Math.max(0, (clientX - box.left - HEAD_W + sc.scrollLeft) / pps);
    }, [pps]);

    // Snap points: the playhead, 0, and every clip edge (when Snap is on);
    // and the tempo grid, for `what` ('clips', 'keys', 'cuts') when it
    // snaps there: on its nearest line, unless an edge is nearer still.
    // Alt held (`ev.altKey`) places it freely.
    const snapTo = useCallback((t, ignoreId = null, what = 'clips', ev = null) => {
        if (ev?.altKey) return t;
        let best = null;
        if (snap) {
            const cands = [0, timeRef.current];
            project.clips.forEach((c) => { if (c.id !== ignoreId) cands.push(c.start, clipEnd(c)); });
            let d = 7 / pps;
            cands.forEach((x) => { if (Math.abs(x - t) < d) { d = Math.abs(x - t); best = x; } });
        }
        if (gridSnaps(grid, what)) {
            const g = snapToGrid(t, grid);
            return best !== null && Math.abs(best - t) < Math.abs(g - t) ? best : g;
        }
        return best ?? t;
    }, [snap, project.clips, pps, grid]);
    /** Where a scrub puts the playhead: on the grid when the playhead snaps to it (not with Alt). */
    const scrubTime = (ev) => {
        const t = timeAt(ev.clientX);
        return gridSnaps(grid, 'playhead') && !ev.altKey ? snapToGrid(t, grid) : t;
    };

    // ---- Scrubbing
    const scrub = (e) => {
        if (e.button !== 0) return;
        comp.seek(scrubTime(e));
        const move = (ev) => comp.seek(scrubTime(ev));
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    // ---- Clips: move / trim
    const dragClip = (e, clip, mode) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        comp.select({ kind: 'clip', id: clip.id });
        const t0 = timeAt(e.clientX);
        const orig = { ...clip };
        const m = media.get(clip.mediaId);
        const track = project.tracks.find((t) => t.id === clip.trackId);
        const sameKind = project.tracks.filter((t) => t.kind === track.kind);
        let moved = false;
        const move = (ev) => {
            const dt = timeAt(ev.clientX) - t0;
            if (!moved && Math.abs(ev.clientX - e.clientX) < 3 && Math.abs(ev.clientY - e.clientY) < 3) return;
            moved = true;
            comp.updateClip(clip.id, (c) => {
                if (mode === 'move') {
                    let start = Math.max(0, orig.start + dt);
                    const s1 = snapTo(start, clip.id, 'clips', ev);
                    const s2 = snapTo(start + orig.dur, clip.id, 'clips', ev) - orig.dur;
                    start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2;
                    // Up / down onto another track of the same kind.
                    const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-track]');
                    const target = el && sameKind.find((t) => t.id === el.dataset.track);
                    const trackId = target && fits(comp.project, target.id, start, orig.dur, clip.id) ? target.id : c.trackId;
                    if (!fits(comp.project, trackId, start, orig.dur, clip.id)) return c;
                    return { ...c, start, trackId };
                }
                if (mode === 'left') {
                    let start = snapTo(Math.max(0, orig.start + dt), clip.id, 'clips', ev);
                    start = Math.min(start, clipEnd(orig) - 0.05);
                    const d = start - orig.start;
                    const inPt = m?.kind === 'stage' ? 0 : orig.in + d * (orig.rate || 1);
                    if (inPt < 0) return c;
                    if (!fits(comp.project, c.trackId, start, clipEnd(orig) - start, clip.id)) return c;
                    return { ...c, start, in: inPt, dur: clipEnd(orig) - start };
                }
                let end = snapTo(clipEnd(orig) + dt, clip.id, 'clips', ev);
                end = Math.max(orig.start + 0.05, end);
                if (!fits(comp.project, c.trackId, orig.start, end - orig.start, clip.id)) return c;
                return { ...c, dur: end - orig.start };
            }, false, `drag:${clip.id}`);
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            if (moved) comp.commit();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    // ---- Dropping media from the outliner
    const onDragOver = (e, track) => {
        if (!e.dataTransfer.types.includes('application/x-compositor-media')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDrop({ track: track.id, t: snapTo(timeAt(e.clientX), null, 'clips', e) });
    };
    const onDrop = (e, track) => {
        const id = e.dataTransfer.getData('application/x-compositor-media');
        setDrop(null);
        if (!id) return;
        e.preventDefault();
        comp.placeMedia(id, { trackId: track.id, at: snapTo(timeAt(e.clientX), null, 'clips', e) });
    };

    // ---- Keyframe lanes
    const keyLaneDown = (e, ctrl) => {
        if (e.button !== 0 || e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        const t = snapTo(timeAt(e.clientX), null, 'keys', e);
        const v = 1 - Math.max(0, Math.min(1, (e.clientY - box.top - 4) / (box.height - 8)));
        comp.addKey(ctrl.id, t, Math.round(v * 100) / 100);
    };
    const dragKey = (e, ctrl, key) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        comp.select({ kind: 'controller', id: ctrl.id });
        const lane = e.currentTarget.parentElement.getBoundingClientRect();
        const move = (ev) => {
            const t = snapTo(timeAt(ev.clientX), null, 'keys', ev);
            const v = 1 - Math.max(0, Math.min(1, (ev.clientY - lane.top - 4) / (lane.height - 8)));
            comp.updateController(ctrl.id, (c) => ({
                ...c,
                keys: c.keys.map((k) => (k.id === key.id ? { ...k, t, v: Math.round(v * 1000) / 1000 } : k)).sort((a, b) => a.t - b.t),
            }), false, `key:${key.id}`);
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); comp.commit(); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    // ---- Switch lanes
    const dragCut = (e, ctrl, cut) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        const move = (ev) => {
            const t = Math.max(0, snapTo(timeAt(ev.clientX), null, 'cuts', ev));
            comp.updateController(ctrl.id, (c) => ({
                ...c, cuts: c.cuts.map((k) => (k.id === cut.id ? { ...k, t } : k)).sort((a, b) => a.t - b.t),
            }), false, `cut:${cut.id}`);
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); comp.commit(); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const selectedSwitch = comp.selection?.kind === 'controller'
        ? project.controllers.find((c) => c.id === comp.selection.id && isCut(c)) : null;

    const selCtrl = comp.selection?.kind === 'controller' ? project.controllers.find((c) => c.id === comp.selection.id) : null;
    const groups = groupsOf(project);
    const anyOpen = groups.some((g) => comp.controllerGroupOpen(g.id));

    const step = niceStep(pps);
    const ticks = [];
    for (let t = 0; t < width / pps; t += step) ticks.push(t);

    const laneHead = (key, label, on, onClick, extra, props = {}) => (
        <div key={`h${key}`} className={`${styles.laneHead} ${on ? styles.laneHeadOn : ''}`} onClick={onClick} {...props}>
            {extra}
            <span className={styles.laneName}>{label}</span>
        </div>
    );

    // ---- Track lanes: dragged by their heads, among the tracks of their kind
    const TRK_MIME = 'application/x-compositor-track';
    const trkDragStart = (e, track) => {
        dragTrk.current = { id: track.id, kind: track.kind };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(TRK_MIME, track.id);
    };
    const trkDragEnd = () => { dragTrk.current = null; setTrkDrop(null); };
    const trkAfter = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        return e.clientY > r.top + r.height / 2;
    };
    const trkDragOver = (e, track) => {
        const d = dragTrk.current;
        if (!d || d.kind !== track.kind || !e.dataTransfer.types.includes(TRK_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const after = trkAfter(e);
        if (trkDrop?.id !== track.id || trkDrop?.after !== after) setTrkDrop({ id: track.id, after });
    };
    const trkDropOn = (e, track) => {
        const d = dragTrk.current;
        trkDragEnd();
        if (!d || d.kind !== track.kind || !e.dataTransfer.types.includes(TRK_MIME)) return;
        e.preventDefault();
        comp.moveTrack(d.id, trkAfter(e) ? { after: track.id } : { before: track.id });
    };

    const trackRow = (track) => {
        const on = comp.selection?.kind === 'track' && comp.selection.id === track.id;
        const vis = track.params?.visible !== false;
        const linked = !!track.links?.visible;
        const clips = project.clips.filter((c) => c.trackId === track.id);
        const dropHere = trkDrop?.id === track.id ? (trkDrop.after ? styles.laneDropAfter : styles.laneDropBefore) : '';
        return (
            <div
                key={track.id}
                className={`${styles.lane} ${dropHere}`}
                onDragOver={(e) => trkDragOver(e, track)}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setTrkDrop(null); }}
                onDrop={(e) => trkDropOn(e, track)}
            >
                {laneHead(track.id, track.name, on, () => comp.select({ kind: 'track', id: track.id }), (
                    <>
                        <button
                            type="button"
                            className={`${styles.olToggle} ${vis ? styles.olToggleOn : ''} ${linked ? styles.olLinked : ''}`}
                            title={linked ? 'Visibility follows a controller' : (vis ? 'Hide track' : 'Show track')}
                            onClick={(e) => { e.stopPropagation(); comp.updateTrack(track.id, (t) => ({ ...t, params: { ...t.params, visible: !vis } }), true); }}
                        >
                            {vis ? <Eye size={12} /> : <EyeOff size={12} />}
                        </button>
                        <span className={styles.olIcon}>{track.kind === 'audio' ? <Music size={11} /> : <Film size={11} />}</span>
                    </>
                ), {
                    draggable: true,
                    onDragStart: (e) => trkDragStart(e, track),
                    onDragEnd: trkDragEnd,
                    title: `Drag up or down among the ${track.kind} tracks to reorder${track.kind === 'video' ? ' (the top one is in front)' : ''}`,
                })}
                <div
                    className={`${styles.laneBody} ${on ? styles.laneBodyOn : ''}`}
                    style={{ width }}
                    data-track={track.id}
                    onDragOver={(e) => onDragOver(e, track)}
                    onDragLeave={() => setDrop(null)}
                    onDrop={(e) => onDrop(e, track)}
                    onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e); }}
                >
                    {clips.map((c) => {
                        const m = media.get(c.mediaId);
                        const kind = m?.kind;
                        const cls = comp.missingMedia.has(c.mediaId) ? styles.clipMissing
                            : kind === 'take' ? styles.clipTake : kind === 'stage' ? styles.clipStage
                                : kind === 'audio' ? styles.clipAudio : styles.clipVideo;
                        const sel = comp.selection?.kind === 'clip' && comp.selection.id === c.id;
                        const span = sourceSpan(c, m) / (c.rate || 1);
                        const loops = [];
                        if (Number.isFinite(span) && c.loop !== 'off') for (let x = span; x < c.dur && loops.length < 200; x += span) loops.push(x);
                        return (
                            <div
                                key={c.id}
                                className={`${styles.clip} ${cls} ${sel ? styles.clipOn : ''}`}
                                style={{ left: c.start * pps, width: Math.max(4, c.dur * pps) }}
                                onPointerDown={(e) => dragClip(e, c, 'move')}
                                title={`${m?.name || 'missing'} · ${c.dur.toFixed(2)}s`}
                            >
                                {kind !== 'stage' && comp.audioBuffers.get(c.mediaId) && (
                                    // A video's own sound too; faint when the clip leaves it out.
                                    <WaveCanvas buffer={comp.audioBuffers.get(c.mediaId)} clip={c} media={m} width={c.dur * pps} height={32} muted={kind !== 'audio' && c.withAudio === false} />
                                )}
                                {loops.map((x) => <span key={x} className={styles.clipLoopMark} style={{ left: x * pps }} />)}
                                <span className={styles.clipLabel}>{m?.name || 'Missing media'}{c.loop !== 'off' ? ` · ${c.loop === 'bounce' ? 'ping-pong' : 'loop'}` : ''}</span>
                                <span className={`${styles.trim} ${styles.trimL}`} onPointerDown={(e) => dragClip(e, c, 'left')} />
                                <span className={`${styles.trim} ${styles.trimR}`} onPointerDown={(e) => dragClip(e, c, 'right')} />
                            </div>
                        );
                    })}
                    {drop?.track === track.id && <span className={styles.dropHint} style={{ left: drop.t * pps, width: 80 }} />}
                </div>
            </div>
        );
    };

    // ---- Controller lanes: dragged by their heads, grouped
    const CTL_MIME = 'application/x-compositor-controller';
    const ctlDragStart = (e, ctrl) => {
        dragCtl.current = ctrl.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(CTL_MIME, ctrl.id);
    };
    const ctlDragEnd = () => { dragCtl.current = null; setCtlDrop(null); };
    const ctlDragOver = (e, target) => {
        if (!dragCtl.current || !e.dataTransfer.types.includes(CTL_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        let next;
        if (target.group) next = { group: target.group.id };
        else {
            const r = e.currentTarget.getBoundingClientRect();
            next = { id: target.ctrl.id, after: e.clientY > r.top + r.height / 2 };
        }
        if (next.group !== ctlDrop?.group || next.id !== ctlDrop?.id || next.after !== ctlDrop?.after) setCtlDrop(next);
    };
    const ctlDropOn = (e, target) => {
        const id = dragCtl.current;
        ctlDragEnd();
        if (!id || !e.dataTransfer.types.includes(CTL_MIME)) return;
        e.preventDefault();
        if (target.group) {
            comp.moveControllerTo(id, target.group.id);
            comp.setControllerGroupOpen(target.group.id, true);
            return;
        }
        const r = e.currentTarget.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        // It takes the group of the lane it lands by.
        comp.moveControllerTo(id, groupOf(project, target.ctrl)?.id || null, after ? { after: target.ctrl.id } : { before: target.ctrl.id });
    };

    /** Marks where each member of a folded group has a key or a cut. */
    const groupMarks = (members) => {
        const marks = [];
        members.forEach((c) => {
            const ts = c.type === 'keys' ? (c.keys || []).map((k) => k.t)
                : isCut(c) ? (c.cuts || []).slice(1).map((k) => k.t) : [];
            ts.slice(0, 400).forEach((t, i) => marks.push(<span key={`${c.id}:${i}`} className={styles.groupMark} style={{ left: t * pps, background: c.color }} />));
        });
        return marks;
    };

    const groupRows = ({ group, members }) => {
        const open = comp.controllerGroupOpen(group.id);
        const target = ctlDrop?.group === group.id;
        const head = (
            <div
                key={`g${group.id}`}
                className={`${styles.lane} ${styles.laneGroup}`}
                onDragOver={(e) => ctlDragOver(e, { group })}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setCtlDrop(null); }}
                onDrop={(e) => ctlDropOn(e, { group })}
            >
                <div
                    className={`${styles.laneHead} ${styles.laneHeadGroup} ${target ? styles.laneDropInto : ''}`}
                    onClick={() => comp.setControllerGroupOpen(group.id, !open)}
                    title={open ? 'Fold the group' : 'Unfold the group'}
                >
                    <span className={styles.olIcon}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                    {renaming === group.id ? (
                        <input
                            className={styles.groupNameInput}
                            defaultValue={group.name}
                            autoFocus
                            onFocus={(e) => e.target.select()}
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') e.target.blur();
                                if (e.key === 'Escape') { e.target.value = group.name; e.target.blur(); }
                            }}
                            onBlur={(e) => {
                                const name = e.target.value.trim();
                                if (name && name !== group.name) comp.renameControllerGroup(group.id, name);
                                setRenaming(null);
                            }}
                        />
                    ) : (
                        <span className={styles.laneName} onDoubleClick={(e) => { e.stopPropagation(); setRenaming(group.id); }} title="Double-click to rename">{group.name}</span>
                    )}
                    {!open && members.map((c) => <span key={c.id} className={styles.swatch} style={{ background: c.color, width: 6, height: 6 }} />)}
                    <span className={styles.olTag}>{members.length}</span>
                    <button
                        type="button"
                        className={styles.olToggle}
                        title="Ungroup (its controllers stay)"
                        onClick={(e) => { e.stopPropagation(); comp.ungroupControllers(group.id); }}
                    >
                        <Ungroup size={11} />
                    </button>
                </div>
                <div className={`${styles.laneBody} ${styles.laneGroupBody}`} style={{ width }} onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e); }}>
                    {!open && groupMarks(members)}
                </div>
            </div>
        );
        return [head, ...(open ? members.map((c) => controllerRow(c, true)) : [])];
    };

    const controllerRow = (ctrl, inGroup = false) => {
        const on = comp.selection?.kind === 'controller' && comp.selection.id === ctrl.id;
        const dropHere = ctlDrop?.id === ctrl.id ? (ctlDrop.after ? styles.laneDropAfter : styles.laneDropBefore) : '';
        const type = CONTROLLER_TYPES[ctrl.type];
        let body;
        if (isCut(ctrl)) {
            const cuts = ctrl.cuts || [];
            body = cuts.map((c, i) => {
                const end = i + 1 < cuts.length ? cuts[i + 1].t : width / pps;
                return (
                    <React.Fragment key={c.id}>
                        <div
                            className={`${styles.seg2} ${on ? styles.seg2On : ''}`}
                            style={{ left: c.t * pps, width: Math.max(1, (end - c.t) * pps), background: stateColor(c.s) }}
                            title={`${ctrl.states[c.s]} · alt-click to step its state`}
                            onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                comp.select({ kind: 'controller', id: ctrl.id });
                                if (e.altKey) {
                                    comp.updateController(ctrl.id, (x) => ({
                                        ...x, cuts: x.cuts.map((k) => (k.id === c.id ? { ...k, s: (k.s + 1) % x.states.length } : k)),
                                    }), true);
                                } else {
                                    scrub(e);
                                }
                            }}
                        >
                            {ctrl.states[c.s]}
                        </div>
                        {i > 0 && (
                            <span
                                className={styles.cutHandle}
                                style={{ left: c.t * pps }}
                                title="Drag to move the cut, double-click to remove it"
                                onPointerDown={(e) => dragCut(e, ctrl, c)}
                                onDoubleClick={() => comp.updateController(ctrl.id, (x) => ({ ...x, cuts: x.cuts.filter((k) => k.id !== c.id) }), true)}
                            />
                        )}
                    </React.Fragment>
                );
            });
        } else if (ctrl.type === 'logic') {
            // Worked out from its inputs, so shown but not edited here.
            const cuts = logicLane(ctrl, project.controllers, comp.analysis, projectTempo(project), Math.ceil(width / pps));
            body = cuts.map((c, i) => {
                const end = i + 1 < cuts.length ? cuts[i + 1].t : width / pps;
                return (
                    <div
                        key={c.id}
                        className={`${styles.seg2} ${on ? styles.seg2On : ''}`}
                        style={{ left: c.t * pps, width: Math.max(1, (end - c.t) * pps), background: stateColor(c.s), cursor: 'default' }}
                        title={`${ctrl.states[c.s]} · from its inputs`}
                        onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            comp.select({ kind: 'controller', id: ctrl.id });
                            scrub(e);
                        }}
                    >
                        {ctrl.states[c.s]}
                    </div>
                );
            });
        } else if (ctrl.type === 'keys') {
            // Keys sit 4px in from the lane's top and bottom (0..1 over 32px).
            body = (
                <>
                    {ctrl.keys.length > 0 && (
                        <svg className={styles.trace} width={width} height={40} viewBox={`0 ${-4 / 32} ${width / pps} ${40 / 32}`} preserveAspectRatio="none">
                            <polyline points={keysPath(ctrl.keys, ctrl.params.interp, width / pps, ctrl.params)} fill="none" stroke={ctrl.color} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                        </svg>
                    )}
                    {ctrl.keys.map((k) => (
                        <span
                            key={k.id}
                            className={styles.key}
                            style={{ left: k.t * pps, top: 4 + (1 - k.v) * 32, background: ctrl.color }}
                            title={`${k.t.toFixed(2)}s · ${k.v.toFixed(2)}${k.ease ? ` · ${EASES.find(([v]) => v === k.ease)?.[1] || k.ease} into the next` : ''} (right-click: transition)`}
                            onPointerDown={(e) => dragKey(e, ctrl, k)}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                comp.select({ kind: 'controller', id: ctrl.id });
                                setEaseMenu({
                                    x: e.clientX, y: e.clientY, ctrl: ctrl.id, key: k.id,
                                });
                            }}
                            onDoubleClick={(e) => { e.stopPropagation(); comp.updateController(ctrl.id, (c) => ({ ...c, keys: c.keys.filter((x) => x.id !== k.id) }), true); }}
                        />
                    ))}
                </>
            );
        } else {
            body = <TraceSvg ctrl={ctrl} seconds={width / pps} width={width} height={40} analysis={comp.analysis} controllers={project.controllers} pps={pps} />;
        }
        return (
            <div
                key={ctrl.id}
                className={`${styles.lane} ${dropHere}`}
                onDragOver={(e) => ctlDragOver(e, { ctrl })}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setCtlDrop(null); }}
                onDrop={(e) => ctlDropOn(e, { ctrl })}
            >
                <div
                    className={`${styles.laneHead} ${on ? styles.laneHeadOn : ''} ${inGroup ? styles.laneHeadIn : ''}`}
                    onClick={() => comp.select({ kind: 'controller', id: ctrl.id })}
                    draggable
                    onDragStart={(e) => ctlDragStart(e, ctrl)}
                    onDragEnd={ctlDragEnd}
                    title="Drag onto a group, or between lanes, to move it"
                >
                    <span className={styles.swatch} style={{ background: ctrl.color }} />
                    <span className={styles.olIcon} title={type.label}><Activity size={11} /></span>
                    <span className={styles.laneName}>{ctrl.name}</span>
                </div>
                <div
                    className={`${styles.laneBody} ${ctrl.type === 'keys' ? styles.laneBodyKeys : ''} ${on ? styles.laneBodyOn : ''}`}
                    style={{ width }}
                    onPointerDown={(e) => {
                        if (ctrl.type === 'keys') keyLaneDown(e, ctrl);
                        else if (e.target === e.currentTarget) { comp.select({ kind: 'controller', id: ctrl.id }); scrub(e); }
                    }}
                >
                    {body}
                </div>
            </div>
        );
    };

    useLayoutEffect(() => {
        if (playheadRef.current) playheadRef.current.style.transform = `translateX(${HEAD_W + timeRef.current * pps}px)`;
        if (cueRef.current) cueRef.current.style.transform = `translateX(${HEAD_W + (comp.cue ?? 0) * pps}px)`;
    }, [pps, comp.cue]);

    return (
        <section className={styles.timeline} style={{ '--head-w': `${HEAD_W}px` }}>
            {easeMenu && (() => {
                const ctrl = project.controllers.find((c) => c.id === easeMenu.ctrl);
                const keys = ctrl?.keys || [];
                const k = keys.find((x) => x.id === easeMenu.key);
                if (!k) return null;
                return (
                    <KeyEaseMenu
                        at={easeMenu}
                        ctrl={ctrl}
                        keyObj={k}
                        isLast={keys[keys.length - 1]?.id === k.id}
                        onClose={() => setEaseMenu(null)}
                        onSet={(patch) => comp.updateController(ctrl.id, (c) => ({
                            ...c,
                            keys: c.keys.map((x) => {
                                if (x.id !== k.id) return x;
                                const y = { ...x, ...patch };
                                if (!y.ease) delete y.ease;
                                if (!y.bezier) delete y.bezier;
                                return y;
                            }),
                        }), true)}
                    />
                );
            })()}
            {gridMenu && <GridMenu at={gridMenu} grid={grid} onClose={() => setGridMenu(null)} />}
            <div className={styles.tlBar}>
                <button type="button" className={styles.btn} title="Add video track" onClick={() => comp.addTrack('video')}><Plus size={12} /><Film size={12} /></button>
                <button type="button" className={styles.btn} title="Add audio track" onClick={() => comp.addTrack('audio')}><Plus size={12} /><Music size={12} /></button>
                <span className={styles.barSep} />
                <button
                    type="button"
                    className={styles.btn}
                    title="Cut the selected clip or Switch at the playhead (S)"
                    disabled={!(comp.selection?.kind === 'clip' || selectedSwitch)}
                    onClick={() => (selectedSwitch ? comp.cutSwitch(selectedSwitch.id) : comp.splitClip(comp.selection.id))}
                >
                    <Scissors size={12} /> {selectedSwitch ? 'Cut' : 'Split'}
                </button>
                <button type="button" className={`${styles.btn} ${snap ? styles.btnOn : ''}`} title="Snap to edges and the playhead" onClick={() => setSnap(!snap)}><Magnet size={12} /></button>
                <button
                    type="button"
                    className={`${styles.btn} ${grid.snap ? styles.btnOn : ''}`}
                    title={grid.snap ? 'Snapping to the tempo grid (click to stop; Alt while dragging places freely)' : 'Snap to the tempo grid'}
                    aria-pressed={grid.snap}
                    onClick={() => comp.setGrid({ snap: !grid.snap })}
                >
                    <Grid3x3 size={12} />
                </button>
                <select className={styles.gridDiv} value={grid.div} title="What the grid snaps to" onChange={(e) => comp.setGrid({ div: e.target.value })}>
                    {GRID_DIVS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <button
                    type="button"
                    data-grid-menu-button
                    className={`${styles.btn} ${gridMenu ? styles.btnOn : ''}`}
                    title={`Tempo grid: ${+grid.bpm.toFixed(3)} BPM, bar 1 at ${grid.offsetMs} ms, ${grid.beatsPerBar} beats a bar`}
                    onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setGridMenu(gridMenu ? null : { x: r.left, y: r.top }); }}
                >
                    <Settings2 size={12} />
                </button>
                <button type="button" className={`${styles.btn} ${bars ? styles.btnOn : ''}`} title={bars ? 'Hide bars and the grid' : 'Show bars and the grid'} aria-pressed={bars} onClick={() => setBars(!bars)}><Ruler size={12} /></button>
                <span ref={bbRef} className={styles.bbReadout} title="The playhead in bars: bar.beat.sixteenth" />
                <button type="button" className={`${styles.btn} ${follow ? styles.btnOn : ''}`} title={follow ? 'Following the playhead while playing (click to stop)' : 'Follow the playhead while playing'} aria-pressed={follow} onClick={() => setFollow(!follow)}><LocateFixed size={12} /></button>
                <span className={styles.barSep} />
                <button
                    type="button"
                    className={styles.btn}
                    title={selCtrl ? `New controller group, with ${selCtrl.name} in it` : 'New controller group (drag lanes onto it)'}
                    onClick={() => {
                        const g = comp.addControllerGroup(selCtrl?.id || null);
                        comp.setControllerGroupOpen(g.id, true);
                        setRenaming(g.id);
                    }}
                >
                    <FolderPlus size={12} /> Group
                </button>
                {groups.length > 0 && (
                    <button
                        type="button"
                        className={styles.btn}
                        title={anyOpen ? 'Fold every controller group' : 'Unfold every controller group'}
                        onClick={() => comp.setControllerGroupOpen(groups.map((g) => g.id), !anyOpen)}
                    >
                        {anyOpen ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
                    </button>
                )}
                <span className={styles.spacer} />
                <span className={styles.olTag}>ctrl + wheel to zoom</span>
                <button type="button" className={styles.btn} title="Zoom out" onClick={() => setPps(Math.max(4, pps / 1.5))}><ZoomOut size={12} /></button>
                <button type="button" className={styles.btn} title="Zoom in" onClick={() => setPps(Math.min(800, pps * 1.5))}><ZoomIn size={12} /></button>
            </div>
            <div ref={scrollRef} className={styles.lanes}>
                <div className={styles.lanesInner} style={{ width: width + HEAD_W }}>
                    {bars && <GridLayer grid={grid} pps={pps} width={width} scrollRef={scrollRef} top={RULER_H + BARS_H} />}
                    <div className={`${styles.ruler} ${bars ? styles.rulerBars : ''}`}>
                        <div className={styles.rulerPad} />
                        <div className={styles.rulerTrack} style={{ width }} onPointerDown={scrub}>
                            {ticks.map((t) => <span key={t} className={styles.tick} style={{ left: t * pps }}>{fmtT(t)}</span>)}
                            {bars && <BarRuler grid={grid} pps={pps} scrollRef={scrollRef} />}
                        </div>
                    </div>
                    {videoTracks.map(trackRow)}
                    {audioTracks.map(trackRow)}
                    {project.media.filter((m) => m.breakdown && project.clips.some((c) => c.mediaId === m.id)).map((m) => (
                        <BreakdownLanes key={m.id} media={m} pps={pps} width={width} headW={HEAD_W} viewW={viewW} />
                    ))}
                    {controllerRows(project).flatMap((row) => (row.group ? groupRows(row) : [controllerRow(row.ctrl)]))}
                    <div ref={cueRef} className={styles.cue} style={{ left: 0 }} title="Where play starts, and stop goes back to" />
                    <div ref={playheadRef} className={styles.playhead} style={{ left: 0 }}>
                        <span className={styles.playheadKnob} />
                    </div>
                </div>
            </div>
        </section>
    );
}
