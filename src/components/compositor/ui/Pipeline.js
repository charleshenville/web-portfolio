// The Pipeline page (/vfx/compositor/pipeline): new takes made from here,
// and every take run watched as it goes.
//
// A depth take is a video alone (backend/vidtrack/depth_take.py: depth for
// every frame); a scan take is a video and the GLB it was scanned into
// (pipeline.py: the camera solved against the scan). Files are uploaded to
// backend/vidtrack/work/_uploads/ and the take queued; takes run one at a
// time. Runs started from a terminal, or by batch.py, show here too. All of
// it is backend/utils/pipeline_server.py, reached through the dev server
// (src/setupProxy.js), so the page only works under `npm start`.
//
// The compositor stays mounted underneath, so going back to the editor
// keeps the project as it was; a published take can be added to it from
// its run.

import React, {
    useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { Link } from 'react-router-dom';
import {
    Upload, X, RotateCcw, CircleStop, Plus, Check, FileVideo, Box, Workflow, Clapperboard,
} from 'lucide-react';
import Logo from '../../Logo';
import s from '../compositor.module.css';

export const PIPELINE_API = '/__compositor/pipeline';
const POLL_MS = 2000;
const VIDEO_EXT = /\.(mov|mp4|m4v|webm|mkv|avi)$/i;
const GLB_EXT = /\.glb$/i;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

// ---- helpers ------------------------------------------------------------------------

const fmtSpan = (sec) => {
    const t = Math.max(0, Math.round(sec));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const x = t % 60;
    if (h) return `${h}h ${m}m`;
    if (m) return `${m}m ${x}s`;
    return `${x}s`;
};

const fmtAgo = (t, now) => {
    if (!t) return '';
    const d = now - t;
    if (d < 90) return 'just now';
    if (d < 86400) return `${fmtSpan(d).split(' ')[0]} ago`;
    return new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`);

const baseName = (p) => (p ? String(p).split('/').pop() : '');
/** An upload's name as it was sent (the server adds a hash of its contents). */
const sourceName = (p) => baseName(p).replace(/-[0-9a-f]{10}(\.[^.]+)$/, '$1');

/** A take id from a file name: lower case, letters, digits, - and _. */
export const takeIdFrom = (file) => String(file || '')
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 63);

const titleOf = (id) => id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Extra arguments as a shell would split them (quotes kept together). */
const splitArgs = (text) => (String(text || '').match(/"[^"]*"|'[^']*'|\S+/g) || [])
    .map((a) => a.replace(/^(["'])(.*)\1$/, '$2'));

// What the page says when the route isn't there: a dev server started
// before the route existed (src/setupProxy.js is read once, at start) answers
// with the app's own index.html, 200 and all; the built site, with a 404.
const NO_ROUTE = 'This dev server has no pipeline route: restart npm start (it reads src/setupProxy.js only when it starts). The published site has no pipeline.';
const NO_SERVER = 'The dev server isn’t answering (npm start).';

async function api(path, opts = {}) {
    let r;
    try {
        r = await fetch(`${PIPELINE_API}${path}`, { cache: 'no-store', ...opts });
    } catch (e) {
        throw new Error(NO_SERVER);
    }
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('json')) throw new Error(NO_ROUTE);
    const body = await r.json();
    if (!r.ok) throw new Error(body?.error || `${r.status} ${r.statusText}`);
    return body;
}

/** POST a file to the uploads, reporting progress (0..1); its stored path back. */
function uploadFile(file, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${PIPELINE_API}/upload?name=${encodeURIComponent(file.name)}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
            let body = null;
            try { body = JSON.parse(xhr.responseText); } catch (e) { /* not JSON */ }
            if (xhr.status === 200 && body?.path) resolve(body);
            else reject(new Error(body?.error || (body === null ? NO_ROUTE : `upload failed (${xhr.status})`)));
        };
        xhr.onerror = () => reject(new Error('upload failed: the dev server did not answer'));
        xhr.send(file);
    });
}

// ---- the new-take form ----------------------------------------------------------------

function DropZone({
    file, accept, icon: Icon, empty, onFiles, onClear, info,
}) {
    const input = useRef(null);
    const [over, setOver] = useState(false);
    return (
        <div
            className={`${s.plDrop} ${over ? s.plDropOver : ''} ${file ? s.plDropFull : ''}`}
            onClick={() => input.current.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(Array.from(e.dataTransfer.files)); }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.current.click(); } }}
        >
            <Icon size={16} className={s.plDropIcon} />
            {file ? (
                <span className={s.plDropText}>
                    <span className={s.plDropName}>{file.name}</span>
                    <span className={s.plDropMeta}>{[fmtBytes(file.size), info].filter(Boolean).join(' · ')}</span>
                </span>
            ) : (
                <span className={s.plDropText}>
                    <span>{empty}</span>
                    <span className={s.plDropMeta}>Drop it here, or click to choose</span>
                </span>
            )}
            {file && (
                <button type="button" className={s.olToggle} title="Remove" onClick={(e) => { e.stopPropagation(); onClear(); }}>
                    <X size={13} />
                </button>
            )}
            <input
                ref={input}
                type="file"
                accept={accept}
                multiple
                style={{ display: 'none' }}
                onChange={(e) => { onFiles(Array.from(e.target.files)); e.target.value = ''; }}
            />
        </div>
    );
}

function Field({ label, children, note }) {
    return (
        <label className={s.plField}>
            <span className={s.plFieldLabel}>{label}</span>
            <span className={s.plFieldBody}>{children}</span>
            {note && <span className={s.plFieldNote}>{note}</span>}
        </label>
    );
}

function Toggle({ on, onChange, label, title }) {
    return (
        <button type="button" className={s.plToggle} title={title} aria-pressed={on} onClick={() => onChange(!on)}>
            <span className={`${s.check} ${on ? s.checkOn : ''}`} />
            <span>{label}</span>
        </button>
    );
}

const EMPTY_FORM = {
    video: null, glb: null, name: '', named: false, label: '', focal: '', still: false, encoder: 'vits', zoom: false, interior: false, extra: '',
};

function NewTake({ takes, live, onQueued }) {
    const [kind, setKind] = useState('depth');
    const [f, setF] = useState(EMPTY_FORM);
    const [videoInfo, setVideoInfo] = useState(null);
    const [sending, setSending] = useState(null); // { what, fraction }
    const [error, setError] = useState(null);
    const set = (patch) => setF((x) => ({ ...x, ...patch }));

    // The footage's size and length, read from the file itself.
    const videoUrl = useMemo(() => (f.video ? URL.createObjectURL(f.video) : null), [f.video]);
    useEffect(() => () => { if (videoUrl) URL.revokeObjectURL(videoUrl); }, [videoUrl]);
    useEffect(() => setVideoInfo(null), [videoUrl]);

    const takeFiles = (files) => {
        setError(null);
        const video = files.find((x) => VIDEO_EXT.test(x.name));
        const glb = files.find((x) => GLB_EXT.test(x.name));
        const other = files.find((x) => !VIDEO_EXT.test(x.name) && !GLB_EXT.test(x.name));
        if (other && !video && !glb) { setError(`${other.name} is not a video or a .glb`); return; }
        // A GLB dropped on a depth take means a scan take.
        if (glb && kind === 'depth') setKind('scan');
        setF((x) => {
            const next = { ...x };
            if (video) next.video = video;
            if (glb) next.glb = glb;
            if (!x.named && (video || glb)) next.name = takeIdFrom((video || glb).name);
            return next;
        });
    };

    const name = f.name.trim();
    const existing = takes.find((t) => t.id === name);
    const busy = live.find((r) => r.name === name);
    let nameProblem = null;
    let nameNote = null;
    if (name && !NAME_RE.test(name)) nameProblem = 'Lower case letters, digits, - and _ only';
    else if (existing && kind === 'depth' && existing.kind !== 'depth') nameProblem = `${existing.label} is a scan take; give this another name`;
    else if (busy) nameNote = `${name} is ${busy.state} already; this queues after it`;
    else if (existing) nameNote = `Replaces the published take ${existing.label}`;

    const ready = !sending && f.video && name && !nameProblem && (kind === 'depth' || f.glb);
    const focal = Number(f.focal);
    const focalBad = f.focal !== '' && !(focal > 0);

    const submit = async () => {
        if (!ready || focalBad) return;
        setError(null);
        const args = [];
        if (f.focal !== '') args.push('--focal', String(focal));
        if (kind === 'depth') {
            if (f.still) args.push('--still');
            if (f.encoder !== 'vits') args.push('--encoder', f.encoder);
        } else {
            if (f.zoom) args.push('--zoom');
            if (f.interior) args.push('--interior');
        }
        args.push(...splitArgs(f.extra));
        try {
            const files = [f.video, kind === 'scan' ? f.glb : null].filter(Boolean);
            const total = files.reduce((a, x) => a + x.size, 0);
            let before = 0;
            const stored = [];
            for (const file of files) {
                const start = before;
                // eslint-disable-next-line no-await-in-loop
                stored.push(await uploadFile(file, (p) => setSending({ what: file.name, fraction: (start + p * file.size) / total })));
                before += file.size;
            }
            setSending({ what: 'queueing', fraction: 1 });
            await api('/jobs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind, name, label: f.label.trim() || null, video: stored[0].path, glb: stored[1]?.path || null, args,
                }),
            });
            setF(EMPTY_FORM);
            onQueued();
        } catch (e) {
            setError(e.message);
        } finally {
            setSending(null);
        }
    };

    return (
        <section className={s.plForm} aria-label="New take">
            <div className={s.plHeading}>New take</div>
            <div className={`${s.seg} ${s.plKinds}`} role="group" aria-label="Kind of take">
                {[['depth', 'Depth take', 'A video alone: depth for every frame, the camera solved from the footage and the depth'],
                    ['scan', 'Scan take', 'A video and the GLB scanned of what it films: the camera solved against the scan']].map(([id, label, tip]) => (
                    <button key={id} type="button" title={tip} className={`${s.btn} ${kind === id ? s.btnOn : ''}`} onClick={() => setKind(id)}>
                        {label}
                    </button>
                ))}
            </div>
            <p className={s.hint}>
                {kind === 'depth'
                    ? 'For what can’t be scanned (a street, a person). Video Depth Anything estimates depth for every frame; the take draws the footage’s own pixels at that depth.'
                    : 'For an object or a room you scanned. The camera is located against the mesh frame by frame, so the scan sits on the footage.'}
            </p>

            <DropZone
                file={f.video}
                accept="video/*,.mov,.mp4,.m4v,.webm,.mkv"
                icon={FileVideo}
                empty="The video"
                info={videoInfo}
                onFiles={takeFiles}
                onClear={() => set({ video: null, ...(f.named ? {} : { name: f.glb ? takeIdFrom(f.glb.name) : '' }) })}
            />
            {videoUrl && (
                <video
                    className={s.plThumb}
                    src={videoUrl}
                    muted
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (v.videoWidth) setVideoInfo(`${v.videoWidth}×${v.videoHeight} · ${v.duration.toFixed(1)} s`);
                        v.currentTime = Math.min(0.5, v.duration / 2 || 0);
                    }}
                />
            )}
            {kind === 'scan' && (
                <DropZone
                    file={f.glb}
                    accept=".glb,model/gltf-binary"
                    icon={Box}
                    empty="The scan (.glb)"
                    onFiles={takeFiles}
                    onClear={() => set({ glb: null })}
                />
            )}

            <div className={s.plFields}>
                <Field label="Name" note={nameProblem || nameNote}>
                    <input
                        className={`${s.plInput} ${nameProblem ? s.sidBad : ''}`}
                        value={f.name}
                        placeholder="from the video"
                        spellCheck={false}
                        onChange={(e) => set({ name: e.target.value.toLowerCase(), named: true })}
                    />
                </Field>
                <Field label="Label">
                    <input
                        className={s.plInput}
                        value={f.label}
                        placeholder={name ? titleOf(name) : 'in the take list'}
                        onChange={(e) => set({ label: e.target.value })}
                    />
                </Field>
                <Field
                    label="Focal"
                    note={focalBad ? 'A focal length in pixels' : null}
                >
                    <input
                        className={`${s.plInput} ${focalBad ? s.sidBad : ''}`}
                        value={f.focal}
                        inputMode="decimal"
                        placeholder={kind === 'depth' ? 'assumed: 0.8 × the long side' : 'found by a sweep'}
                        title={kind === 'depth'
                            ? 'In footage pixels. The model doesn’t know the lens; an iPhone 14 Pro’s main camera is 1536 at 1920 wide. Blank assumes a phone’s main camera.'
                            : 'In footage pixels. Blank sweeps for it while solving.'}
                        onChange={(e) => set({ focal: e.target.value.trim() })}
                    />
                </Field>
                {kind === 'depth' ? (
                    <>
                        <Field label="Camera">
                            <span className={s.seg}>
                                <button type="button" className={`${s.btn} ${!f.still ? s.btnOn : ''}`} title="Solve how the camera moved, from the footage and its depth" onClick={() => set({ still: false })}>Solve</button>
                                <button type="button" className={`${s.btn} ${f.still ? s.btnOn : ''}`} title="Keep the camera at the origin: each frame’s points in front of a camera that never moves" onClick={() => set({ still: true })}>Still</button>
                            </span>
                        </Field>
                        <Field label="Model" note={f.encoder !== 'vits' ? 'Sharper and slower; these weights are CC-BY-NC-4.0 (non-commercial)' : null}>
                            <select className={s.select} value={f.encoder} onChange={(e) => set({ encoder: e.target.value })}>
                                <option value="vits">Small (Apache-2.0)</option>
                                <option value="vitb">Base</option>
                                <option value="vitl">Large</option>
                            </select>
                        </Field>
                    </>
                ) : (
                    <Field label="Solve">
                        <span className={s.plToggles}>
                            <Toggle on={f.zoom} onChange={(v) => set({ zoom: v })} label="The lens zooms" title="Solve a focal per frame" />
                            <Toggle on={f.interior} onChange={(v) => set({ interior: v })} label="Filmed from inside" title="Filmed from inside the scan, e.g. a room" />
                        </span>
                    </Field>
                )}
                <Field label="More">
                    <input
                        className={s.plInput}
                        value={f.extra}
                        spellCheck={false}
                        placeholder={kind === 'depth' ? 'e.g. --relative --step 0.004' : 'e.g. --anchors 8 --views 400'}
                        title={`Further arguments for ${kind === 'depth' ? 'depth_take.py' : 'pipeline.py'}, as on its command line`}
                        onChange={(e) => set({ extra: e.target.value })}
                    />
                </Field>
            </div>

            {sending && (
                <>
                    <div className={s.progress}><div className={s.progressBar} style={{ width: `${(sending.fraction * 100).toFixed(1)}%` }} /></div>
                    <p className={s.hint}>{sending.what === 'queueing' ? 'Queueing…' : `Uploading ${sending.what}… ${Math.round(sending.fraction * 100)}%`}</p>
                </>
            )}
            {error && <p className={`${s.hint} ${s.plErr}`}>{error}</p>}
            <button
                type="button"
                className={`${s.btn} ${s.plGo} ${ready && !focalBad ? s.btnOn : ''}`}
                disabled={!ready || focalBad}
                onClick={submit}
            >
                <Upload size={13} />
                {live.length ? 'Upload and queue' : 'Upload and run'}
            </button>
            {!f.video && <p className={s.hint}>{kind === 'depth' ? 'A depth take needs a video.' : 'A scan take needs a video and its .glb.'}</p>}
            {f.video && kind === 'scan' && !f.glb && <p className={s.hint}>Now the scan it films (.glb).</p>}
        </section>
    );
}

// ---- runs -----------------------------------------------------------------------------

function FocalSpark({ series, total }) {
    if (!series || series.length < 2) return null;
    const fs = series.map((p) => p[1]);
    const lo = Math.min(...fs);
    const hi = Math.max(...fs);
    const pad = (hi - lo) * 0.1 || lo * 0.02;
    const W = 420;
    const H = 48;
    const X = (i) => (i / Math.max(1, total - 1)) * W;
    const Y = (v) => H - 4 - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * (H - 8);
    const d = series.map((p, k) => `${k ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(' ');
    return (
        <svg className={s.plSpark} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label="Focal through the take">
            <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

function Stats({ run }) {
    const items = [];
    if (run.solve) {
        const v = run.solve;
        const fs = v.focal_series;
        items.push(['solved', `${v.solved}/${v.total}`], ['median inliers', v.median_inliers ?? '–']);
        items.push(['focal', fs
            ? `${Math.round(Math.min(...fs.map((p) => p[1])))}–${Math.round(Math.max(...fs.map((p) => p[1])))} px`
            : (v.focal ? `${Math.round(v.focal)} px` : '–')]);
        items.push([v.refined ? 'refined' : 'not refined yet', null]);
    }
    if (run.depth) {
        const d = run.depth;
        if (d.raw) items.push(['depth', 'estimated, not packed']);
        else {
            items.push(['depth', `${d.frames} frames ${d.size}`], [d.quantity === 'depth' ? 'metric' : 'relative', null], ['pack', `${d.mb} MB`]);
            items.push(['focal', d.focal ? `${Math.round(d.focal)} px${d.focal_assumed ? ' (assumed)' : ''}` : '–']);
        }
    }
    if (run.track) {
        const k = run.track;
        items.push(['camera', k.solver === 'static' ? 'still' : `${k.solved}/${k.total} solved`]);
        if (k.travel_m != null) items.push(['travelled', `${Number(k.travel_m).toFixed(2)} m`]);
    }
    if (!items.length) return null;
    return (
        <>
            <div className={s.plStats}>
                {items.map(([k, v]) => (
                    <span key={k}>
                        <span className={s.plStatKey}>{k}</span>
                        {v != null && <b>{v}</b>}
                    </span>
                ))}
            </div>
            {run.solve?.focal_series && <FocalSpark series={run.solve.focal_series} total={run.solve.total} />}
        </>
    );
}

const STATE_LABEL = {
    running: 'running', queued: 'queued', done: 'done', failed: 'failed', stopped: 'stopped', cancelled: 'cancelled',
};

function StateTag({ state }) {
    return <span className={`${s.plState} ${s[`plState_${state}`] || ''}`}>{STATE_LABEL[state] || state}</span>;
}

function Stages({ run }) {
    const all = run.stages_all || run.stages || [];
    const inRun = new Set(run.stages || []);
    const done = new Set(run.stages_done || []);
    return (
        <div className={s.plStages}>
            {all.map((st) => {
                let cls = s.plStage;
                const cur = st === run.stage;
                if (!inRun.has(st)) cls += ` ${s.plStageOff}`;
                else if (run.state === 'done' || (done.has(st) && !cur)) cls += ` ${s.plStageDone}`;
                if (cur && run.state === 'running') cls += ` ${s.plStageCur}`;
                if (cur && run.state === 'failed') cls += ` ${s.plStageErr}`;
                if (cur && (run.state === 'stopped' || run.state === 'cancelled')) cls += ` ${s.plStageHalt}`;
                return <span key={st} className={cls}>{st}</span>;
            })}
        </div>
    );
}

function Actions({
    run, act, inProject, onAddTake,
}) {
    const resumeAt = run.stage || (run.stages || []).find((x) => !(run.stages_done || []).includes(x));
    return (
        <div className={s.plActions}>
            {run.state === 'running' && (
                <button type="button" className={s.btn} title="Stop it (what it has made so far is kept; resume picks it up from this stage)" onClick={() => act(run, 'stop')}>
                    <CircleStop size={13} />
                    Stop
                </button>
            )}
            {run.state === 'queued' && run.ours && (
                <button type="button" className={s.btn} title="Take it out of the queue" onClick={() => act(run, 'stop')}>
                    <X size={13} />
                    Cancel
                </button>
            )}
            {run.resumable && (
                <button type="button" className={s.btn} title={`Queue it again from ${resumeAt || 'the start'}, with the same files and options`} onClick={() => act(run, 'resume')}>
                    <RotateCcw size={13} />
                    {resumeAt ? `Resume from ${resumeAt}` : 'Run again'}
                </button>
            )}
            {run.published && (inProject ? (
                <span className={s.plDone}><Check size={13} /> In the project</span>
            ) : (
                <button type="button" className={`${s.btn} ${s.btnOn}`} title="Add the take to the open project, and go back to the editor" onClick={() => onAddTake(run.name)}>
                    <Plus size={13} />
                    Add to the project
                </button>
            ))}
        </div>
    );
}

function RunCard({
    run, now, act, inProject, onAddTake,
}) {
    const src = [run.video, run.glb].filter(Boolean).map(sourceName).join(' + ');
    const elapsed = run.started ? fmtSpan((run.ended || now) - run.started) : '';
    const p = run.progress;
    const lastLine = run.state === 'running' && run.log.length ? run.log[run.log.length - 1] : null;
    const media = (run.media || []).map((m) => `${PIPELINE_API}/media/${encodeURIComponent(run.id)}/${m}?v=${run.ended || run.updated || run.started}`);
    const queuedNote = run.state === 'queued'
        ? (run.ours ? `in the queue${run.queue_pos ? `, #${run.queue_pos}` : ''}; it starts when nothing else is running` : 'queued by a batch')
        : null;
    return (
        <article className={`${s.plCard} ${run.state === 'running' ? s.plCardLive : ''}`}>
            <header className={s.plCardHead}>
                <span className={s.plName}>{run.label && run.label !== run.name ? run.label : run.name}</span>
                <span className={s.plKind}>{run.kind === 'depth' ? 'depth' : 'scan'}</span>
                <StateTag state={run.state} />
                <span className={s.plMeta}>
                    {[src, elapsed, run.ended ? fmtAgo(run.ended, now) : ''].filter(Boolean).join(' · ')}
                </span>
            </header>
            <Stages run={run} />
            {p && (
                <>
                    {p.fraction != null && <div className={s.progress}><div className={s.progressBar} style={{ width: `${(p.fraction * 100).toFixed(1)}%` }} /></div>}
                    <div className={s.plNote}>{`${run.stage}: ${p.note}`}</div>
                </>
            )}
            {!p && lastLine && <div className={s.plNote}>{lastLine}</div>}
            {queuedNote && <div className={s.plNote}>{queuedNote}</div>}
            <Stats run={run} />
            {run.error && run.state !== 'done' && <pre className={`${s.plPre} ${s.plPreErr}`}>{run.error}</pre>}
            {media.length > 0 && (
                <div className={s.plMedia}>
                    {media.map((u) => (u.includes('.mp4')
                        ? <video key={u} src={u} controls muted loop playsInline preload="metadata" />
                        : <a key={u} href={u} target="_blank" rel="noreferrer"><img loading="lazy" src={u} alt={baseName(u.split('?')[0])} /></a>))}
                </div>
            )}
            {run.log.length > 0 && (
                <details className={s.plLog}>
                    <summary>
                        Log
                        <a href={`${PIPELINE_API}/log/${encodeURIComponent(run.id)}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>whole log</a>
                    </summary>
                    <pre className={s.plPre}>{run.log.join('\n')}</pre>
                </details>
            )}
            <Actions run={run} act={act} inProject={inProject} onAddTake={onAddTake} />
        </article>
    );
}

function RunRow({
    run, now, act, inProject, onAddTake,
}) {
    return (
        <div className={s.plRow}>
            <span className={s.plName}>{run.name}</span>
            <span className={s.plKind}>{run.kind === 'depth' ? 'depth' : 'scan'}</span>
            <StateTag state={run.state} />
            <span className={s.plMeta}>{[run.started ? fmtSpan((run.ended || now) - run.started) : '', fmtAgo(run.ended || run.started, now)].filter(Boolean).join(' · ')}</span>
            <Actions run={run} act={act} inProject={inProject} onAddTake={onAddTake} />
        </div>
    );
}

// ---- the page -------------------------------------------------------------------------

export default function Pipeline({
    takes, projectTakes, onAddTake, onEditor, onHome, onTakesChanged,
}) {
    const [status, setStatus] = useState(null);
    const [offline, setOffline] = useState(null);
    const [actError, setActError] = useState(null);
    const published = useRef(null);

    const poll = useCallback(async () => {
        try {
            const d = await api('/status');
            setStatus(d);
            setOffline(null);
            // A take newly published: the editor's take list learns of it.
            const now = new Set([...d.active, ...d.history].filter((r) => r.published).map((r) => r.id));
            if (published.current && [...now].some((id) => !published.current.has(id))) onTakesChanged();
            published.current = now;
        } catch (e) {
            setOffline(e.message);
        }
    }, [onTakesChanged]);

    useEffect(() => {
        poll();
        const id = setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
        return () => clearInterval(id);
    }, [poll]);

    const act = useCallback(async (run, action) => {
        setActError(null);
        try {
            await api(`/jobs/${encodeURIComponent(run.id)}/${action}`, { method: 'POST' });
        } catch (e) {
            setActError(`${run.name}: ${e.message}`);
        }
        poll();
    }, [poll]);

    const active = status?.active || [];
    const history = status?.history || [];
    const counts = active.reduce((a, r) => ({ ...a, [r.state]: (a[r.state] || 0) + 1 }), {});
    const now = status?.now || Date.now() / 1000;
    const summary = offline
        ? 'The pipeline isn’t reachable'
        : !status ? 'Loading…'
            : (['running', 'queued'].filter((k) => counts[k]).map((k) => `${counts[k]} ${k}`).join(' · ') || 'Nothing running');

    return (
        <div className={`${s.root} ${s.plRoot}`}>
            <header className={s.bar}>
                <Link
                    to="/"
                    className={s.home}
                    aria-label="Charles Miguel Henville, home"
                    onClick={(e) => { e.preventDefault(); onHome(); }}
                >
                    <span className={s.homeLogo}><Logo /></span>
                    <span className={s.title}>Compositor</span>
                </Link>
                <div className={s.seg} role="group" aria-label="Page">
                    <button type="button" className={s.btn} title="Back to the editor (the project is as you left it)" onClick={onEditor}>
                        <Clapperboard size={13} />
                        <span className={s.btnLabel}>Editor</span>
                    </button>
                    <button type="button" className={`${s.btn} ${s.btnOn}`} aria-current="page">
                        <Workflow size={13} />
                        <span className={s.btnLabel}>Pipeline</span>
                    </button>
                </div>
                <span className={s.spacer} />
                <span className={`${s.status} ${offline ? s.warn : ''}`}>{summary}</span>
            </header>

            <div className={s.plBody}>
                <NewTake takes={takes} live={active} onQueued={poll} />

                <section className={s.plRuns} aria-label="Runs">
                    {offline && (
                        <div className={s.warnBox}>
                            <p className={s.hint}>
                                {offline === NO_ROUTE || offline === NO_SERVER
                                    ? offline
                                    : `The pipeline server: ${offline}. See backend/vidtrack/work/_runs/pipeline_server.log.`}
                            </p>
                            <button type="button" className={s.btn} onClick={poll}>Retry</button>
                        </div>
                    )}
                    {actError && <p className={`${s.hint} ${s.plErr}`}>{actError}</p>}
                    <div className={s.plHeading}>Running and queued</div>
                    {status && !offline && !active.length && <p className={s.hint}>No take running. A new one starts here; runs from a terminal or batch.py show here too.</p>}
                    {active.map((r) => (
                        <RunCard key={r.id} run={r} now={now} act={act} inProject={projectTakes.has(r.name)} onAddTake={onAddTake} />
                    ))}
                    <div className={s.plHeading}>Earlier</div>
                    {status && !offline && !history.length && <p className={s.hint}>None in the last two weeks.</p>}
                    {history.map((r) => (r.full
                        ? <RunCard key={r.id} run={r} now={now} act={act} inProject={projectTakes.has(r.name)} onAddTake={onAddTake} />
                        : <RunRow key={r.id} run={r} now={now} act={act} inProject={projectTakes.has(r.name)} onAddTake={onAddTake} />))}
                </section>
            </div>
        </div>
    );
}
