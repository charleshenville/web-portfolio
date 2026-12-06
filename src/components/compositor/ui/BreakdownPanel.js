// A sample breakdown's settings (model/breakdown.js), in the inspector when
// its media or a clip of it is selected: what it plays, its originals (the
// rows), the matcher and its matches, and any of its files missing here.
// And the dialog that makes one, from a resample and its original.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    ChevronDown, ChevronRight, Eye, EyeOff, Trash2, Plus, Wand2, Lock, AlertTriangle,
} from 'lucide-react';
import { useComp } from './context';
import { NumberBox } from './Params';
import {
    sourceDuration, usesOf, withItem, bdId, colorAt, filesOf, DEFAULT_MATCH, BREAKDOWN_COLORS,
} from '../model/breakdown';
import { isMissing, onBreakdownLoad } from '../engine/breakdownAudio';
import styles from '../compositor.module.css';

const fmtS = (s) => (Number.isFinite(s) ? `${s.toFixed(s < 10 ? 3 : 2)}s` : '?');

/** A match's speed, where it isn't 1: ×0.87. */
const speedTag = (m) => {
    const r = (m.sourceEnd - m.sourceStart) / Math.max(1e-6, m.sampleEnd - m.sampleStart);
    return Math.abs(r - 1) > 0.005 ? ` · ×${r.toFixed(2)}` : '';
};

function Section({
    id, title, owner, children, hint, open: def = false, right = null,
}) {
    const comp = useComp();
    const key = `${owner}:bd:${id}`;
    const [open, setOpenState] = useState(() => comp.groupOpen(key) || def);
    const setOpen = (v) => { setOpenState(v); comp.setGroupOpen(key, v); };
    return (
        <div className={styles.group}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
                <button type="button" className={styles.groupHead} style={{ flex: 1 }} onClick={() => setOpen(!open)}>
                    {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    {title}
                </button>
                {right}
            </div>
            {open && (
                <div className={styles.groupBody}>
                    {hint && <p className={styles.hint}>{hint}</p>}
                    {children}
                </div>
            )}
        </div>
    );
}

function Row({ label, children }) {
    return (
        <div className={styles.row}>
            <span className={styles.rowLabel}>{label}</span>
            <span style={{ gridColumn: '2 / 4', display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>{children}</span>
        </div>
    );
}

/** A colour swatch that opens the colour picker. */
function Swatch({ color, onChange, size = 10 }) {
    return (
        <label style={{
            width: size, height: size, background: color, flex: 'none', cursor: 'pointer', position: 'relative', border: '1px solid rgba(255,255,255,0.25)',
        }}
        >
            <input type="color" value={color || '#ffffff'} onChange={(e) => onChange(e.target.value)} style={{ opacity: 0, position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'pointer' }} />
        </label>
    );
}

/** The matcher's progress, or what it last said. */
export function MatchStatus({ job, onCancel }) {
    if (!job) return null;
    if (job.status === 'running') {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ height: 4, background: 'rgba(255,255,255,0.1)' }}>
                    <div style={{ height: '100%', width: `${Math.round((job.progress || 0) * 100)}%`, background: 'var(--acc)', transition: 'width 0.3s' }} />
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className={styles.hint} style={{ margin: 0, flex: 1 }}>{job.message || 'Matching…'}</span>
                    {onCancel && <button type="button" className={styles.btn} onClick={onCancel}>Stop</button>}
                </div>
            </div>
        );
    }
    if (job.status === 'error') return <p className={`${styles.hint} ${styles.warn}`}>{job.error}</p>;
    if (job.message) return <p className={styles.hint}>{job.message}</p>;
    return null;
}

/** One match's numbers, to tweak what the matcher found. */
export function MatchEditor({ media, match }) {
    const comp = useComp();
    const bd = media.breakdown;
    const set = (patch, tag) => comp.updateBreakdown(media.id, (b) => withItem(b, 'matches', match.id, (m) => ({ ...m, ...patch, auto: false })), false, `bdm:${match.id}:${tag}`);
    const smp = bd.samples.find((s) => s.id === match.sample);
    const src = bd.sources.find((s) => s.id === match.source);
    const rate = (match.sourceEnd - match.sourceStart) / Math.max(1e-6, match.sampleEnd - match.sampleStart);
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0 6px 14px', borderLeft: `2px solid ${match.color || '#888'}` }}>
            <Row label="Sample from"><NumberBox value={match.sampleStart} step={0.001} onCommit={(v) => set({ sampleStart: Math.max(0, Math.min(v, match.sampleEnd - 0.005)) }, 'ss')} /></Row>
            <Row label="Sample to"><NumberBox value={match.sampleEnd} step={0.001} onCommit={(v) => set({ sampleEnd: Math.min(smp?.duration || v, Math.max(v, match.sampleStart + 0.005)) }, 'se')} /></Row>
            <Row label="Original">
                <select className={styles.select} value={match.source} onChange={(e) => set({ source: e.target.value }, 'src')}>
                    {bd.sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
            </Row>
            <Row label="Original from">
                <NumberBox
                    value={match.sourceStart}
                    step={0.001}
                    onCommit={(v) => {
                        // Moved, keeping its length.
                        const d = match.sourceEnd - match.sourceStart;
                        const a = Math.max(0, v);
                        set({ sourceStart: a, sourceEnd: a + d }, 'ys');
                    }}
                />
            </Row>
            <Row label="Original to"><NumberBox value={match.sourceEnd} step={0.001} onCommit={(v) => set({ sourceEnd: Math.min(sourceDuration(bd, src) || v, Math.max(v, match.sourceStart + 0.005)) }, 'ye')} /></Row>
            <Row label="Speed">
                <NumberBox
                    value={Math.round(rate * 1e4) / 1e4}
                    step={0.001}
                    onCommit={(v) => { if (v > 0.05) set({ sourceEnd: match.sourceStart + (match.sampleEnd - match.sampleStart) * v }, 'rate'); }}
                />
                <span className={styles.hint} style={{ margin: 0 }}>original seconds a second</span>
            </Row>
            <Row label="Pitched (st)"><NumberBox value={match.semitones || 0} step={0.5} onCommit={(v) => set({ semitones: Math.round(v * 100) / 100 }, 'st')} /></Row>
            <Row label="Colour">
                <span style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
                    {BREAKDOWN_COLORS.map((c) => (
                        <button
                            key={c}
                            type="button"
                            aria-label={`Colour ${c}`}
                            onClick={() => set({ color: c }, 'col')}
                            style={{ width: 12, height: 12, background: c, border: match.color === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)', padding: 0, cursor: 'pointer' }}
                        />
                    ))}
                </span>
            </Row>
            <div className={styles.wideRow}>
                {match.auto ? <span className={styles.hint} style={{ margin: 0 }}>{`Found by the matcher (${match.score ?? '?'}); editing keeps it when it runs again.`}</span>
                    : <span className={styles.hint} style={{ margin: 0 }}><Lock size={10} /> Kept when the matcher runs again.</span>}
                <button type="button" className={styles.btn} onClick={() => { comp.updateBreakdown(media.id, (b) => ({ ...b, matches: b.matches.filter((m) => m.id !== match.id) })); comp.setBdFocus(null); }}>
                    <Trash2 size={11} /> Delete
                </button>
            </div>
        </div>
    );
}

export default function BreakdownPanel({ media }) {
    const comp = useComp();
    const bd = media.breakdown;
    const owner = media.id;
    const fileRef = useRef(null);
    const findRef = useRef(null);
    const finding = useRef(null);
    const job = comp.breakdownJobs?.[media.id];
    const update = (fn, done = true, tag = null) => comp.updateBreakdown(media.id, fn, done, tag ? `bd:${media.id}:${tag}` : null);
    const setMatch = (patch) => update((b) => ({ ...b, match: { ...DEFAULT_MATCH, ...(b.match || {}), ...patch } }), false, 'match');
    const mp = { ...DEFAULT_MATCH, ...(bd.match || {}) };
    const originals = bd.sources;
    const uses = usesOf(bd);
    // Drawn again as its files load (or fail to).
    const [, setLoaded] = useState(0);
    useEffect(() => onBreakdownLoad(() => setLoaded((n) => n + 1)), []);
    const missing = filesOf(bd).filter((f) => isMissing(f.item.src));
    const useCount = useMemo(() => {
        const n = new Map();
        uses.forEach((u) => n.set(u.source, (n.get(u.source) || 0) + 1));
        return n;
    }, [uses]);
    const focus = comp.bdFocus?.mediaId === media.id ? comp.bdFocus.matchId : null;
    const sampleName = (id) => bd.samples.find((s) => s.id === id)?.name || '?';
    const sourceName = (id) => bd.sources.find((s) => s.id === id)?.name || '?';
    const running = job?.status === 'running';

    return (
        <>
            <div className={styles.groupBody} style={{ paddingTop: 4 }}>
                <p className={styles.hint} style={{ margin: 0 }}>{`A resample (${bd.samples.map((x) => x.name).join(', ')}) and its original${bd.sources.length === 1 ? '' : 's'}`}</p>
                {missing.map((f) => (
                    <div key={f.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                        <p className={`${styles.hint} ${styles.warn}`} style={{ margin: 0 }}>
                            <AlertTriangle size={11} style={{ verticalAlign: '-1px' }} />
                            {` ${f.list === 'samples' ? 'The resample' : 'The original'} “${f.item.name || f.item.src?.name || '?'}” isn't here${f.item.src?.type === 'upload' ? ' (it was added in another browser)' : ''}: it draws as a flat line and plays nothing until it's found.`}
                        </p>
                        <button type="button" className={styles.btn} onClick={() => { finding.current = f; findRef.current.click(); }}>{`Find ${f.item.src?.name || f.item.name || 'it'}…`}</button>
                    </div>
                ))}
                <input
                    ref={findRef}
                    type="file"
                    accept="audio/*,.wav,.mp3,.flac,.aif,.aiff,.m4a,.ogg"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                        const f = e.target.files[0];
                        e.target.value = '';
                        if (f && finding.current) comp.relinkBreakdownFile(media.id, finding.current.list, finding.current.id, f);
                    }}
                />
                <div className={styles.wideRow}>
                    <button
                        type="button"
                        className={`${styles.btn} ${styles.btnOn}`}
                        disabled={running || !originals.length}
                        title={originals.length ? 'Find where each sample comes from in the originals' : 'Add an original first'}
                        onClick={() => comp.matchBreakdown(media.id)}
                    >
                        <Wand2 size={12} /> Auto-match
                    </button>
                    <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}><Plus size={12} /> Original…</button>
                    {!comp.project.objects.some((o) => o.type === 'meter' && o.params.kind === 'breakdown' && (o.params.bdMedia === media.id || !o.params.bdMedia)) && comp.activeScene() && (
                        <button
                            type="button"
                            className={styles.btn}
                            title="A Sample breakdown visualizer of it, over the frame"
                            onClick={() => {
                                const obj = comp.addObject('frame:meter:breakdown', comp.activeScene());
                                if (obj) comp.setParam(obj.id, 'bdMedia', media.id, true);
                            }}
                        >
                            Show it
                        </button>
                    )}
                </div>
                <MatchStatus job={job} onCancel={() => comp.cancelMatch(media.id)} />
                <input
                    ref={fileRef}
                    type="file"
                    accept="audio/*,.wav,.mp3,.flac,.aif,.aiff,.m4a,.ogg"
                    multiple
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                        const files = Array.from(e.target.files);
                        e.target.value = '';
                        for (const f of files) {
                            // eslint-disable-next-line no-await-in-loop
                            await comp.addBreakdownSource(media.id, f);
                        }
                    }}
                />
            </div>

            <Section owner={owner} id="plays" title="Plays" open hint="Its clip on the timeline is its playhead: move, trim, slow or loop it there.">
                <Row label="Plays">
                    <select className={styles.select} value={bd.play} onChange={(e) => update((b) => ({ ...b, play: e.target.value }))}>
                        <option value="song">The resample</option>
                        <option value="source">An original, straight through</option>
                    </select>
                </Row>
                {bd.play === 'source' && (
                    <Row label="Original">
                        <select className={styles.select} value={bd.playSource || ''} onChange={(e) => update((b) => ({ ...b, playSource: e.target.value }))}>
                            {bd.sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                    </Row>
                )}
            </Section>

            <Section owner={owner} id="sources" title={`Originals (${bd.sources.filter((s) => s.show !== false).length} shown)`} open hint="Each is a row of the breakdown: its whole waveform, the parts sampled lit.">
                {bd.sources.map((s) => (
                    <div key={s.id} className={styles.row} style={{ gridTemplateColumns: 'auto minmax(0, 1fr) auto auto', gap: 6, alignItems: 'center' }}>
                        <Swatch color={s.color} onChange={(c) => update((b) => withItem(b, 'sources', s.id, (x) => ({ ...x, color: c })), false, `sc:${s.id}`)} />
                        <input
                            className={styles.insName}
                            style={{ fontSize: 11, padding: '1px 3px' }}
                            value={s.name}
                            title={s.src?.path || s.src?.name || ''}
                            onChange={(e) => update((b) => withItem(b, 'sources', s.id, (x) => ({ ...x, name: e.target.value })), false, `sn:${s.id}`)}
                            onBlur={comp.commit}
                        />
                        <span className={styles.olTag}>{`${fmtS(sourceDuration(bd, s))} · ${useCount.get(s.id) || 0}`}</span>
                        <span style={{ display: 'flex' }}>
                            <button type="button" className={`${styles.olToggle} ${s.show !== false ? styles.olToggleOn : ''}`} title={s.show !== false ? 'Shown: hide this row' : 'Hidden: show this row'} onClick={() => update((b) => withItem(b, 'sources', s.id, (x) => ({ ...x, show: x.show === false })))}>
                                {s.show !== false ? <Eye size={11} /> : <EyeOff size={11} />}
                            </button>
                            <button
                                type="button"
                                className={styles.olToggle}
                                title="Remove (and its matches)"
                                onClick={() => update((b) => ({ ...b, sources: b.sources.filter((x) => x.id !== s.id), matches: b.matches.filter((m) => m.source !== s.id) }))}
                            >
                                <Trash2 size={11} />
                            </button>
                        </span>
                    </div>
                ))}
            </Section>

            <Section owner={owner} id="matcher" title="Matching" hint="How hard the matcher looks. The resample is cut into chops (at its silences and onsets) and each is found in the originals. Resample: sped up and pitched together. Stretch: time changed, pitch kept (a chop stretched to a tempo).">
                <Row label="Semitones">
                    <NumberBox value={mp.semitones[0]} step={1} onCommit={(v) => setMatch({ semitones: [Math.min(0, Math.round(v)), mp.semitones[1]] })} />
                    <span className={styles.hint} style={{ margin: 0 }}>to</span>
                    <NumberBox value={mp.semitones[1]} step={1} onCommit={(v) => setMatch({ semitones: [mp.semitones[0], Math.max(0, Math.round(v))] })} />
                </Row>
                <Row label="Step (st)">
                    <select className={styles.select} value={mp.semitoneStep} onChange={(e) => setMatch({ semitoneStep: Number(e.target.value) })}>
                        <option value={1}>1</option>
                        <option value={0.5}>½</option>
                        <option value={0.25}>¼</option>
                    </select>
                </Row>
                <Row label="Pitch with">
                    <select className={styles.select} value={mp.linked ? 'speed' : 'alone'} onChange={(e) => setMatch({ linked: e.target.value === 'speed' })}>
                        <option value="speed">Speed (resample)</option>
                        <option value="alone">Nothing (pitch alone)</option>
                    </select>
                </Row>
                <Row label="Stretch">
                    <NumberBox value={mp.stretch[0]} step={0.01} onCommit={(v) => setMatch({ stretch: [Math.max(0.25, Math.min(1, v)), mp.stretch[1]] })} />
                    <span className={styles.hint} style={{ margin: 0 }}>to</span>
                    <NumberBox value={mp.stretch[1]} step={0.01} onCommit={(v) => setMatch({ stretch: [mp.stretch[0], Math.max(1, Math.min(4, v))] })} />
                </Row>
                <Row label="Same change">
                    <input type="checkbox" checked={mp.consensus !== false} onChange={() => setMatch({ consensus: mp.consensus === false })} />
                    <span className={styles.hint} style={{ margin: 0 }}>Chops all stretched / pitched alike, unless one clearly isn't</span>
                </Row>
                <Row label="Fit at least"><NumberBox value={mp.threshold} step={0.01} onCommit={(v) => setMatch({ threshold: Math.max(0.1, Math.min(0.99, v)) })} /></Row>
                <Row label="Sure by"><NumberBox value={mp.distinct} step={0.01} onCommit={(v) => setMatch({ distinct: Math.max(0.01, Math.min(0.5, v)) })} /></Row>
                <p className={styles.hint}>Sure by: how much better a chop must fit an original than the original played backwards (sound for sound as alike, but never the chop). Lower finds more, and more wrongly.</p>
                <Row label="Shortest (s)"><NumberBox value={mp.minLength} step={0.01} onCommit={(v) => setMatch({ minLength: Math.max(0.03, v) })} /></Row>
                <Row label="Exact starts">
                    <input type="checkbox" checked={mp.refine !== false} onChange={() => setMatch({ refine: mp.refine === false })} />
                    <span className={styles.hint} style={{ margin: 0 }}>Unchanged matches lined up to the sample</span>
                </Row>
            </Section>

            <Section
                owner={owner}
                id="matches"
                title={`Matches (${bd.matches.length})`}
                open
                hint="Which stretch of a sample is which stretch of an original. Edit one to fix what the matcher found (edited ones are kept when it runs again), or drag it in the timeline's breakdown lane."
                right={(
                    <button
                        type="button"
                        className={styles.olToggle}
                        title="Add a match by hand"
                        disabled={!originals.length || !bd.samples.length}
                        onClick={() => {
                            const smp = bd.samples[0];
                            const src = originals[0];
                            const d = Math.min(smp.duration || 1, src.duration || 1);
                            const m = {
                                id: bdId('mch'), sample: smp.id, source: src.id, sampleStart: 0, sampleEnd: d, sourceStart: 0, sourceEnd: d, color: colorAt(bd.matches.length), auto: false,
                            };
                            update((b) => ({ ...b, matches: [...b.matches, m] }));
                            comp.setBdFocus({ mediaId: media.id, matchId: m.id });
                        }}
                    >
                        <Plus size={12} />
                    </button>
                )}
            >
                {!bd.matches.length && <p className={styles.hint}>None yet. Add an original and press Auto-match, or add one by hand.</p>}
                {[...bd.matches].sort((a, b) => a.sampleStart - b.sampleStart).map((m) => (
                    <React.Fragment key={m.id}>
                        <div
                            className={`${styles.olRow} ${focus === m.id ? styles.olRowOn : ''}`}
                            style={{ '--depth': 0, cursor: 'pointer' }}
                            onClick={() => comp.setBdFocus(focus === m.id ? null : { mediaId: media.id, matchId: m.id })}
                            title={`${sampleName(m.sample)} ${fmtS(m.sampleStart)}–${fmtS(m.sampleEnd)} → ${sourceName(m.source)} ${fmtS(m.sourceStart)}–${fmtS(m.sourceEnd)}`}
                        >
                            <span className={styles.swatch} style={{ background: m.color || '#888' }} />
                            <span className={styles.olName}>{sourceName(m.source)}</span>
                            <span className={styles.olTag} style={{ color: m.auto && (m.lead ?? 1) < (mp.distinct || 0.1) ? 'var(--warn, #e8b03d)' : undefined }} title={m.auto ? `Fit ${m.score}${m.lead != null ? `, sure by ${m.lead}` : ''}` : 'Set by hand'}>
                                {`${fmtS(m.sampleStart)} → ${fmtS(m.sourceStart)}${m.semitones ? ` · ${m.semitones > 0 ? '+' : ''}${m.semitones}st` : ''}${speedTag(m)}${m.auto ? ` · ${m.score}` : ''}`}
                            </span>
                        </div>
                        {focus === m.id && <MatchEditor media={media} match={m} />}
                    </React.Fragment>
                ))}
            </Section>
        </>
    );
}

// ---- Making one ------------------------------------------------------------------------

/** Pick a resample and the original it was made from. */
export function PairDialog({ onClose }) {
    const comp = useComp();
    const [resample, setResample] = useState(null);
    const [original, setOriginal] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const pick = (set) => (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) set(f); };
    return (
        <div className={styles.modal} onClick={onClose}>
            <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                <h2 className={styles.dialogTitle}>Sample breakdown from a resample</h2>
                <p className={styles.hint}>The resample is what you made (chopped, pitched, rearranged); the original, the sound it was made from. Auto-match then finds which part of the resample is which part of the original.</p>
                <Row label="Resample">
                    <label className={styles.btn} style={{ cursor: 'pointer' }}>
                        {resample ? resample.name : 'Choose…'}
                        <input type="file" accept="audio/*" style={{ display: 'none' }} onChange={pick(setResample)} />
                    </label>
                </Row>
                <Row label="Original">
                    <label className={styles.btn} style={{ cursor: 'pointer' }}>
                        {original ? original.name : 'Choose…'}
                        <input type="file" accept="audio/*" style={{ display: 'none' }} onChange={pick(setOriginal)} />
                    </label>
                </Row>
                {error && <p className={`${styles.hint} ${styles.warn}`}>{error}</p>}
                <div className={styles.wideRow}>
                    <button
                        type="button"
                        className={`${styles.btn} ${styles.btnOn}`}
                        disabled={!resample || !original || busy}
                        onClick={async () => {
                            setBusy(true);
                            try {
                                const m = await comp.addPairBreakdown(resample, original);
                                onClose();
                                if (m) comp.matchBreakdown(m.id);
                            } catch (e) {
                                setError(e.message);
                                setBusy(false);
                            }
                        }}
                    >
                        {busy ? 'Reading…' : 'Make it, and match'}
                    </button>
                    <button type="button" className={styles.btn} onClick={onClose}>Cancel</button>
                </div>
            </div>
        </div>
    );
}
