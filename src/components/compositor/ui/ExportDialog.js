import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
    exportProject, openStills, supersampleFor, stillLimit, stillFits,
} from '../engine/exporter';
import { projectDuration } from '../model/timeline';
import { NumberBox } from './Params';
import styles from '../compositor.module.css';

const SCALES = [0.5, 1, 1.5, 2];
const QUALITY = [[0.18, 'Draft'], [0.4, 'High'], [0.85, 'Max']];
const STILL_SCALES = [1, 1.5, 2, 3, 4, 6, 8];
// The preview's longest side: big enough to judge the frame, quick to redraw.
const PREVIEW_SIDE = 960;

const fileName = (project) => (project.name || 'compositor').replace(/[^a-zA-Z0-9 _.-]+/g, '-');

function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export default function ExportDialog({
    engine, transport, project, onClose, onPause,
}) {
    const [kind, setKind] = useState('mp4');
    const [busy, setBusy] = useState(false);
    useEffect(() => { transport.pause(); onPause(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const still = kind === 'png';
    return (
        <div className={styles.modal} onClick={() => { if (!busy) onClose(); }}>
            <div className={styles.dialog} style={still ? { width: 'min(760px, calc(100vw - 32px))', maxHeight: '90vh' } : undefined} onClick={(e) => e.stopPropagation()}>
                <h2 className={styles.dialogTitle}>Export</h2>
                <div className={styles.tabs} style={{ marginBottom: 10 }}>
                    {[['mp4', 'Video (MP4)'], ['png', 'Still (PNG)']].map(([id, label]) => (
                        <button key={id} type="button" disabled={busy} className={`${styles.tab} ${kind === id ? styles.tabOn : ''}`} onClick={() => setKind(id)}>{label}</button>
                    ))}
                </div>
                {still
                    ? <StillExport engine={engine} transport={transport} project={project} onClose={onClose} setBusy={setBusy} busy={busy} />
                    : <VideoExport engine={engine} project={project} onClose={onClose} setBusy={setBusy} busy={busy} />}
            </div>
        </div>
    );
}

function VideoExport({
    engine, project, onClose, busy, setBusy,
}) {
    const duration = projectDuration(project);
    const [scale, setScale] = useState(1);
    const [quality, setQuality] = useState(0.4);
    const [fps, setFps] = useState(project.output.fps || 30);
    const [t0, setT0] = useState(0);
    const [t1, setT1] = useState(duration);
    const [progress, setProgress] = useState(0);
    const [label, setLabel] = useState('');
    const [error, setError] = useState('');
    const cancel = useRef(false);

    const w = Math.round((project.output.width * scale) / 2) * 2;
    const h = Math.round((project.output.height * scale) / 2) * 2;

    const run = async () => {
        setBusy(true);
        setError('');
        cancel.current = false;
        try {
            const out = await exportProject({
                engine,
                project,
                opts: { scale, quality, fps, t0, t1 },
                onProgress: (f, l) => { setProgress(f); setLabel(l); },
                cancelled: () => cancel.current,
            });
            if (out?.blob) download(out.blob, `${fileName(project)}.mp4`);
            setBusy(false);
            if (out) onClose();
        } catch (e) {
            setError(e.message || String(e));
            setBusy(false);
        }
    };

    return (
        <>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Size</span>
                <select className={styles.select} value={scale} disabled={busy} onChange={(e) => setScale(Number(e.target.value))}>
                    {SCALES.map((s) => <option key={s} value={s}>{`${s}× · ${Math.round((project.output.width * s) / 2) * 2}×${Math.round((project.output.height * s) / 2) * 2}`}</option>)}
                </select>
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Quality</span>
                <select className={styles.select} value={quality} disabled={busy} onChange={(e) => setQuality(Number(e.target.value))}>
                    {QUALITY.map(([q, l]) => <option key={q} value={q}>{l}</option>)}
                </select>
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Frame rate</span>
                <span style={{ gridColumn: '2 / 4' }}><NumberBox value={fps} step={0.001} onCommit={(v) => setFps(Math.max(1, v))} /></span>
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>From (s)</span>
                <span style={{ gridColumn: '2 / 4' }}><NumberBox value={t0} step={0.01} onCommit={(v) => setT0(Math.max(0, v))} /></span>
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>To (s)</span>
                <span style={{ gridColumn: '2 / 4' }}><NumberBox value={t1} step={0.01} onCommit={(v) => setT1(Math.max(t0 + 0.05, v))} /></span>
            </div>
            <p className={styles.hint}>{`${w}×${h}, ${(t1 - t0).toFixed(2)}s, ${Math.round((t1 - t0) * fps)} frames.`}</p>
            {busy && (
                <>
                    <div className={styles.progress}><div className={styles.progressBar} style={{ width: `${progress * 100}%` }} /></div>
                    <p className={styles.hint}>{label}</p>
                </>
            )}
            {error && <p className={`${styles.hint} ${styles.warn}`}>{error}</p>}
            <div className={styles.wideRow}>
                {!busy && <button type="button" className={`${styles.btn} ${styles.btnOn}`} onClick={run}>Export MP4</button>}
                {busy && <button type="button" className={styles.btn} onClick={() => { cancel.current = true; }}>Cancel</button>}
                {!busy && <button type="button" className={styles.btn} onClick={onClose}>Close</button>}
            </div>
        </>
    );
}

/**
 * One frame as a PNG: a preview of the exact frame (drawn as the export
 * draws it, smaller), a scrubber to pick it, and the size to save it at.
 */
function StillExport({
    engine, transport, project, onClose, busy, setBusy,
}) {
    const fps = project.output.fps || 30;
    const duration = projectDuration(project);
    const last = Math.max(0, Math.ceil(duration * fps - 1e-6) - 1);
    const W = project.output.width;
    const H = project.output.height;
    const [limit] = useState(() => stillLimit(engine));
    const scales = STILL_SCALES.filter((s) => stillFits(limit, Math.round(W * s), Math.round(H * s)));
    if (!scales.length) scales.push(1);
    const [scale, setScale] = useState(scales.includes(2) ? 2 : scales[scales.length - 1] || 1);
    const [frame, setFrame] = useState(() => Math.max(0, Math.min(last, Math.round(transport.now() * fps))));
    const [status, setStatus] = useState('Opening footage…');
    const [error, setError] = useState('');
    const stills = useRef(null);
    const canvas = useRef(null);
    const want = useRef(frame);
    const drawing = useRef(false);
    const alive = useRef(true);

    const k = Math.min(1, PREVIEW_SIDE / Math.max(W, H));
    const pw = Math.max(2, Math.round(W * k));
    const ph = Math.max(2, Math.round(H * k));
    const w = Math.round(W * scale);
    const h = Math.round(H * scale);
    let ss = supersampleFor(w, h);
    while (ss > 1 && !stillFits(limit, w, h, ss)) ss -= 1;

    // Draw the wanted frame into the preview; while one draws, the scrubber
    // only moves `want`, and the latest is drawn next.
    const pump = async () => {
        if (drawing.current || !stills.current) return;
        drawing.current = true;
        try {
            while (alive.current && stills.current) {
                const f = want.current;
                setStatus('Drawing…');
                // eslint-disable-next-line no-await-in-loop
                const out = await stills.current.render(f / fps, pw, ph, 1);
                if (!alive.current) break;
                const ctx = canvas.current?.getContext('2d');
                if (ctx) ctx.drawImage(out, 0, 0, pw, ph);
                if (want.current === f) break;
            }
            if (alive.current) setStatus('');
        } catch (e) {
            if (alive.current) { setError(e.message || String(e)); setStatus(''); }
        }
        drawing.current = false;
    };

    useEffect(() => {
        alive.current = true;
        let opened = null;
        openStills(engine, project).then((s) => {
            opened = s;
            if (!alive.current) { s.close(); return; }
            stills.current = s;
            pump();
        }).catch((e) => { setError(e.message || String(e)); setStatus(''); });
        return () => {
            alive.current = false;
            stills.current = null;
            opened?.close();
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const pick = (f) => {
        const v = Math.max(0, Math.min(last, Math.round(f)));
        setFrame(v);
        want.current = v;
        pump();
    };

    const save = async () => {
        if (!stills.current) return;
        setBusy(true);
        setError('');
        setStatus(`Rendering ${w}×${h}…`);
        try {
            const out = await stills.current.render(frame / fps, w, h, ss);
            setStatus('Encoding PNG…');
            const blob = await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed (too large for this browser?)'))), 'image/png'));
            download(blob, `${fileName(project)}_f${String(frame).padStart(String(last).length, '0')}.png`);
            setStatus('');
        } catch (e) {
            setError(e.message || String(e));
            setStatus('');
        }
        setBusy(false);
    };

    const t = frame / fps;
    return (
        <>
            <div style={{ position: 'relative', background: '#000', border: '1px solid var(--line)', marginBottom: 10 }}>
                <canvas ref={canvas} width={pw} height={ph} style={{ display: 'block', width: '100%', height: 'auto', aspectRatio: `${W} / ${H}` }} />
                {status && (
                    <span className={styles.hint} style={{ position: 'absolute', right: 8, bottom: 4, margin: 0, color: 'var(--dim)', textShadow: '0 0 4px #000' }}>{status}</span>
                )}
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Frame</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button type="button" className={styles.btn} title="Previous frame" disabled={busy || frame <= 0} onClick={() => pick(frame - 1)}><ChevronLeft size={14} /></button>
                    <input type="range" className={styles.slider} min={0} max={last} step={1} value={frame} disabled={busy} onChange={(e) => pick(Number(e.target.value))} />
                    <button type="button" className={styles.btn} title="Next frame" disabled={busy || frame >= last} onClick={() => pick(frame + 1)}><ChevronRight size={14} /></button>
                </span>
                <NumberBox value={frame} step={1} onCommit={(v) => pick(v)} />
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Time (s)</span>
                <span style={{ gridColumn: '2 / 4' }}><NumberBox value={Math.round(t * 1000) / 1000} step={1 / fps} onCommit={(v) => pick(v * fps)} /></span>
            </div>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Size</span>
                <select className={styles.select} style={{ gridColumn: '2 / 4' }} value={scale} disabled={busy} onChange={(e) => setScale(Number(e.target.value))}>
                    {scales.map((s) => <option key={s} value={s}>{`${s}× · ${Math.round(W * s)}×${Math.round(H * s)}`}</option>)}
                </select>
            </div>
            <p className={styles.hint}>
                {`Frame ${frame} of ${last} at ${t.toFixed(3)}s. Saves ${w}×${h}${ss > 1 ? `, drawn at ${w * ss}×${h * ss} and scaled down` : ''}; the preview is the same frame, smaller.`}
            </p>
            {error && <p className={`${styles.hint} ${styles.warn}`}>{error}</p>}
            <div className={styles.wideRow}>
                <button type="button" className={`${styles.btn} ${styles.btnOn}`} disabled={busy || !stills.current} onClick={save}>Save PNG</button>
                <button type="button" className={styles.btn} disabled={busy} onClick={onClose}>Close</button>
            </div>
        </>
    );
}
