// A sample breakdown in the timeline (model/breakdown.js), folded to one
// lane or unfolded to tweak what the matcher found.
//
//   its head      fold, Auto-match, the matcher's progress
//   Plays         what it plays, in step with the timeline (through its
//                 clip): each stretch of a sample that is a stretch of an
//                 original, in that match's colour. Click one to pick its
//                 match; drag its ends to move where the match starts and
//                 ends in the sample (every clip of that sample follows).
//   an original   a row each: its whole waveform (not in step with the
//                 timeline: its own time, ⌘ / ctrl + wheel to zoom about
//                 the pointer, wheel to pan, double-click to see it whole),
//                 every match on it a box. Drag a box to move it along the
//                 original, its ends to change how much of it it is (and so
//                 the speed). The playhead shows where it is being played.

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    ChevronDown, ChevronRight, Wand2, Maximize2, Layers,
} from 'lucide-react';
import { useComp, useTick } from './context';
import {
    usesOf, sourceDuration, withItem, playingAt, breakdownTimeAt, regionsOf,
} from '../model/breakdown';
import { sourceBufferNow, peaksOf, onBreakdownLoad } from '../engine/breakdownAudio';
import styles from '../compositor.module.css';

const ROW_H = 56;

/** Where a breakdown's own time (song or source seconds) is on the timeline, through clip `c`. */
const toTimeline = (c, T) => c.start + (T - (c.in || 0)) / (c.rate || 1);

function OriginalRow({
    media, source, headW, viewW, width, focus, onFocus,
}) {
    const comp = useComp();
    const bd = media.breakdown;
    const canvasRef = useRef(null);
    const headRef = useRef(null);
    const dur = sourceDuration(bd, source) || 1;
    const [view, setView] = useState([0, dur]);
    const [, setLoaded] = useState(0);
    useEffect(() => onBreakdownLoad(() => setLoaded((n) => n + 1)), []);
    useEffect(() => { setView((v) => (v[1] > dur + 1e-6 || v[1] <= v[0] ? [0, dur] : v)); }, [dur]);
    const w = Math.max(40, viewW - headW);
    const matches = bd.matches.filter((m) => m.source === source.id);
    const xOf = (s) => ((s - view[0]) / (view[1] - view[0])) * w;
    const secAt = (x) => view[0] + (x / w) * (view[1] - view[0]);

    // The waveform.
    useLayoutEffect(() => {
        const c = canvasRef.current;
        if (!c) return;
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.round(w * dpr);
        c.height = Math.round(ROW_H * dpr);
        const g = c.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, ROW_H);
        const buf = sourceBufferNow(bd, source);
        if (!buf) {
            g.fillStyle = 'rgba(255,255,255,0.25)';
            g.fillRect(0, ROW_H / 2, w, 1);
            return;
        }
        const pk = peaksOf(buf);
        const half = ROW_H / 2 - 4;
        g.fillStyle = 'rgba(236,235,230,0.42)';
        for (let x = 0; x < w; x++) {
            const a = Math.max(0, Math.floor(secAt(x) * pk.rate));
            const b = Math.min(pk.lo.length, Math.max(a + 1, Math.floor(secAt(x + 1) * pk.rate)));
            let m = 0;
            for (let i = a; i < b; i++) m = Math.max(m, -pk.lo[i], pk.hi[i]);
            const h = Math.max(0.5, m * half);
            g.fillRect(x, ROW_H / 2 - h, 1, h * 2);
        }
    });

    // Where it is being played, moved each frame.
    useTick((t) => {
        const el = headRef.current;
        if (!el) return;
        const T = breakdownTimeAt(comp.project, media.id, t);
        let pos = null;
        if (T != null) {
            if (bd.play === 'source') pos = (bd.playSource || bd.sources[0]?.id) === source.id ? T : null;
            else pos = playingAt(bd, T).find((x) => x.use.source === source.id)?.pos ?? null;
        }
        if (pos == null || pos < view[0] || pos > view[1]) { el.style.display = 'none'; return; }
        el.style.display = 'block';
        el.style.transform = `translateX(${xOf(pos)}px)`;
    });

    const onWheel = (e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const at = secAt(e.clientX - box.left);
        const span = view[1] - view[0];
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const k = Math.exp(e.deltaY * 0.0025);
            const next = Math.max(0.02, Math.min(dur, span * k));
            const a = Math.max(0, Math.min(dur - next, at - ((at - view[0]) / span) * next));
            setView([a, a + next]);
        } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
            const d = ((e.shiftKey ? e.deltaY : e.deltaX) / w) * span;
            const a = Math.max(0, Math.min(dur - span, view[0] + d));
            setView([a, a + span]);
        }
    };
    // ⌘ / ctrl + wheel is the page's zoom unless taken without passive listening.
    const bodyRef = useRef(null);
    const wheelRef = useRef(onWheel);
    wheelRef.current = onWheel;
    useEffect(() => {
        const el = bodyRef.current;
        if (!el) return undefined;
        const fn = (e) => wheelRef.current(e);
        el.addEventListener('wheel', fn, { passive: false });
        return () => el.removeEventListener('wheel', fn);
    }, []);

    /** Drag a match's box (`mode` 'move', 'a' its start, 'b' its end) along the original. */
    const drag = (e, m, mode) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onFocus(m.id);
        const x0 = e.clientX;
        const orig = { ...m };
        const k = (view[1] - view[0]) / w;
        let moved = false;
        const move = (ev) => {
            const d = (ev.clientX - x0) * k;
            if (!moved && Math.abs(ev.clientX - x0) < 2) return;
            moved = true;
            comp.updateBreakdown(media.id, (b) => withItem(b, 'matches', m.id, (x) => {
                const len = orig.sourceEnd - orig.sourceStart;
                if (mode === 'move') {
                    const a = Math.max(0, Math.min(dur - len, orig.sourceStart + d));
                    return { ...x, sourceStart: a, sourceEnd: a + len, auto: false };
                }
                if (mode === 'a') return { ...x, sourceStart: Math.max(0, Math.min(orig.sourceEnd - 0.005, orig.sourceStart + d)), auto: false };
                return { ...x, sourceEnd: Math.min(dur, Math.max(orig.sourceStart + 0.005, orig.sourceEnd + d)), auto: false };
            }), false, `bddrag:${m.id}`);
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); comp.commit(); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const fitTo = (a, b) => {
        const pad = Math.max(0.05, (b - a) * 0.4);
        const s = Math.max(0, a - pad);
        setView([s, Math.min(dur, b + pad)]);
    };

    return (
        <div className={styles.lane} style={{ height: ROW_H }}>
            <div className={`${styles.laneHead} ${styles.laneHeadIn}`} title={source.name}>
                <span className={styles.swatch} style={{ background: source.color }} />
                <span className={styles.laneName}>{source.name}</span>
                <button type="button" className={styles.olToggle} title="See it whole" onClick={() => setView([0, dur])}><Maximize2 size={10} /></button>
            </div>
            <div className={styles.laneBody} style={{ width }}>
                <div
                    ref={bodyRef}
                    className={styles.bdRowView}
                    style={{ left: headW, width: w, height: ROW_H }}
                    onDoubleClick={(e) => { if (e.target === e.currentTarget || e.target === canvasRef.current) setView([0, dur]); }}
                >
                    <canvas ref={canvasRef} style={{ width: w, height: ROW_H, display: 'block' }} />
                    {matches.map((m) => {
                        const a = xOf(m.sourceStart);
                        const b = xOf(m.sourceEnd);
                        if (b < -4 || a > w + 4) return null;
                        const smp = bd.samples.find((s) => s.id === m.sample);
                        return (
                            <div
                                key={m.id}
                                className={`${styles.bdBox} ${focus === m.id ? styles.bdBoxOn : ''}`}
                                style={{ left: a, width: Math.max(3, b - a), '--c': m.color || '#e9f2fb' }}
                                title={`${smp?.name || 'sample'} ${m.sampleStart.toFixed(3)}–${m.sampleEnd.toFixed(3)}s → ${m.sourceStart.toFixed(3)}–${m.sourceEnd.toFixed(3)}s${m.auto ? ` · found (${m.score})` : ' · set by hand'} · double-click to zoom to it`}
                                onPointerDown={(e) => drag(e, m, 'move')}
                                onDoubleClick={(e) => { e.stopPropagation(); fitTo(m.sourceStart, m.sourceEnd); }}
                            >
                                <span className={`${styles.bdEdge} ${styles.bdEdgeA}`} onPointerDown={(e) => drag(e, m, 'a')} />
                                {b - a > 34 && <span className={styles.bdBoxLabel}>{`${m.sampleStart.toFixed(2)}s`}</span>}
                                <span className={`${styles.bdEdge} ${styles.bdEdgeB}`} onPointerDown={(e) => drag(e, m, 'b')} />
                            </div>
                        );
                    })}
                    <span ref={headRef} className={styles.bdHead} />
                </div>
            </div>
        </div>
    );
}

export default function BreakdownLanes({
    media, pps, width, headW, viewW,
}) {
    const comp = useComp();
    const bd = media.breakdown;
    const key = `bdlane:${media.id}`;
    const [open, setOpenState] = useState(() => comp.outlineOpen(key, false));
    const setOpen = (v) => { setOpenState(v); comp.setOutlineOpen(key, v); };
    const job = comp.breakdownJobs?.[media.id];
    const clips = comp.project.clips.filter((c) => c.mediaId === media.id);
    const uses = usesOf(bd);
    const focus = comp.bdFocus?.mediaId === media.id ? comp.bdFocus.matchId : null;
    const onFocus = (id) => comp.setBdFocus(id ? { mediaId: media.id, matchId: id } : null);
    const matchColor = useMemo(() => new Map(bd.matches.map((m) => [m.id, m.color])), [bd.matches]);
    const srcColor = useMemo(() => new Map(bd.sources.map((s) => [s.id, s.color])), [bd.sources]);
    const sel = comp.selection?.kind === 'media' && comp.selection.id === media.id;

    // What plays, through each clip of it: song stretches, or the original's lit parts.
    const blocks = [];
    clips.forEach((c) => {
        const end = c.start + c.dur;
        if (bd.play === 'source') {
            const id = bd.playSource || bd.sources[0]?.id;
            (regionsOf(bd).get(id) || []).forEach((r, i) => {
                const a = Math.max(c.start, toTimeline(c, r.a));
                const b = Math.min(end, toTimeline(c, r.b));
                if (b > a) blocks.push({ key: `${c.id}:r${i}`, a, b, color: srcColor.get(id), match: r.uses[0]?.match });
            });
            return;
        }
        uses.forEach((u) => {
            const a = Math.max(c.start, toTimeline(c, u.at));
            const b = Math.min(end, toTimeline(c, u.at + u.dur));
            if (b > a) blocks.push({ key: `${c.id}:${u.id}`, a, b, use: u, color: matchColor.get(u.match) || srcColor.get(u.source), match: u.match, clip: c });
        });
    });

    /** Drag a stretch's end: where its match starts or ends in the sample. */
    const dragEnd = (e, blk, side) => {
        e.stopPropagation();
        if (e.button !== 0 || !blk.use) return;
        const m = bd.matches.find((x) => x.id === blk.match);
        if (!m) return;
        onFocus(m.id);
        const clipRate = bd.clips.find((x) => x.id === blk.use.clip)?.rate || 1;
        const k = (blk.clip.rate || 1) * clipRate / pps;
        const x0 = e.clientX;
        const smp = bd.samples.find((s) => s.id === m.sample);
        const move = (ev) => {
            const d = (ev.clientX - x0) * k;
            comp.updateBreakdown(media.id, (b) => withItem(b, 'matches', m.id, (x) => {
                const rate = (m.sourceEnd - m.sourceStart) / Math.max(1e-6, m.sampleEnd - m.sampleStart);
                if (side === 'a') {
                    const s = Math.max(0, Math.min(m.sampleEnd - 0.005, m.sampleStart + d));
                    return { ...x, sampleStart: s, sourceStart: m.sourceStart + (s - m.sampleStart) * rate, auto: false };
                }
                const s = Math.min(smp?.duration || Infinity, Math.max(m.sampleStart + 0.005, m.sampleEnd + d));
                return { ...x, sampleEnd: s, sourceEnd: m.sourceEnd + (s - m.sampleEnd) * rate, auto: false };
            }), false, `bdend:${m.id}`);
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); comp.commit(); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const head = (
        <div key="head" className={`${styles.lane} ${styles.laneGroup}`}>
            <div className={`${styles.laneHead} ${styles.laneHeadGroup} ${sel ? styles.laneHeadOn : ''}`} onClick={() => comp.select({ kind: 'media', id: media.id })} title="Its settings (and its matches) in the inspector">
                <button type="button" className={styles.olToggle} onClick={(e) => { e.stopPropagation(); setOpen(!open); }} title={open ? 'Fold' : 'Unfold, to tweak its matches'}>
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
                <span className={styles.olIcon}><Layers size={11} /></span>
                <span className={styles.laneName}>{media.name}</span>
                <button
                    type="button"
                    className={styles.olToggle}
                    disabled={job?.status === 'running'}
                    title="Auto-match its samples to its originals"
                    onClick={(e) => { e.stopPropagation(); comp.matchBreakdown(media.id); }}
                >
                    <Wand2 size={11} />
                </button>
            </div>
            <div className={`${styles.laneBody} ${styles.laneGroupBody}`} style={{ width }}>
                {job?.status === 'running' && (
                    <span className={styles.bdProgress} style={{ left: 0, width: `${Math.round((job.progress || 0) * 100)}%` }} />
                )}
                {!open && blocks.map((blk) => (
                    <span key={blk.key} className={styles.groupMark} style={{ left: blk.a * pps, width: Math.max(2, (blk.b - blk.a) * pps), background: blk.color, opacity: 0.95 }} />
                ))}
                {job && job.status !== 'running' && (job.error || job.message) && (
                    <span className={styles.bdStatus} style={{ left: headW }} title={job.error || job.message}>{job.error || job.message}</span>
                )}
            </div>
        </div>
    );
    if (!open) return head;
    return (
        <>
            {head}
            <div className={styles.lane} style={{ height: 30 }}>
                <div className={`${styles.laneHead} ${styles.laneHeadIn}`}><span className={styles.laneName}>{bd.play === 'source' ? 'Plays (an original)' : 'Plays'}</span></div>
                <div className={styles.laneBody} style={{ width }}>
                    {blocks.map((blk) => (
                        <div
                            key={blk.key}
                            className={`${styles.bdBlock} ${blk.match && focus === blk.match ? styles.bdBlockOn : ''}`}
                            style={{ left: blk.a * pps, width: Math.max(2, (blk.b - blk.a) * pps), '--c': blk.color || '#888' }}
                            title={blk.use ? `${bd.samples.find((s) => s.id === blk.use.sample)?.name || ''} → ${bd.sources.find((s) => s.id === blk.use.source)?.name || ''}` : ''}
                            onPointerDown={(e) => { if (e.button === 0 && blk.match) { e.stopPropagation(); onFocus(blk.match); } }}
                        >
                            {blk.use && (blk.b - blk.a) * pps > 10 && (
                                <>
                                    <span className={`${styles.bdEdge} ${styles.bdEdgeA}`} onPointerDown={(e) => dragEnd(e, blk, 'a')} />
                                    <span className={`${styles.bdEdge} ${styles.bdEdgeB}`} onPointerDown={(e) => dragEnd(e, blk, 'b')} />
                                </>
                            )}
                        </div>
                    ))}
                </div>
            </div>
            {bd.sources.filter((s) => s.show !== false).map((s) => (
                <OriginalRow key={s.id} media={media} source={s} headW={headW} viewW={viewW} width={width} focus={focus} onFocus={onFocus} />
            ))}
        </>
    );
}
