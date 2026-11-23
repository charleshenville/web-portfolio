// A Manifold's own panel: a look from the Manifolds tool (its saved
// presets), and its defining points, edited in the viewport through the
// corner handles: pick a strand (here, or by clicking it), then a marker;
// blue moves the whole strand. Moves to generated strands are kept on top
// of the generator (change the Form and they stay); hand-drawn strands are
// the object's own. The points' data is edits / hand / strandLook.

import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useComp } from './context';
import { ParamRow } from './Params';
import { ALL_POINTS } from '../model/spline';
import { restStrands, makeCache } from '../../manifolds/model/strands';
import { isHandle } from '../../manifolds/model/curves';
import {
    resetPoint, resetStrand, setStrandLook, strandLookOf, addHandStrand, removeHandStrand, addHandPoint, removeHandPoint, bake, parseId,
} from '../../manifolds/model/edits';
import { presetToObjectParams } from '../../manifolds/params';
import {
    listPresets, loadPreset, readPresetFile,
} from '../../manifolds/presets';
import styles from '../compositor.module.css';

function Field({ label, children }) {
    return (
        <div className={styles.row}>
            <span className={styles.rowLabel}>{label}</span>
            <span style={{ gridColumn: '2 / 4', display: 'flex', gap: 6, alignItems: 'center' }}>{children}</span>
        </div>
    );
}

// The strands as the generator and edits make them, per object (cached on its parameters).
const caches = new Map();
const strandsOf = (obj) => {
    if (!caches.has(obj.id)) caches.set(obj.id, makeCache());
    return restStrands(obj.params, caches.get(obj.id));
};

export default function ManifoldPanel({ obj }) {
    const comp = useComp();
    const fileRef = useRef(null);
    const [presets, setPresets] = useState(null);
    const [msg, setMsg] = useState('');
    React.useEffect(() => { listPresets().then(setPresets); }, []);
    const p = obj.params;
    const patch = (ch) => comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, ...(typeof ch === 'function' ? ch(o.params) : ch) } }), true);
    const applyPreset = (pr) => {
        patch(presetToObjectParams(pr.params));
        comp.setManifoldStrand(null);
        setMsg(`Loaded ${pr.name}: its form, look and points. Links on its parameters are kept.`);
    };

    const rest = strandsOf(obj);
    const editing = comp.cornerOn === obj.id;
    const strandId = editing ? comp.manifoldStrand : null;
    const strand = rest.find((s) => s.id === strandId) || null;
    const s = parseId(strandId);
    const look = strandLookOf(p, strandId);
    const point = strand && comp.cornerHandle < strand.points.length ? comp.cornerHandle : -1;
    const editCount = Object.values(p.edits || {}).reduce((a, e) => a + Object.keys(e).length, 0);

    const pick = (id) => { comp.setManifoldStrand(id); comp.setCornerHandle(ALL_POINTS); };
    const step = (d) => {
        if (!rest.length) return;
        const i = rest.findIndex((x) => x.id === strandId);
        pick(rest[((i < 0 ? (d > 0 ? -1 : 0) : i) + d + rest.length) % rest.length].id);
    };
    const startEditing = (on) => {
        comp.setCornerOn(on ? obj.id : null);
        if (on && !strand && rest.length) pick(rest[0].id);
    };

    return (
        <>
            <Field label="Look">
                {presets ? (
                    <select
                        className={styles.select}
                        value=""
                        onChange={async (e) => {
                            const name = e.target.value;
                            if (!name) return;
                            try { applyPreset(await loadPreset(name)); } catch (err) { setMsg(err.message); }
                        }}
                    >
                        <option value="">{presets.length ? 'Load a Manifolds preset…' : 'No presets saved yet'}</option>
                        {presets.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
                    </select>
                ) : (
                    <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Open a Manifolds preset…</button>
                )}
            </Field>
            <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    try { applyPreset(await readPresetFile(f)); } catch (err) { setMsg(err.message); }
                }}
            />
            {msg && <p className={styles.hint}>{msg}</p>}

            <ParamRow def={{ key: 'edit', label: 'Edit points', type: 'bool' }} value={editing} onChange={startEditing} />
            {editing && (
                <>
                    <div className={styles.row}>
                        <span className={styles.rowLabel}>Strand</span>
                        <span style={{
                            gridColumn: '2 / 4', display: 'grid', gridTemplateColumns: '24px 1fr 24px', gap: 6, alignItems: 'center',
                        }}
                        >
                            <button type="button" className={styles.btn} aria-label="Previous strand" onClick={() => step(-1)}><ChevronLeft size={12} /></button>
                            <span style={{ textAlign: 'center', fontSize: 11 }}>
                                {strand
                                    ? `${s.hand ? 'Hand-drawn' : 'Strand'} ${s.i + 1} of ${rest.length}${point >= 0 ? ` · point ${point + 1}${isHandle(p.curve, point) ? ' (handle)' : ''}` : ''}`
                                    : `${rest.length} strands: pick one`}
                            </span>
                            <button type="button" className={styles.btn} aria-label="Next strand" onClick={() => step(1)}><ChevronRight size={12} /></button>
                        </span>
                    </div>
                    <p className={styles.hint} style={{ margin: '2px 0 4px' }}>
                        Click the manifold to pick a strand, a marker to pick a point (orange: Bézier handles); blue moves the strand.
                    </p>
                    {strand && (
                        <>
                            <ParamRow
                                def={{
                                    key: 'width', label: 'Width ×', type: 'number', min: 0, max: 4, step: 0.01,
                                }}
                                value={look.width ?? 1}
                                onChange={(v) => patch((q) => setStrandLook(q, strandId, { width: v }))}
                            />
                            <div className={styles.wideRow}>
                                <button type="button" className={styles.btn} onClick={() => patch((q) => setStrandLook(q, strandId, { hidden: !look.hidden }))}>{look.hidden ? 'Show' : 'Hide'}</button>
                                {s.hand ? (
                                    <>
                                        <button type="button" className={styles.btn} onClick={() => patch((q) => addHandPoint(q, strandId, point))}>Add point</button>
                                        <button type="button" className={styles.btn} disabled={point < 0} onClick={() => patch((q) => removeHandPoint(q, strandId, point))}>Remove point</button>
                                        <button type="button" className={styles.btn} onClick={() => { patch((q) => removeHandStrand(q, strandId)); comp.setManifoldStrand(null); }}>Delete</button>
                                    </>
                                ) : (
                                    <>
                                        <button type="button" className={styles.btn} disabled={point < 0 || !p.edits?.[s.i]?.[point]} onClick={() => patch((q) => resetPoint(q, strandId, point))}>Reset point</button>
                                        <button type="button" className={styles.btn} disabled={!p.edits?.[s.i]} onClick={() => patch((q) => resetStrand(q, strandId))}>Reset strand</button>
                                    </>
                                )}
                                <button
                                    type="button"
                                    className={styles.btn}
                                    onClick={() => {
                                        const { patch: ch, id } = addHandStrand(p, strand.points);
                                        patch(ch);
                                        pick(id);
                                    }}
                                >
                                    Copy as hand-drawn
                                </button>
                            </div>
                        </>
                    )}
                    <div className={styles.wideRow}>
                        <button
                            type="button"
                            className={styles.btn}
                            onClick={() => {
                                const { patch: ch, id } = addHandStrand(p);
                                patch(ch);
                                pick(id);
                            }}
                        >
                            New strand
                        </button>
                        <button type="button" className={styles.btn} disabled={!p.count} title="Every generated strand becomes a hand-drawn one; the Form stops moving them" onClick={() => { patch(bake(p, rest)); comp.setManifoldStrand(null); }}>Bake</button>
                        <button type="button" className={styles.btn} disabled={!editCount} onClick={() => patch({ edits: {} })}>{`Reset all ${editCount || ''}`}</button>
                    </div>
                </>
            )}
        </>
    );
}
