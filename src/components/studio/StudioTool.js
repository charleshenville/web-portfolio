import React, {
    useState, useEffect, useRef, useCallback,
} from 'react';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import {
    Play, Pause, SlidersHorizontal, X, Download, Shuffle, StepBack, StepForward, Undo2, Redo2,
    Copy, Check, Upload, Camera, Move3d, Trash2,
} from 'lucide-react';
import vfx from '../vfx.module.css';
import mf from '../manifolds/manifolds.module.css';
import styles from './studio.module.css';
import {
    Slider, Hint, Section, ParamControl,
} from '../manifolds/controls';
import Stage from './Stage';
import { outputSize, exportPng, exportMp4 } from './exporter';
import { canEncodeMp4 } from '../../lib/mp4Writer';
import {
    TRANSFORM_GROUP, SPIN_GROUP, STAGE_GROUPS, STAGE_KEEPS,
} from './params';
import { MODEL_ACCEPT } from './backdrop';
import { HDRI_ACCEPT } from './environment';

// The shell the studio tools (Bulbs, Fractalizer) share: the stage and its
// loop, the transport, the panel drawn from the tool's parameter groups and
// the stage's, looks, presets, undo, the gizmo, uploads (a backdrop model, an
// HDRI) and export. A tool brings its parameters, its looks and its object.

const STEP = 1 / 30;
const fmt = (t) => `${t.toFixed(2)}s`;
const isTyping = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
const MODES = [['translate', 'Move', 'W'], ['rotate', 'Turn', 'E'], ['scale', 'Scale', 'R']];

// ---- Panel pieces -----------------------------------------------------------------------

function TextRow({ label, value, onChange }) {
    return (
        <div className={vfx.vfx_row} style={{ gridTemplateColumns: '78px 1fr' }}>
            <span className={vfx.vfx_label}>{label}</span>
            <input type="text" className={vfx.vfx_text} value={value || ''} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        </div>
    );
}

/** A group of parameters as a collapsible section, with free-text parameters too. */
function Group({
    group, p, set, open, onToggle, children,
}) {
    if (group.when && !group.when(p)) return null;
    const id = group.title;
    const isOpen = open[id] !== undefined ? open[id] : !group.collapsed;
    return (
        <Section id={id} title={group.title} open={{ [id]: isOpen }} onToggle={onToggle}>
            {group.params.filter((d) => !d.when || d.when(p)).map((d) => (d.type === 'text'
                ? <TextRow key={d.key} label={d.label} value={p[d.key]} onChange={(v) => set(d.key, v)} />
                : <ParamControl key={d.key} def={d} value={p[d.key]} onChange={(v) => set(d.key, v)} />))}
            {children}
            {group.hint && <Hint>{group.hint}</Hint>}
        </Section>
    );
}

const QUALITY = [[0.12, 'Draft'], [0.3, 'High'], [0.7, 'Max']];

function ExportDialog({
    run, loop, outW, outH, onClose,
}) {
    const [scale, setScale] = useState(1);
    const [quality, setQuality] = useState(0.3);
    const [fps, setFps] = useState(30);
    const [t0, setT0] = useState(0);
    const [t1, setT1] = useState(loop);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState('');
    const cancel = useRef(false);
    const w = Math.round((outW * scale) / 2) * 2;
    const h = Math.round((outH * scale) / 2) * 2;

    const go = async () => {
        setBusy(true);
        setError('');
        cancel.current = false;
        try {
            const done = await run({
                scale, quality, fps, t0, t1,
            }, setProgress, () => cancel.current);
            if (done) onClose();
        } catch (e) {
            setError(e.message || String(e));
        }
        setBusy(false);
    };

    return (
        <div className={mf.modal} onClick={() => { if (!busy) onClose(); }} role="presentation">
            <div className={mf.dialog} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Export MP4">
                <h2 className={mf.dialogTitle}>Export MP4</h2>
                <div className={vfx.vfx_row} style={{ gridTemplateColumns: '78px 1fr' }}>
                    <span className={vfx.vfx_label}>Size</span>
                    <select className={vfx.vfx_select} value={scale} disabled={busy} onChange={(e) => setScale(Number(e.target.value))}>
                        {[0.5, 1, 1.5, 2].map((sc) => <option key={sc} value={sc}>{`${sc}× · ${Math.round((outW * sc) / 2) * 2}×${Math.round((outH * sc) / 2) * 2}`}</option>)}
                    </select>
                </div>
                <div className={vfx.vfx_row} style={{ gridTemplateColumns: '78px 1fr' }}>
                    <span className={vfx.vfx_label}>Quality</span>
                    <select className={vfx.vfx_select} value={quality} disabled={busy} onChange={(e) => setQuality(Number(e.target.value))}>
                        {QUALITY.map(([q, l]) => <option key={q} value={q}>{l}</option>)}
                    </select>
                </div>
                <Slider label="Frame rate" value={fps} min={12} max={60} step={1} int onChange={(v) => setFps(Math.max(1, v))} disabled={busy} />
                <Slider label="From s" value={t0} min={0} max={loop} step={0.01} onChange={(v) => setT0(Math.max(0, v))} disabled={busy} />
                <Slider label="To s" value={t1} min={0} max={loop * 4} step={0.01} onChange={(v) => setT1(Math.max(t0 + 0.05, v))} disabled={busy} />
                <Hint>
                    {`${w}×${h}, ${(t1 - t0).toFixed(2)}s, ${Math.round((t1 - t0) * fps)} frames, rendered offline and frame-exact. Motion loops every ${loop}s. MP4 has no transparency.`}
                </Hint>
                {busy && (
                    <div className={vfx.vfx_progress} style={{ marginTop: 10 }}>
                        <div className={vfx.vfx_progressFill} style={{ width: `${Math.round(progress * 100)}%` }} />
                    </div>
                )}
                {error && <Hint style={{ opacity: 1 }}><span className={mf.warn}>{error}</span></Hint>}
                <div className={mf.buttons}>
                    {!busy && <button type="button" className={vfx.vfx_select} style={{ textAlign: 'center' }} onClick={go}>Export</button>}
                    {busy && <button type="button" className={`${vfx.vfx_select} ${vfx.vfx_recActive}`} style={{ textAlign: 'center' }} onClick={() => { cancel.current = true; }}>Cancel</button>}
                    {!busy && <button type="button" className={vfx.vfx_select} style={{ textAlign: 'center' }} onClick={onClose}>Close</button>}
                </div>
            </div>
        </div>
    );
}

// ---- The shell ---------------------------------------------------------------------------

/**
 * @param title       the panel's title
 * @param slug        dev hook name (window.__<slug>)
 * @param defaults    every parameter's default (object, placement and stage)
 * @param groups      the object's parameter groups (drawn before the stage's)
 * @param looks       [{ id, name, note, set }]
 * @param startLook   id of the look it opens with
 * @param makeObject  (stage) => a tool object (see Stage.js)
 * @param presets     studio/presets.js makePresets(...)
 * @param presetDir   where the dev server keeps them (for the hint)
 * @param statLine    (stats) => text for the transport
 * @param fileStem    (p) => export file name
 * @param extras      { [group title]: (p, api) => children }
 */
export default function StudioTool({
    title, slug, defaults, groups, looks, startLook, makeObject, presets, presetDir, statLine, fileStem, extras = {},
}) {
    const lookParams = useCallback((look, keep) => ({
        ...defaults,
        ...(look ? look.set : {}),
        ...Object.fromEntries(STAGE_KEEPS.map((k) => [k, keep[k]])),
    }), [defaults]);

    const [p, setP] = useState(() => lookParams(looks.find((l) => l.id === startLook), defaults));
    const [menuOpen, setMenuOpen] = useState(true);
    const [playing, setPlaying] = useState(true);
    const [open, setOpen] = useState({ Presets: false });
    const [stats, setStats] = useState({ line: '', ms: 0 });
    const [glError, setGlError] = useState('');
    const [dialog, setDialog] = useState(false);
    const [pngScale, setPngScale] = useState(1);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);
    const [files, setFiles] = useState({ model: '', hdri: '' });
    const [message, setMessage] = useState('');
    const [presetList, setPresetList] = useState(null);
    const [presetName, setPresetName] = useState('');
    const [presetMsg, setPresetMsg] = useState('');
    const [gizmo, setGizmoState] = useState({ on: false, target: 'object', mode: 'translate' });
    const [, setHistoryVersion] = useState(0);

    const boxRef = useRef(null);
    const canvasRef = useRef(null);
    const rangeRef = useRef(null);
    const timeRef = useRef(null);
    const modelFileRef = useRef(null);
    const hdriFileRef = useRef(null);
    const presetFileRef = useRef(null);
    const stageRef = useRef(null);
    const orbitRef = useRef(null);
    const pRef = useRef(p);
    const clockRef = useRef({ t: 0, playing: true });
    const dirtyRef = useRef(true);
    const busyRef = useRef(false);
    const scrubRef = useRef(false);
    const history = useRef({ past: [], future: [], last: 0 });

    // ---- Parameters, with undo ---------------------------------------------------------

    /** Change parameters: a patch or a function of the current ones. Changes within half a second undo together. */
    const update = useCallback((patch) => {
        const prev = pRef.current;
        const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
        const h = history.current;
        const now = performance.now();
        if (now - h.last > 500) {
            h.past.push(prev);
            if (h.past.length > 200) h.past.shift();
            h.future = [];
            setHistoryVersion((v) => v + 1);
        }
        h.last = now;
        pRef.current = next;
        dirtyRef.current = true;
        setP(next);
    }, []);
    const set = useCallback((key, v) => update({ [key]: v }), [update]);

    const undo = useCallback((redo = false) => {
        const h = history.current;
        const from = redo ? h.future : h.past;
        const to = redo ? h.past : h.future;
        if (!from.length) return;
        to.push(pRef.current);
        const next = from.pop();
        h.last = 0;
        pRef.current = next;
        dirtyRef.current = true;
        setP(next);
        setHistoryVersion((v) => v + 1);
    }, []);

    const setGizmo = useCallback((g) => {
        setGizmoState((cur) => {
            const next = { ...cur, ...g };
            stageRef.current?.setGizmo(next.on, next.target, next.mode);
            return next;
        });
        dirtyRef.current = true;
    }, []);

    // ---- Stage, orbit, gizmo and the loop ----------------------------------------------

    useEffect(() => {
        let stage;
        try {
            stage = new Stage(canvasRef.current, makeObject);
        } catch (e) {
            setGlError(e.message || String(e));
            return undefined;
        }
        stageRef.current = stage;
        stage.onDirty = () => { dirtyRef.current = true; };
        const orbit = new OrbitControls(stage.camera, canvasRef.current);
        orbit.target = stage.target;
        orbit.addEventListener('change', () => { dirtyRef.current = true; });
        orbitRef.current = orbit;
        stage.gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; });
        stage.gizmo.addEventListener('change', () => { dirtyRef.current = true; });
        stage.gizmo.addEventListener('objectChange', () => { update(stage.handlePatch(pRef.current)); });

        let raf = 0;
        let last = performance.now();
        let lastStats = 0;
        const tick = (now) => {
            raf = requestAnimationFrame(tick);
            const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
            last = now;
            if (busyRef.current || stage.lost) return;
            const c = clockRef.current;
            const pp = pRef.current;
            const loop = Math.max(0.05, pp.loop);
            if (c.playing && !scrubRef.current) {
                c.t = (c.t + dt) % loop;
                dirtyRef.current = true;
            }
            if (!dirtyRef.current) return;
            dirtyRef.current = false;
            const t0 = performance.now();
            let st = null;
            try {
                st = stage.render(pp, c.t, { outW: outputSize(pp).outW });
            } catch (e) {
                console.error(e); // eslint-disable-line no-console
            }
            const ms = performance.now() - t0;
            if (timeRef.current) timeRef.current.textContent = `${fmt(c.t)} / ${fmt(loop)}`;
            if (rangeRef.current && !scrubRef.current) {
                rangeRef.current.max = loop;
                rangeRef.current.value = c.t;
            }
            if (st && now - lastStats > 300) {
                lastStats = now;
                setStats({ line: statLine(st), ms: Math.round(ms) });
            }
        };
        raf = requestAnimationFrame(tick);

        if (process.env.NODE_ENV !== 'production') {
            window[`__${slug}`] = {
                stage,
                params: () => pRef.current,
                update,
                seek: (t) => { clockRef.current.t = t; dirtyRef.current = true; },
                play: (on) => { clockRef.current.playing = on; setPlaying(on); },
            };
        }
        return () => {
            cancelAnimationFrame(raf);
            orbit.dispose();
            stage.dispose();
            stageRef.current = null;
            if (window[`__${slug}`]?.stage === stage) delete window[`__${slug}`];
        };
    }, [update, makeObject, slug, statLine]);

    // Fit the canvas to the frame's aspect inside the stage box.
    const { outW, outH } = outputSize(p);
    const previewScale = p.previewScale;
    useEffect(() => {
        const box = boxRef.current;
        if (!box) return undefined;
        const fit = () => {
            const bw = box.clientWidth;
            const bh = box.clientHeight;
            const a = outW / outH;
            let w = bw;
            let h = bw / a;
            if (h > bh) { h = bh; w = bh * a; }
            const c = canvasRef.current;
            c.style.width = `${Math.round(w)}px`;
            c.style.height = `${Math.round(h)}px`;
            c.style.left = `${Math.round((bw - w) / 2)}px`;
            c.style.top = `${Math.round((bh - h) / 2)}px`;
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            const scale = Math.max(Math.min(dpr, outW / Math.max(1, w)), 0.5) * Math.max(0.1, previewScale);
            stageRef.current?.setSize(w * scale, h * scale);
            dirtyRef.current = true;
        };
        fit();
        const ro = new ResizeObserver(fit);
        ro.observe(box);
        return () => ro.disconnect();
    }, [outW, outH, menuOpen, previewScale]);

    useEffect(() => { presets.list().then(setPresetList); }, [presets]);

    // ---- Transport ----------------------------------------------------------------------

    const togglePlay = useCallback(() => {
        const c = clockRef.current;
        c.playing = !c.playing;
        setPlaying(c.playing);
    }, []);
    const seek = (t) => {
        clockRef.current.t = Math.max(0, t);
        dirtyRef.current = true;
    };
    const step = (d) => {
        clockRef.current.playing = false;
        setPlaying(false);
        const loop = Math.max(0.05, pRef.current.loop);
        seek(((clockRef.current.t + d * STEP) % loop + loop) % loop);
    };
    const resetView = () => {
        const s = stageRef.current;
        if (!s) return;
        s.camera.position.set(0, 0.35, 6.2);
        s.target.set(0, 0, 0);
        s.camera.lookAt(s.target);
        orbitRef.current?.update();
        dirtyRef.current = true;
    };

    // ---- Keys ---------------------------------------------------------------------------

    useEffect(() => {
        const onKey = (e) => {
            if (isTyping(e.target) || busyRef.current) return;
            const mod = e.metaKey || e.ctrlKey;
            const k = e.key.toLowerCase();
            if (mod && k === 'z') {
                e.preventDefault();
                undo(e.shiftKey);
            } else if (mod) {
                // the browser's own
            } else if (e.key === ' ') {
                e.preventDefault();
                togglePlay();
            } else if (k === 'g') {
                setGizmo({ on: !gizmo.on });
            } else if (gizmo.on && (k === 'w' || k === 'e' || k === 'r')) {
                setGizmo({ mode: MODES.find((m) => m[2].toLowerCase() === k)[0] });
            } else if (gizmo.on && k === 'b') {
                setGizmo({ target: gizmo.target === 'object' ? 'backdrop' : 'object' });
            } else if (e.key === 'Escape') {
                setGizmo({ on: false });
            } else if (e.key === '[' || e.key === ']') {
                step(e.key === '[' ? -1 : 1);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    // ---- Files ---------------------------------------------------------------------------

    const openModel = async (file) => {
        if (!file) return;
        try {
            const name = await stageRef.current.backdrop.loadModel(file);
            setFiles((f) => ({ ...f, model: name }));
            if (pRef.current.backdrop !== 'model') update({ backdrop: 'model' });
            stageRef.current.captureKey = '';
            dirtyRef.current = true;
        } catch (e) {
            setMessage(e.message || String(e));
        }
    };
    const clearModel = () => {
        stageRef.current?.backdrop.clearModel();
        setFiles((f) => ({ ...f, model: '' }));
        update({ backdrop: 'room' });
    };
    const openHdri = async (file) => {
        if (!file) return;
        try {
            const name = await stageRef.current.envs.loadHdri(file);
            setFiles((f) => ({ ...f, hdri: name }));
            if (pRef.current.env !== 'hdri') update({ env: 'hdri' });
            dirtyRef.current = true;
        } catch (e) {
            setMessage(e.message || String(e));
        }
    };

    // ---- Presets --------------------------------------------------------------------------

    const cameraState = () => {
        const s = stageRef.current;
        return s ? { position: s.camera.position.toArray(), target: s.target.toArray() } : null;
    };
    const applyPreset = (pr) => {
        update({ ...pr.params, ...Object.fromEntries(['aspect', 'outLong', 'previewScale'].map((k) => [k, pr.params[k] ?? pRef.current[k]])) });
        const s = stageRef.current;
        if (pr.camera && s) {
            s.camera.position.fromArray(pr.camera.position);
            s.target.fromArray(pr.camera.target);
            s.camera.lookAt(s.target);
            orbitRef.current?.update();
        }
        setPresetName(pr.name);
        setPresetMsg('');
    };
    const openPreset = async (name) => {
        if (!name) return;
        try { applyPreset(await presets.load(name)); } catch (e) { setPresetMsg(e.message); }
    };
    const saveCurrent = async () => {
        const name = presetName.trim();
        if (!name) { setPresetMsg('Name it first.'); return; }
        try {
            const path = await presets.save(name, pRef.current, cameraState());
            setPresetMsg(`Saved ${path}.`);
            setPresetList(await presets.list());
        } catch (e) { setPresetMsg(e.message); }
    };
    const removePreset = async () => {
        try {
            await presets.remove(presetName.trim());
            setPresetList(await presets.list());
            setPresetMsg('Deleted.');
        } catch (e) { setPresetMsg(e.message); }
    };

    // ---- Export ---------------------------------------------------------------------------

    const name = fileStem(p);
    const doPng = async () => {
        busyRef.current = true;
        setBusy(true);
        try {
            await exportPng(stageRef.current, pRef.current, clockRef.current.t, pngScale, name);
        } catch (e) {
            setMessage(e.message || String(e));
        } finally {
            busyRef.current = false;
            setBusy(false);
            dirtyRef.current = true;
        }
    };
    const runMp4 = async (opts, onProgress, cancelled) => {
        busyRef.current = true;
        try {
            return await exportMp4(stageRef.current, pRef.current, { ...opts, name }, onProgress, cancelled);
        } finally {
            busyRef.current = false;
            dirtyRef.current = true;
        }
    };
    const copySettings = () => {
        const out = {};
        Object.keys(defaults).forEach((k) => {
            if (JSON.stringify(p[k]) !== JSON.stringify(defaults[k])) out[k] = p[k];
        });
        navigator.clipboard?.writeText(JSON.stringify(out, null, 1)).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
    };

    // ---- Render ---------------------------------------------------------------------------

    const toggle = (id, val) => setOpen((o) => ({ ...o, [id]: val }));
    const lookId = (looks.find((l) => Object.entries(l.set).every(([k, v]) => p[k] === v)) || { id: '' }).id;
    const h = history.current;
    const btn = `${vfx.vfx_select} ${mf.btn}`;
    const api = { update, set, stage: stageRef.current };
    const gizmoButtons = (target) => (
        <button
            type="button"
            className={btn}
            style={{ width: '100%', marginBottom: 8 }}
            onClick={() => setGizmo({ on: !(gizmo.on && gizmo.target === target), target })}
        >
            <Move3d size={12} />
            {gizmo.on && gizmo.target === target ? 'Hide the gizmo' : 'Move it with the gizmo'}
        </button>
    );
    const builtIn = {
        Transform: () => gizmoButtons('object'),
        Backdrop: () => (
            <>
                {p.backdrop === 'model' && (
                    <>
                        <div className={mf.buttons2}>
                            <button type="button" className={btn} onClick={() => modelFileRef.current.click()}><Upload size={12} />Open model…</button>
                            <button type="button" className={btn} disabled={!files.model} onClick={clearModel}><Trash2 size={12} />Remove</button>
                        </div>
                        <div className={mf.name}>{files.model || 'No model yet: GLB, glTF (one file), OBJ, FBX, STL or PLY.'}</div>
                    </>
                )}
                {p.backdrop !== 'none' && gizmoButtons('backdrop')}
            </>
        ),
        Environment: () => (p.env === 'hdri' ? (
            <>
                <button type="button" className={btn} style={{ width: '100%', marginBottom: 6 }} onClick={() => hdriFileRef.current.click()}><Upload size={12} />Open HDRI…</button>
                <div className={mf.name}>{files.hdri || 'None yet (the studio stands in): an equirectangular .hdr, .exr or picture.'}</div>
            </>
        ) : null),
    };
    const group = (g) => (
        <Group key={g.title} group={g} p={p} set={set} open={open} onToggle={toggle}>
            {builtIn[g.title]?.()}
            {extras[g.title]?.(p, api)}
        </Group>
    );

    return (
        <div className={vfx.vfx}>
            <div ref={boxRef} className={`${mf.stage} ${menuOpen ? mf.stagePanel : ''}`}>
                <canvas
                    ref={canvasRef}
                    className={`${mf.canvas} ${p.background === 'transparent' ? mf.checker : ''}`}
                    aria-label={`${title} preview: drag to orbit, scroll to zoom`}
                />
                {gizmo.on && (
                    <div className={styles.gizmoBar}>
                        <div className={styles.seg}>
                            {[['object', 'Object'], ['backdrop', 'Backdrop']].map(([id, label]) => (
                                <button type="button" key={id} className={gizmo.target === id ? styles.segOn : ''} onClick={() => setGizmo({ target: id })}>{label}</button>
                            ))}
                        </div>
                        <div className={styles.seg}>
                            {MODES.map(([id, label, key]) => (
                                <button type="button" key={id} title={`${label} (${key})`} className={gizmo.mode === id ? styles.segOn : ''} onClick={() => setGizmo({ mode: id })}>{label}</button>
                            ))}
                        </div>
                        <span className={styles.gizmoHint}>B switches · esc hides</span>
                    </div>
                )}
                {glError && <div className={vfx.vfx_hint} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', opacity: 0.8 }}>{glError}</div>}
            </div>

            <div className={`${mf.transport} ${menuOpen ? mf.transportPanel : ''}`}>
                <button type="button" className={vfx.vfx_iconBtn} aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay} disabled={busy}>
                    {playing ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <button type="button" className={vfx.vfx_iconBtn} aria-label="Step back" onClick={() => step(-1)}><StepBack size={13} /></button>
                <button type="button" className={vfx.vfx_iconBtn} aria-label="Step forward" onClick={() => step(1)}><StepForward size={13} /></button>
                <input
                    ref={rangeRef}
                    type="range"
                    className={vfx.vfx_slider}
                    min={0}
                    max={p.loop}
                    step={0.001}
                    defaultValue={0}
                    aria-label="Time"
                    onPointerDown={() => { scrubRef.current = true; }}
                    onPointerUp={() => { scrubRef.current = false; }}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                />
                <span ref={timeRef} className={mf.time}>0.00s</span>
                <button type="button" className={`${vfx.vfx_iconBtn} ${gizmo.on ? mf.on : ''}`} aria-label="Gizmo" title="Gizmo (G)" onClick={() => setGizmo({ on: !gizmo.on })}><Move3d size={14} /></button>
                <button type="button" className={vfx.vfx_iconBtn} aria-label="Reset view" title="Reset view" onClick={resetView}><Camera size={14} /></button>
                <button type="button" className={vfx.vfx_iconBtn} aria-label="Undo" title="Undo (⌘Z)" disabled={!h.past.length} onClick={() => undo(false)}><Undo2 size={14} /></button>
                <button type="button" className={vfx.vfx_iconBtn} aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!h.future.length} onClick={() => undo(true)}><Redo2 size={14} /></button>
                <span className={mf.stats}>{`${stats.line} · ${stats.ms}ms`}</span>
            </div>

            {!menuOpen && (
                <button type="button" aria-label="Open controls" onClick={() => setMenuOpen(true)} className={`${vfx.vfx_toggle} ${vfx.vfx_visible}`}>
                    <SlidersHorizontal size={18} />
                </button>
            )}

            <input ref={modelFileRef} type="file" accept={MODEL_ACCEPT} style={{ display: 'none' }} onChange={(e) => { openModel(e.target.files?.[0]); e.target.value = ''; }} />
            <input ref={hdriFileRef} type="file" accept={HDRI_ACCEPT} style={{ display: 'none' }} onChange={(e) => { openHdri(e.target.files?.[0]); e.target.value = ''; }} />
            <input
                ref={presetFileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    try { applyPreset(await presets.readFile(f)); } catch (err) { setPresetMsg(err.message); }
                }}
            />

            {menuOpen && (
                <div className={vfx.vfx_panel}>
                    <div className={vfx.vfx_head}>
                        <span className={vfx.vfx_title}>{title}</span>
                        <button type="button" aria-label="Close controls" className={vfx.vfx_iconBtn} onClick={() => setMenuOpen(false)}>
                            <X size={16} />
                        </button>
                    </div>

                    <div className={vfx.vfx_section}>
                        <div className={vfx.vfx_sectionTitle}>Look</div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 30px', gap: 6 }}>
                            <select
                                className={vfx.vfx_select}
                                value={lookId}
                                onChange={(e) => {
                                    const l = looks.find((x) => x.id === e.target.value);
                                    if (l) update(lookParams(l, pRef.current));
                                }}
                            >
                                {!lookId && <option value="">Custom</option>}
                                {looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                            </select>
                            <button type="button" className={btn} aria-label="New seed" title="New seed" onClick={() => set('seed', Math.floor(Math.random() * 10000))}><Shuffle size={12} /></button>
                        </div>
                        <Hint>{(looks.find((l) => l.id === lookId) || {}).note || 'Your own. Save it as a preset to keep it.'}</Hint>
                        {message && <Hint><span className={mf.warn}>{message}</span></Hint>}
                    </div>

                    <Section id="Presets" title="Presets" open={open} onToggle={toggle}>
                        {presetList && presetList.length > 0 && (
                            <select
                                className={vfx.vfx_select}
                                style={{ marginBottom: 8 }}
                                value={presetList.some((x) => x.name === presetName) ? presetName : ''}
                                onChange={(e) => openPreset(e.target.value)}
                            >
                                <option value="">Load a preset…</option>
                                {presetList.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
                            </select>
                        )}
                        <input
                            type="text"
                            className={vfx.vfx_text}
                            style={{ marginBottom: 8 }}
                            placeholder="Preset name"
                            value={presetName}
                            onChange={(e) => setPresetName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') saveCurrent(); }}
                            spellCheck={false}
                        />
                        <div className={mf.buttons2}>
                            {presetList ? (
                                <>
                                    <button type="button" className={btn} onClick={saveCurrent}>Save</button>
                                    <button type="button" className={btn} disabled={!presetList.some((x) => x.name === presetName.trim())} onClick={removePreset}>Delete</button>
                                </>
                            ) : (
                                <>
                                    <button type="button" className={btn} onClick={() => presets.download(presetName.trim() || 'preset', pRef.current, cameraState())}>Download</button>
                                    <button type="button" className={btn} onClick={() => presetFileRef.current.click()}>Open</button>
                                </>
                            )}
                        </div>
                        <Hint>
                            {presetMsg && <span>{`${presetMsg} `}</span>}
                            {presetList
                                ? `Saved into ${presetDir}/ by the dev server (gitignored), with the camera. Models and HDRIs are never saved.`
                                : 'No dev server here: download a preset or open one from a file.'}
                        </Hint>
                    </Section>

                    {groups.map(group)}
                    {group(TRANSFORM_GROUP)}
                    {group(SPIN_GROUP)}
                    {STAGE_GROUPS.map(group)}

                    <Section id="Export" title="Export" open={open} onToggle={toggle}>
                        <div style={{
                            display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 8,
                        }}
                        >
                            <select className={vfx.vfx_select} value={pngScale} onChange={(e) => setPngScale(Number(e.target.value))}>
                                {[1, 2, 3].map((sc) => <option key={sc} value={sc}>{`${sc}× · ${outW * sc}×${outH * sc}`}</option>)}
                            </select>
                            <button type="button" className={btn} disabled={busy} onClick={doPng}><Download size={12} />PNG</button>
                        </div>
                        <div className={mf.buttons2}>
                            <button type="button" className={btn} disabled={busy || !canEncodeMp4()} onClick={() => setDialog(true)}><Download size={12} />MP4…</button>
                            <button type="button" className={btn} onClick={copySettings}>{copied ? <Check size={12} /> : <Copy size={12} />}Settings</button>
                        </div>
                        <Hint>{`PNG of the frame shown (transparent with Behind: Nothing). Frame ${outW}×${outH}.`}</Hint>
                    </Section>
                </div>
            )}

            {dialog && (
                <ExportDialog run={runMp4} loop={p.loop} outW={outW} outH={outH} onClose={() => setDialog(false)} />
            )}
        </div>
    );
}
