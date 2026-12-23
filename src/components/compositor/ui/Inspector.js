// The inspector: whatever is selected, edited. Objects get their parameter
// groups (each control right-clickable for its link menu) and any custom
// editors their type needs; controllers, clips, tracks and media get theirs.

import React, { useState, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import {
    ChevronDown, ChevronRight, Copy, Trash2, ArrowUp, ArrowDown, Circle, Square, Scissors,
} from 'lucide-react';
import {
    OBJECT_TYPES, paramDefs, shownBy, TRACK_PARAMS, TRACK_GROUPS, AUDIO_TRACK_PARAMS,
} from '../model/schema';
import { stackOf } from '../model/stack';
import {
    CONTROLLER_TYPES, CONTROLLER_COLORS, controllerValue, switchAt, isSwitch, isCut, dependsOn, exprInput, exprRange, musicFor, TRACK_LISTENERS,
    isNumberInput, LOGIC_CMPS, LOGIC_TOL, withStates,
} from '../model/controllers';
import { LOOP_MODES, clipEnd, rateSemitones } from '../model/timeline';
import { linksTo } from '../model/project';
import { groupOf, groupsOf } from '../model/controllerGroups';
import { assignStates, kickCutTimes, gridCutTimes, mergeCuts } from '../model/cuts';
import { POSES, JOINTS } from '../../../lib/protagonist/poser';
import { SACKBOY_POSES, SACKBOY_JOINT_MENU } from '../../../lib/scanAssets/sackboy';
import { CAT_POSES, CAT_JOINT_MENU } from '../../../lib/scanAssets/headphoneCat/model';
import { bodyDims } from '../../../lib/protagonist/model';
import { specOf, MODEL_DEFAULTS } from '../../../lib/protagonist/poser';
import { mattesFor } from '../../../lib/scanAssets/roto';
import { CATEGORIES, DEFAULT_SCREEN } from '../../../lib/scanAssets/library';
import { fitCornersToMesh } from '../../../lib/scanAssets/props';
import RotoEditor from './Roto';
import MeshEditPanel from './MeshEdit';
import SceneGeometry, { LitAreaPanel } from './SceneGeometry';
import {
    LOOK_FIELDS, LOOK_DEFAULTS, LOOK_PARTS, isNeutralLook, normaliseLook,
} from '../../../lib/scanAssets/takeLooks';
import { PUBLIC_VIDEOS } from '../../../lib/scanAssets/screenVideo';
import { loadPicture, PICTURE_EXT, PICTURE_ACCEPT } from '../engine/pictures';
import { BACKDROP_EXT, BACKDROP_ACCEPT } from '../engine/backdrop';
import { MODEL_EXT, uploadName } from '../engine/modelFormats';
import { listPresets, loadPreset, readPresetFile } from '../../quadtree/presets';
import { presetToParams } from '../../quadtree/fxParams';
import { ParamRow, NumberBox, StatePicker } from './Params';
import { ScriptInspector, ScriptIdRow } from './Scripts';
import { gridOf, gridSnaps, onGridLine } from '../model/grid';
import {
    EquationEditor, SplineEditor, TextDynamic, CurveConvert, UsedVariables, VariableInspector, SplinePointList, PointOf,
} from './Maths';
import SoundSplineEditor from './SoundSpline';
import ManifoldPanel from './ManifoldPanel';
import StudioPresetPanel from './StudioPresetPanel';
import { GlyphSource, GlyphList, GlyphDepth } from './GlyphPanel';
import GradePanel from './GradePanel';
import BreakdownPanel from './BreakdownPanel';
import { SOCIAL_UIS } from './SocialOverlay';
import EaseCurve from './EaseCurve';
import { paramsBezier } from '../model/easing';
import { variableLabel } from '../model/globals';
import { useComp, useTick } from './context';
import { ICONS } from './Sidebar';
import Finder, { useFinding } from './Finder';
import styles from '../compositor.module.css';
import { projectTempo } from '../model/tempo';

/**
 * A collapsible group of controls. Every group starts collapsed; one opened
 * stays open for that object (`owner`) until it is closed, kept with the
 * project (see Compositor's groupOpen). `id` names it when its title changes.
 * A long one has a search of its own. While the whole panel is searched they
 * are all open, and a click on a title ends the search there.
 */
const LONG = 7;
function Group({
    title, id, owner, children, hint,
}) {
    const comp = useComp();
    const key = `${owner || 'any'}:${id || title}`;
    const [open, setOpenState] = useState(() => comp.groupOpen(key));
    const setOpen = (v) => { setOpenState(v); comp.setGroupOpen(key, v); };
    const finding = useFinding();
    const ref = useRef(null);
    const [long, setLong] = useState(false);
    const shown = open || !!finding;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useLayoutEffect(() => {
        // (Its own search hides rows; it doesn't take them out, so this holds still.)
        const n = shown && !finding ? ref.current.querySelectorAll(`.${styles.row} > .${styles.rowLabel}`).length : 0;
        if (n && (n >= LONG) !== long) setLong(n >= LONG);
        // (After every draw: its rows come and go with its settings.)
    });
    const click = () => {
        if (!finding) { setOpen(!open); return; }
        setOpen(true);
        finding.leave();
        requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'nearest' }));
    };
    const inside = (
        <>
            {hint && <p className={styles.hint}>{hint}</p>}
            {children}
        </>
    );
    return (
        <div ref={ref} className={styles.group}>
            <button type="button" className={styles.groupHead} title={finding ? 'Open this group and leave the search' : undefined} onClick={click}>
                {shown ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                {title}
            </button>
            {shown && (
                <div className={styles.groupBody}>
                    <Finder off={!long || !!finding} placeholder={`Search ${String(title).toLowerCase()}`}>{inside}</Finder>
                </div>
            )}
        </div>
    );
}

function Field({ label, children }) {
    return (
        <div className={styles.row}>
            <span className={styles.rowLabel}>{label}</span>
            <span style={{ gridColumn: '2 / 4', display: 'flex', gap: 6, alignItems: 'center' }}>{children}</span>
        </div>
    );
}

// ---- Custom editors -----------------------------------------------------------

function CameraPath({ obj }) {
    const comp = useComp();
    const path = obj.extra?.path || [];
    const recording = comp.recordingId === obj.id;
    const span = path.length ? `${path[0].t.toFixed(2)}s – ${path[path.length - 1].t.toFixed(2)}s` : 'none';
    return (
        <>
            <p className={styles.hint}>Fly the orbit camera while playing to record its path (WASD, Q/E, shift).</p>
            <Field label="Recorded">{`${path.length} samples · ${span}`}</Field>
            <div className={styles.wideRow}>
                <button type="button" className={`${styles.btn} ${recording ? styles.btnRecOn : styles.btnRec}`} onClick={() => comp.toggleRecord(obj.id)}>
                    {recording ? <Square size={11} /> : <Circle size={11} />}
                    {recording ? 'Stop' : 'Record path'}
                </button>
                <button type="button" className={styles.btn} disabled={!path.length} onClick={() => comp.updateObject(obj.id, (o) => ({ ...o, extra: { ...o.extra, path: [] } }), true)}>
                    Clear
                </button>
            </div>
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => comp.cameraFromView(obj.id)}>Place at view</button>
                <button type="button" className={styles.btn} onClick={() => comp.viewFromCamera(obj.id)}>Look through</button>
            </div>
        </>
    );
}

function PoseEditor({ obj }) {
    const comp = useComp();
    // Sackboy's and the cat's presets need nothing of the model; the protagonist's need his proportions.
    const own = { sackboy: [SACKBOY_JOINT_MENU, SACKBOY_POSES], cat: [CAT_JOINT_MENU, CAT_POSES] }[obj.type];
    const joints = own ? own[0] : JOINTS;
    const [joint, setJoint] = useState(joints[0][0]);
    const pose = obj.extra?.pose || {};
    const angles = pose[joint] || [0, 0, 0];
    const presets = own ? own[1] : POSES;
    const applyPreset = (id) => comp.updateObject(obj.id, (o) => {
        if (own) {
            const made = presets[id].make();
            // A preset of his top half leaves the rest of his pose as it was.
            const only = presets[id].only;
            const pose = only ? { ...(o.extra?.pose || {}), ...Object.fromEntries(only.map((j) => [j, made.pose[j]])) } : made.pose;
            return { ...o, params: { ...o.params, ...made.op }, extra: { ...o.extra, pose } };
        }
        const made = POSES[id].make(bodyDims(specOf({ ...MODEL_DEFAULTS, ...o.params }).body));
        return { ...o, params: { ...o.params, ...made.op }, extra: { ...o.extra, pose: made.pose } };
    }, true);
    const setAngle = (i) => (v) => comp.updateObject(obj.id, (o) => {
        const cur = [...((o.extra?.pose || {})[joint] || [0, 0, 0])];
        cur[i] = v;
        return { ...o, extra: { ...o.extra, pose: { ...(o.extra?.pose || {}), [joint]: cur } } };
    }, false, `pose:${obj.id}:${joint}:${i}`);
    return (
        <>
            <div className={styles.wideRow}>
                {Object.entries(presets).map(([id, p]) => (
                    <button key={id} type="button" className={styles.btn} onClick={() => applyPreset(id)}>{p.name}</button>
                ))}
            </div>
            <div className={styles.row} style={{ marginTop: 8 }}>
                <span className={styles.rowLabel}>Joint</span>
                <select className={styles.select} value={joint} onChange={(e) => setJoint(e.target.value)}>
                    {joints.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
            </div>
            {['Pitch (X)', 'Yaw (Y)', 'Roll (Z)'].map((label, i) => (
                <ParamRow
                    key={label}
                    def={{ key: `j${i}`, label, type: 'number', min: -180, max: 180, step: 0.5, def: 0 }}
                    value={angles[i]}
                    onChange={setAngle(i)}
                    onCommit={comp.commit}
                />
            ))}
        </>
    );
}

function ScreenSource({ obj }) {
    const comp = useComp();
    const fileRef = useRef(null);
    return (
        <>
            <Field label="Video">
                <select className={styles.select} value={obj.params.video || ''} onChange={(e) => comp.setParam(obj.id, 'video', e.target.value || null, true)}>
                    <option value="">None</option>
                    {[['scan', 'Takes'], ['depth', 'Depth takes']].map(([kind, title]) => {
                        const list = comp.takes.filter((t) => t.kind === kind);
                        return list.length ? (
                            <optgroup key={kind} label={title}>
                                {list.map((t) => <option key={t.id} value={`take:${t.id}`}>{t.label}</option>)}
                            </optgroup>
                        ) : null;
                    })}
                    <optgroup label="Bundled video">
                        {PUBLIC_VIDEOS.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </optgroup>
                    {comp.uploads.some((u) => !PICTURE_EXT.test(u.name)) && (
                        <optgroup label="Uploads">
                            {comp.uploads.filter((u) => !PICTURE_EXT.test(u.name)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </optgroup>
                    )}
                </select>
            </Field>
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Upload video…</button>
            </div>
            <input
                ref={fileRef}
                type="file"
                accept="video/*"
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files[0];
                    e.target.value = '';
                    if (f) comp.setParam(obj.id, 'video', await comp.uploadScreenVideo(f), true);
                }}
            />
        </>
    );
}

/**
 * The box an Image's picture fills, reshaped to the picture's proportions:
 * its height kept, its width made to match, about its middle (in the frame,
 * by the output's shape). Null when the picture isn't loaded.
 */
function fitBoxToPicture(obj, pic, output) {
    if (!pic?.ready || !pic.width || !pic.height) return null;
    const aspect = pic.width / pic.height;
    const p = obj.params;
    if (p.space === 'frame') {
        const W = output?.width || 1440;
        const H = output?.height || 1080;
        return { frameW: Math.round((p.frameH ?? 0.3) * aspect * (H / W) * 1e4) / 1e4 };
    }
    const c = p.corners;
    if (!c || c.length < 4) return null;
    const [tl, tr, br, bl] = c;
    const mid = [0, 1, 2].map((k) => (tl[k] + tr[k] + br[k] + bl[k]) / 4);
    const across = [0, 1, 2].map((k) => ((tr[k] - tl[k]) + (br[k] - bl[k])) / 2);
    const up = [0, 1, 2].map((k) => ((tl[k] - bl[k]) + (tr[k] - br[k])) / 2);
    const len = (v) => Math.hypot(v[0], v[1], v[2]) || 1e-9;
    const h = across.map((v) => (v / len(across)) * len(up) * aspect * 0.5);
    const v = up.map((x) => x * 0.5);
    const at = (a, b) => [0, 1, 2].map((k) => Math.round((mid[k] + h[k] * a + v[k] * b) * 1e4) / 1e4);
    return { corners: [at(-1, 1), at(1, 1), at(1, -1), at(-1, -1)] };
}

function ImageSource({ obj }) {
    const comp = useComp();
    const fileRef = useRef(null);
    const [, bump] = useState(0);
    const pic = loadPicture(obj.params.image);
    // Show its size (and frames) once it has loaded.
    React.useEffect(() => {
        if (!pic || pic.ready || pic.failed) return undefined;
        let live = true;
        pic.promise.then(() => { if (live) bump((n) => n + 1); });
        return () => { live = false; };
    }, [pic]);
    const fit = (id) => {
        const p = loadPicture(id);
        p?.promise.then(() => {
            const cur = comp.project.objects.find((o) => o.id === obj.id) || obj;
            const patch = fitBoxToPicture({ ...cur, params: { ...cur.params, image: id } }, p, comp.project.output);
            if (patch) Object.entries(patch).forEach(([k, v]) => comp.setParam(obj.id, k, v, true));
        });
    };
    const choose = (id) => {
        comp.setParam(obj.id, 'image', id || null, true);
        if (id) fit(id);
    };
    const pictures = comp.uploads.filter((u) => PICTURE_EXT.test(u.name));
    let info = null;
    if (pic?.failed) info = 'Couldn\u2019t read this picture (or it is no longer kept in this browser). Upload it again.';
    else if (pic && !pic.ready) info = 'Loading\u2026';
    else if (pic?.ready) info = `${pic.width} \u00d7 ${pic.height}${pic.animated ? ` · ${pic.frames.length} frames · ${pic.total.toFixed(2)} s` : ''}`;
    return (
        <>
            <Field label="Picture">
                <select className={styles.select} value={obj.params.image || ''} onChange={(e) => choose(e.target.value)}>
                    <option value="">None</option>
                    {obj.params.image && !pictures.some((u) => u.id === obj.params.image) && <option value={obj.params.image}>{obj.params.image.replace(/^upload:/, '').split('|')[0]}</option>}
                    {pictures.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
            </Field>
            {info && <p className={pic?.failed ? `${styles.hint} ${styles.warn}` : styles.hint}>{info}</p>}
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Upload picture…</button>
                {pic?.ready && <button type="button" className={styles.btn} onClick={() => fit(obj.params.image)}>Fit box to picture</button>}
            </div>
            <input
                ref={fileRef}
                type="file"
                accept={PICTURE_ACCEPT}
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files[0];
                    e.target.value = '';
                    if (f) choose(await comp.uploadScreenVideo(f));
                }}
            />
        </>
    );
}

/** A take's or stage's 360° Background picture (engine/backdrop.js): chosen from the uploads, or uploaded (a picture or an HDRI). */
function BackdropImage({ obj }) {
    const comp = useComp();
    const fileRef = useRef(null);
    const p = obj.params;
    if (p.bgMode !== 'env' || p.bgEnv !== 'image') return null;
    const choose = (id) => comp.setParam(obj.id, 'bgImage', id || null, true);
    const pictures = comp.uploads.filter((u) => BACKDROP_EXT.test(u.name));
    return (
        <>
            <Field label="Picture">
                <select className={styles.select} value={p.bgImage || ''} onChange={(e) => choose(e.target.value)}>
                    <option value="">None</option>
                    {p.bgImage && !pictures.some((u) => u.id === p.bgImage) && <option value={p.bgImage}>{p.bgImage.replace(/^upload:/, '').split('|')[0]}</option>}
                    {pictures.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
            </Field>
            <p className={styles.hint}>An equirectangular panorama (twice as wide as it is tall): a JPEG, PNG or WebP, or an HDRI (.hdr), kept in this browser with the project&apos;s other uploads.</p>
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Upload 360° picture or HDRI…</button>
            </div>
            <input
                ref={fileRef}
                type="file"
                accept={BACKDROP_ACCEPT}
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const f = e.target.files[0];
                    e.target.value = '';
                    if (f) choose(await comp.uploadScreenVideo(f));
                }}
            />
        </>
    );
}

/** An imported model's adapter, re-rendering as it loads (or fails). */
function useModelState(id) {
    const comp = useComp();
    const [, setKey] = useState('');
    useTick(() => {
        const m = comp.modelOf(id);
        const k = `${m?.status}|${m?.key}|${m?.info ? 1 : 0}`;
        setKey((was) => (was === k ? was : k));
    });
    return comp.modelOf(id);
}

/** An imported model's file: which, whether it has loaded, what is in it; another picked in its place. */
function ModelFile({ obj }) {
    const comp = useComp();
    const p = obj.params;
    const a = useModelState(obj.id);
    const models = comp.uploads.filter((u) => MODEL_EXT.test(u.name));
    const choose = (id) => comp.setParam(obj.id, 'src', id || null, true);
    const side = Object.keys(p.files || {});
    let note = 'No file yet: pick one, or upload one.';
    if (p.src && a) {
        if (a.status === 'loading') note = 'Loading…';
        else if (a.status === 'failed') note = `Could not open it: ${a.error}`;
        else if (a.info) {
            const { tris, meshes, clips } = a.info;
            note = `${tris.toLocaleString()} triangle${tris === 1 ? '' : 's'} in ${meshes} mesh${meshes === 1 ? '' : 'es'}${clips.length ? `, ${clips.length} animation${clips.length === 1 ? '' : 's'}` : ''}.`;
        }
    }
    return (
        <>
            <Field label="File">
                <select className={styles.select} value={p.src || ''} onChange={(e) => choose(e.target.value)}>
                    <option value="">None</option>
                    {p.src && !models.some((u) => u.id === p.src) && <option value={p.src}>{uploadName(p.src)}</option>}
                    {models.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
            </Field>
            <p className={styles.hint}>
                {note}
                {side.length ? ` With ${side.join(', ')}.` : ''}
            </p>
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} onClick={() => comp.pickModel({ replace: obj.id })}>Upload a model…</button>
            </div>
            <p className={styles.hint}>GLB or glTF, FBX, OBJ, STL, PLY, USDZ, Collada (.dae), 3MF or 3DS, kept in this browser with the project&apos;s other uploads. Pick the files it refers to with it (a glTF&apos;s .bin, an OBJ&apos;s .mtl, their textures).</p>
        </>
    );
}

/** Which of an imported model's animations plays. */
function ModelAnim({ obj }) {
    const comp = useComp();
    const a = useModelState(obj.id);
    const clips = a?.info?.clips || [];
    if (!clips.length) return <p className={styles.hint}>{a?.status === 'ready' ? 'This model has no animation.' : 'Its animations show once it has loaded.'}</p>;
    if (obj.params.animOn === false) return null;
    return (
        <Field label="Animation">
            <select className={styles.select} value={obj.params.anim || clips[0]} onChange={(e) => comp.setParam(obj.id, 'anim', e.target.value, true)}>
                {clips.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
        </Field>
    );
}

function WindowMatte({ obj }) {
    const comp = useComp();
    // A placed window holds to its own take's mattes; an effect's windows
    // (a Blob Tracker's) to whichever take is showing, so every take's are offered.
    const scenes = obj.sceneId ? comp.project.scenes.filter((s) => s.id === obj.sceneId) : comp.project.scenes;
    const takes = Array.from(new Set(scenes.map((s) => s.take).filter(Boolean)));
    const list = takes.flatMap((take) => mattesFor(take).map((m) => ({ ...m, label: takes.length > 1 ? `${take} · ${m.label || m.id}` : m.label })));
    if (!list.length) return <p className={styles.hint}>{obj.sceneId ? 'No mattes yet.' : 'No take has mattes yet.'} Make them under Roto in the Take.</p>;
    return (
        <>
            <Field label="Matte">
                <select className={styles.select} value={obj.params.matte || ''} onChange={(e) => comp.setParam(obj.id, 'matte', e.target.value, true)}>
                    <option value="">None</option>
                    {list.map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
                </select>
            </Field>
            {obj.params.matte && (
                <Field label="Keep">
                    <select className={styles.select} value={obj.params.matteMode} onChange={(e) => comp.setParam(obj.id, 'matteMode', e.target.value, true)}>
                        <option value="inside">Inside the object</option>
                        <option value="outside">Outside it</option>
                    </select>
                </Field>
            )}
        </>
    );
}

/**
 * Which picture a picture effect (a quad tree, a pixel sort) runs on: the
 * whole program, or one video track while it shows.
 */
function EffectTarget({ obj, paramKey = 'target' }) {
    const comp = useComp();
    const tracks = comp.project.tracks.filter((t) => t.kind === 'video');
    const target = obj.params[paramKey] || 'program';
    return (
        <Field label="Apply to">
            <select className={styles.select} value={target} onChange={(e) => comp.setParam(obj.id, paramKey, e.target.value, true)}>
                <option value="program">Whole program</option>
                {tracks.map((t) => <option key={t.id} value={t.id}>{`Track ${t.name}`}</option>)}
                {target !== 'program' && !tracks.some((t) => t.id === target) && <option value={target}>Missing track</option>}
            </select>
        </Field>
    );
}

/**
 * A quad tree's source and look: for the effect, which picture it runs on
 * (the whole program, or one video track while it shows); for both it and a
 * window, a Quad Trees preset to load. A preset's own seed is never used: the
 * picture here is the seed.
 */
function QuadTreePanel({ obj }) {
    const comp = useComp();
    const fileRef = useRef(null);
    const [presets, setPresets] = useState(null);
    const [msg, setMsg] = useState('');
    React.useEffect(() => { listPresets().then(setPresets); }, []);
    const apply = (pr, name) => {
        comp.updateObject(obj.id, (o) => ({
            ...o,
            params: { ...o.params, ...presetToParams(pr.settings), ...(o.type !== 'quadtree' ? { qt_on: true } : {}) },
        }), true);
        setMsg(`Loaded ${name}. Links on its parameters are kept.`);
    };
    return (
        <>
            {obj.type === 'quadtree' && <EffectTarget obj={obj} paramKey="qt_target" />}
            <Field label="Preset">
                {presets ? (
                    <select
                        className={styles.select}
                        value=""
                        onChange={async (e) => {
                            const name = e.target.value;
                            if (!name) return;
                            try { apply(await loadPreset(name), name); } catch (err) { setMsg(err.message); }
                        }}
                    >
                        <option value="">{presets.length ? 'Load…' : 'None saved yet'}</option>
                        {presets.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
                    </select>
                ) : (
                    <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Open preset…</button>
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
                    try { const pr = await readPresetFile(f); apply(pr, pr.name); } catch (err) { setMsg(err.message); }
                }}
            />
            {msg && <p className={styles.hint}>{msg}</p>}
        </>
    );
}

/** A row of handle picks for corner editing. */
function HandlePick({ labels }) {
    const comp = useComp();
    return (
        <div className={styles.seg5} style={{ gridTemplateColumns: `repeat(${labels.length}, 1fr)` }}>
            {labels.map(([i, label]) => (
                <button key={i} type="button" className={`${styles.btn} ${comp.cornerHandle === i ? styles.btnOn : ''}`} onClick={() => comp.setCornerHandle(i)}>
                    {label}
                </button>
            ))}
        </div>
    );
}

const QUAD_HANDLES = [[0, 'TL'], [1, 'TR'], [2, 'BR'], [3, 'BL'], [4, 'All']];

function WindowCorners() {
    return (
        <>
            <p className={styles.hint}>Click a marker to pick it; blue moves them all.</p>
            <HandlePick labels={QUAD_HANDLES} />
        </>
    );
}

function PulseShape({ obj }) {
    const comp = useComp();
    const mode = obj.params.pulseMode;
    const key = mode === 'plane' ? 'pulsePlane' : 'pulseLine';
    const editing = comp.cornerOn === obj.id;
    const place = (which) => {
        const pts = comp.pulsePreset(obj.sceneId, mode, which, obj.type);
        if (pts) comp.setParam(obj.id, key, pts, true);
    };
    // A plane or line has to exist before it can pulse from it.
    const missing = !obj.params[key];
    React.useEffect(() => {
        if (!missing) return undefined;
        const id = setTimeout(() => place(mode === 'plane' ? 'flat' : 'upright'), 50);
        return () => clearTimeout(id);
    });
    const presets = mode === 'plane'
        ? [['flat', 'Flat'], ['facing', 'Facing camera'], ['upright', 'Upright']]
        : [['upright', 'Upright'], ['across', 'Across frame'], ['into', 'Into frame']];
    return (
        <>
            <p className={styles.hint}>Set from the current camera.</p>
            <div className={styles.wideRow}>
                {presets.map(([id, label]) => <button key={id} type="button" className={styles.btn} onClick={() => place(id)}>{label}</button>)}
            </div>
            <ParamRow
                def={{ key: 'edit', label: 'Edit in viewport', type: 'bool' }}
                value={editing}
                onChange={(v) => comp.setCornerOn(v ? obj.id : null)}
            />
            {editing && <HandlePick labels={mode === 'plane' ? [[0, 'A'], [1, 'B'], [2, 'C'], [4, 'All']] : [[0, 'A'], [1, 'B'], [4, 'All']]} />}
        </>
    );
}

function LibraryPanel({ obj }) {
    const comp = useComp();
    const entry = comp.library.assets.find((a) => a.id === obj.params.assetId);
    const rec = comp.propModel(obj.id);
    const screen = entry ? { ...DEFAULT_SCREEN, ...(entry.screen || {}) } : null;
    const setEntry = (k, save = true) => (v) => comp.editAsset(entry.id, (a) => ({ ...a, [k]: v }), save);
    const setScreen = (k, save = true) => (v) => comp.editAsset(entry.id, (a) => ({ ...a, screen: { ...DEFAULT_SCREEN, ...a.screen, [k]: v } }), save);
    const editing = comp.cornerOn === obj.id;
    const note = {
        saving: 'Saving…',
        repo: 'Saved to src/data/scanAssetLibrary.json.',
        browser: 'Saved in this browser only (no dev server). Download the JSON and drop it over src/data/scanAssetLibrary.json to keep it.',
    }[comp.librarySaved];
    return (
        <>
            <Field label="Asset">
                <select className={styles.select} value={obj.params.assetId} onChange={(e) => comp.setParam(obj.id, 'assetId', e.target.value, true)}>
                    {!entry && <option value={obj.params.assetId}>{obj.params.assetId || 'None'}</option>}
                    {CATEGORIES.map((cat) => (
                        <optgroup key={cat.id} label={cat.name}>
                            {comp.library.assets.filter((a) => a.category === cat.id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </optgroup>
                    ))}
                </select>
            </Field>
            {screen && obj.params.assetId && (
                <>
                    <p className={styles.hint} style={{ marginTop: 8 }}>
                        {`Changes apply to every ${entry.name}.`}
                        {entry.credit ? ` ${entry.credit}.` : ''}
                    </p>
                    <Field label="Category">
                        <select className={styles.select} value={entry.category} onChange={(e) => setEntry('category')(e.target.value)}>
                            {CATEGORIES.map((cat) => <option key={cat.id} value={cat.id}>{cat.name}</option>)}
                        </select>
                    </Field>
                    <ParamRow
                        def={{ key: 'size', label: 'Size (m)', type: 'number', min: 0.02, max: 3, step: 0.005 }}
                        value={entry.size}
                        onChange={setEntry('size', false)}
                        onCommit={comp.saveLibraryNow}
                    />
                    {entry.category === 'screen' && (
                        <>
                            <ParamRow
                                def={{ key: 'edit', label: 'Edit screen corners', type: 'bool' }}
                                value={editing}
                                onChange={(v) => comp.setCornerOn(v ? obj.id : null)}
                            />
                            {editing && <HandlePick labels={QUAD_HANDLES} />}
                            {rec?.parts?.length > 0 && (
                                <Field label="Fit to part">
                                    <select
                                        className={styles.select}
                                        value=""
                                        onChange={(e) => {
                                            const part = rec.parts[parseInt(e.target.value, 10)];
                                            const corners = part && fitCornersToMesh(part.mesh, rec.norm);
                                            if (corners) setScreen('corners')(corners);
                                        }}
                                    >
                                        <option value="">Pick a part…</option>
                                        {rec.parts.map((pt, i) => (
                                            // eslint-disable-next-line react/no-array-index-key
                                            <option key={i} value={i}>{pt.name}{pt.material ? ` (${pt.material})` : ''}</option>
                                        ))}
                                    </select>
                                </Field>
                            )}
                            <ParamRow
                                def={{ key: 'lift', label: 'Lift off surface', type: 'number', min: 0, max: 0.05, step: 0.0001 }}
                                value={screen.lift}
                                onChange={setScreen('lift', false)}
                                onCommit={comp.saveLibraryNow}
                            />
                            <Field label="Default fit">
                                <select className={styles.select} value={screen.fit} onChange={(e) => setScreen('fit')(e.target.value)}>
                                    <option value="cover">Cover</option>
                                    <option value="contain">Contain</option>
                                    <option value="stretch">Stretch</option>
                                </select>
                            </Field>
                        </>
                    )}
                    <div className={styles.wideRow}>
                        <button type="button" className={styles.btn} onClick={comp.saveLibraryNow}>Save library</button>
                        <button type="button" className={styles.btn} onClick={comp.downloadLibrary}>Download .json</button>
                    </div>
                    {note && <p className={styles.hint} style={{ marginTop: 6 }}>{note}</p>}
                </>
            )}
        </>
    );
}

function ScanLook({ obj }) {
    const comp = useComp();
    const scene = comp.project.scenes.find((s) => s.id === obj.sceneId);
    const take = scene?.take;
    if (!take) return null;
    const look = normaliseLook(comp.looks[take]);
    const same = Object.keys(LOOK_DEFAULTS).every((k) => look.mesh[k] === look.points[k]);
    const note = {
        saving: 'Saving\u2026',
        repo: 'Saved to src/data/takeLooks.json.',
        browser: 'Saved in this browser only (no dev server to write the file).',
    }[comp.looksSaved];
    return (
        <>
            {LOOK_PARTS.map(([part, title]) => (
                <div key={part}>
                    <p className={styles.subTitle}>{title}</p>
                    {LOOK_FIELDS.map(([key, label, min, max, step]) => (
                        <ParamRow
                            key={key}
                            def={{ key, label, type: 'number', min, max, step, def: LOOK_DEFAULTS[key] }}
                            value={look[part][key]}
                            onChange={(v) => comp.setLook(take, { [part]: { [key]: v } })}
                            onCommit={comp.saveLooksNow}
                        />
                    ))}
                    <div className={styles.wideRow}>
                        <button type="button" className={styles.btn} disabled={isNeutralLook(look[part])} onClick={() => comp.setLook(take, { [part]: null }, true)}>Reset</button>
                        {part === 'points' && (
                            <button type="button" className={styles.btn} disabled={same} onClick={() => comp.setLook(take, { points: { ...look.mesh } }, true)}>Match the mesh</button>
                        )}
                    </div>
                </div>
            ))}
            {note && <p className={styles.hint} style={{ marginTop: 6 }}>{note}</p>}
        </>
    );
}

function RotoSection({ obj }) {
    const comp = useComp();
    const scene = comp.project.scenes.find((s) => s.id === obj.sceneId);
    const take = scene?.take;
    const rig = comp.rig(scene?.id);
    const track = rig?.track && !rig.track.unsolved ? rig.track : null;
    const [frame, setFrame] = useState(0);
    const frameRef = useRef(0);
    useTick((t) => {
        const f = comp.takeFrameAt(take, t);
        if (f != null && f !== frameRef.current) {
            frameRef.current = f;
            setFrame(f);
        }
    });
    const on = comp.roto.on && comp.roto.take === take;
    // Leaving the panel leaves Roto mode.
    const { setRoto } = comp;
    React.useEffect(() => () => setRoto((r) => (r.take === take ? { ...r, on: false } : r)), [take, setRoto]);
    if (!take) return null;
    const mattesOff = obj.params.mattesOn === false && !obj.links?.mattesOn && mattesFor(take).length > 0;
    return (
        <>
            {mattesOff && (
                <div className={styles.warnBox}>
                    <p className={styles.hint} style={{ margin: 0 }}>
                        Mattes are off for this take.
                    </p>
                    <button type="button" className={styles.btn} onClick={() => comp.setParam(obj.id, 'mattesOn', true, true)}>Turn on</button>
                </div>
            )}
        <RotoEditor
            take={take}
            info={track ? { fps: track.fps, frames: track.frame_count } : null}
            frame={frame}
            seekFrame={(f) => comp.seekTakeFrame(take, f)}
            active={on}
            setActive={(v) => setRoto((r) => ({ ...r, on: v, take }))}
            plain={comp.roto.plain}
            setPlain={(v) => setRoto((r) => ({ ...r, plain: v }))}
            mountEl={comp.stageEl}
            holdout={obj.extra?.matteHoldout || {}}
            // Asking for a holdout means wanting mattes at all.
            setHoldout={(id, v) => comp.updateObject(obj.id, (o) => ({
                ...o,
                params: v ? { ...o.params, mattesOn: true } : o.params,
                extra: { ...o.extra, matteHoldout: { ...(o.extra?.matteHoldout || {}), [id]: v } },
            }), true)}
            onWritten={() => comp.setStatus('Mattes written')}
        />
        </>
    );
}

/** A depth take's lens: what the pack says, and what the focal scale makes of it. */
function DepthLens({ obj }) {
    const comp = useComp();
    const rig = comp.rig(obj.sceneId);
    const intr = rig?.isDepth ? rig.track?.intrinsics : null;
    if (!intr) return <p className={styles.hint}>{rig?.status && rig.status !== 'ready' ? `Depth: ${rig.status}` : 'Loading the depth\u2026'}</p>;
    const k = Number.isFinite(obj.params.focalScale) ? obj.params.focalScale : 1;
    const fov = (f) => (2 * Math.atan(intr.height / (2 * f)) * 180) / Math.PI;
    const assumed = rig.meta?.intrinsics?.focal_assumed;
    return (
        <p className={styles.hint}>
            {`Published: ${Math.round(intr.fx)} px (${fov(intr.fy).toFixed(1)}\u00b0 high)${assumed ? ', assumed: the lens wasn\u2019t known' : ''}. Now: ${Math.round(intr.fx * k)} px, ${fov(intr.fy * k).toFixed(1)}\u00b0. `}
            {`${rig.meta.model}, ${rig.W}\u00d7${rig.H} a frame.`}
        </p>
    );
}

/** The depth range the Depth map takes on Auto, and a way to start a manual one from it. */
function DepthRange({ obj }) {
    const comp = useComp();
    const rig = comp.rig(obj.sceneId);
    if (!rig?.zRange) return null;
    const [near, far] = rig.zRange;
    const r = (v) => (v < 10 ? +v.toFixed(2) : +v.toFixed(1));
    return (
        <>
            <p className={styles.hint}>{`The take\u2019s own: ${r(near)} to ${r(far)} m (its typical nearest and farthest).`}</p>
            {obj.params.rangeAuto === false && (
                <div className={styles.wideRow}>
                    <button
                        type="button"
                        className={styles.btn}
                        onClick={() => comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, near: r(near), far: r(far) } }), true)}
                    >
                        Use the take&apos;s range
                    </button>
                </div>
            )}
        </>
    );
}

/**
 * A Sample breakdown visualizer's breakdown and its rows: each original
 * shown here or not (the breakdown's own hidden ones aren't offered), or
 * soloed (only the soloed show).
 */
function BreakdownRows({ obj }) {
    const comp = useComp();
    const p = obj.params;
    const all = comp.project.media.filter((m) => m.breakdown);
    const media = all.find((m) => m.id === p.bdMedia) || all[0];
    if (!media) return <p className={styles.hint}>No sample breakdown in the project yet: add one from Media (Sample breakdown).</p>;
    const bd = media.breakdown;
    const hide = new Set(Array.isArray(p.bdHide) ? p.bdHide : []);
    const solo = new Set(Array.isArray(p.bdSolo) ? p.bdSolo : []);
    const setList = (key, set) => comp.setParam(obj.id, key, [...set], true);
    return (
        <>
            <Field label="Breakdown">
                <select className={styles.select} value={media.id} onChange={(e) => comp.setParam(obj.id, 'bdMedia', e.target.value, true)}>
                    {all.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <button type="button" className={styles.btn} onClick={() => comp.select({ kind: 'media', id: media.id })}>Edit</button>
            </Field>
            {bd.sources.filter((s) => s.show !== false).map((s) => (
                <div key={s.id} className={styles.row} style={{ gridTemplateColumns: 'auto auto minmax(0, 1fr) auto', gap: 6, alignItems: 'center' }}>
                    <input
                        type="checkbox"
                        checked={!hide.has(s.id)}
                        title="Show this row here"
                        onChange={() => { const n = new Set(hide); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); setList('bdHide', n); }}
                    />
                    <span className={styles.swatch} style={{ background: s.color }} />
                    <span className={styles.olName} title={s.name} style={{ opacity: hide.has(s.id) ? 0.45 : 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</span>
                    <button
                        type="button"
                        className={`${styles.btn} ${solo.has(s.id) ? styles.btnOn : ''}`}
                        style={{ padding: '0 6px' }}
                        title="Isolate: show only the rows soloed"
                        onClick={() => { const n = new Set(solo); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); setList('bdSolo', n); }}
                    >
                        S
                    </button>
                </div>
            ))}
        </>
    );
}

const CUSTOM = {
    breakdownRows: BreakdownRows,
    depthLens: DepthLens,
    depthRange: DepthRange,
    cameraPath: CameraPath,
    pose: PoseEditor,
    screenSource: ScreenSource,
    imageSource: ImageSource,
    backdropImage: BackdropImage,
    modelFile: ModelFile,
    modelAnim: ModelAnim,
    windowMatte: WindowMatte,
    roto: RotoSection,
    meshEdit: MeshEditPanel,
    sceneGeometry: SceneGeometry,
    litArea: LitAreaPanel,
    scanLook: ScanLook,
    library: LibraryPanel,
    windowCorners: WindowCorners,
    pulseShape: PulseShape,
    quadTree: QuadTreePanel,
    effectTarget: EffectTarget,
    equation: EquationEditor,
    splinePoints: SplineEditor,
    splinePointList: SplinePointList,
    pointOf: PointOf,
    textDynamic: TextDynamic,
    curveConvert: CurveConvert,
    usedVariables: UsedVariables,
    soundSpline: SoundSplineEditor,
    manifoldPanel: ManifoldPanel,
    studioPreset: StudioPresetPanel,
    glyphSource: GlyphSource,
    glyphList: GlyphList,
    glyphDepth: GlyphDepth,
};

// ---- Objects ---------------------------------------------------------------------

function ObjectInspector({ obj }) {
    const comp = useComp();
    const type = OBJECT_TYPES[obj.type];
    const Icon = ICONS[obj.type] || Circle;
    const p = obj.params;
    const isScreen = obj.type === 'prop' && comp.library.assets.find((a) => a.id === p.assetId)?.category === 'screen';
    // In the layers (an effect, or a 2D object): moved up (in front, later) or down there.
    const inLayers = stackOf(comp.project).includes(obj.id);
    return (
        <>
            <div className={styles.insHead}>
                <span className={styles.olIcon}><Icon size={13} /></span>
                <input className={styles.insName} value={obj.name} onChange={(e) => comp.updateObject(obj.id, (o) => ({ ...o, name: e.target.value }), false, `name:${obj.id}`)} onBlur={comp.commit} />
                <span className={styles.insKind}>{type.label}</span>
                {inLayers && (
                    <>
                        <button type="button" className={styles.olToggle} title="Up the layers: in front, later in the chain (])" onClick={() => comp.restack(obj.id, { by: 1 })}><ArrowUp size={12} /></button>
                        <button type="button" className={styles.olToggle} title="Down the layers: behind, earlier in the chain ([)" onClick={() => comp.restack(obj.id, { by: -1 })}><ArrowDown size={12} /></button>
                    </>
                )}
                {!type.unique && (
                    <>
                        {!type.child && <button type="button" className={styles.olToggle} title="Duplicate" onClick={() => comp.duplicateObject(obj.id)}><Copy size={12} /></button>}
                        <button type="button" className={styles.olToggle} title={type.child ? 'Delete (and the point with it)' : 'Delete'} onClick={() => comp.removeObject(obj.id)}><Trash2 size={12} /></button>
                    </>
                )}
                {type.unique && type.removable && (
                    <button type="button" className={styles.olToggle} title={`Delete (Add brings a ${type.label} back)`} onClick={() => comp.removeObject(obj.id)}><Trash2 size={12} /></button>
                )}
            </div>
            <ScriptIdRow kind="objects" entity={obj} />
            {type.groups.map((g) => {
                if (g.screenOnly && !isScreen) return null;
                if (g.when && !g.when(p)) return null;
                if (g.panel === 'grade') {
                    return (
                        <Group key={`${obj.id}:${g.title}`} owner={obj.id} title={g.title} hint={g.hint}>
                            <GradePanel
                                defs={g.params}
                                values={p}
                                links={obj.links}
                                owner={obj.id}
                                patch={(ch, tag) => comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, ...ch } }), false, `pg:${obj.id}:${tag}`)}
                                setLink={(key, l) => comp.setLink(obj.id, key, l)}
                                commit={comp.commit}
                            />
                        </Group>
                    );
                }
                const params = (g.params || []).filter((d) => !d.when || d.when(p));
                const Custom = g.custom ? CUSTOM[g.custom] : null;
                if (!params.length && !Custom) return null;
                return (
                    <Group key={`${obj.id}:${g.title}`} owner={obj.id} title={g.title} hint={g.hint}>
                        {Custom && <Custom obj={obj} />}
                        {params.map((d) => (
                            <ParamRow
                                key={d.key}
                                def={d}
                                value={p[d.key] === undefined ? d.def : p[d.key]}
                                owner={obj.id}
                                link={obj.links?.[d.key]}
                                onChange={(v) => comp.setParam(obj.id, d.key, v)}
                                onLink={(l) => comp.setLink(obj.id, d.key, l)}
                                onCommit={comp.commit}
                            />
                        ))}
                    </Group>
                );
            })}
        </>
    );
}

// ---- Controllers -------------------------------------------------------------------

function Meter({ ctrl }) {
    const ref = useRef(null);
    useTick((t, frame) => {
        if (!ref.current || !frame) return;
        ref.current.style.width = `${Math.round(frame.value(ctrl.id) * 100)}%`;
    });
    return (
        <div className={styles.progress} style={{ height: 6 }}>
            <div ref={ref} className={styles.progressBar} style={{ background: ctrl.color, width: 0 }} />
        </div>
    );
}

function SwitchTools({ ctrl }) {
    const comp = useComp();
    const { project } = comp;
    const kicks = project.controllers.filter((c) => c.type === 'kick');
    const [src, setSrc] = useState(kicks[0]?.id || 'grid');
    const [every, setEvery] = useState(1);
    // The grid's tempo is the project's until one is typed here.
    const [ownBpm, setBpm] = useState(null);
    const bpm = ownBpm ?? projectTempo(project);
    const [beats, setBeats] = useState(1);
    const [offset, setOffset] = useState(0);
    const [order, setOrder] = useState('cycle');
    const [use, setUse] = useState(() => ctrl.states.map((_, i) => i));
    const [range, setRange] = useState('all');
    const setStates = (states) => comp.updateController(ctrl.id, (c) => ({
        ...c, states, cuts: c.cuts.map((x) => ({ ...x, s: Math.min(x.s, states.length - 1) })),
    }), true);
    const fill = () => {
        const end = comp.duration;
        const [t0, t1] = range === 'all' ? [0, end] : [comp.now(), end];
        let times;
        if (src === 'grid') times = gridCutTimes({ bpm, offset, beats, t0, t1 });
        else {
            const kick = project.controllers.find((c) => c.id === src);
            // What that kick hears: its track's own sound, or the mix.
            const music = musicFor(kick, comp.analysis);
            if (!kick || !music) { comp.setStatus('Fill from kicks needs a kick controller and audio on the timeline'); return; }
            times = kickCutTimes(kick, music, { every, t0, t1 });
        }
        const states = use.filter((i) => i < ctrl.states.length);
        const cuts = assignStates(times, states.length ? states : [0], order, ctrl.id.length * 7919);
        comp.updateController(ctrl.id, (c) => ({ ...c, cuts: mergeCuts(c, cuts, t0, t1, comp.newCutId) }), true);
        comp.setStatus(`${cuts.length} cuts`);
    };
    const now = switchAt(ctrl, comp.now());
    return (
        <>
            <Group owner={ctrl.id} id="states" title={ctrl.type === 'text' ? 'Texts' : 'States'}>
                {ctrl.type === 'text' && (
                    <p className={styles.hint}>Cut between texts in its lane. Show the current one with a text variable, as {'{{τ}}'}. A text can show values in turn: {'{{θ:1}}'}, or another text variable.</p>
                )}
                <Field label="Starts at">
                    <select
                        className={styles.select}
                        value={ctrl.cuts.find((c) => c.t <= 0)?.s ?? 0}
                        onChange={(e) => {
                            const st = Number(e.target.value);
                            comp.updateController(ctrl.id, (c) => {
                                // Shift every state after it by the same step, so the
                                // cuts downstream keep their pattern.
                                const n = c.states.length;
                                const old = c.cuts.find((k) => k.t <= 0)?.s ?? 0;
                                const d = st - old;
                                const cuts = c.cuts.some((k) => k.t <= 0) ? c.cuts : [{ id: comp.newCutId(), t: 0, s: 0 }, ...c.cuts];
                                return { ...c, cuts: cuts.map((k) => ({ ...k, s: (((k.s + d) % n) + n) % n })) };
                            }, true);
                        }}
                    >
                        {ctrl.states.map((nm, i) => <option key={i} value={i}>{nm}</option>)}
                    </select>
                </Field>
                {ctrl.states.map((s, i) => (
                    <div key={i} className={styles.row}>
                        <span className={styles.rowLabel}>{i === now ? '▶ ' : ''}{ctrl.type === 'text' ? 'Text' : 'State'} {i + 1}</span>
                        {ctrl.type === 'text' ? (
                            // A text's words can run over lines: Enter starts a new one (an input would drop them).
                            <textarea
                                className={styles.num}
                                style={{ textAlign: 'left', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.35 }}
                                rows={Math.max(1, String(s).split('\n').length)}
                                value={s}
                                onChange={(e) => setStates(ctrl.states.map((x, k) => (k === i ? e.target.value : x)))}
                            />
                        ) : (
                            <input
                                className={styles.num}
                                style={{ textAlign: 'left' }}
                                value={s}
                                onChange={(e) => setStates(ctrl.states.map((x, k) => (k === i ? e.target.value : x)))}
                            />
                        )}
                        <button type="button" className={styles.olToggle} disabled={ctrl.states.length <= 2} onClick={() => setStates(ctrl.states.filter((_, k) => k !== i))} title="Remove state">
                            <Trash2 size={11} />
                        </button>
                    </div>
                ))}
                <div className={styles.wideRow}>
                    <button type="button" className={styles.btn} onClick={() => setStates([...ctrl.states, ctrl.type === 'text' ? `Text ${ctrl.states.length + 1}` : String.fromCharCode(65 + ctrl.states.length)])}>{ctrl.type === 'text' ? 'Add text' : 'Add state'}</button>
                </div>
                <p className={styles.hint} style={{ marginTop: 8 }}>At the playhead: S for the next state, 1-9 for one.</p>
                <div className={styles.wideRow}>
                    {ctrl.states.map((s, i) => (
                        <button key={i} type="button" className={styles.btn} onClick={() => comp.cutSwitch(ctrl.id, i)}>
                            <Scissors size={11} /> {s}
                        </button>
                    ))}
                </div>
            </Group>
            <Group owner={ctrl.id} title="Auto-cut">
                <Field label="From">
                    <select className={styles.select} value={src} onChange={(e) => setSrc(e.target.value)}>
                        {kicks.map((k) => <option key={k.id} value={k.id}>Kicks · {k.name}</option>)}
                        <option value="grid">Tempo grid</option>
                    </select>
                </Field>
                {src === 'grid' ? (
                    <>
                        <Field label={ownBpm === null ? 'BPM (project)' : 'BPM'}><NumberBox value={bpm} step={0.001} onCommit={(v) => setBpm(v > 0 ? v : null)} /></Field>
                        <Field label="Every (beats)"><NumberBox value={beats} step={0.25} onCommit={setBeats} /></Field>
                        <Field label="Offset (s)"><NumberBox value={offset} step={0.001} onCommit={setOffset} /></Field>
                    </>
                ) : (
                    <Field label="Every Nth"><NumberBox value={every} step={1} onCommit={(v) => setEvery(Math.max(1, Math.round(v)))} /></Field>
                )}
                <Field label="Order">
                    <select className={styles.select} value={order} onChange={(e) => setOrder(e.target.value)}>
                        <option value="cycle">In turn</option>
                        <option value="shuffle">Shuffle</option>
                    </select>
                </Field>
                <Field label="States">
                    <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {ctrl.states.map((s, i) => (
                            <button key={i} type="button" className={`${styles.btn} ${use.includes(i) ? styles.btnOn : ''}`} style={{ height: 22 }} onClick={() => setUse(use.includes(i) ? use.filter((x) => x !== i) : [...use, i].sort((a, b) => a - b))}>
                                {s}
                            </button>
                        ))}
                    </span>
                </Field>
                <Field label="Range">
                    <select className={styles.select} value={range} onChange={(e) => setRange(e.target.value)}>
                        <option value="all">Whole timeline</option>
                        <option value="after">From the playhead on</option>
                    </select>
                </Field>
                <div className={styles.wideRow}>
                    <button type="button" className={styles.btn} onClick={fill}>Fill</button>
                    <button type="button" className={styles.btn} onClick={() => comp.updateController(ctrl.id, (c) => ({ ...c, cuts: [{ id: comp.newCutId(), t: 0, s: 0 }] }), true)}>Clear cuts</button>
                </div>
            </Group>
        </>
    );
}

function KeyTools({ ctrl }) {
    const comp = useComp();
    const [v, setV] = useState(1);
    return (
        <Group owner={ctrl.id} title="Keys">
            <p className={styles.hint}>Click the lane to add, drag to move, double-click to delete.</p>
            <ParamRow
                def={{ key: 'v', label: 'Value', type: 'number', min: 0, max: 1, step: 0.01 }}
                value={v}
                onChange={setV}
            />
            <div className={styles.wideRow}>
                <button
                    type="button"
                    className={styles.btn}
                    onClick={() => {
                        // On the tempo grid's line, exactly, when the playhead is on one and keys snap to it.
                        const g = gridOf(comp.project);
                        const now = comp.now();
                        comp.addKey(ctrl.id, (gridSnaps(g, 'keys') ? onGridLine(now, g) : null) ?? now, v);
                    }}
                >
                    Key at playhead
                </button>
                <button type="button" className={styles.btn} onClick={() => comp.updateController(ctrl.id, (c) => ({ ...c, keys: [] }), true)}>Clear</button>
            </div>
            <Field label="Keys">{ctrl.keys.length}</Field>
        </Group>
    );
}

const OP_WORD = { and: 'AND', or: 'OR', xor: 'XOR' };

/**
 * A Logic's inputs: each a Switch (or another Logic) in a state, or a number
 * signal (Keyframes, an Expression, an LFO, the music) compared with a
 * number; NOT flips any.
 */
function LogicTools({ ctrl }) {
    const comp = useComp();
    const all = comp.project.controllers;
    const lookup = (id) => all.find((c) => c.id === id);
    // Not itself, nor anything that already reads it: that would be a loop.
    const choices = all.filter((c) => (isSwitch(c) || isNumberInput(c)) && !dependsOn(c, ctrl.id, lookup));
    const groups = [
        ['Switches', choices.filter(isSwitch)],
        ['Keyframes', choices.filter((c) => c.type === 'keys')],
        ['Expressions', choices.filter((c) => c.type === 'expr')],
        ['LFOs and the music', choices.filter((c) => c.type === 'lfo' || c.type === 'kick' || c.type === 'band')],
    ].filter(([, list]) => list.length);
    const inputs = ctrl.inputs || [];
    const setInputs = (fn) => comp.updateController(ctrl.id, (c) => ({ ...c, inputs: fn(c.inputs || []) }), true);
    const setInput = (i, patch) => setInputs((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    const onState = (c) => Math.min(1, (c?.states?.length || 1) - 1);
    // What an input on `c` starts as: its On state, or above halfway.
    const fresh = (c) => (isNumberInput(c) ? { controller: c.id, cmp: 'gt', value: 0.5 } : { controller: c.id, state: onState(c) });
    const add = () => {
        const c = choices.find((o) => !inputs.some((x) => x.controller === o.id)) || choices[0];
        if (c) setInputs((list) => [...list, { ...fresh(c), not: false }]);
    };
    const word = OP_WORD[ctrl.params.op] || 'AND';
    return (
        <Group owner={ctrl.id} title="Inputs">
            <p className={styles.hint}>Each input is a Switch in a state, or a value (Keyframes, an Expression, an LFO, the music) compared with a number from 0 to 1; NOT flips it.</p>
            {inputs.map((inp, i) => {
                const c = lookup(inp.controller);
                const num = isNumberInput(c);
                const cmp = inp.cmp || 'gt';
                return (
                    // eslint-disable-next-line react/no-array-index-key
                    <React.Fragment key={i}>
                        {i > 0 && <div className={styles.logicOp}>{word}</div>}
                        <div className={styles.logicRow}>
                            <button
                                type="button"
                                className={`${styles.btn} ${inp.not ? styles.btnOn : ''}`}
                                aria-pressed={!!inp.not}
                                title="NOT: true when it is not in this state"
                                onClick={() => setInput(i, { not: !inp.not })}
                            >
                                NOT
                            </button>
                            <select
                                className={styles.select}
                                value={inp.controller}
                                onChange={(e) => {
                                    const n = lookup(e.target.value);
                                    // Same kind: keep the condition; else start afresh.
                                    if (isNumberInput(n) === num) setInput(i, { controller: n.id, ...(num ? {} : { state: onState(n) }) });
                                    else setInput(i, fresh(n));
                                }}
                            >
                                {!c && <option value={inp.controller}>(missing)</option>}
                                {c && !choices.includes(c) && <option value={c.id}>{c.name}</option>}
                                {groups.map(([label, list]) => <optgroup key={label} label={label}>{list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</optgroup>)}
                            </select>
                            {num ? (
                                <span style={{ display: 'flex', gap: 4, minWidth: 0 }}>
                                    <select
                                        className={styles.select}
                                        style={{ width: 44, flex: 'none' }}
                                        value={cmp}
                                        onChange={(e) => setInput(i, { cmp: e.target.value })}
                                        title="How its value compares with the number"
                                    >
                                        {LOGIC_CMPS.map(([k, sym]) => <option key={k} value={k}>{sym}</option>)}
                                    </select>
                                    <NumberBox value={Number.isFinite(inp.value) ? inp.value : 0.5} step={0.01} onCommit={(v) => setInput(i, { value: v })} />
                                </span>
                            ) : (
                                <StatePicker
                                    names={c?.states || []}
                                    value={inp}
                                    dflt={onState(c)}
                                    // Any of the states picked counts (click one to add or take it away).
                                    onChange={(list) => setInputs((all) => all.map((x, j) => (j === i ? withStates(x, list) : x)))}
                                />
                            )}
                            <button type="button" className={styles.olToggle} title="Remove input" onClick={() => setInputs((list) => list.filter((_, j) => j !== i))}><Trash2 size={12} /></button>
                        </div>
                        {num && (cmp === 'eq' || cmp === 'ne') && (
                            <div className={styles.logicRow}>
                                <span />
                                <span className={styles.rowLabel} title="= and ≠ count a value within this of the number as equal">Within ±</span>
                                <NumberBox value={Number.isFinite(inp.tol) ? inp.tol : LOGIC_TOL} step={0.001} onCommit={(v) => setInput(i, { tol: Math.max(0, v) })} />
                                <span />
                            </div>
                        )}
                    </React.Fragment>
                );
            })}
            <div className={styles.wideRow}>
                <button type="button" className={styles.btn} disabled={!choices.length} onClick={add}>Add input</button>
            </div>
            {!choices.length && <p className={styles.hint}>Make a Switch, Keyframes or an Expression first.</p>}
            {choices.length > 0 && inputs.length < 2 && <p className={styles.hint}>Needs two or more inputs.</p>}
        </Group>
    );
}

/**
 * An Expression's two inputs: each another controller (any kind, but none
 * that reads this one), or a constant. A switch input gives its On value in
 * the states it is set to (one or several) and its Off value otherwise (1
 * and 0 at first).
 */
/** What an Expression does with its inputs, and the range it can reach. */
function exprHint(ctrl, lookup) {
    const p = ctrl.params || {};
    if (p.clip !== false) return 'Combined as chosen above, then scaled, offset and clipped to 0\u20131.';
    const r = exprRange(ctrl, lookup);
    const fmt = (v) => String(Math.round(v * 1000) / 1000);
    const reach = r ? `it can reach ${fmt(r[0])} to ${fmt(r[1])}` : 'its range has no bound (B can be 0)';
    if (p.normalize) {
        return r && r[1] - r[0] > 1e-9
            ? `Combined as chosen above, then scaled and offset: ${reach}, stretched onto 0\u20131.`
            : `Combined as chosen above, then scaled and offset: ${reach}, so there is nothing to stretch and it is clipped to 0\u20131.`;
    }
    return `Combined as chosen above, then scaled and offset, and left unclipped: ${reach}. A link carries on past its two values in step.`;
}

function ExprTools({ ctrl }) {
    const comp = useComp();
    const all = comp.project.controllers;
    const lookup = (id) => all.find((c) => c.id === id);
    const choices = all.filter((c) => c.id !== ctrl.id && !dependsOn(c, ctrl.id, lookup));
    const inputs = [0, 1].map((i) => ctrl.inputs?.[i] || exprInput(null, i ? 1 : 0.5));
    const setInput = (i, patch, discrete = true) => comp.updateController(ctrl.id, (c) => {
        const list = [0, 1].map((j) => c.inputs?.[j] || inputs[j]);
        list[i] = { ...list[i], ...patch };
        return { ...c, inputs: list };
    }, discrete, discrete ? undefined : `ex:${ctrl.id}:${i}:${Object.keys(patch)[0]}`);
    const onState = (c) => Math.min(1, (c?.states?.length || 1) - 1);
    const num = (i, key, step = 0.01) => (
        <span onBlur={comp.commit} style={{ display: 'contents' }}>
            <NumberBox value={inputs[i][key]} step={step} onCommit={(v) => setInput(i, { [key]: v }, false)} />
        </span>
    );
    return (
        <Group owner={ctrl.id} title="Inputs">
            <p className={styles.hint}>{exprHint(ctrl, lookup)} A switch gives its On value in the state picked and its Off value otherwise.</p>
            {inputs.map((inp, i) => {
                const c = inp.controller ? lookup(inp.controller) : null;
                const sw = isSwitch(c);
                return (
                    // eslint-disable-next-line react/no-array-index-key
                    <React.Fragment key={i}>
                        <Field label={i ? 'B' : 'A'}>
                            <select
                                className={styles.select}
                                value={inp.controller || ''}
                                onChange={(e) => {
                                    const n = e.target.value ? lookup(e.target.value) : null;
                                    setInput(i, { controller: n ? n.id : null, ...(n && isSwitch(n) ? { state: onState(n) } : {}) });
                                }}
                            >
                                <option value="">Constant</option>
                                {inp.controller && !c && <option value={inp.controller}>(missing)</option>}
                                {c && !choices.includes(c) && <option value={c.id}>{c.name}</option>}
                                {choices.map((o) => <option key={o.id} value={o.id}>{`${o.name} \u00b7 ${CONTROLLER_TYPES[o.type]?.label || o.type}`}</option>)}
                            </select>
                            {!inp.controller && num(i, 'value')}
                        </Field>
                        {sw && (
                            <>
                                <Field label="On when">
                                    <StatePicker
                                        names={c.type === 'logic' ? ['Off', 'On'] : (c.states || [])}
                                        value={inp}
                                        dflt={onState(c)}
                                        onChange={(states) => comp.updateController(ctrl.id, (cc) => {
                                            const list = [0, 1].map((j) => cc.inputs?.[j] || inputs[j]);
                                            list[i] = withStates(list[i], states);
                                            return { ...cc, inputs: list };
                                        }, true)}
                                    />
                                </Field>
                                <Field label="On / Off">
                                    {num(i, 'on')}
                                    {num(i, 'off')}
                                </Field>
                            </>
                        )}
                    </React.Fragment>
                );
            })}
        </Group>
    );
}

function ControllerInspector({ ctrl }) {
    const comp = useComp();
    const type = CONTROLLER_TYPES[ctrl.type];
    const uses = linksTo(comp.project, ctrl.id);
    const params = type.params.filter((d) => !d.when || d.when(ctrl.params));
    return (
        <>
            <div className={styles.insHead}>
                <span className={styles.swatch} style={{ background: ctrl.color, width: 10, height: 10 }} />
                <input className={styles.insName} value={ctrl.name} onChange={(e) => comp.updateController(ctrl.id, (c) => ({ ...c, name: e.target.value }), false, `cname:${ctrl.id}`)} onBlur={comp.commit} />
                <span className={styles.insKind}>{type.label}</span>
                <button type="button" className={styles.olToggle} title="Duplicate, linked to nothing (⌘D; or ⌘C, ⌘V)" onClick={() => comp.duplicateController(ctrl.id)}><Copy size={12} /></button>
                <button type="button" className={styles.olToggle} title="Delete" onClick={() => comp.removeController(ctrl.id)}><Trash2 size={12} /></button>
            </div>
            <ScriptIdRow kind="controllers" entity={ctrl} />
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                <Meter ctrl={ctrl} />
                <div style={{ display: 'flex', gap: 4 }}>
                    {CONTROLLER_COLORS.map((c) => (
                        <button
                            key={c}
                            type="button"
                            aria-label={`Colour ${c}`}
                            onClick={() => comp.updateController(ctrl.id, (x) => ({ ...x, color: c }), true)}
                            style={{ width: 16, height: 16, background: c, border: ctrl.color === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)', cursor: 'pointer', padding: 0 }}
                        />
                    ))}
                </div>
                <div className={styles.row} style={{ marginTop: 8 }}>
                    <span className={styles.rowLabel}>Group</span>
                    <select
                        className={styles.select}
                        value={groupOf(comp.project, ctrl)?.id || ''}
                        onChange={(e) => {
                            const v = e.target.value;
                            if (v === '+') {
                                const g = comp.addControllerGroup(ctrl.id);
                                comp.setControllerGroupOpen(g.id, true);
                            } else comp.moveControllerTo(ctrl.id, v || null);
                        }}
                    >
                        <option value="">None</option>
                        {groupsOf(comp.project).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                        <option value="+">New group…</option>
                    </select>
                </div>
            </div>
            {params.length > 0 && (
                <Group owner={ctrl.id} title="Signal">
                    {(ctrl.type === 'kick' || ctrl.type === 'band') && <ListensTo ctrl={ctrl} />}
                    {(ctrl.type === 'kick' || ctrl.type === 'band') && !musicFor(ctrl, comp.analysis) && (
                        <p className={styles.hint}>{ctrl.track ? 'Its track has no sound on it (or is gone).' : 'Put music on an audio track.'}</p>
                    )}
                    {params.map((d) => (
                        <ParamRow
                            key={d.key}
                            def={{ ...d }}
                            value={ctrl.params[d.key] ?? d.def}
                            onChange={(v) => comp.updateController(ctrl.id, (c) => ({ ...c, params: { ...c.params, [d.key]: v } }), false, `cp:${ctrl.id}:${d.key}`)}
                            onCommit={comp.commit}
                        />
                    ))}
                    {ctrl.type === 'keys' && (
                        <div className={styles.wideRow} style={{ alignItems: 'center', gap: 10 }}>
                            <EaseCurve kind={ctrl.params.interp || 'linear'} bez={paramsBezier(ctrl.params)} size={64} />
                            <p className={styles.hint} style={{ margin: 0 }}>Between keys, unless a key sets its own: right-click it in the lane.</p>
                        </div>
                    )}
                </Group>
            )}
            {isCut(ctrl) && <SwitchTools ctrl={ctrl} />}
            {ctrl.type === 'logic' && <LogicTools ctrl={ctrl} />}
            {ctrl.type === 'expr' && <ExprTools ctrl={ctrl} />}
            {ctrl.type === 'keys' && <KeyTools ctrl={ctrl} />}
            <Group owner={ctrl.id} id="linked" title={`Linked (${uses.length})`}>
                {!uses.length && <p className={styles.hint}>Nothing linked. Right-click a control to link it.</p>}
                {uses.map(({ owner, key, variable }) => {
                    const isTrack = !!owner.kind;
                    let label;
                    if (variable) label = 'Value';
                    else if (isTrack) label = (owner.kind === 'audio' ? AUDIO_TRACK_PARAMS : TRACK_PARAMS).find((d) => d.key === key)?.label;
                    else label = paramDefs(owner.type).get(key)?.label;
                    return (
                        <div
                            key={`${owner.id}:${key}`}
                            className={styles.olRow}
                            style={{ '--depth': 0 }}
                            onClick={() => comp.select({ kind: variable ? 'variable' : isTrack ? 'track' : 'object', id: owner.id })}
                        >
                            <span className={styles.olName}>{variable ? `Variable ${variableLabel(owner)}` : owner.name}</span>
                            <span className={styles.olTag}>{label || key}</span>
                        </div>
                    );
                })}
            </Group>
        </>
    );
}

// ---- Clips, tracks, media -----------------------------------------------------------

/**
 * Which camera a 3D clip films through: one, fixed; whichever a Switch
 * picks state by state, so the Switch's cuts on the timeline cut the view;
 * or a blend of two, as far from the first to the second as a controller
 * (keyframes, made for it) says.
 */
function CameraPick({
    clip, media, cams, set,
}) {
    const comp = useComp();
    const switches = comp.project.controllers.filter(isSwitch);
    const sw = clip.cameraSwitch;
    const ctrl = sw && switches.find((c) => c.id === sw.controller);
    const fixed = clip.camera || (media.kind === 'take' ? 'solve' : (cams[0]?.id || ''));
    const bl = clip.cameraBlend;
    const blCtrl = bl && comp.project.controllers.find((c) => c.id === bl.controller);
    const numbers = comp.project.controllers.filter(isNumberInput);
    const options = (
        <>
            {media.kind === 'take' && <option value="solve">The take&apos;s solve</option>}
            {cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </>
    );
    const setSwitch = (v) => {
        if (bl) set('cameraBlend')(undefined);
        set('cameraSwitch')(v);
        comp.commit();
    };
    const pool = [...(media.kind === 'take' ? ['solve'] : []), ...cams.map((x) => x.id)];
    const setBlend = (v) => { set('cameraBlend')(v); comp.commit(); };
    // A blend from this camera to the next, by a Keyframes controller made
    // for it: 0 at the clip's start, 1 two seconds in (or at its end), eased.
    const startBlend = () => {
        const from = fixed;
        const to = pool.find((id) => id !== from) || from;
        const c = comp.addController('keys');
        const r = (v) => Math.round(v * 1000) / 1000;
        const t0 = r(clip.start);
        const t1 = r(clip.start + Math.min(2, clip.dur));
        comp.updateController(c.id, () => ({
            ...c,
            name: 'Camera blend',
            params: { ...c.params, interp: 'smooth' },
            keys: [{ id: `${c.id}_k0`, t: t0, v: 0 }, { id: `${c.id}_k1`, t: t1, v: 1 }],
        }), true);
        if (sw) set('cameraSwitch')(undefined);
        setBlend({ from, to, controller: c.id });
    };
    const follow = (c, keep = true) => setSwitch({
        controller: c.id,
        map: Object.fromEntries(c.states.map((_, i) => [i, (keep && sw?.map?.[i]) || pool[i % Math.max(1, pool.length)]])),
    });
    // A Switch made for this: one state per camera, named after it.
    const newCameraSwitch = () => {
        const c = comp.addController('switch');
        const states = pool.map((id) => (id === 'solve' ? 'Solve' : cams.find((x) => x.id === id)?.name || 'Camera'));
        const next = { ...c, name: 'Cameras', states: states.length >= 2 ? states : [...states, 'B'] };
        comp.updateController(c.id, () => next, true);
        follow(next, false);
    };
    const [menu, setMenu] = useState(null);
    return (
        <>
            {menu && (
                <CameraMenu
                    at={menu}
                    switches={switches}
                    current={ctrl?.id}
                    onFollow={(c) => follow(c)}
                    onNew={newCameraSwitch}
                    onFixed={() => setSwitch(undefined)}
                    onBlend={startBlend}
                    onClose={() => setMenu(null)}
                />
            )}
            <div onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }} title="Right-click to cut between cameras with a Switch">
            <Field label="Camera">
                <select
                    className={styles.select}
                    value={blCtrl ? 'blend' : ctrl ? `switch:${ctrl.id}` : fixed}
                    onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'blend') {
                            startBlend();
                        } else if (v.startsWith('switch:')) {
                            const id = v.slice(7);
                            const c = switches.find((x) => x.id === id);
                            // Start each state on a camera of its own, in turn.
                            const pool = [...(media.kind === 'take' ? ['solve'] : []), ...cams.map((x) => x.id)];
                            const map = Object.fromEntries(c.states.map((_, i) => [i, sw?.map?.[i] ?? pool[i % Math.max(1, pool.length)]]));
                            setSwitch({ controller: id, map });
                        } else {
                            if (sw) set('cameraSwitch')(undefined);
                            if (bl) set('cameraBlend')(undefined);
                            set('camera')(v);
                            comp.commit();
                        }
                    }}
                >
                    {options}
                    {switches.length > 0 && (
                        <optgroup label="Follow a Switch">
                            {switches.map((c) => <option key={c.id} value={`switch:${c.id}`}>{c.name}</option>)}
                        </optgroup>
                    )}
                    <optgroup label="Blend">
                        <option value="blend">{blCtrl ? `Blend, by ${blCtrl.name}` : 'Blend two cameras (keyframes)'}</option>
                    </optgroup>
                </select>
            </Field>
            {blCtrl && (
                <>
                    <Field label="From (0)">
                        <select className={styles.select} value={bl.from || fixed} onChange={(e) => setBlend({ ...bl, from: e.target.value })}>
                            {options}
                        </select>
                    </Field>
                    <Field label="To (1)">
                        <select className={styles.select} value={bl.to || fixed} onChange={(e) => setBlend({ ...bl, to: e.target.value })}>
                            {options}
                        </select>
                    </Field>
                    <Field label="Blend by">
                        <select className={styles.select} value={bl.controller} onChange={(e) => setBlend({ ...bl, controller: e.target.value })}>
                            {numbers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </Field>
                    <p className={styles.hint}>
                        {`Key ${blCtrl.name}\u2019s lane: 0 films through From, 1 through To. At either end it is that camera exactly; between, the position, rotation and lens move together.`}
                    </p>
                </>
            )}
            {ctrl && ctrl.states.map((st, i) => (
                <Field key={i} label={`When ${st}`}>
                    <select
                        className={styles.select}
                        value={sw.map?.[i] ?? fixed}
                        onChange={(e) => setSwitch({ ...sw, map: { ...sw.map, [i]: e.target.value } })}
                    >
                        {options}
                    </select>
                </Field>
            ))}
            </div>
            {!ctrl && !blCtrl && (
                <p className={styles.hint}>Right-click Camera to cut between cameras with a Switch, or blend between two.</p>
            )}
        </>
    );
}

/** The Camera row's right-click menu: follow a Switch, make one, or go fixed. */
function CameraMenu({
    at, switches, current, onFollow, onNew, onFixed, onBlend, onClose,
}) {
    const ref = useRef(null);
    React.useEffect(() => {
        const away = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
        const esc = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
    }, [onClose]);
    const pick = (fn) => () => { fn(); onClose(); };
    return createPortal(
        <div ref={ref} className={styles.menu} style={{ left: Math.min(at.x, window.innerWidth - 240), top: Math.min(at.y, window.innerHeight - 220) }}>
            <div className={styles.menuTitle}>Camera</div>
            <div className={styles.menuTitle}>Cut between cameras with</div>
            {switches.map((c) => (
                <button key={c.id} type="button" className={`${styles.menuItem} ${current === c.id ? styles.menuItemOn : ''}`} onClick={pick(() => onFollow(c))}>
                    <span className={styles.swatch} style={{ background: c.color }} />
                    <span className={styles.olName}>{c.name}</span>
                    <span className={styles.olTag}>{c.states.length} states</span>
                </button>
            ))}
            <button type="button" className={styles.menuItem} onClick={pick(onNew)}>New Switch, one state per camera</button>
            <div className={styles.menuSep} />
            <button type="button" className={styles.menuItem} onClick={pick(onBlend)}>Blend two cameras, by new keyframes</button>
            {current && (
                <>
                    <div className={styles.menuSep} />
                    <button type="button" className={styles.menuItem} onClick={pick(onFixed)}>Unlink (fixed camera)</button>
                </>
            )}
        </div>,
        document.body,
    );
}

/**
 * Pitch with the tempo kept, in semitones and cents (a clip's, or every clip
 * on a track's: `mixed` when they differ).
 */
function PitchFields({
    st, ct, onSet, mixed = false,
}) {
    return (
        <Field label="Pitch (st, ct)">
            <span title="Semitones, the tempo kept (±24)" style={{ flex: 1, minWidth: 0 }}>
                <NumberBox value={mixed ? NaN : st} step={1} onCommit={(v) => onSet({ st: v })} />
            </span>
            <span title="Cents: hundredths of a semitone (±100)" style={{ flex: 1, minWidth: 0 }}>
                <NumberBox value={mixed ? NaN : ct} step={1} onCommit={(v) => onSet({ ct: v })} />
            </span>
            {mixed && <span className={styles.olTag}>mixed</span>}
        </Field>
    );
}

function ClipInspector({ clip }) {
    const comp = useComp();
    const media = comp.project.media.find((m) => m.id === clip.mediaId);
    const scene = media?.kind === 'take'
        ? comp.project.scenes.find((s) => s.take === media.src.take)
        : comp.project.scenes.find((s) => s.id === media?.sceneId);
    const cams = scene ? comp.project.objects.filter((o) => o.sceneId === scene.id && o.type === 'camera') : [];
    const set = (key) => (v) => comp.updateClip(clip.id, (c) => ({ ...c, [key]: v }), false, `clip:${clip.id}:${key}`);
    return (
        <>
            <div className={styles.insHead}>
                <span className={styles.insName} style={{ border: 'none' }}>{media?.name || 'Clip'}</span>
                <span className={styles.insKind}>Clip</span>
                <button type="button" className={styles.olToggle} title="Split at playhead (S)" onClick={() => comp.splitClip(clip.id)}><Scissors size={12} /></button>
                <button type="button" className={styles.olToggle} title={media?.kind === 'stage' ? 'Duplicate, with a new stage of its own (⌘D)' : 'Duplicate (⌘D)'} onClick={() => comp.duplicateClip(clip.id)}><Copy size={12} /></button>
                <button type="button" className={styles.olToggle} title="Delete" onClick={() => comp.removeClip(clip.id)}><Trash2 size={12} /></button>
            </div>
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                <Field label="Start (s)"><NumberBox value={clip.start} step={0.001} onCommit={(v) => { set('start')(Math.max(0, v)); comp.commit(); }} /></Field>
                <Field label="Length (s)"><NumberBox value={clip.dur} step={0.001} onCommit={(v) => { set('dur')(Math.max(0.05, v)); comp.commit(); }} /></Field>
                {media?.kind !== 'stage' && (
                    <>
                        <Field label="In (s)"><NumberBox value={clip.in} step={0.001} onCommit={(v) => { set('in')(Math.max(0, v)); comp.commit(); }} /></Field>
                        <Field label="Rate"><NumberBox value={clip.rate} step={0.01} onCommit={(v) => { set('rate')(Math.max(0.05, v)); comp.commit(); }} /></Field>
                        <Field label="Speed (st)">
                            <NumberBox value={rateSemitones(clip.rate)} step={1} onCommit={(v) => comp.setSemitones({ clipId: clip.id }, v)} />
                        </Field>
                        {(media?.kind === 'audio' || clip.withAudio !== false) && (
                            <PitchFields st={clip.pitchSt || 0} ct={clip.pitchCt || 0} onSet={(patch) => comp.setPitch({ clipId: clip.id }, patch)} />
                        )}
                        <Field label="At the end">
                            <select className={styles.select} value={clip.loop} onChange={(e) => { set('loop')(e.target.value); comp.commit(); }}>
                                {LOOP_MODES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                            </select>
                        </Field>
                        <div className={styles.wideRow}>
                            <button type="button" className={styles.btn} disabled={!Number.isFinite(media?.duration)} onClick={() => { set('dur')(Math.max(0.05, (media.duration - clip.in) / (clip.rate || 1))); comp.commit(); }}>
                                Fit to source
                            </button>
                        </div>
                    </>
                )}
                {media?.kind !== 'audio' && media?.kind !== 'stage' && (
                    <ParamRow def={{ key: 'withAudio', label: 'Its own sound', type: 'bool' }} value={clip.withAudio !== false} onChange={(v) => { set('withAudio')(v); comp.commit(); }} />
                )}
                {(media?.kind === 'take' || media?.kind === 'stage') && (
                    <CameraPick clip={clip} media={media} cams={cams} set={set} />
                )}
                {(media?.kind === 'take' || media?.kind === 'stage') && (
                    <div className={styles.wideRow}>
                        <button type="button" className={styles.btn} onClick={() => comp.addObject('camera', scene.id)}>New camera in {scene?.name}</button>
                    </div>
                )}
            </div>
            {/* A sample breakdown's clip is its playhead; its settings are right here. */}
            {media?.breakdown && <BreakdownPanel media={media} />}
        </>
    );
}

/**
 * An audio track's own controllers (kick, bands: model/controllers.js
 * TRACK_LISTENERS), listening to it alone, in its group: which it has, and
 * any of the rest made on asking.
 */
function TrackListeners({ track }) {
    const comp = useComp();
    const mine = comp.project.controllers.filter((c) => c.track === track.id);
    const has = (l) => mine.some((c) => c.type === l.type && c.name.replace(/ \d+$/, '') === l.label);
    const missing = TRACK_LISTENERS.filter((l) => !has(l));
    // Which of those it hasn't got are ticked (all, to begin with).
    const [unpicked, setUnpicked] = useState(() => new Set());
    const pick = missing.map((l) => l.key).filter((k) => !unpicked.has(k));
    const setPick = (key, on) => setUnpicked((u) => {
        const n = new Set(u);
        if (on) n.delete(key); else n.add(key);
        return n;
    });
    return (
        <Group
            title="Controllers"
            id="listeners"
            owner={track.id}
            hint={track.kind === 'video'
                ? `Controllers that listen to ${track.name}'s own sound alone (its clips with Its own sound on, as they are, before its Gain), grouped under its name.`
                : `Controllers that listen to ${track.name} alone (at its Visualizer gain), grouped under its name.`}
        >
            {mine.length > 0 && (
                <p className={styles.hint}>{`Listening to it: ${mine.map((c) => c.name).join(', ')}.`}</p>
            )}
            {missing.length > 0 && (
                <>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '4px 0 8px' }}>
                        {missing.map((l) => (
                            <label key={l.key} style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                                <input
                                    type="checkbox"
                                    checked={pick.includes(l.key)}
                                    onChange={(e) => setPick(l.key, e.target.checked)}
                                />
                                <span className={styles.swatch} style={{ background: l.color, width: 8, height: 8 }} />
                                {l.label}
                            </label>
                        ))}
                    </div>
                    <div className={styles.wideRow}>
                        <button type="button" className={styles.btn} disabled={!pick.length} onClick={() => comp.addTrackControllers(track.id, pick)}>
                            {`Add ${pick.length ? TRACK_LISTENERS.filter((l) => pick.includes(l.key)).map((l) => l.label).join(', ') : 'controllers'} for ${track.name}`}
                        </button>
                    </div>
                </>
            )}
        </Group>
    );
}

/** What an audio controller hears: one track alone (an audio track, or a video track's own sound), or every audio track mixed. */
function ListensTo({ ctrl }) {
    const comp = useComp();
    const audio = comp.project.tracks.filter((t) => t.kind === 'audio' || t.kind === 'video');
    return (
        <div className={styles.row}>
            <span className={styles.rowLabel}>Listens to</span>
            <select
                className={styles.select}
                style={{ gridColumn: '2 / 4' }}
                value={ctrl.track || ''}
                onChange={(e) => comp.updateController(ctrl.id, (c) => {
                    const next = { ...c };
                    if (e.target.value) next.track = e.target.value; else delete next.track;
                    return next;
                }, true)}
            >
                <option value="">Every audio track (mixed)</option>
                {audio.map((t) => <option key={t.id} value={t.id}>{t.kind === 'video' ? `${t.name} (its video's sound)` : t.name}</option>)}
                {ctrl.track && !audio.some((t) => t.id === ctrl.track) && <option value={ctrl.track}>(a deleted track)</option>}
            </select>
        </div>
    );
}

/**
 * Semitones for a whole track: every clip on it at that rate (speed and
 * pitch together), each stretched to play the same stretch of its source,
 * the later ones moved along so they still follow on; and its Pitch alone
 * (semitones and cents, the tempo kept), every clip moved as far.
 */
function TrackSemitones({ track }) {
    const comp = useComp();
    const kinds = new Map(comp.project.media.map((m) => [m.id, m.kind]));
    const clips = comp.project.clips.filter((c) => c.trackId === track.id && kinds.get(c.mediaId) !== 'stage');
    if (!clips.length) return null;
    const sts = [...new Set(clips.map((c) => rateSemitones(c.rate)))];
    const pitches = [...new Set(clips.map((c) => `${c.pitchSt || 0}:${c.pitchCt || 0}`))];
    const [pst, pct] = pitches[0].split(':').map(Number);
    return (
        <>
            <Field label="Speed (st)">
                <NumberBox value={sts.length === 1 ? sts[0] : NaN} step={1} onCommit={(v) => comp.setSemitones({ trackId: track.id }, v)} />
                {sts.length > 1 && <span className={styles.olTag}>mixed</span>}
            </Field>
            <PitchFields st={pst} ct={pct} mixed={pitches.length > 1} onSet={(patch) => comp.setPitch({ trackId: track.id }, patch)} />
            <p className={styles.hint}>On every clip of the track. Speed is speed and pitch together, as tape (-12 is an octave down at half speed): each clip stretches to play the same part of its source, and the ones after it move along. Pitch moves the pitch alone, in semitones and cents, the tempo and timing kept (made the first time, a second or so a minute of sound).</p>
        </>
    );
}

function TrackInspector({ track }) {
    const comp = useComp();
    const defs = track.kind === 'audio' ? AUDIO_TRACK_PARAMS : TRACK_PARAMS;
    const params = { ...Object.fromEntries(defs.map((d) => [d.key, d.def])), ...track.params };
    const grade = defs.filter((d) => d.group === 'Grade');
    const row = (d) => (
        <ParamRow
            key={d.key}
            def={d}
            value={params[d.key]}
            owner={track.id}
            link={track.links?.[d.key]}
            onChange={(v) => comp.updateTrack(track.id, (t) => ({ ...t, params: { ...t.params, [d.key]: v } }), false, `tp:${track.id}:${d.key}`)}
            onLink={(l) => comp.setTrackLink(track.id, d.key, l)}
            onCommit={comp.commit}
        />
    );
    return (
        <>
            <div className={styles.insHead}>
                <input className={styles.insName} value={track.name} onChange={(e) => comp.renameTrack(track.id, e.target.value)} onBlur={comp.commit} />
                <span className={styles.insKind}>{track.kind} track</span>
                <button type="button" className={styles.olToggle} title="Delete track and its clips" onClick={() => comp.removeTrack(track.id)}><Trash2 size={12} /></button>
            </div>
            <ScriptIdRow kind="tracks" entity={track} />
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                {track.kind === 'video' && (
                    <p className={styles.hint}>Link Visible to a Switch to cut between tracks.</p>
                )}
                {defs.filter((d) => !d.group).map(row)}
                <TrackSemitones track={track} />
                {track.kind === 'audio' && <p className={styles.hint}>Gain is what you hear (and export); Visualizer gain is what the controllers and visualizers hear of it.</p>}
                {track.kind === 'video' && <p className={styles.hint}>Gain is the level of its clips' own sound (those with Its own sound on), as you hear it and in the export. Sound when hidden keeps that sound while Visible is off.</p>}
            </div>
            <TrackListeners key={track.id} track={track} />
            {track.kind === 'video' && TRACK_GROUPS.map((g) => (
                <Group key={g.id} title={g.title} id={g.id} owner={track.id} hint={g.hint}>
                    {defs.filter((d) => d.group === g.id && (!d.when || d.when(params))).map(row)}
                </Group>
            ))}
            {grade.length > 0 && (
                <Group title="Grade" id="grade" owner={track.id}>
                    <GradePanel
                        defs={grade}
                        values={params}
                        links={track.links}
                        owner={track.id}
                        patch={(ch, tag) => comp.updateTrack(track.id, (t) => ({ ...t, params: { ...t.params, ...ch } }), false, `tg:${track.id}:${tag}`)}
                        setLink={(key, l) => comp.setTrackLink(track.id, key, l)}
                        commit={comp.commit}
                    />
                </Group>
            )}
        </>
    );
}

function MediaInspector({ media }) {
    const comp = useComp();
    const fileRef = useRef(null);
    const missing = comp.missingMedia.has(media.id);
    const where = media.src?.type === 'take' ? `public/mv/${media.src.take}`
        : media.src?.type === 'public' ? `public/${media.src.path}`
            : media.src?.type === 'upload' ? `${media.src.name} (kept in this browser)`
                : media.src?.type === 'url' ? media.src.url : 'generated';
    return (
        <>
            <div className={styles.insHead}>
                <input className={styles.insName} value={media.name} onChange={(e) => comp.updateMedia(media.id, (m) => ({ ...m, name: e.target.value }), false, `mname:${media.id}`)} onBlur={comp.commit} />
                <span className={styles.insKind}>{media.kind}</span>
                <button type="button" className={styles.olToggle} title="Remove from project" onClick={() => comp.removeMedia(media.id)}><Trash2 size={12} /></button>
            </div>
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                {missing && (
                    <p className={`${styles.hint} ${styles.warn}`}>
                        File not found. Relocate it.
                    </p>
                )}
                {!media.breakdown && <Field label="Source"><span style={{ overflowWrap: 'anywhere', color: 'var(--dim)' }}>{where}</span></Field>}
                {Number.isFinite(media.duration) && <Field label="Length">{`${media.duration.toFixed(2)}s`}</Field>}
                <div className={styles.wideRow}>
                    <button type="button" className={styles.btn} onClick={() => comp.placeMedia(media.id)}>Add at playhead</button>
                    {(media.src?.type === 'upload' || media.src?.type === 'url' || missing) && (
                        <button type="button" className={styles.btn} onClick={() => fileRef.current.click()}>Relocate…</button>
                    )}
                </div>
                <input
                    ref={fileRef}
                    type="file"
                    accept={media.kind === 'audio' ? 'audio/*' : 'video/*'}
                    style={{ display: 'none' }}
                    onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) comp.relocateMedia(media.id, f); }}
                />
            </div>
            {media.breakdown && <BreakdownPanel media={media} />}
        </>
    );
}

const OUTPUT_PRESETS = [
    ['720p', 1280, 720], ['1080p', 1920, 1080], ['1440p', 2560, 1440], ['4K', 3840, 2160],
    ['Square', 1080, 1080], ['Reels / TikTok', 1080, 1920], ['Feed 4:5', 1080, 1350], ['4:3', 1440, 1080],
];

function OutputInspector() {
    const comp = useComp();
    const o = comp.project.output;
    const { social, setSocial } = comp;
    const take = comp.project.media.find((m) => m.kind === 'take' && m.width);
    // Or, with no take, the first video's own size.
    const video = !take && comp.project.media.find((m) => m.kind === 'video' && m.width > 0 && m.height > 0);
    const set = (patch) => comp.setOutput({ ...patch, auto: false });
    return (
        <>
            <div className={styles.insHead}>
                <span className={styles.insName} style={{ border: 'none' }}>Output</span>
                <span className={styles.insKind}>Project</span>
            </div>
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                <Field label="Width"><NumberBox value={o.width} step={2} onCommit={(v) => set({ width: Math.max(16, Math.round(v / 2) * 2) })} /></Field>
                <Field label="Height"><NumberBox value={o.height} step={2} onCommit={(v) => set({ height: Math.max(16, Math.round(v / 2) * 2) })} /></Field>
                <Field label="Frame rate"><NumberBox value={o.fps} step={0.001} onCommit={(v) => set({ fps: Math.max(1, Math.min(240, v)) })} /></Field>
                {/* Every tempo field (nods, tempo LFOs, the cut grid) follows this until given its own. */}
                <Field label="Tempo (BPM)"><NumberBox value={projectTempo(comp.project)} step={0.001} onCommit={(v) => { if (v > 0) comp.setTempo(Math.min(999, v)); }} /></Field>
                <div className={styles.wideRow}>
                    {OUTPUT_PRESETS.map(([label, w, h]) => (
                        <button key={label} type="button" className={`${styles.btn} ${o.width === w && o.height === h ? styles.btnOn : ''}`} onClick={() => set({ width: w, height: h })}>{label}</button>
                    ))}
                    {take && <button type="button" className={styles.btn} onClick={() => set({ width: take.width, height: take.height })}>Take ({take.width}×{take.height})</button>}
                    {video && (
                        <button
                            type="button"
                            className={`${styles.btn} ${o.width * video.height === o.height * video.width ? styles.btnOn : ''}`}
                            onClick={() => set({ width: Math.round(video.width / 2) * 2, height: Math.round(video.height / 2) * 2 })}
                            title={video.name}
                        >
                            {`Video (${video.width}×${video.height})`}
                        </button>
                    )}
                </div>
            </div>
            <Group owner="output" id="social" title="Phone app over the frame">
                <p className={styles.hint}>What a vertical video app lays over a post, shown over the frame while you edit (the phone button above the view turns it on and off). Never in an export or a still.</p>
                <Field label="App">
                    <select className={styles.select} value={social.kind} onChange={(e) => setSocial({ kind: e.target.value, on: true })}>
                        {SOCIAL_UIS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                </Field>
                <Field label="Shown">
                    <input type="checkbox" checked={!!social.on} onChange={() => setSocial({ on: !social.on })} />
                </Field>
                <Field label="Area left clear">
                    <input type="checkbox" checked={social.safe !== false} onChange={() => setSocial({ safe: social.safe === false })} />
                </Field>
                <Field label="Safe zones, all apps">
                    <input type="checkbox" checked={!!social.guide} onChange={() => setSocial({ guide: !social.guide })} />
                </Field>
                {o.width / o.height > 0.7 && <p className={`${styles.hint} ${styles.warn}`}>The frame isn&apos;t vertical: Reels / TikTok above makes it 1080×1920.</p>}
            </Group>
        </>
    );
}

/** The settings of `obj` that aren't showing as it is now, for the search to name. */
function hiddenSettings(obj) {
    const p = obj.params;
    const groups = OBJECT_TYPES[obj.type]?.groups || [];
    const on = (x) => !x.when || x.when(p);
    const showing = new Set(groups.filter(on).flatMap((g) => (g.params || []).filter(on).map((d) => d.key)));
    const out = new Map();
    groups.forEach((g) => (g.params || []).forEach((d) => {
        if (g.screenOnly || showing.has(d.key) || out.has(d.key) || (on(g) && on(d))) return;
        out.set(d.key, { key: d.key, label: d.label, title: g.title, text: `${g.title} ${d.label} ${(d.options || []).map((o) => o[1]).join(' ')} ${d.key}`, by: () => shownBy(obj.type, g, d, p) });
    }));
    return [...out.values()];
}

/** Whatever is selected, under a search of it (a script's inspector is its text, with nothing to look for). */
export default function Inspector() {
    const comp = useComp();
    const sel = comp.selection;
    if (!sel || sel.kind === 'script') return <Selected />;
    const obj = sel.kind === 'object' ? comp.project.objects.find((o) => o.id === sel.id) : null;
    return (
        <Finder key={`${sel.kind}:${sel.id || ''}`} whole hidden={obj ? hiddenSettings(obj) : []}>
            <Selected />
        </Finder>
    );
}

function Selected() {
    const comp = useComp();
    const sel = comp.selection;
    const P = comp.project;
    if (sel?.kind === 'output') return <OutputInspector />;
    if (sel?.kind === 'object') {
        const obj = P.objects.find((o) => o.id === sel.id);
        if (obj) return <ObjectInspector key={obj.id} obj={obj} />;
    }
    if (sel?.kind === 'variable') {
        const v = (P.variables || []).find((x) => x.id === sel.id);
        if (v) return <VariableInspector key={v.id} v={v} />;
    }
    if (sel?.kind === 'controller') {
        const c = P.controllers.find((x) => x.id === sel.id);
        if (c) return <ControllerInspector key={c.id} ctrl={c} />;
    }
    if (sel?.kind === 'script') {
        const s = (P.scripts || []).find((x) => x.id === sel.id);
        if (s) return <ScriptInspector key={s.id} script={s} />;
    }
    if (sel?.kind === 'clip') {
        const c = P.clips.find((x) => x.id === sel.id);
        if (c) return <ClipInspector key={c.id} clip={c} />;
    }
    if (sel?.kind === 'track') {
        const t = P.tracks.find((x) => x.id === sel.id);
        if (t) return <TrackInspector key={t.id} track={t} />;
    }
    if (sel?.kind === 'media') {
        const m = P.media.find((x) => x.id === sel.id);
        if (m) return <MediaInspector key={m.id} media={m} />;
    }
    return (
        <div className={styles.empty}>
            Select something to edit it, here or in the viewport. Every control can be right-clicked to link it to a controller.
        </div>
    );
}

export { clipEnd, controllerValue };
