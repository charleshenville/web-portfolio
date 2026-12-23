// A Bulb's or a Fractal tree's own panel: a look from its tool (the Bulbs
// or Fractalizer presets saved by the dev server, or a preset file), laid
// onto the object: its shape and look, with its reflections made the
// compositor's (the backdrop it reflected becomes the scene). Its place,
// spin, layer and links are kept. (A preset file opened from the
// compositor's Open adds a new one: model/studioPresets.js.) And back: the
// object's look as it is at the playhead (linked values as they are now)
// saved among the tool's presets, or downloaded as a preset file, with the
// tool's own room, lights and camera kept from the preset it replaces or
// was loaded from.

import React, { useRef, useState } from 'react';
import { useComp } from './context';
import { STUDIO_TOOLS as TOOLS } from '../model/studioPresets';
import { resolveObject } from '../model/resolve';
import styles from '../compositor.module.css';

export default function StudioPresetPanel({ obj }) {
    const comp = useComp();
    const tool = TOOLS[obj.type];
    const fileRef = useRef(null);
    const [list, setList] = useState(null);
    const [msg, setMsg] = useState('');
    const [name, setName] = useState(obj.name);
    // The preset last loaded here: what a save keeps of the tool's own (its room, lights, camera).
    const source = useRef(null);
    // Listed again whenever the window comes back (a preset just saved in the tool's tab shows).
    React.useEffect(() => {
        if (!tool) return undefined;
        let live = true;
        const refresh = () => tool.presets.list().then((l) => { if (live) setList(l); });
        refresh();
        window.addEventListener('focus', refresh);
        return () => { live = false; window.removeEventListener('focus', refresh); };
    }, [tool]);
    if (!tool) return null;
    const apply = (pr) => {
        comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, ...tool.toObject(pr.params) } }), true);
        setMsg(`Loaded ${pr.name}: its shape and look. Its place, spin and links are kept.`);
        setName(pr.name);
        source.current = pr;
    };
    // The look as it is now (linked parameters at the playhead), on `base`'s room, lights and camera.
    const lookNow = (base) => {
        const frame = comp.frameNow?.();
        return tool.toPreset(frame ? resolveObject(obj, frame) : obj.params, base?.params || null);
    };
    const presetName = () => name.trim() || obj.name || 'preset';
    const exists = !!list?.some((x) => x.name === presetName().replace(/[^a-zA-Z0-9 _.-]+/g, '-'));
    const save = async () => {
        try {
            // Replacing one keeps what the compositor has no say in from it.
            const base = exists ? await tool.presets.load(presetName()).catch(() => source.current) : source.current;
            const path = await tool.presets.save(presetName(), lookNow(base), base?.camera || null);
            setMsg(`Saved ${path}: in the ${tool.label} tool's presets now.`);
            setList(await tool.presets.list());
        } catch (err) { setMsg(err.message); }
    };
    const download = () => {
        const base = source.current;
        tool.presets.download(presetName(), lookNow(base), base?.camera || null);
        setMsg(`Downloaded ${presetName()}: open it in the ${tool.label} tool, or here.`);
    };

    return (
        <>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Look</span>
                <span style={{ gridColumn: '2 / 4', display: 'flex', gap: 6, alignItems: 'center' }}>
                    {list && list.length > 0 && (
                        <select
                            className={styles.select}
                            value=""
                            onChange={async (e) => {
                                const name = e.target.value;
                                if (!name) return;
                                try { apply(await tool.presets.load(name)); } catch (err) { setMsg(err.message); }
                            }}
                        >
                            <option value="">{`Load a ${tool.label} preset…`}</option>
                            {list.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
                        </select>
                    )}
                    <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>{list && list.length ? 'File…' : `Open a ${tool.label} preset…`}</button>
                </span>
            </div>
            <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    try { apply(await tool.presets.readFile(f)); } catch (err) { setMsg(err.message); }
                }}
            />
            <div className={styles.row}>
                <span className={styles.rowLabel}>Save look</span>
                <span style={{ gridColumn: '2 / 4', display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                        className={styles.num}
                        style={{ textAlign: 'left', minWidth: 0, flex: 1 }}
                        value={name}
                        placeholder="Preset name"
                        spellCheck={false}
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && list) save(); }}
                    />
                    {list && (
                        <button type="button" className={styles.btn} title={`Into the ${tool.label} tool's presets (the dev server's)${exists ? ', replacing the one of that name' : ''}`} onClick={save}>
                            {exists ? 'Replace' : 'Save'}
                        </button>
                    )}
                    <button type="button" className={styles.btn} title="As a preset file" onClick={download}>Download</button>
                </span>
            </div>
            {msg && <p className={styles.hint}>{msg}</p>}
            {!msg && list && !list.length && <p className={styles.hint}>{`Presets saved in the ${tool.label} tool are listed here. A downloaded one opens as a file, or drop it on the picture.`}</p>}
        </>
    );
}
