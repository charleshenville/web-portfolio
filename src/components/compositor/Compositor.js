// The Compositor: tracked takes, plain video and sound on a timeline; scenes
// of objects over each take; controllers driving any parameter; effects over
// the lot. It replaces the Scan Compositor, the Audio Visualizer and the
// Track Editor.
//
// The project lives in a ref and every change goes through `apply`, which
// keeps an undo history (edits made while dragging fold into one step) and
// bumps a revision to re-render. The engine (engine/Engine.js) draws it; the
// transport (engine/transport.js) keeps time.

import React, {
    useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
    Play, Pause, SkipBack, Eye, Orbit, Pencil, PanelRight, Undo2, Redo2, Save, FolderOpen,
    Download, Upload, FilePlus, Move3d, Rotate3d, Scale3d, Volume2, VolumeX, Repeat, Copy, Trash2,
    Video, Ghost, Pyramid, Square, Smartphone, Scan, Magnet, RectangleVertical, Workflow,
} from 'lucide-react';
import { Film } from './ui/icons';
import Engine, { cameraPoseAt } from './engine/Engine';
import Logo from '../Logo';
import Transport from './engine/transport';
import {
    mixProject, analyse, importFile, probe, mediaBuffer,
} from './engine/media';
import { breakdownSoundKey } from './engine/breakdownAudio';
import useBreakdowns from './ui/useBreakdowns';
import { PairDialog } from './ui/BreakdownPanel';
import SocialOverlay, { SOCIAL_UIS, SafeZoneGuide } from './ui/SocialOverlay';
import Pipeline, { PIPELINE_API } from './ui/Pipeline';
import {
    createProject, ensureTakeScene, addStageScene, takeMedia, takeKind, makeObject, newId, pruneScenes, removeScenes as dropScenes, migrateSuns, migrateProjectOverlays,
    outputForFirstVideo,
} from './model/project';
import {
    makeController, isCut, nthColor, trackControllers,
} from './model/controllers';
import { makeVariable, splineSymbol, isSplineObject } from './model/globals';
import { makeScript, dedupeScriptNames, renameInSource } from './model/scripts';
import {
    normalizeGrid, gridOf, gridSnaps, onGridLine,
} from './model/grid';
import { VARIABLE_LETTERS, SPLINE_LETTERS } from './model/expr';
import { CURVE_FORMULAS } from './model/curvePresets';
import { ALL_POINTS } from './model/spline';
import {
    syncSplineLabels, editSplinePoints, removePoint, resetLabel, isPointOf,
} from './model/splineLabels';
import { copyClip as clipPayload, pasteClip as pasteClipInto, CLIP_COPY_FORMAT } from './model/stageCopy';
import { copyControllers, pasteControllers as pasteControllersInto, CONTROLLER_COPY_FORMAT } from './model/controllerCopy';
import {
    addGroup, ungroup, renameGroup, moveController, nextGroupName, groupFoldKey, groupsOf,
} from './model/controllerGroups';
import {
    projectDuration, firstFit, clipEnd, is3D, clipSourceTime, retimeClips, semitoneRate, clipPitch,
} from './model/timeline';
import { OBJECT_TYPES, SHAPE_KINDS, defaultParams, paramEffects, isPatchType } from './model/schema';
import { COMPOSITOR_VERSION } from './model/version';
import {
    stackOf, restack as restack_, placeAbove, sameStack,
} from './model/stack';
import { METER_KINDS } from './engine/meters';

import {
    listProjects, openProject, saveProject, downloadProject, readProjectFile, copyProject, deleteProject,
} from './model/storage';
import {
    loadLibrary, saveLibrary, downloadLibrary, patchAsset, DEFAULT_SCREEN,
} from '../../lib/scanAssets/library';
import { MUSIC_ASSETS } from '../../lib/audioScene';
import {
    loadLooks, saveLooks, normaliseLook, LOOK_DEFAULTS,
} from '../../lib/scanAssets/takeLooks';
import { loadMeshEdits, saveMeshEdits } from '../../lib/scanAssets/meshEdits';
import { listUploads, storeUpload, PUBLIC_VIDEOS } from '../../lib/scanAssets/screenVideo';
import { MODEL_EXT, MODEL_SIDE_EXT, MODEL_ACCEPT } from './engine/modelFormats';
import { makeModelItem } from '../../lib/protagonist/poser';
import { makeSackboyItem } from '../../lib/scanAssets/sackboy';
import { makeCatItem } from '../../lib/scanAssets/headphoneCat/model';
import { Ctx, makeTicker } from './ui/context';
import {
    ownsKey, isTextField, overEditor, closeDialog, dialogOver, escapeHeld,
} from './ui/keys';
import ModeWatch from './ui/ModeWatch';
import Sidebar from './ui/Sidebar';
import Timeline from './ui/Timeline';
import FrameTextOverlay from './ui/FrameTextOverlay';
import TrackFrameOverlay from './ui/TrackFrameOverlay';
import ExportDialog from './ui/ExportDialog';
import { studioPresetOf } from './model/studioPresets';
import styles from './compositor.module.css';

// How each kind of Visualizer starts, beyond the type's defaults: its shape over the frame, and a look that suits it.
const METER_PRESETS = {
    waveform: { colorMode: 'bands' },
    spectrogram: { palette: 'magma' },
    stereo: { frameW: 0.17, frameH: 0.3, color: '#9fe3ff', color2: '#ff7a9a' },
    levels: { frameW: 0.05, frameH: 0.3, color2: '#ff7a9a', dbMin: -60 },
    scope: { color2: '#ff7a9a' },
    loudness: { histMode: 'loudness' },
    // The whole frame's width, rows stacked: as a sample breakdown is shown.
    breakdown: { frameX: 0.5, frameY: 0.38, frameW: 0.92, frameH: 0.5, padding: 0.02 },
};

const MANIFEST_URL = `${process.env.PUBLIC_URL}/mv/manifest.json`;

const HISTORY = 120;
// What Delete can remove: anything but a scene's standing objects (a Sun can go, and be added back).
const deletable = (type) => !!type && (!type.unique || !!type.removable);
const MODES = [
    ['preview', 'Preview', Eye, 'As rendered: the program camera, with effects'],
    ['orbit', 'Orbit', Orbit, 'Free camera with effects: drag to orbit, WASD to fly'],
    ['edit', 'Edit', Pencil, 'Free camera, no post: place and edit objects'],
];

// Edit mode's view options (Engine.setEditView), kept in this browser.
const EDIT_VIEW_KEY = 'compositor.editView';
const EDIT_VIEW_DEFAULT = { through: false, showHidden: false, frustums: true };
const loadEditView = () => {
    try {
        return { ...EDIT_VIEW_DEFAULT, ...(JSON.parse(localStorage.getItem(EDIT_VIEW_KEY)) || {}) };
    } catch (e) {
        return EDIT_VIEW_DEFAULT;
    }
};
const EDIT_VIEW_BUTTONS = [
    ['through', Video, 'Look through the program camera (as the preview does, with the footage)'],
    ['showHidden', Ghost, 'Show hidden objects (and let them be picked)'],
    ['frustums', Pyramid, 'Camera frustums'],
];

const fmtTime = (t, fps) => {
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    const f = Math.floor((t % 1) * fps);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
};

export default function Compositor() {
    const projRef = useRef(null);
    if (!projRef.current) projRef.current = createProject();
    const [rev, setRev] = useState(0);
    const history = useRef({ past: [], future: [], coalesce: null, at: 0 });
    const project = projRef.current;

    const [selection, setSelection] = useState(null);
    const [mode, setMode] = useState('preview');
    const [sideOpen, setSideOpen] = useState(true);
    const [takes, setTakes] = useState([]);
    const [status, setStatus] = useState('');
    const [playing, setPlaying] = useState(false);
    const [loop, setLoop] = useState(false);
    // Where the playhead was last put: play starts there, and stop goes back to it.
    const cueRef = useRef(0);
    const [muted, setMuted] = useState(false);
    const [analysis, setAnalysis] = useState(null);
    // The prop library (sizes, screen corners) is the assets themselves, saved
    // apart from projects into src/data/scanAssetLibrary.json.
    const [library, setLibrary] = useState(loadLibrary);
    const libraryRef = useRef(library);
    const librarySave = useRef(0);
    const [librarySaved, setLibrarySaved] = useState(null);
    const [roto, setRoto] = useState({ on: false, plain: true, take: null });
    // Each take's scan colour correction, saved apart from projects (like the library).
    const [looks, setLooks] = useState(loadLooks);
    const looksRef = useRef(looks);
    const looksSave = useRef(0);
    const [looksSaved, setLooksSaved] = useState(null);
    // Mesh edit mode (the scene whose scan is being edited), and every scan's
    // mesh edits, saved apart from projects like the looks.
    const [meshEdit, setMeshEdit] = useState({ on: false, sceneId: null });
    const [meshEdits, setMeshEdits] = useState(loadMeshEdits);
    const meshEditsRef = useRef(meshEdits);
    const meshEditsSave = useRef(0);
    const [meshEditsSaved, setMeshEditsSaved] = useState(null);
    const [cornerOn, setCornerOn] = useState(null); // object id with corner editing on
    const [cornerHandle, setCornerHandle] = useState(4);
    const [manifoldStrand, setManifoldStrand] = useState(null); // the strand of the selected Manifold whose points are edited ('g3', 'h0')
    const [uploads, setUploads] = useState([]);
    const [recordingId, setRecordingId] = useState(null);
    const [gizmoMode, setGizmoMode] = useState('translate');
    // The frame's boxes (2D text, a track's picture) snap to the frame's middle, sides and corners (kept in this browser).
    const [snap, setSnap] = useState(() => {
        try { return window.localStorage.getItem('compositor.snapCentre') === '1'; } catch (e) { return false; }
    });
    useEffect(() => {
        try { window.localStorage.setItem('compositor.snapCentre', snap ? '1' : '0'); } catch (e) { /* storage unavailable */ }
    }, [snap]);
    const [editView, setEditView] = useState(loadEditView);
    const [tlHeight, setTlHeight] = useState(280);
    const [dialog, setDialog] = useState(null); // 'open' | 'export'
    // The sample breakdown match being edited: { mediaId, matchId }.
    const [bdFocus, setBdFocus] = useState(null);
    // A phone app's UI over the frame while editing (never rendered): kept in
    // this browser, as a way of looking rather than part of the project.
    const [social, setSocialState] = useState(() => {
        try { return { kind: 'reels', on: false, safe: true, ...JSON.parse(window.localStorage.getItem('compositor.socialUi') || '{}') }; } catch (e) { return { kind: 'reels', on: false, safe: true }; }
    });
    const setSocial = useCallback((patch) => setSocialState((s) => {
        const next = { ...s, ...patch };
        try { window.localStorage.setItem('compositor.socialUi', JSON.stringify(next)); } catch (e) { /* not kept */ }
        return next;
    }), []);
    const [repoProjects, setRepoProjects] = useState(null);
    const [, setTick] = useState(0);
    const [audioBuffers, setAudioBuffers] = useState(() => new Map());

    const mountRef = useRef(null);
    const engineRef = useRef(null);
    const transportRef = useRef(null);
    if (!transportRef.current) transportRef.current = new Transport();
    const ticker = useMemo(makeTicker, []);
    const timeReadout = useRef(null);
    const fileRef = useRef(null);
    const projectFileRef = useRef(null);
    const relocateRef = useRef(null);
    const selectionRef = useRef(selection);
    selectionRef.current = selection;

    // ---- Project changes ---------------------------------------------------------

    /**
     * Change the project. `commit` true makes this its own undo step; a
     * `coalesce` key folds a run of edits (a slider drag) into one step,
     * closed by the next `commit()`.
     */
    const apply = useCallback((fn, commit = false, coalesce = null) => {
        const prev = projRef.current;
        let next = fn(prev);
        if (!next || next === prev) return prev;
        // Children go with their parents; spline labels keep up with their points.
        if (next.objects !== prev.objects) next = syncSplineLabels(next);
        // Script ids stay unique: a copy brought along gets one of its own.
        if (next.objects !== prev.objects || next.tracks !== prev.tracks || next.controllers !== prev.controllers) next = dedupeScriptNames(next, prev);
        const h = history.current;
        const now = performance.now();
        const folding = coalesce && h.coalesce === coalesce && now - h.at < 4000;
        if (!folding) {
            h.past.push(prev);
            if (h.past.length > HISTORY) h.past.shift();
            h.future = [];
        }
        h.coalesce = commit ? null : coalesce;
        h.at = now;
        projRef.current = next;
        setRev((r) => r + 1);
        return next;
    }, []);

    const commit = useCallback(() => { history.current.coalesce = null; }, []);

    const undo = useCallback(() => {
        const h = history.current;
        if (!h.past.length) return;
        h.future.push(projRef.current);
        projRef.current = h.past.pop();
        h.coalesce = null;
        setRev((r) => r + 1);
    }, []);

    const redo = useCallback(() => {
        const h = history.current;
        if (!h.future.length) return;
        h.past.push(projRef.current);
        projRef.current = h.future.pop();
        h.coalesce = null;
        setRev((r) => r + 1);
    }, []);

    // The project as last saved or opened: anything else is unsaved work.
    const savedRef = useRef(projRef.current);
    const isDirty = () => projRef.current !== savedRef.current;

    // Which inspector groups are open ('ownerId:group'): all start closed, and
    // one opened stays open. Kept with the project when it is saved, but not
    // part of its history, so opening one is neither undone nor unsaved work.
    const openGroups = useRef(new Set(projRef.current.ui?.openGroups || []));
    const groupOpen = useCallback((key) => openGroups.current.has(key), []);
    const setGroupOpen = useCallback((key, on) => {
        if (on) openGroups.current.add(key); else openGroups.current.delete(key);
    }, []);
    // The outliner's folds the same way: its sections ('section:media'),
    // scenes and objects with parts, each open or closed as it was left.
    // Only the ones toggled are kept; the rest show as they start.
    const outline = useRef(new Map(Object.entries(projRef.current.ui?.outline || {})));
    const outlineOpen = useCallback((key, def = true) => (outline.current.has(key) ? outline.current.get(key) : def), []);
    const setOutlineOpen = useCallback((key, on) => { outline.current.set(key, !!on); }, []);
    /** `p` as written to a file: with the open groups and folds of things it still has. */
    const withUi = (p) => {
        const owners = new Set([...p.objects, ...p.controllers, ...(p.variables || [])].map((o) => o.id));
        const open = Array.from(openGroups.current).filter((k) => owners.has(k.slice(0, k.indexOf(':'))));
        const folds = new Set([...p.scenes, ...p.objects].map((o) => o.id).concat(groupsOf(p).map((g) => groupFoldKey(g.id))));
        const outlineKept = Object.fromEntries(Array.from(outline.current).filter(([k]) => k.startsWith('section:') || folds.has(k)));
        return { ...p, ui: { ...(p.ui || {}), openGroups: open, outline: outlineKept } };
    };

    const replaceProject = useCallback((p0) => {
        // Spline points as objects, for files from before they were.
        const p = syncSplineLabels(p0);
        history.current = { past: [], future: [], coalesce: null, at: 0 };
        projRef.current = p;
        savedRef.current = p;
        openGroups.current = new Set(p.ui?.openGroups || []);
        outline.current = new Map(Object.entries(p.ui?.outline || {}));
        transportRef.current.seek(0);
        cueRef.current = 0;
        setSelection(null);
        // What was being done to the last one ends with it. (A path being recorded: see below.)
        engineRef.current?.stopSceneFit();
        setSceneFit(null);
        setRoto((r) => (r.on ? { ...r, on: false } : r));
        setMeshEdit((m) => (m.on ? { ...m, on: false } : m));
        setCornerOn(null);
        setRev((r) => r + 1);
    }, []);

    // A project open before the Sun's softness became centimetres (or before
    // the points and wireframe had their own Placement and pulse) converts
    // once, as a file would on opening.
    useEffect(() => { apply((p) => migrateProjectOverlays(migrateSuns(p)), true); }, [apply]);

    // ---- Engine ---------------------------------------------------------------------

    useEffect(() => {
        const engine = new Engine();
        engine.mount(mountRef.current);
        engine.setLibrary(() => libraryRef.current);
        engine.setLooks(() => looksRef.current);
        engine.setMeshEdits(() => meshEditsRef.current);
        engineRef.current = engine;
        // A handle for poking at it from the console while developing.
        if (process.env.NODE_ENV !== 'production') {
            window.__compositor = {
                engine, project: () => projRef.current, seek: (t) => transportRef.current.seek(t), mix: () => transportRef.current.buffer,
            };
        }
        const offPick = engine.on('pick', (id) => setSelection(id ? { kind: 'object', id } : null));
        // A scan's mesh edited: kept at once (the engine reads it next frame), saved when asked.
        // `fp` is where the edits are kept: the scan's fingerprint, or fingerprint#take for a take's own.
        const offMeshEdit = engine.on('meshEdit', ({ fp, take, doc, save }) => {
            if (!fp) return;
            const cur = meshEditsRef.current[fp];
            const next = {
                ...meshEditsRef.current,
                [fp]: { takes: Array.from(new Set([...(cur?.takes || []), take])), updatedAt: Date.now(), doc },
            };
            meshEditsRef.current = next;
            setMeshEdits(next);
            engine.dirty = true;
            if (!save) return;
            const n = ++meshEditsSave.current;
            setMeshEditsSaved('saving');
            saveMeshEdits(next).then((where) => { if (n === meshEditsSave.current) setMeshEditsSaved(where); });
        });
        const offMeshExit = engine.on('meshEditExit', () => setMeshEdit((m) => ({ ...m, on: false })));
        const offEdit = engine.on('edit', (id, patch, done) => {
            const isTake = projRef.current.objects.find((o) => o.id === id)?.type === 'take';
            apply((p) => ({
                ...p,
                objects: p.objects.map((o) => (o.id === id ? { ...o, params: { ...o.params, ...patch } } : o)),
            }), done, `gizmo:${id}`);
            if (isTake) engine.dirty = true;
        });
        const offChange = engine.on('change', () => setTick((n) => n + 1));
        const offPickCorner = engine.on('cornerPick', (i) => setCornerHandle(i));
        // A click on a Manifold whose points are being edited picks a strand.
        const offStrand = engine.on('strandPick', (id, strand) => { setManifoldStrand(strand); setCornerHandle(ALL_POINTS); });
        const offCorners = engine.on('corners', (ev) => {
            if (ev.kind === 'screen') {
                editAssetRef.current(ev.entryId, (a) => ({ ...a, screen: { ...DEFAULT_SCREEN, ...a.screen, corners: ev.corners } }), ev.done);
                return;
            }
            if (ev.kind === 'manifold') {
                // Moves made to its generated strands are kept as edits on top of the generator; hand-drawn ones move.
                apply((p) => ({
                    ...p,
                    objects: p.objects.map((o) => (o.id === ev.objectId
                        ? { ...o, params: { ...o.params, ...ev.patchFor(o.params, ev.corners, ev.handle) } }
                        : o)),
                }), ev.done, `corners:${ev.objectId}`);
                return;
            }
            if (ev.kind === 'spline') {
                // A dragged point becomes numbers; the rest keep what they were written as.
                const str = (v) => String(Math.round(v * 1e4) / 1e4);
                apply((p) => ({
                    ...p,
                    objects: p.objects.map((o) => {
                        if (o.id !== ev.objectId) return o;
                        const pts = (o.params.points || []).map((pt, i) => (
                            ev.handle >= ev.corners.length || i === ev.handle ? ev.corners[i].map(str) : pt
                        ));
                        return { ...o, params: { ...o.params, points: pts } };
                    }),
                }), ev.done, `corners:${ev.objectId}`);
                return;
            }
            const key = ev.kind === 'window' ? 'corners' : ev.key;
            apply((p) => ({
                ...p,
                objects: p.objects.map((o) => (o.id === ev.objectId ? { ...o, params: { ...o.params, [key]: ev.corners } } : o)),
            }), ev.done, `corners:${ev.objectId}`);
        });
        return () => {
            offPick();
            offMeshEdit();
            offMeshExit();
            offEdit();
            offChange();
            offPickCorner();
            offStrand();
            offCorners();
            engine.dispose();
            engineRef.current = null;
            transportRef.current.dispose();
        };
    }, [apply]);

    useEffect(() => { engineRef.current?.setProject(projRef.current); }, [rev]);
    useEffect(() => { engineRef.current?.setMode(mode); }, [mode]);
    useEffect(() => {
        engineRef.current?.setEditView(editView);
        try { localStorage.setItem(EDIT_VIEW_KEY, JSON.stringify(editView)); } catch (e) { /* kept for this visit only */ }
    }, [editView]);
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine) return;
        // A take's or stage's clip picked: its scene is the one orbited.
        let scene = null;
        if (selection?.kind === 'clip') {
            const P = projRef.current;
            const clip = P.clips.find((c) => c.id === selection.id);
            scene = engine.sceneOfMedia(P.media.find((m) => m.id === clip?.mediaId));
        }
        engine.setSelection(selection?.kind === 'object' ? selection.id : null, scene);
    }, [selection]);
    useEffect(() => { engineRef.current?.setGizmoMode(gizmoMode); }, [gizmoMode]);

    // ---- The library ------------------------------------------------------------

    const saveLibraryNow = useCallback(() => {
        const n = ++librarySave.current;
        setLibrarySaved('saving');
        saveLibrary(libraryRef.current).then((where) => { if (n === librarySave.current) setLibrarySaved(where); });
    }, []);

    /** Change one asset; `save` false while dragging (saved when the drag ends). */
    const editAsset = useCallback((id, fn, save = true) => {
        const next = patchAsset(libraryRef.current, id, fn);
        libraryRef.current = next;
        setLibrary(next);
        if (engineRef.current) engineRef.current.dirty = true;
        if (save) saveLibraryNow();
    }, [saveLibraryNow]);
    /**
     * Change a take's scan correction. `patch` is per part - `{ mesh: {...} }`,
     * `{ points: {...} }`, a part set to null to reset it - or null to reset
     * the take. `save` false while a slider is dragged.
     */
    const setLook = useCallback((take, patch, save = false) => {
        const next = { ...looksRef.current };
        if (patch) {
            const cur = normaliseLook(looksRef.current[take]);
            const look = { ...cur, updatedAt: Date.now() };
            Object.entries(patch).forEach(([part, v]) => {
                look[part] = v ? { ...cur[part], ...v } : { ...LOOK_DEFAULTS };
            });
            next[take] = look;
        } else {
            delete next[take];
        }
        looksRef.current = next;
        setLooks(next);
        if (engineRef.current) engineRef.current.dirty = true;
        if (!save) return;
        const n = ++looksSave.current;
        setLooksSaved('saving');
        saveLooks(next).then((where) => { if (n === looksSave.current) setLooksSaved(where); });
    }, []);
    const saveLooksNow = useCallback(() => {
        const n = ++looksSave.current;
        setLooksSaved('saving');
        saveLooks(looksRef.current).then((where) => { if (n === looksSave.current) setLooksSaved(where); });
    }, []);

    const editAssetRef = useRef(editAsset);
    editAssetRef.current = editAsset;

    // ---- Corner editing: a selected window always; a screen or the pulse shape when asked.
    const selectedObj = selection?.kind === 'object' ? project.objects.find((o) => o.id === selection.id) : null;
    const cornerEdit = selectedObj && selectedObj.gizmo !== false
        && (selectedObj.type === 'window' || isPatchType(selectedObj.type) || selectedObj.type === 'splinePoint' || cornerOn === selectedObj.id)
        ? { objectId: selectedObj.id, handle: cornerHandle, strand: selectedObj.type === 'manifold' ? manifoldStrand : null } : null;
    const cornerKey = cornerEdit ? `${cornerEdit.objectId}:${cornerEdit.handle}:${cornerEdit.strand || ''}` : '';
    useEffect(() => {
        const [objectId, handle, strand] = cornerKey.split(':');
        engineRef.current?.setCornerEdit(cornerKey ? { objectId, handle: Number(handle), strand: strand || null } : null);
    }, [cornerKey]);
    // A newly selected thing's handles start on all of them at once.
    const selectedIsSpline = selectedObj?.type === 'spline' || selectedObj?.type === 'manifold';
    // (Or on one point, when a spline's point asked to be moved.)
    const pendingHandle = useRef(null);
    useEffect(() => {
        setCornerHandle(pendingHandle.current ?? (selectedIsSpline ? ALL_POINTS : 4));
        pendingHandle.current = null;
        // Another object: no strand of it picked yet.
        setManifoldStrand(null);
    }, [selection, selectedIsSpline]);
    /** Spline `id` selected, its point `i` picked to drag in the viewport. */
    const pickSplinePoint = useCallback((id, i) => {
        pendingHandle.current = i;
        setSelection({ kind: 'object', id });
        setCornerOn(id);
        setCornerHandle(i);
    }, []);

    // ---- Roto -------------------------------------------------------------------

    useEffect(() => {
        const engine = engineRef.current;
        if (!engine) return;
        const sc = projRef.current.scenes.find((x) => x.take === roto.take);
        const intr = engine.rig(sc?.id)?.track?.intrinsics;
        engine.setRoto({ on: roto.on, plain: roto.plain, aspect: intr ? intr.width / intr.height : null });
        if (roto.on) setMode('preview');
    }, [roto]);
    // ---- Mesh edit mode --------------------------------------------------------------

    useEffect(() => { engineRef.current?.setMeshEdit(meshEdit); }, [meshEdit]);
    // One mode at a time: rotoscoping draws the footage alone.
    useEffect(() => { if (roto.on) setMeshEdit((m) => (m.on ? { ...m, on: false } : m)); }, [roto.on]);
    useEffect(() => { if (meshEdit.on) setRoto((r) => (r.on ? { ...r, on: false } : r)); }, [meshEdit.on]);
    useEffect(() => { engineRef.current?.setAnalysis(analysis); }, [analysis]);
    useEffect(() => { transportRef.current.setMuted(muted); }, [muted]);

    const duration = projectDuration(project);
    const durationRef = useRef(duration);
    durationRef.current = duration;
    const loopRef = useRef(loop);
    loopRef.current = loop;

    // The render loop.
    useEffect(() => {
        let raf = 0;
        let last = performance.now();
        const frame = () => {
            raf = requestAnimationFrame(frame);
            const engine = engineRef.current;
            const tr = transportRef.current;
            if (!engine || engine.exporting) return;
            const now = performance.now();
            const dt = Math.min(0.1, (now - last) / 1000);
            last = now;
            let t = tr.now();
            if (tr.playing && t >= durationRef.current) {
                if (loopRef.current) { tr.seek(0); t = 0; } else { tr.pause(); tr.seek(durationRef.current); t = durationRef.current; setPlaying(false); }
            }
            engine.renderAt(t, { playing: tr.playing, dt: tr.playing ? dt : 0 });
            ticker.run(t, engine.lastFrame);
            if (timeReadout.current) timeReadout.current.textContent = fmtTime(t, projRef.current.output.fps);
        };
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, [ticker]);

    // ---- Sound: the mix the transport plays, and what the controllers hear --------

    const audioKey = useMemo(() => JSON.stringify({
        c: project.clips.map((c) => [c.trackId, c.mediaId, c.start, c.in, c.dur, c.rate, c.loop, c.withAudio, clipPitch(c)]),
        t: project.tracks.map((t) => [t.id, t.kind, t.params?.visible, t.params?.gain, t.params?.vizGain, t.params?.soundHidden]),
        // The video tracks some controller listens to (their sound is analysed alone).
        l: [...new Set(project.controllers.map((c) => c.track).filter(Boolean))].sort(),
        m: project.media.map((m) => [m.id, m.src && JSON.stringify(m.src), m.breakdown ? breakdownSoundKey(m.breakdown) : null]),
    }), [project.clips, project.tracks, project.media, project.controllers]);

    useEffect(() => {
        let alive = true;
        const timer = setTimeout(async () => {
            try {
                // What is heard; what the controllers and visualizers hear (every
                // audio track, at its Visualizer gain); and each audio track's own,
                // for the controllers that listen to one.
                const P0 = projRef.current;
                // (A pitched clip's sound is made the first time: a second or so a minute of it.)
                if (P0.clips.some((c) => clipPitch(c))) setStatus('Pitching audio…');
                // (And each video track a controller listens to: its clips' own sound.)
                const heard = new Set(P0.controllers.map((c) => c.track).filter(Boolean));
                const audioTracks = P0.tracks.filter((t) => t.kind === 'audio' || (t.kind === 'video' && heard.has(t.id)));
                const [program, music, ...own] = await Promise.all([
                    mixProject(P0),
                    mixProject(P0, { music: true }),
                    ...audioTracks.map((t) => mixProject(P0, { music: true, trackId: t.id })),
                ]);
                if (!alive) return;
                transportRef.current.setBuffer(program);
                setStatus(music ? 'Analysing audio…' : '');
                await new Promise((r) => setTimeout(r, 0));
                if (!alive) return;
                const tracks = new Map();
                audioTracks.forEach((t, i) => { if (own[i]) tracks.set(t.id, own[i]); });
                // (A track's own sound is heard by its controllers without any music.)
                setAnalysis(music || tracks.size ? analyse(music, tracks) : null);
                setStatus('');
            } catch (e) {
                if (alive) setStatus(`Audio: ${e.message}`);
            }
        }, 350);
        return () => { alive = false; clearTimeout(timer); };
    }, [audioKey]);

    // Waveforms for clips: audio, and the sound of videos and takes (the same
    // decode the program mix uses). Each is tried once; one with no sound
    // track shows none.
    // A sample breakdown's is what it plays now, so it is tried again when that changes.
    const waveTried = useRef(new Map());
    useEffect(() => {
        project.media.filter((m) => m.kind === 'audio' || m.kind === 'video' || m.kind === 'take').forEach(async (m) => {
            const key = m.breakdown ? breakdownSoundKey(m.breakdown) : 'file';
            if (waveTried.current.get(m.id) === key) return;
            waveTried.current.set(m.id, key);
            const buf = await mediaBuffer(m);
            if (waveTried.current.get(m.id) !== key) return;
            setAudioBuffers((prev) => {
                const next = new Map(prev);
                if (buf) next.set(m.id, buf); else next.delete(m.id);
                return next;
            });
        });
    }, [project.media, audioBuffers]);

    // ---- Takes, library, uploads ------------------------------------------------------

    // Scan takes and depth takes (backend/vidtrack/depth_take.py), each
    // with its kind (model/project takeKind). Read again when the Pipeline
    // page publishes one.
    const refreshTakes = useCallback(() => fetch(MANIFEST_URL, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : []))
        .then((list) => {
            const next = list.map((t) => ({ ...t, kind: takeKind(t) }));
            setTakes(next);
            return next;
        })
        .catch(() => null), []);

    useEffect(() => {
        refreshTakes().then((list) => { if (!list) setTakes([]); });
        listUploads().then(setUploads);
        listProjects().then(setRepoProjects);
    }, [refreshTakes]);

    // ---- Actions --------------------------------------------------------------------------

    const select = useCallback((s) => setSelection(s), []);
    const now = useCallback(() => transportRef.current.now(), []);
    // A seek of the user's own (a click on the ruler, Home, the arrows) also
    // moves the cue, as a click on FL Studio's does.
    const seek = useCallback((t) => {
        const at = Math.max(0, t);
        transportRef.current.seek(at);
        cueRef.current = at;
        if (engineRef.current) engineRef.current.dirty = true;
    }, []);

    /** Play from where the playhead is, or pause where it is. At the end, play starts again from the cue. */
    const togglePlay = useCallback(() => {
        const tr = transportRef.current;
        if (tr.playing) { tr.pause(); setPlaying(false); return; }
        if (tr.now() >= durationRef.current - 1e-3) tr.seek(cueRef.current < durationRef.current - 1e-3 ? cueRef.current : 0);
        tr.play();
        setPlaying(true);
    }, []);

    /** Stop, back to the cue; stopped there already, back to the start. */
    const stop = useCallback(() => {
        const tr = transportRef.current;
        const atCue = !tr.playing && Math.abs(tr.now() - cueRef.current) < 1e-4;
        tr.pause();
        setPlaying(false);
        if (atCue) cueRef.current = 0;
        tr.seek(cueRef.current);
        if (engineRef.current) engineRef.current.dirty = true;
    }, []);

    /** Shift + space (FL Studio's space): play from the cue, or stop and go back to it. */
    const playStop = useCallback(() => {
        if (transportRef.current.playing) stop();
        else togglePlay();
    }, [stop, togglePlay]);

    const updateObject = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, objects: p.objects.map((o) => (o.id === id ? fn(o) : o)),
    }), done, coalesce), [apply]);

    /** Spline `id`'s points changed by `fn`; `remap(i)` says where point i went (-1: removed), for its labels. */
    const editPoints = useCallback((id, fn, remap = null, done = true, coalesce = null) => apply(
        (p) => editSplinePoints(p, id, fn, remap), done, coalesce,
    ), [apply]);

    /** Spline `id`'s labels shown or hidden; `reset` puts each back where and as it was first made. */
    const setSplineLabels = useCallback((id, on, reset = false) => apply((p) => {
        const sp = p.objects.find((o) => o.id === id);
        if (!sp) return p;
        return {
            ...p,
            objects: p.objects.map((o) => {
                if (o.id === id) return { ...o, params: { ...o.params, labels: on } };
                if (reset && isPointOf(o, id)) return resetLabel(o, sp);
                return o;
            }),
        };
    }, true), [apply]);

    const setParam = useCallback((id, key, v, done = false) => updateObject(
        id, (o) => ({ ...o, params: { ...o.params, [key]: v, ...paramEffects(o.type, key, v, o.params, o.links) } }), done, `p:${id}:${key}`,
    ), [updateObject]);

    const setLink = useCallback((id, key, link) => updateObject(id, (o) => {
        const links = { ...(o.links || {}) };
        if (link) links[key] = link; else delete links[key];
        return { ...o, links };
    }, false, `l:${id}:${key}`), [updateObject]);

    const updateController = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, controllers: p.controllers.map((c) => (c.id === id ? fn(c) : c)),
    }), done, coalesce), [apply]);

    const addController = useCallback((type) => {
        // Its colour the palette's next (model/controllers.js CONTROLLER_COLORS).
        const c = makeController(newId('ctl'), type, { color: nthColor(projRef.current.controllers.length) });
        const same = projRef.current.controllers.filter((x) => x.type === type).length;
        if (same) c.name = `${c.name} ${same + 1}`;
        apply((p) => ({ ...p, controllers: [...p.controllers, c] }), true);
        return c;
    }, [apply]);

    const removeController = useCallback((id) => {
        apply((p) => ({
            ...p,
            controllers: p.controllers.filter((c) => c.id !== id).map((c) => {
                if (!(c.inputs || []).some((x) => x.controller === id)) return c;
                // An Expression keeps both its inputs: the one that read it becomes a constant 0.
                if (c.type === 'expr') return { ...c, inputs: c.inputs.map((x) => (x.controller === id ? { ...x, controller: null, value: 0 } : x)) };
                return c.type === 'logic' ? { ...c, inputs: c.inputs.filter((x) => x.controller !== id) } : c;
            }),
            objects: p.objects.map((o) => {
                if (!Object.values(o.links || {}).some((l) => l.controller === id)) return o;
                return { ...o, links: Object.fromEntries(Object.entries(o.links).filter(([, l]) => l.controller !== id)) };
            }),
            tracks: p.tracks.map((t) => ({ ...t, links: Object.fromEntries(Object.entries(t.links || {}).filter(([, l]) => l.controller !== id)) })),
            variables: (p.variables || []).map((v) => ({ ...v, links: Object.fromEntries(Object.entries(v.links || {}).filter(([, l]) => l.controller !== id)) })),
        }), true);
        setSelection(null);
    }, [apply]);

    // ---- Controller groups (model/controllerGroups.js) -------------------------------

    /** A new group, holding controller `ctrlId` if given. */
    const addControllerGroup = useCallback((ctrlId = null) => {
        const g = { id: newId('cgp'), name: nextGroupName(projRef.current) };
        apply((p) => addGroup(p, g, ctrlId), true);
        return g;
    }, [apply]);

    const ungroupControllers = useCallback((id) => apply((p) => ungroup(p, id), true), [apply]);

    const renameControllerGroup = useCallback((id, name) => apply((p) => renameGroup(p, id, name), true), [apply]);

    /** Controller `id` into `group` (or none), `{ before }` or `{ after }` a controller (or after the group's last). */
    const moveControllerTo = useCallback((id, group, at = {}) => apply((p) => moveController(p, id, group, at), true), [apply]);

    // Open or folded: UI state, not history (as the outliner's folds are).
    const controllerGroupOpen = useCallback((id) => outlineOpen(groupFoldKey(id), true), [outlineOpen]);
    const setControllerGroupOpen = useCallback((id, on) => {
        (Array.isArray(id) ? id : [id]).forEach((g) => setOutlineOpen(groupFoldKey(g), on));
        setRev((r) => r + 1);
    }, [setOutlineOpen]);

    // ---- Variables: the names equations, splines and text read ---------------------

    const updateVariable = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, variables: (p.variables || []).map((v) => (v.id === id ? fn(v) : v)),
    }), done, coalesce), [apply]);

    /**
     * A new variable: `symbol` and `sub` if given (an equation asking for
     * one it uses), or the first greek letter no variable has yet.
     */
    const addVariable = useCallback((symbol, sub = '', select = true, over = {}) => {
        const vars = projRef.current.variables || [];
        const taken = new Set(vars.map((v) => `${v.symbol}_${v.sub || ''}`));
        let sym = symbol;
        if (!sym) sym = (VARIABLE_LETTERS.find(([c]) => !taken.has(`${c}_`)) || VARIABLE_LETTERS[7])[0];
        const v = makeVariable(sym, sub, over);
        apply((p) => ({ ...p, variables: [...(p.variables || []), v] }), true);
        if (select) setSelection({ kind: 'variable', id: v.id });
        return v;
    }, [apply]);

    const removeVariable = useCallback((id) => {
        apply((p) => ({ ...p, variables: (p.variables || []).filter((v) => v.id !== id) }), true);
        setSelection(null);
    }, [apply]);

    const setVariableLink = useCallback((id, link) => updateVariable(id, (v) => {
        const links = { ...(v.links || {}) };
        if (link) links.value = link; else delete links.value;
        return { ...v, links };
    }, false, `vl:${id}`), [updateVariable]);

    // ---- Scripts: Python run every frame to override parameters ---------------------------

    const updateScript = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, scripts: (p.scripts || []).map((s) => (s.id === id ? fn(s) : s)),
    }), done, coalesce), [apply]);

    const addScript = useCallback(() => {
        const n = (projRef.current.scripts || []).length + 1;
        const s = makeScript(`Script ${n}`, '');
        apply((p) => ({ ...p, scripts: [...(p.scripts || []), s] }), true);
        setSelection({ kind: 'script', id: s.id });
        return s;
    }, [apply]);

    const removeScript = useCallback((id) => {
        apply((p) => ({ ...p, scripts: (p.scripts || []).filter((s) => s.id !== id) }), true);
        setSelection(null);
    }, [apply]);

    /** Script `id` moved `by` places in the running order (earlier runs first; later writes win). */
    const moveScript = useCallback((id, by) => apply((p) => {
        const list = (p.scripts || []).slice();
        const i = list.findIndex((s) => s.id === id);
        const j = Math.max(0, Math.min(list.length - 1, i + by));
        if (i < 0 || i === j) return p;
        const [s] = list.splice(i, 1);
        list.splice(j, 0, s);
        return { ...p, scripts: list };
    }, true), [apply]);

    /**
     * The name scripts call an object, track or controller by (`kind`
     * 'objects' | 'tracks' | 'controllers'); empty goes back to its own id.
     * `rewrite` changes the scripts that named it by `from` too, in the same
     * undo step.
     */
    const setScriptId = useCallback((kind, id, sid, rewrite = null) => apply((p) => {
        const list = (p[kind] || []).map((e) => {
            if (e.id !== id) return e;
            const out = { ...e };
            if (sid && sid !== e.id) out.sid = sid; else delete out.sid;
            return out;
        });
        const scripts = rewrite
            ? (p.scripts || []).map((s) => {
                const src = renameInSource(s.src, rewrite.from, rewrite.to);
                return src === s.src ? s : { ...s, src };
            })
            : p.scripts;
        return { ...p, [kind]: list, scripts };
    }, true), [apply]);

    const newCutId = useCallback(() => newId('cut'), []);

    const cutSwitch = useCallback((id, state) => {
        // Down, never up, so the cut is in force at the playhead it was made at;
        // exactly on the tempo grid's line when the playhead is on one and cuts snap to it.
        const now = transportRef.current.now();
        const grid = gridOf(projRef.current);
        const line = gridSnaps(grid, 'cuts') ? onGridLine(now, grid) : null;
        const t = line ?? Math.floor(now * 1000) / 1000;
        updateController(id, (c) => {
            const cuts = c.cuts.filter((k) => Math.abs(k.t - t) > 1e-3);
            const s = state ?? ((c.cuts.filter((k) => k.t <= t).pop()?.s ?? 0) + 1) % c.states.length;
            cuts.push({ id: newId('cut'), t, s });
            cuts.sort((a, b) => a.t - b.t);
            // A cut only ever adds (or replaces the one at the playhead):
            // the cuts after it stay exactly where and what they were, even
            // where one now repeats the state before it.
            return { ...c, cuts };
        }, true);
    }, [updateController]);

    const addKey = useCallback((id, t, v) => updateController(id, (c) => ({
        ...c,
        // To the microsecond, so a key put on the tempo grid stays on it.
        keys: [...c.keys.filter((k) => Math.abs(k.t - t) > 1e-3), { id: newId('key'), t: Math.round(t * 1e6) / 1e6, v }].sort((a, b) => a.t - b.t),
    }), true), [updateController]);

    // Where something new should stand: the middle of the scan.
    // `floor` stands it on the lowest of the scan's points instead.
    const scanCentre = (sceneId, floor = false) => {
        const rig = engineRef.current?.rig(sceneId);
        const c = rig?.sphere?.center;
        const r = (v) => Math.round(v * 1000) / 1000;
        if (!c) return { posX: 0, posY: 0, posZ: 0 };
        let y = c.y;
        // A depth take knows its ground from its current frame.
        if (floor && rig.floorY != null) y = rig.floorY;
        else if (floor && rig.cloud) {
            const g = rig.cloud.geometry;
            if (!g.boundingBox) g.computeBoundingBox();
            y = g.boundingBox.min.y;
        }
        return { posX: r(c.x), posY: r(y), posZ: r(c.z) };
    };
    const scanRadius = (sceneId) => engineRef.current?.rig(sceneId)?.sphere?.radius || 1;

    const addObject = useCallback(function addObject(what0, sceneId, meterAs = null, flat = false, given = null) {
        // 'frame:text' is a Text laid over the frame (2D) rather than in the scene.
        const inFrame = flat || what0.startsWith('frame:');
        const what = what0.startsWith('frame:') ? what0.slice(6) : what0;
        // 'shape:sphere' is a Shape that starts as a sphere.
        const [type, shapeKind] = what.startsWith('shape:') ? ['shape', what.slice(6)] : [what, null];
        // 'meter:scope' is a Visualizer that starts as an oscilloscope, shaped for it.
        const [, meterKind] = type.startsWith('meter:') ? type.split(':') : [null, null];
        if (meterKind) return addObject('meter', sceneId, meterKind, inFrame);
        // 'camera:solve' is a Camera whose pose is the take's solve.
        if (type === 'camera:solve') {
            // No gizmo: moving it would change nothing, the solve places it.
            const obj = makeObject('camera', sceneId, { params: { source: 'solve' }, gizmo: false });
            const same = projRef.current.objects.filter((o) => o.type === 'camera' && o.sceneId === sceneId && o.params.source === 'solve').length;
            obj.name = same ? `Solve camera ${same + 1}` : 'Solve camera';
            apply((p) => ({ ...p, objects: [...p.objects, obj] }), true);
            setSelection({ kind: 'object', id: obj.id });
            return obj;
        }
        let params = {};
        let extra;
        if (sceneId) {
            // (A Fractal tree grows up from where it stands.)
            const grounded = ['protagonist', 'sackboy', 'cat', 'prop', 'model', 'fractalTree'].includes(type);
            const at = scanCentre(sceneId, grounded);
            const r = scanRadius(sceneId);
            if (type === 'cloud') params = { ...at, radius: r * 1.4, pointSize: Math.max(0.0015, r * 0.004), maxPoints: 40000, samples: 20000 };
            if (type === 'curve') params = { ...at, curveScale: r * 1.2, dotSize: Math.max(0.01, r * 0.02) };
            // Written in their own units (a unit circle, a spline across -1..1), scaled to the scene.
            if (type === 'equation' || type === 'spline' || type === 'soundSpline') params = { ...at, scale: Math.round(r * 0.6 * 1000) / 1000 || 1 };
            // A Manifold is about four units across in its own: scaled to a little over half the scan's.
            if (type === 'manifold') params = { ...at, scale: Math.round(r * 0.3 * 1000) / 1000 || 1 };
            // A Bulb is about three units across in its own (a third of the scan's), a Fractal tree about as tall (a little over half).
            if (type === 'bulb') params = { ...at, scale: Math.round(r * 0.25 * 1000) / 1000 || 1 };
            if (type === 'fractalTree') params = { ...at, scale: Math.round(r * 0.4 * 1000) / 1000 || 1 };
            // A glyph about a third of the scan across; a swarm through a box about the scan, or on a depth take's real scene.
            if (type === 'glyph') params = { ...at, ...(engineRef.current?.facingRotation(sceneId) || {}), pitch: Math.round(r * 0.04 * 10000) / 10000 || 0.05 };
            if (type === 'glyphSwarm') {
                const rig = engineRef.current?.rig(sceneId);
                const s3 = (k) => Math.round(r * k * 1000) / 1000 || 1;
                params = rig?.isDepth
                    ? { source: 'depth', glyphSize: Math.round((rig.zMed || r) * 0.012 * 1000) / 1000 || 0.1, count: 600 }
                    : { ...at, boxW: s3(2), boxH: s3(1), boxD: s3(2), sphereR: s3(1), glyphSize: s3(0.08) };
            }
            // A light a little over the scan's middle; fog's box about the scan, its level the scan's floor.
            if (type === 'light') params = { ...at, posY: Math.round((at.posY + r * 0.5) * 1000) / 1000, range: Math.round(r * 3 * 100) / 100 };
            if (type === 'fog') {
                const floor = scanCentre(sceneId, true);
                const s = (k) => Math.round(r * k * 1000) / 1000 || 1;
                params = {
                    ...at, posY: floor.posY, width: s(1.6), height: s(0.6), depth: s(1.6), noiseScale: s(0.3), density: Math.round((0.6 / r) * 1000) / 1000 || 0.08,
                };
            }
            if (type === 'shape') {
                // A fifth of the scan across, at its middle.
                const s = Math.round(r * 0.2 * 1000) / 1000 || 0.5;
                const h = Math.round(s * 500) / 1000;
                params = {
                    ...at, shape: shapeKind || 'box', width: s, height: s, depth: s, radius: h, radiusTop: h, radiusBottom: h, tube: Math.round(s * 160) / 1000,
                };
            }
            if (type === 'protagonist') {
                const it = makeModelItem('x', at, 'stand');
                params = { ...it.op };
                extra = { pose: it.pose };
            }
            if (type === 'sackboy') {
                const it = makeSackboyItem('x', at, 'stand');
                params = { ...it.op };
                extra = { pose: it.pose };
            }
            if (type === 'cat') {
                const it = makeCatItem('x', at, 'stand');
                params = { ...it.op };
                extra = { pose: it.pose };
            }
            // A model's nod keeps the project's tempo (its lib's own default is a number).
            if (['protagonist', 'sackboy', 'cat'].includes(type)) params.bpm = null;
            // A model stands at the scan's middle, a little under half its size (a stage's: a unit high at the origin).
            if (type === 'model' && engineRef.current?.rig(sceneId)?.sphere) params = { ...at, size: Math.round(r * 0.4 * 1000) / 1000 || 1 };
            if (type === 'prop') {
                const first = libraryRef.current.assets.find((a) => a.category !== 'screen') || libraryRef.current.assets[0];
                params = { ...at, assetId: first?.id || '' };
            }
            if (type === 'camera') {
                const cam = engineRef.current?.freeCamera;
                if (cam) {
                    const e = cam.rotation.clone().reorder('YXZ');
                    const d = (v) => Math.round((v * 180) / Math.PI * 100) / 100;
                    params = { posX: cam.position.x, posY: cam.position.y, posZ: cam.position.z, rotX: d(e.x), rotY: d(e.y), rotZ: d(e.z), fov: cam.fov };
                }
            }
            if (type === 'window' || isPatchType(type)) {
                let corners = engineRef.current?.windowCorners(sceneId);
                if (corners && type === 'meter') {
                    // Wide for most, square for the stereo field, tall for levels.
                    const [tl, tr, br, bl] = corners;
                    const mid = [0, 1, 2].map((k) => (tl[k] + tr[k] + br[k] + bl[k]) / 4);
                    const h = [0, 1, 2].map((k) => (tr[k] - tl[k]) / 2);
                    const v = [0, 1, 2].map((k) => (tl[k] - bl[k]) / 2);
                    const at = (a, b) => [0, 1, 2].map((k) => Math.round((mid[k] + h[k] * a + v[k] * b) * 1e4) / 1e4);
                    const [ax, ay] = { stereo: [0.6, 0.6], levels: [0.2, 0.6] }[meterAs] || [1.5, 0.6];
                    corners = [at(-ax, ay), at(ax, ay), at(ax, -ay), at(-ax, -ay)];
                } else if (corners && type === 'text') {
                    // A line of text: half again as wide, half as tall.
                    const [tl, tr, br, bl] = corners;
                    const mid = [0, 1, 2].map((k) => (tl[k] + tr[k] + br[k] + bl[k]) / 4);
                    const h = [0, 1, 2].map((k) => (tr[k] - tl[k]) / 2);
                    const v = [0, 1, 2].map((k) => (tl[k] - bl[k]) / 2);
                    const at = (a, b) => [0, 1, 2].map((k) => Math.round((mid[k] + h[k] * a + v[k] * b) * 1e4) / 1e4);
                    corners = [at(-1.5, 0.5), at(1.5, 0.5), at(1.5, -0.5), at(-1.5, -0.5)];
                }
                if (corners) params = { corners };
            }
        }
        if (type === 'spline' || type === 'soundSpline') {
            // A symbol of its own: the next capital no spline has (a Sound spline's M if it's free).
            const used = new Set(projRef.current.objects.filter(isSplineObject).map(splineSymbol));
            const free = type === 'soundSpline' && !used.has('M') ? ['M'] : SPLINE_LETTERS.find(([c]) => !used.has(c));
            if (free) params = { ...params, symbol: free[0] };
        }
        if (type === 'meter' && meterAs) {
            params = { ...params, kind: meterAs, ...METER_PRESETS[meterAs] };
            // Square over the frame, whatever the output's shape.
            const out = projRef.current.output;
            if (meterAs === 'stereo' && out?.width && out?.height) params.frameW = Math.round(params.frameH * (out.height / out.width) * 1000) / 1000;
        }
        if (inFrame && isPatchType(type)) params = { ...params, space: 'frame' };
        if (given) params = { ...params, ...given.params };
        const obj = makeObject(type, sceneId, { params, extra });
        if (given?.name) obj.name = given.name;
        if (type === 'meter') obj.name = METER_KINDS.find(([v]) => v === obj.params.kind)?.[1] || obj.name;
        // A shape is named for what it starts as (Cube, Sphere 2…).
        const kind = type === 'shape' ? obj.params.shape : null;
        if (kind && !given?.name) obj.name = SHAPE_KINDS.find(([v]) => v === kind)?.[1] || obj.name;
        const same = projRef.current.objects.filter((o) => o.type === type && o.sceneId === sceneId && (!kind || o.params.shape === kind)
            && (type !== 'meter' || o.params.kind === obj.params.kind)
            // Solve cameras are named apart (Solve camera, Solve camera 2…).
            && (type !== 'camera' || o.params.source !== 'solve')).length;
        if (same && !given?.name) obj.name = `${obj.name} ${same + 1}`;
        // A given name (Ground, Wall…) is numbered among its scene's own.
        if (given?.name) {
            const taken = new Set(projRef.current.objects.filter((o) => o.sceneId === sceneId).map((o) => o.name));
            for (let i = 2; taken.has(obj.name); i++) obj.name = `${given.name} ${i}`;
        }
        // A Bulb or a Fractal tree opens on its first group, where its tool's presets load; a Glyph or swarm on its glyphs.
        if (['bulb', 'fractalTree', 'glyph', 'glyphSwarm'].includes(type)) openGroups.current.add(`${obj.id}:${OBJECT_TYPES[type].groups[0].title}`);
        // A Lit area on all it has: how far it has got, and what its surface is.
        if (type === 'area') OBJECT_TYPES.area.groups.forEach((g) => openGroups.current.add(`${obj.id}:${g.title}`));
        apply((p) => ({ ...p, objects: [...p.objects, obj] }), true);
        setSelection({ kind: 'object', id: obj.id });
        return obj;
    }, [apply]);

    // ---- Scene geometry: stand-ins fitted to a depth take's real scene ----------------------
    // (ui/SceneGeometry.js, engine/sceneFitTool.js). A fit is made a Shape and
    // selected, and picking ends there, so its gizmo is there to use (Shift
    // held: another). Anything else begun, or selected, ends it too.
    const [sceneFit, setSceneFit] = useState(null); // { sceneId, kind } while picking
    const sceneFitRef = useRef(null);
    sceneFitRef.current = sceneFit;
    const fitMade = useRef(null); // what a fit just made and selected (selecting that isn't leaving)
    const placeFit = useCallback((sceneId, fit) => {
        // (A Lit area, once it has found itself, keeps off what is much brighter than it.)
        const learn = (id, tries = 0) => setTimeout(() => {
            const v = engineRef.current?.areaBright(id);
            if (v == null) { if (tries < 20) learn(id, tries + 1); return; }
            updateObject(id, (o) => ({ ...o, params: { ...o.params, areaBright: v } }), true);
        }, 150);
        // (Picked again for one there is: it goes to where that click was.)
        if (sceneFitRef.current?.into) {
            const { into } = sceneFitRef.current;
            updateObject(into, (o) => ({ ...o, params: { ...o.params, ...fit.params } }), true);
            fitMade.current = into;
            learn(into);
            setStatus(fit.note);
            return;
        }
        fitMade.current = addObject(fit.type || `shape:${fit.params.shape}`, sceneId, null, false, { name: fit.name, params: fit.params })?.id || null;
        if (fit.type === 'area' && fitMade.current) learn(fitMade.current);
        setStatus(fit.note);
    }, [addObject, updateObject]);
    const stopSceneFit = useCallback(() => {
        engineRef.current?.stopSceneFit();
        setSceneFit(null);
    }, []);
    const startSceneFit = useCallback((sceneId, kind, into = null) => {
        engineRef.current?.startSceneFit({
            sceneId,
            kind,
            onFit: (fit) => placeFit(sceneId, fit),
            onMessage: setStatus,
            onDone: () => { engineRef.current?.stopSceneFit(); setSceneFit(null); },
        });
        setSceneFit({ sceneId, kind, into });
        setMeshEdit((m) => (m.on ? { ...m, on: false } : m));
        setRoto((r) => (r.on ? { ...r, on: false } : r));
        fitMade.current = null;
        setStatus({
            box: 'Pick a box: click a face, or drag round one',
            ground: 'Click the ground',
            area: 'Click a surface to light it',
        }[kind] || 'Pick a plane: click a surface, or drag round one');
    }, [placeFit]);
    const selKey = selection ? `${selection.kind}:${selection.id || ''}` : '';
    const selWas = useRef(selKey);
    useEffect(() => {
        const was = selWas.current;
        selWas.current = selKey;
        const fit = sceneFitRef.current;
        if (!fit || was === selKey || selKey === `object:${fitMade.current}`) return;
        // (The Take it is picked for has its buttons.)
        if (projRef.current.objects.some((o) => o.type === 'take' && o.sceneId === fit.sceneId && selKey === `object:${o.id}`)) return;
        stopSceneFit();
    }, [selKey, stopSceneFit]);
    useEffect(() => { if (sceneFitRef.current && (roto.on || meshEdit.on)) stopSceneFit(); }, [roto.on, meshEdit.on, stopSceneFit]);
    const fitGround = useCallback(async (sceneId) => {
        setStatus('Finding the ground across the take\u2026');
        try {
            const fit = await engineRef.current.fitGround(sceneId);
            placeFit(sceneId, fit);
        } catch (e) {
            setStatus(`Couldn\u2019t find the ground: ${e.message}`);
        }
    }, [placeFit]);

    /**
     * Something in the program's stack (model/stack.js: a 2D object, an
     * effect, the video tracks) moved: `by` places up (toward the front, +1)
     * or down, or to just `where` ('above' / 'below') `ref`, or 'front' /
     * 'back' (`to`). False when it isn't in the stack.
     */
    const restack = useCallback((id, how = {}) => {
        const p = projRef.current;
        const now = stackOf(p);
        const at = now.indexOf(id);
        if (at < 0) return false;
        let next;
        if (how.to === 'front') next = restack_(p, id, { by: now.length });
        else if (how.to === 'back') next = restack_(p, id, { by: -now.length });
        else next = restack_(p, id, how);
        if (sameStack(next, now) && sameStack(p.stack, now)) return true;
        apply((q) => ({ ...q, stack: next }), true);
        const obj = p.objects.find((o) => o.id === id);
        const pos = next.length - next.indexOf(id);
        setStatus(`${obj ? obj.name : 'Video tracks'}: ${pos === 1 ? 'on top' : `${pos} of ${next.length} from the top`} of the layers`);
        return true;
    }, [apply]);

    const removeObject = useCallback((id) => {
        // A spline's point: deleting it deletes the point.
        const o0 = projRef.current.objects.find((o) => o.id === id);
        if (o0?.type === 'splinePoint') {
            const next = apply((p) => removePoint(p, id), true);
            if (next.objects.some((o) => o.id === id)) setStatus('A spline keeps at least one point');
            else setSelection(null);
            return;
        }
        apply((p) => ({
            ...p,
            objects: p.objects.filter((o) => o.id !== id),
            clips: p.clips.map((c) => {
                let out = c.camera === id ? { ...c, camera: undefined } : c;
                // A blend's end that was this camera falls back to the take's view.
                const bl = out.cameraBlend;
                if (bl && (bl.from === id || bl.to === id)) {
                    out = { ...out, cameraBlend: { ...bl, from: bl.from === id ? 'solve' : bl.from, to: bl.to === id ? 'solve' : bl.to } };
                }
                return out;
            }),
        }), true);
        setSelection(null);
    }, [apply]);

    /**
     * An Equation drawn the way a Curve is: its shape's formula times its
     * size, as points, flowing, jittered and pulsed the same, beside it.
     * The Curve stays.
     */
    const curveToEquation = useCallback((id) => {
        const src = projRef.current.objects.find((o) => o.id === id && o.type === 'curve');
        if (!src) return null;
        const p = src.params;
        const f = CURVE_FORMULAS[p.funcId] || CURVE_FORMULAS.helix;
        const S = p.curveScale ?? 8;
        const k = (e) => (S === 1 ? e : `${S}*(${e})`);
        const obj = makeObject('equation', src.sceneId, {
            name: `${src.name} (equation)`,
            params: {
                fx: k(f.x),
                fy: k(f.y),
                fz: k(f.z),
                rangeFrom: f.from,
                rangeTo: f.to,
                mode: 'points',
                pointShape: 'tetra',
                dotCount: p.dotCount,
                // A Curve's tetrahedra are 1.2 times its dot size across.
                dotSize: Math.round((p.dotSize ?? 0.045) * 1.2 * 1e4) / 1e4,
                jitter: Math.round((p.jitter ?? 0) * S * 1e4) / 1e4,
                flowSpeed: p.flowSpeed,
                reactivity: p.reactivity,
                colorStart: p.startColor,
                colorEnd: p.endColor,
                opacity: p.opacity ?? 1,
                depthLayer: p.depthLayer,
                visible: p.visible,
                ...Object.fromEntries(['posX', 'posY', 'posZ', 'rotX', 'rotY', 'rotZ', 'scale'].map((key) => [key, p[key]])),
            },
        });
        obj.links = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(src.links || {}).filter(([key]) => (
            ['opacity', 'visible', 'posX', 'posY', 'posZ', 'rotX', 'rotY', 'rotZ', 'scale', 'jitter', 'flowSpeed', 'reactivity'].includes(key)
        )))));
        apply((pr) => {
            const i = pr.objects.findIndex((o) => o.id === id);
            const objects = [...pr.objects];
            objects.splice(i + 1, 0, obj);
            return { ...pr, objects };
        }, true);
        setSelection({ kind: 'object', id: obj.id });
        return obj;
    }, [apply]);

    /** Text over the frame moved a little down and right, for a copy of it. */
    const nudgeFrame = (p) => ({
        frameX: Math.round(((p.frameX ?? 0.5) + 0.03) * 1e4) / 1e4,
        frameY: Math.round(((p.frameY ?? 0.85) + 0.03) * 1e4) / 1e4,
    });

    const duplicateObject = useCallback((id) => {
        const src = projRef.current.objects.find((o) => o.id === id);
        if (!src || OBJECT_TYPES[src.type]?.child) return;
        const copy = { ...JSON.parse(JSON.stringify(src)), id: newId(src.type), name: `${src.name} copy` };
        if (isPatchType(copy.type) && copy.params.space === 'frame') Object.assign(copy.params, nudgeFrame(copy.params));
        apply((p) => {
            const i = p.objects.findIndex((o) => o.id === id);
            const objects = [...p.objects];
            objects.splice(i + 1, 0, copy);
            const next = { ...p, objects };
            // In the layers (2D, an effect): just above what it copies.
            return stackOf(p).includes(id) ? { ...next, stack: placeAbove(next, copy.id, id) } : next;
        }, true);
        setSelection({ kind: 'object', id: copy.id });
    }, [apply]);

    const removeClip = useCallback((id) => {
        apply((p) => ({ ...p, clips: p.clips.filter((c) => c.id !== id) }), true);
        setSelection(null);
    }, [apply]);

    // ---- Copy and paste ------------------------------------------------------------
    //
    // Scene objects (and effects) go on the system clipboard as JSON, so they
    // paste into another take's scene, another project or another tab; a copy
    // is kept here too for browsers that only fire clipboard events in text
    // fields. Pasted into the scene it came from, it lands in place; into
    // another, it moves to the middle of that scene's scan.

    const CLIP_FORMAT = 'compositor-objects';
    const clipboard = useRef(null);
    const pasted = useRef(false);

    const copyable = (id) => {
        const o = projRef.current.objects.find((x) => x.id === id);
        return o && !OBJECT_TYPES[o.type]?.unique ? o : null;
    };

    const copyObject = useCallback((id) => {
        const o = copyable(id);
        if (!o) return null;
        const payload = { format: CLIP_FORMAT, version: 1, objects: [JSON.parse(JSON.stringify(o))] };
        clipboard.current = payload;
        setStatus(`Copied ${o.name}`);
        return payload;
    }, []);

    /**
     * A clip on the clipboard. A 3D stage's clip brings its stage along: the
     * paste is a new stage, its scene holding new objects made like the old.
     */
    const copyClip = useCallback((id) => {
        const payload = clipPayload(projRef.current, id);
        if (!payload) return null;
        clipboard.current = payload;
        setStatus(payload.stage ? `Copied ${payload.media.name} and everything in it` : `Copied the ${payload.media.name} clip`);
        return payload;
    }, []);

    /** The clipboard's clip at the playhead (or `at`). */
    const pasteClip = useCallback((payload, at = transportRef.current.now()) => {
        const r = pasteClipInto(projRef.current, payload, at);
        if (!r) {
            setStatus(payload?.stage ? 'Nothing to paste' : 'That clip\'s media is not in this project');
            return false;
        }
        apply(() => r.project, true);
        setSelection({ kind: 'clip', id: r.clip.id });
        setStatus(r.scene ? `Pasted a new stage, ${r.scene.name}` : 'Pasted the clip');
        return true;
    }, [apply]);

    /**
     * A controller on the clipboard: its settings, keys, cuts and inputs. The
     * paste is a new controller nothing is linked to yet.
     */
    const copyController = useCallback((id) => {
        const payload = copyControllers(projRef.current, [id]);
        if (!payload) return null;
        clipboard.current = payload;
        setStatus(`Copied ${payload.controllers[0].name}`);
        return payload;
    }, []);

    const pasteController = useCallback((payload) => {
        const r = pasteControllersInto(projRef.current, payload);
        if (!r) { setStatus('Nothing to paste'); return false; }
        apply(() => r.project, true);
        const last = r.controllers[r.controllers.length - 1];
        if (last) setSelection({ kind: 'controller', id: last.id });
        const extra = r.project.controllers.length - projRef.current.controllers.length - r.controllers.length;
        setStatus(`Pasted ${r.controllers.map((c) => c.name).join(', ')}${extra > 0 ? ` (and ${extra} it reads)` : ''}, linked to nothing yet`);
        return true;
    }, [apply]);

    const duplicateController = useCallback((id) => {
        const payload = copyControllers(projRef.current, [id]);
        if (payload) pasteController(payload);
    }, [pasteController]);

    /** A copy of a clip just after it (for a stage, with a stage of its own). */
    const duplicateClip = useCallback((id) => {
        const c = projRef.current.clips.find((x) => x.id === id);
        const payload = clipPayload(projRef.current, id);
        if (c && payload) pasteClip(payload, clipEnd(c));
    }, [pasteClip]);

    const pasteObjects = useCallback((payload) => {
        if (payload?.format === CLIP_COPY_FORMAT) return pasteClip(payload);
        if (payload?.format === CONTROLLER_COPY_FORMAT) return pasteController(payload);
        if (!payload || payload.format !== CLIP_FORMAT || !Array.isArray(payload.objects)) return false;
        const p0 = projRef.current;
        const sel = selectionRef.current;
        const selObj = sel?.kind === 'object' ? p0.objects.find((o) => o.id === sel.id) : null;
        // Into the selected object's scene, else the one on screen.
        const target = selObj?.sceneId || engineRef.current?.activeSceneId || null;
        const ctrlIds = new Set(p0.controllers.map((c) => c.id));
        const made = [];
        payload.objects.forEach((orig) => {
            // A spline's point pastes as its label: a Text of its own.
            const loose = orig.type === 'splinePoint';
            const src = loose ? {
                ...orig,
                type: 'text',
                name: `${orig.name} label`,
                parentId: undefined,
                pointLabel: undefined,
                params: { ...Object.fromEntries(Object.keys(defaultParams('text')).map((k) => [k, orig.params[k] ?? defaultParams('text')[k]])), space: 'scene' },
            } : orig;
            if (!OBJECT_TYPES[src.type] || OBJECT_TYPES[src.type].unique) return;
            const isEffect = !src.sceneId;
            if (!isEffect && !target) return;
            const sceneId = isEffect ? null : target;
            const params = { ...src.params };
            if (!isEffect && (src.sceneId !== sceneId || loose)) {
                const at = scanCentre(sceneId, ['protagonist', 'sackboy', 'cat', 'prop'].includes(src.type));
                if ('posX' in params) Object.assign(params, at);
                if (Array.isArray(params.corners) && params.corners.length) {
                    const c = params.corners;
                    const mid = [0, 1, 2].map((k) => c.reduce((a, v) => a + v[k], 0) / c.length);
                    const to = [at.posX, at.posY, at.posZ];
                    params.corners = c.map((v) => v.map((x, k) => Math.round((x - mid[k] + to[k]) * 1e4) / 1e4));
                }
                // Mattes belong to a take.
                if (src.type === 'window') params.matte = '';
            }
            // Over the frame, a copy in the same scene steps aside so it shows.
            if (isPatchType(src.type) && params.space === 'frame' && src.sceneId === sceneId) Object.assign(params, nudgeFrame(params));
            // Links to controllers this project lacks are dropped.
            const links = Object.fromEntries(Object.entries(src.links || {}).filter(([, l]) => ctrlIds.has(l.controller)));
            // A child keeps its parent only beside it, in the same scene.
            const keepParent = src.parentId && p0.objects.some((o) => o.id === src.parentId && o.sceneId === sceneId);
            const same = p0.objects.filter((o) => o.type === src.type && o.sceneId === sceneId).length + made.filter((o) => o.type === src.type).length;
            made.push({
                ...src,
                id: newId(src.type),
                sceneId,
                name: same ? `${src.name.replace(/ copy( \d+)?$/, '')} copy` : src.name,
                params,
                links,
                parentId: keepParent ? src.parentId : undefined,
                pointLabel: keepParent ? src.pointLabel : undefined,
            });
        });
        if (!made.length) {
            setStatus(target ? 'Nothing to paste' : 'Paste into a scene: show a take or select something in it');
            return false;
        }
        apply((p) => ({ ...p, objects: [...p.objects, ...made] }), true);
        setSelection({ kind: 'object', id: made[made.length - 1].id });
        const sc = p0.scenes.find((x) => x.id === made[0].sceneId);
        setStatus(`Pasted ${made.map((o) => o.name).join(', ')}${sc ? ` into ${sc.name}` : ''}`);
        return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [apply, pasteClip, pasteController]);

    /** What is selected, on the clipboard: an object, a clip or a controller. */
    const copySelection = useCallback((sel) => {
        if (sel?.kind === 'object') return copyObject(sel.id);
        if (sel?.kind === 'clip') return copyClip(sel.id);
        if (sel?.kind === 'controller') return copyController(sel.id);
        return null;
    }, [copyObject, copyClip, copyController]);

    const removeSelection = useCallback((sel) => {
        if (sel?.kind === 'object') removeObject(sel.id);
        else if (sel?.kind === 'clip') removeClip(sel.id);
        else if (sel?.kind === 'controller') removeController(sel.id);
    }, [removeObject, removeClip, removeController]);

    // The browser's own copy / paste events carry the system clipboard.
    useEffect(() => {
        const inField = (t) => isTextField(t) || !!dialogOver();
        const onCopy = (e, cut) => {
            if (inField(e.target) || (window.getSelection?.()?.toString() || '').length) return;
            const sel = selectionRef.current;
            const payload = copySelection(sel);
            if (!payload) return;
            e.clipboardData?.setData('text/plain', JSON.stringify(payload));
            e.preventDefault();
            if (cut) removeSelection(sel);
        };
        const onCut = (e) => onCopy(e, true);
        const onPaste = (e) => {
            if (inField(e.target)) return;
            let payload = null;
            try { payload = JSON.parse(e.clipboardData?.getData('text/plain') || 'null'); } catch (err) { payload = null; }
            if (![CLIP_FORMAT, CLIP_COPY_FORMAT, CONTROLLER_COPY_FORMAT].includes(payload?.format)) payload = clipboard.current;
            if (!payload) return;
            pasted.current = true;
            e.preventDefault();
            pasteObjects(payload);
        };
        window.addEventListener('copy', onCopy);
        window.addEventListener('cut', onCut);
        window.addEventListener('paste', onPaste);
        return () => {
            window.removeEventListener('copy', onCopy);
            window.removeEventListener('cut', onCut);
            window.removeEventListener('paste', onPaste);
        };
    }, [copySelection, pasteObjects, removeSelection]);

    // An effect earlier (-1: lower in the layers) or later in the chain.
    const moveEffect = useCallback((id, dir) => restack(id, { by: dir }), [restack]);

    // ---- Timeline edits ---------------------------------------------------------------------

    const updateClip = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, clips: p.clips.map((c) => (c.id === id ? fn(c) : c)),
    }), done, coalesce), [apply]);

    /**
     * Semitones (speed and pitch together) for clip `clipId`, or for every
     * clip on track `trackId`: each stretches to play the same stretch of its
     * source, and the clips after it on the track move along with it.
     */
    const setSemitones = useCallback(({ clipId = null, trackId = null }, st, done = false) => apply((p) => {
        const clip = clipId ? p.clips.find((c) => c.id === clipId) : null;
        const tid = clip ? clip.trackId : trackId;
        if (!tid) return p;
        const kinds = new Map(p.media.map((m) => [m.id, m.kind]));
        const rate = semitoneRate(st);
        const clips = retimeClips(p.clips, tid, (c) => ((clipId ? c.id === clipId : true) && kinds.get(c.mediaId) !== 'stage' ? rate : null));
        return clips === p.clips ? p : { ...p, clips };
    }, done, `semitones:${clipId || trackId}`), [apply]);

    /**
     * Pitch (tempo kept: engine/pitchShift.js) for clip `clipId`, or for
     * every clip on track `trackId`: `patch` sets its semitones and/or cents
     * ({ st, ct }). Nothing moves in time.
     */
    const setPitch = useCallback(({ clipId = null, trackId = null }, patch) => apply((p) => {
        const kinds = new Map(p.media.map((m) => [m.id, m.kind]));
        const val = (v, lim) => Math.max(-lim, Math.min(lim, Math.round(Number(v) || 0)));
        let changed = false;
        const clips = p.clips.map((x) => {
            if (!(clipId ? x.id === clipId : x.trackId === trackId) || kinds.get(x.mediaId) === 'stage') return x;
            const { pitchSt, pitchCt, ...rest } = x;
            const st = 'st' in patch ? val(patch.st, 24) : (pitchSt || 0);
            const ct = 'ct' in patch ? val(patch.ct, 100) : (pitchCt || 0);
            if (st === (pitchSt || 0) && ct === (pitchCt || 0)) return x;
            changed = true;
            return { ...rest, ...(st ? { pitchSt: st } : {}), ...(ct ? { pitchCt: ct } : {}) };
        });
        return changed ? { ...p, clips } : p;
    }, false, `pitch:${clipId || trackId}`), [apply]);

    const splitClip = useCallback((id) => {
        const t = transportRef.current.now();
        const c = projRef.current.clips.find((x) => x.id === id);
        if (!c || t <= c.start + 0.02 || t >= clipEnd(c) - 0.02) return;
        const m = projRef.current.media.find((x) => x.id === c.mediaId);
        const head = t - c.start;
        const right = {
            ...c, id: newId('clp'), start: t, dur: c.dur - head, in: m?.kind === 'stage' ? 0 : c.in + head * (c.rate || 1),
        };
        // A looping clip's source time is not linear; a split keeps the
        // right half where it was by holding its own in point.
        apply((p) => ({ ...p, clips: [...p.clips.map((x) => (x.id === id ? { ...x, dur: head } : x)), right] }), true);
        setSelection({ kind: 'clip', id: right.id });
    }, [apply]);

    const updateTrack = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, tracks: p.tracks.map((t) => (t.id === id ? fn(t) : t)),
    }), done, coalesce), [apply]);

    const setTrackLink = useCallback((id, key, link) => updateTrack(id, (t) => {
        const links = { ...(t.links || {}) };
        if (link) links[key] = link; else delete links[key];
        return { ...t, links };
    }, true), [updateTrack]);

    const addTrack = useCallback((kind) => {
        const n = projRef.current.tracks.filter((t) => t.kind === kind).length + 1;
        const t = {
            id: newId('trk'), kind, name: `${kind === 'video' ? 'V' : 'A'}${n}`,
            params: kind === 'video' ? { visible: true, opacity: 1 } : { visible: true, gain: 1, vizGain: 1 }, links: {},
        };
        // New video tracks go on top; audio at the bottom.
        apply((p) => ({ ...p, tracks: kind === 'video' ? [t, ...p.tracks] : [...p.tracks, t] }), true);
        // A new audio track is shown, where its own controllers (kick, bands) can be made, or not.
        if (kind === 'audio') setSelection({ kind: 'track', id: t.id });
        return t;
    }, [apply]);

    /** Track `id` moved before or after track `at.before` / `at.after`, among the tracks of its own kind (top video track in front). */
    const moveTrack = useCallback((id, at = {}) => apply((p) => {
        const tr = p.tracks.find((t) => t.id === id);
        const ref = p.tracks.find((t) => t.id === (at.before || at.after));
        if (!tr || !ref || ref.id === id || ref.kind !== tr.kind) return p;
        const rest = p.tracks.filter((t) => t.id !== id);
        const i = rest.indexOf(ref) + (at.after ? 1 : 0);
        const tracks = [...rest.slice(0, i), tr, ...rest.slice(i)];
        return tracks.every((t, k) => t === p.tracks[k]) ? p : { ...p, tracks };
    }, true), [apply]);

    /** Track `trackId`'s own controllers (TRACK_LISTENERS `keys`), listening to it alone (an audio track, or a video track's clips' own sound), in its group (made if it has none). */
    const addTrackControllers = useCallback((trackId, keys) => {
        const tr = projRef.current.tracks.find((t) => t.id === trackId);
        if (!tr || !keys?.length) return;
        apply((p) => {
            let g = (p.controllerGroups || []).find((x) => x.track === tr.id);
            const groups = g ? p.controllerGroups : [...(p.controllerGroups || []), (g = { id: newId('cgp'), name: tr.name, track: tr.id })];
            return { ...p, controllerGroups: groups, controllers: [...p.controllers, ...trackControllers(() => newId('ctl'), tr, keys, g.id)] };
        }, true);
    }, [apply]);

    /** Rename track `id`: its controllers' group (named after it) with it. */
    const renameTrack = useCallback((id, name) => apply((p) => {
        const old = p.tracks.find((t) => t.id === id)?.name;
        return {
            ...p,
            tracks: p.tracks.map((t) => (t.id === id ? { ...t, name } : t)),
            controllerGroups: (p.controllerGroups || []).map((g) => (g.track === id && g.name === old ? { ...g, name } : g)),
        };
    }, false, `tname:${id}`), [apply]);

    const removeTrack = useCallback((id) => {
        apply((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== id), clips: p.clips.filter((c) => c.trackId !== id) }), true);
        setSelection(null);
    }, [apply]);

    const updateMedia = useCallback((id, fn, done = false, coalesce = null) => apply((p) => ({
        ...p, media: p.media.map((m) => (m.id === id ? fn(m) : m)),
    }), done, coalesce), [apply]);

    const removeMedia = useCallback((id) => {
        // Its scene (a take's or a stage's) and everything in it go with it.
        apply((p) => pruneScenes({
            ...p, media: p.media.filter((x) => x.id !== id), clips: p.clips.filter((c) => c.mediaId !== id),
        }), true);
        setSelection(null);
    }, [apply]);

    /** Scenes `ids` deleted, with their media and everything in them. */
    const removeScenes = useCallback((ids) => {
        const p0 = projRef.current;
        const n = p0.scenes.length;
        const next = apply((p) => dropScenes(p, ids), true);
        const gone = n - next.scenes.length;
        if (!gone) return;
        // A selection inside them goes too.
        const sel = selectionRef.current;
        const alive = (kind, id) => (next[kind] || []).some((x) => x.id === id);
        if (sel && ((sel.kind === 'object' && !alive('objects', sel.id)) || (sel.kind === 'media' && !alive('media', sel.id)) || (sel.kind === 'clip' && !alive('clips', sel.id)))) setSelection(null);
        setStatus(`Deleted ${gone === 1 ? p0.scenes.find((sc) => ids.includes(sc.id))?.name || 'a scene' : `${gone} scenes`}`);
    }, [apply]);

    /** Put a media item on the timeline: a given track and time, or the playhead on the first track that suits. */
    const placeMedia = useCallback((mediaId, { trackId, at } = {}) => {
        const p0 = projRef.current;
        const m = p0.media.find((x) => x.id === mediaId);
        if (!m) return;
        const kind = m.kind === 'audio' ? 'audio' : 'video';
        const dur = Number.isFinite(m.duration) && m.duration > 0 ? m.duration : 8;
        const want = at ?? transportRef.current.now();
        let track = p0.tracks.find((t) => t.id === trackId && t.kind === kind);
        let start = want;
        if (!track) {
            const cands = p0.tracks.filter((t) => t.kind === kind);
            // Video goes on the lowest track it fits on at the playhead.
            const order = kind === 'video' ? [...cands].reverse() : cands;
            track = order.find((t) => firstFit(p0, t.id, want, dur) === want) || order[0];
            if (!track) return;
            start = firstFit(p0, track.id, want, dur);
        } else {
            start = firstFit(p0, track.id, want, dur);
        }
        const clip = {
            id: newId('clp'), trackId: track.id, mediaId, start, in: 0, dur, rate: 1, loop: 'off',
            ...(m.kind === 'take' ? { camera: 'solve' } : {}),
        };
        apply((p) => ({ ...p, clips: [...p.clips, clip] }), true);
        setSelection({ kind: 'clip', id: clip.id });
    }, [apply]);

    /** A take from the manifest into the media bin (`entry`: its manifest entry, if just read). */
    const addTake = useCallback(async (takeId, entry = null) => {
        const take = entry || takes.find((t) => t.id === takeId);
        const url = `${process.env.PUBLIC_URL}/mv/${takeId}/${takeId}.mp4`;
        const info = await probe(url, 'video');
        let created;
        apply((p) => {
            const kind = takeKind(take);
            const a = ensureTakeScene(p, takeId, take?.label, kind);
            const b = takeMedia(a.project, takeId, take?.label, info?.duration || 0, kind);
            b.media.width = info?.width;
            b.media.height = info?.height;
            created = b.media;
            // The first take sets the output frame.
            let { output } = b.project;
            if (output.auto && !p.media.some((x) => x.kind === 'take') && info?.width) {
                output = { ...output, width: info.width, height: info.height };
            }
            return { ...b.project, output };
        }, true);
        return created;
    }, [apply, takes]);

    // ---- 3D models (engine/modelObject.js) ---------------------------------------------------

    /**
     * Keep model files (and what they refer to: a glTF's .bin, an OBJ's .mtl,
     * their pictures) in this browser: each model's { name, src, files }.
     */
    const storeModels = useCallback(async (list) => {
        const models = list.filter((f) => MODEL_EXT.test(f.name));
        if (!models.length) { setStatus('No model among those files (GLB, glTF, FBX, OBJ, STL, PLY, USDZ, DAE, 3MF or 3DS).'); return []; }
        setStatus(`Importing ${models.map((f) => f.name).join(', ')}…`);
        const side = {};
        for (const f of list.filter((x) => !MODEL_EXT.test(x.name))) {
            // eslint-disable-next-line no-await-in-loop
            side[f.name] = await storeUpload(f);
        }
        const out = [];
        for (const f of models) {
            // eslint-disable-next-line no-await-in-loop
            out.push({ name: f.name.replace(/\.[^.]+$/, ''), src: await storeUpload(f), files: side });
        }
        setUploads(await listUploads());
        setStatus('');
        return out;
    }, []);

    /** Import model files into scene `sceneId`, or (null) each as a stage of its own, placed on the timeline. */
    const importModels = useCallback(async (list, sceneId = null) => {
        const models = await storeModels(Array.from(list));
        models.forEach((m) => {
            const params = { src: m.src, files: m.files };
            if (sceneId) {
                addObject('model', sceneId, null, false, { name: m.name, params });
                return;
            }
            let made;
            apply((p) => { made = addStageScene(p, m.name); return made.project; }, true);
            addObject('model', made.scene.id, null, false, { name: m.name, params });
            placeMedia(made.media.id);
        });
    }, [storeModels, addObject, apply, placeMedia]);

    /** Swap model object `id`'s file (and what it refers to) for these. */
    const replaceModel = useCallback(async (id, list) => {
        const [m] = await storeModels(Array.from(list));
        if (!m) return;
        apply((p) => ({ ...p, objects: p.objects.map((o) => (o.id === id ? { ...o, params: { ...o.params, src: m.src, files: m.files } } : o)) }), true);
    }, [storeModels, apply]);

    // The model picker: where what is picked goes (a scene's id, null for stages of their own, or { replace: id }).
    const modelRef = useRef(null);
    const modelTarget = useRef(null);
    const pickModel = useCallback((target = null) => {
        modelTarget.current = target;
        modelRef.current?.click();
    }, []);

    const addMedia = useCallback(async (what) => {
        if (what === 'file') { fileRef.current.click(); return; }
        if (what === 'stage') {
            let media;
            apply((p) => { const r = addStageScene(p, `Stage ${p.scenes.filter((s) => !s.take).length + 1}`); media = r.media; return r.project; }, true);
            placeMedia(media.id);
            return;
        }
        if (what === 'modelStage') { pickModel(null); return; }
        if (what === 'bundled') { setDialog('music'); return; }
        if (what === 'pair') { setDialog(what); return; }
        if (what === 'bundledVideo') { setDialog('video'); return; }
        if (what.startsWith('take:')) {
            const m = await addTake(what.slice(5));
            if (m) placeMedia(m.id);
        }
    }, [apply, addTake, placeMedia, pickModel]);

    const addBundledMusic = useCallback(async (id) => {
        const a = MUSIC_ASSETS.find((x) => x.id === id);
        if (!a) return;
        const url = `${process.env.PUBLIC_URL}/${a.path}`;
        const info = await probe(url, 'audio');
        const media = { id: newId('med'), kind: 'audio', name: a.name, src: { type: 'public', path: a.path }, duration: info?.duration || 0 };
        apply((p) => ({ ...p, media: [...p.media, media] }), true);
        placeMedia(media.id);
        setDialog(null);
    }, [apply, placeMedia]);

    const addBundledVideo = useCallback(async (id) => {
        const v = PUBLIC_VIDEOS.find((x) => x.id === id);
        if (!v) return;
        const path = v.id.slice('public:'.length);
        const info = await probe(`${process.env.PUBLIC_URL}/${path}`, 'video');
        const media = {
            id: newId('med'), kind: 'video', name: v.name, src: { type: 'public', path }, duration: info?.duration || 0, width: info?.width, height: info?.height,
        };
        // The first video sets the frame's shape.
        apply((p) => ({ ...p, output: outputForFirstVideo(p, info?.width, info?.height), media: [...p.media, media] }), true);
        placeMedia(media.id);
        setDialog(null);
    }, [apply, placeMedia]);

    const breakdowns = useBreakdowns({
        apply, project, projRef, placeMedia, addObject, setStatus, setSelection, engineRef,
    });

    const importFiles = useCallback(async (all) => {
        // Models (and the files they refer to) each become a stage of their own.
        const isModel = (f) => MODEL_EXT.test(f.name) || (MODEL_SIDE_EXT.test(f.name) && !/^(audio|video)\//.test(f.type) && all.some((x) => MODEL_EXT.test(x.name)));
        const files = all.filter((f) => !isModel(f));
        if (files.length < all.length) await importModels(all.filter(isModel), null);
        for (const file of files) {
            const kind = file.type.startsWith('audio') || /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(file.name) ? 'audio' : 'video';
            setStatus(`Importing ${file.name}…`);
            // eslint-disable-next-line no-await-in-loop
            const src = await importFile(file);
            const url = URL.createObjectURL(file);
            // eslint-disable-next-line no-await-in-loop
            const info = await probe(url, kind);
            URL.revokeObjectURL(url);
            const media = {
                id: newId('med'), kind, name: file.name, src, duration: info?.duration || 0, width: info?.width, height: info?.height,
            };
            // The first video sets the frame's shape.
            apply((p) => ({
                ...p,
                output: kind === 'video' ? outputForFirstVideo(p, info?.width, info?.height) : p.output,
                media: [...p.media, media],
            }), true);
            placeMedia(media.id);
        }
        setStatus('');
        listUploads().then(setUploads);
    }, [apply, placeMedia, importModels]);

    /** A sound file kept in the project's media but not placed on the timeline (for a Sound spline to read); its media id. */
    const importAudio = useCallback(async (file) => {
        setStatus(`Importing ${file.name}…`);
        const src = await importFile(file);
        const url = URL.createObjectURL(file);
        const info = await probe(url, 'audio');
        URL.revokeObjectURL(url);
        const media = { id: newId('med'), kind: 'audio', name: file.name, src, duration: info?.duration || 0 };
        apply((p) => ({ ...p, media: [...p.media, media] }), true);
        setStatus('');
        listUploads().then(setUploads);
        return media.id;
    }, [apply]);

    const relocateMedia = useCallback(async (id, file) => {
        const src = await importFile(file);
        const url = URL.createObjectURL(file);
        const m = projRef.current.media.find((x) => x.id === id);
        const info = await probe(url, m?.kind === 'audio' ? 'audio' : 'video');
        URL.revokeObjectURL(url);
        engineRef.current?.pool.drop(id);
        apply((p) => ({ ...p, media: p.media.map((x) => (x.id === id ? { ...x, src, duration: info?.duration || x.duration } : x)) }), true);
        waveTried.current.delete(id);
        setAudioBuffers((prev) => { const n = new Map(prev); n.delete(id); return n; });
        setStatus(`Relocated ${file.name}`);
    }, [apply]);

    const uploadScreenVideo = useCallback(async (file) => {
        const id = await storeUpload(file);
        setUploads(await listUploads());
        return id;
    }, []);


    // ---- Take frames (for Roto) ------------------------------------------------------------

    /** The clip of a take under `t`, else its first clip. */
    const takeClip = (take, t) => {
        const P = projRef.current;
        const m = P.media.find((x) => x.kind === 'take' && x.src?.take === take);
        if (!m) return null;
        const clips = P.clips.filter((c) => c.mediaId === m.id).sort((a, b) => a.start - b.start);
        const clip = clips.find((c) => t >= c.start && t < clipEnd(c)) || clips[0];
        return clip ? { clip, media: m } : null;
    };

    const takeFrameAt = useCallback((take, t) => {
        const rig = engineRef.current?.rig(projRef.current.scenes.find((x) => x.take === take)?.id);
        const hit = takeClip(take, t);
        if (!rig?.track || !hit) return null;
        const st = clipSourceTime(hit.clip, hit.media, t);
        if (!st) return null;
        return Math.max(0, Math.min(rig.track.frame_count - 1, Math.floor(st.time * rig.track.fps + 1e-3)));
    }, []);

    const seekTakeFrame = useCallback((take, f) => {
        const rig = engineRef.current?.rig(projRef.current.scenes.find((x) => x.take === take)?.id);
        const hit = takeClip(take, transportRef.current.now());
        if (!rig?.track || !hit) return;
        const { clip } = hit;
        // Mid-frame, so rounding cannot land on its neighbour.
        const src = (f + 0.5) / rig.track.fps;
        const t = clip.start + (src - (clip.in || 0)) / (clip.rate || 1);
        transportRef.current.pause();
        setPlaying(false);
        seek(Math.max(clip.start, Math.min(clipEnd(clip) - 1e-3, t)));
    }, [seek]);

    // ---- Cameras ------------------------------------------------------------------------

    const toggleRecord = useCallback((id) => {
        const engine = engineRef.current;
        if (!engine) return;
        if (recordingId) {
            const r = engine.stopRecording();
            setRecordingId(null);
            transportRef.current.pause();
            setPlaying(false);
            // (Its camera may have gone, which is what ended it.)
            if (r && projRef.current.objects.some((o) => o.id === r.id)) {
                const t0 = r.samples[0].t;
                const t1 = r.samples[r.samples.length - 1].t;
                updateObject(r.id, (o) => {
                    const old = (o.extra?.path || []).filter((s) => s.t < t0 || s.t > t1);
                    return { ...o, extra: { ...o.extra, path: [...old, ...r.samples].sort((a, b) => a.t - b.t) } };
                }, true);
                setStatus(`Recorded ${r.samples.length} samples, ${t0.toFixed(2)}–${t1.toFixed(2)}s`);
            }
            return;
        }
        if (mode === 'preview') setMode('orbit');
        engine.startRecording(id);
        setRecordingId(id);
        if (!transportRef.current.playing) { transportRef.current.play(); setPlaying(true); }
    }, [recordingId, mode, updateObject]);

    const cameraFromView = useCallback((id) => {
        const cam = engineRef.current?.freeCamera;
        if (!cam) return;
        const e = cam.rotation.clone().reorder('YXZ');
        const d = (v) => Math.round((v * 180) / Math.PI * 100) / 100;
        const r = (v) => Math.round(v * 1e4) / 1e4;
        updateObject(id, (o) => ({
            ...o,
            params: {
                ...o.params, posX: r(cam.position.x), posY: r(cam.position.y), posZ: r(cam.position.z), rotX: d(e.x), rotY: d(e.y), rotZ: d(e.z), fov: cam.fov, usePath: false,
            },
        }), true);
    }, [updateObject]);

    const viewFromCamera = useCallback((id) => {
        const engine = engineRef.current;
        const o = projRef.current.objects.find((x) => x.id === id);
        if (!engine || !o) return;
        const pose = cameraPoseAt(o, o.params, transportRef.current.now(), engine.lastSolve);
        engine.freeCamera.position.copy(pose.pos);
        engine.freeCamera.quaternion.copy(pose.quat);
        const fwd = engine.freeCamera.getWorldDirection(pose.pos.clone());
        engine.controls.target.copy(engine.freeCamera.position).addScaledVector(fwd, 1);
        if (mode === 'preview') setMode('orbit');
    }, [mode]);

    // ---- Files ----------------------------------------------------------------------------

    /** Save to the repo (or download, without a dev server). Resolves to whether it worked. */
    const save = useCallback(async () => {
        const p = projRef.current;
        if (repoProjects === null) {
            downloadProject(withUi(p));
            savedRef.current = p;
            setStatus('Downloaded (no dev server to save into)');
            setRev((r) => r + 1);
            return true;
        }
        try {
            const path = await saveProject(p.name || 'Untitled', withUi(p));
            savedRef.current = p;
            setStatus(`Saved to ${path}`);
            setRev((r) => r + 1);
            listProjects().then(setRepoProjects);
            return true;
        } catch (e) {
            setStatus(e.message);
            return false;
        }
    }, [repoProjects]);

    // Leaving (home, or a new project) with unsaved work asks first.
    const [leaving, setLeaving] = useState(null); // { label, go }
    const guard = useCallback((label, go) => {
        if (isDirty()) setLeaving({ label, go });
        else go();
    }, []);
    const navigate = useNavigate();

    // ---- The Pipeline page (/vfx/compositor/pipeline, ui/Pipeline.js) ----------------------
    // Drawn over the editor, which stays mounted: the project, its undo
    // history and the engine are all as they were on the way back.
    const location = useLocation();
    const onPipeline = /\/vfx\/compositor\/pipeline\/?$/.test(location.pathname);
    const pipelineRef = useRef(onPipeline);
    pipelineRef.current = onPipeline;
    const [pipelineCount, setPipelineCount] = useState(0);
    const wasPipeline = useRef(onPipeline);
    useEffect(() => {
        if (onPipeline) {
            wasPipeline.current = true;
            const tr = transportRef.current;
            if (tr?.playing) { tr.pause(); setPlaying(false); }
            return undefined;
        }
        // Back in the editor: takes it published are in Add media > Take.
        if (wasPipeline.current) refreshTakes();
        wasPipeline.current = false;
        // Runs going, as a count on the bar's Pipeline button. A peek never
        // starts the pipeline server, nor keeps it up.
        let stop = false;
        const peek = () => {
            if (document.hidden) return;
            fetch(`${PIPELINE_API}/summary?peek`, { cache: 'no-store' })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => { if (!stop) setPipelineCount(d ? d.running + d.queued : 0); })
                .catch(() => { if (!stop) setPipelineCount(0); });
        };
        peek();
        const id = setInterval(peek, 8000);
        return () => { stop = true; clearInterval(id); };
    }, [onPipeline, refreshTakes]);
    const addPublishedTake = useCallback(async (takeId) => {
        const list = await refreshTakes();
        const m = await addTake(takeId, list?.find((t) => t.id === takeId));
        if (m) placeMedia(m.id);
        navigate('/vfx/compositor');
    }, [refreshTakes, addTake, placeMedia, navigate]);
    const projectTakes = useMemo(
        () => new Set(project.media.filter((m) => m.kind === 'take').map((m) => m.src?.take)),
        [project.media],
    );

    useEffect(() => {
        const onUnload = (e) => {
            if (!isDirty()) return;
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', onUnload);
        return () => window.removeEventListener('beforeunload', onUnload);
    }, []);

    const open = useCallback(async (name) => {
        try {
            const p = await openProject(name);
            replaceProject(p);
            setDialog(null);
            setStatus(`Opened ${name}`);
        } catch (e) {
            setStatus(e.message);
        }
    }, [replaceProject]);

    // Copying and deleting saved projects, from the Open dialog. Deleting asks
    // once more (the row's bin turns into a Delete button) and moves the file
    // to compositor-projects/.trash/. The open project can be deleted too: it
    // stays open, as unsaved work, so saving it puts it back.
    const [deleting, setDeleting] = useState(null); // project name awaiting confirmation
    const copySaved = useCallback(async (name) => {
        try {
            const copy = await copyProject(name);
            setStatus(`Copied ${name} to ${copy}`);
        } catch (e) {
            setStatus(e.message);
        }
        listProjects().then(setRepoProjects);
    }, []);
    const deleteSaved = useCallback(async (name) => {
        setDeleting(null);
        try {
            const to = await deleteProject(name);
            if ((projRef.current.name || 'Untitled') === name) {
                savedRef.current = null;
                setRev((r) => r + 1);
            }
            setStatus(`Deleted ${name} (moved to ${to})`);
        } catch (e) {
            setStatus(e.message);
        }
        listProjects().then(setRepoProjects);
    }, []);

    const openFile = useCallback(async (file) => {
        try {
            // A Bulbs or Fractalizer preset is a Bulb or Fractal tree with its look, added to the scene in view.
            const pr = studioPresetOf(await file.text(), file.name);
            if (pr) {
                const sceneId = engineRef.current?.activeSceneId || projRef.current.scenes[0]?.id;
                if (!sceneId) throw new Error('no scene to put it in');
                addObject(pr.type, sceneId, null, false, { name: pr.name, params: pr.params });
                setStatus(`Added ${pr.name} (${OBJECT_TYPES[pr.type].label}) from ${file.name}`);
                return;
            }
            replaceProject(await readProjectFile(file));
            setStatus(`Opened ${file.name}`);
        } catch (e) {
            setStatus(`Could not open ${file.name}: ${e.message}`);
        }
    }, [replaceProject, addObject]);

    const newProject = useCallback(() => {
        guard('start a new project', () => replaceProject(createProject()));
    }, [guard, replaceProject]);

    // A fresh session opens on the first take, like the scan compositor did.
    const seeded = useRef(false);
    useEffect(() => {
        if (seeded.current || !takes.length || projRef.current.clips.length) return;
        seeded.current = true;
        addMedia(`take:${takes[0].id}`).then(() => {
            // Not imported by anyone, so the first video brought in still sets the frame.
            apply((p) => ({ ...p, media: p.media.map((m) => (m.kind === 'take' ? { ...m, seed: true } : m)) }));
            history.current.past = [];
            savedRef.current = projRef.current;
            setRev((r) => r + 1);
        });
    }, [takes, addMedia, apply]);

    // ---- Keys --------------------------------------------------------------------------
    // (Whose a key is: ui/keys.js.)

    // A path being recorded ends where it can't go on: in Preview (only the free camera is
    // recorded), its camera deleted, another project, an export.
    const recordGone = !!recordingId && (mode === 'preview' || !!dialog || onPipeline || !project.objects.some((o) => o.id === recordingId));
    const cornersOn = !!cornerOn && cornerOn === selection?.id;

    useEffect(() => {
        const onKey = (e) => {
            const typing = ownsKey(e);
            // The Pipeline page is over the editor; its keys are its own, and
            // letters stay out of the engine's fly keys underneath.
            if (pipelineRef.current) {
                if (!typing && !e.metaKey && !e.ctrlKey && /^[a-z0-9]$/i.test(e.key)) e.preventDefault();
                return;
            }
            const mod = e.metaKey || e.ctrlKey;
            if (mod && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (!leaving) { if (typing) e.target.blur(); save(); } return; }
            // Over the editor, a dialog's or menu's keys are its own (only a
            // menu lets the transport and undo through), and Esc closes it.
            const over = overEditor();
            if (over) {
                if (e.key === 'Escape') {
                    // (The glyph editor's Esc is its own, from inside it.)
                    if (over === 'dialog' && !e.target.closest?.('[data-own-keys]')) { e.preventDefault(); closeDialog(); }
                    return;
                }
                if (typing) return;
                if (over === 'dialog' || !(mod || e.code === 'Space')) {
                    if (!mod && /^[a-z0-9]$/i.test(e.key)) e.preventDefault();
                    return;
                }
            }
            if (e.key === 'Escape' && escapeHeld()) return;
            if (e.key === 'Escape' && sceneFitRef.current) { e.preventDefault(); stopSceneFit(); return; }
            if (typing) return;
            const sel = selectionRef.current;
            // In mesh edit mode its keys (and undo) are the mesh's.
            if (engineRef.current?.meshEditor?.key(e)) { e.preventDefault(); return; }
            // Esc ends whatever mode is on.
            if (e.key === 'Escape') {
                if (recordingId) toggleRecord(recordingId);
                else if (roto.on) setRoto((r) => ({ ...r, on: false }));
                else if (cornersOn) { setCornerOn(null); setManifoldStrand(null); } else return;
                e.preventDefault();
                return;
            }
            if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
            // Copy / cut / paste. The clipboard events above do the work where
            // the browser fires them; these keep it working where it doesn't.
            const k = e.key.toLowerCase();
            if (mod && (k === 'c' || k === 'x') && ['object', 'clip', 'controller'].includes(sel?.kind) && !(window.getSelection?.()?.toString() || '').length) {
                const payload = copySelection(sel);
                if (payload) {
                    navigator.clipboard?.writeText(JSON.stringify(payload)).catch(() => {});
                    // Let the copy / cut event run; remove on cut only if it never comes.
                    if (k === 'x') {
                        const { id } = sel;
                        const list = { clip: 'clips', controller: 'controllers' }[sel.kind] || 'objects';
                        setTimeout(() => { if (projRef.current[list].some((o) => o.id === id)) removeSelection(sel); }, 60);
                    }
                }
                return;
            }
            if (mod && k === 'd') {
                e.preventDefault(); // (The browser's is a bookmark.)
                if (sel?.kind === 'clip') duplicateClip(sel.id);
                else if (sel?.kind === 'controller') duplicateController(sel.id);
                else if (sel?.kind === 'object') {
                    const type = OBJECT_TYPES[projRef.current.objects.find((o) => o.id === sel.id)?.type];
                    if (type && !type.unique && !type.child) duplicateObject(sel.id);
                }
                return;
            }
            if (mod && k === 'v') {
                pasted.current = false;
                setTimeout(() => { if (!pasted.current && clipboard.current) pasteObjects(clipboard.current); }, 60);
                return;
            }
            // [ and ]: a 2D object or an effect down or up one in the layers
            // (as in Figma: ⌘ too); shift, or ⌥⌘: all the way to the bottom or top.
            if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && sel?.kind === 'object') {
                const up = e.code === 'BracketRight';
                const all = e.shiftKey || (mod && e.altKey);
                if (restack(sel.id, all ? { to: up ? 'front' : 'back' } : { by: up ? 1 : -1 })) e.preventDefault();
                return;
            }
            if (mod) return;
            if (e.code === 'Space') { e.preventDefault(); if (e.shiftKey) playStop(); else togglePlay(); return; }
            if (e.key === 'Tab') {
                e.preventDefault();
                setMode((m) => MODES[(MODES.findIndex(([id]) => id === m) + (e.shiftKey ? 2 : 1)) % 3][0]);
                return;
            }
            if (e.key === 'Home') { seek(0); return; }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const step = (e.shiftKey ? 1 : 1 / projRef.current.output.fps) * (e.key === 'ArrowLeft' ? -1 : 1);
                seek(transportRef.current.now() + step);
                return;
            }
            if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
                if (sel.kind === 'clip') removeClip(sel.id);
                else if (sel.kind === 'variable') removeVariable(sel.id);
                else if (sel.kind === 'script') removeScript(sel.id);
                else if (sel.kind === 'controller') {
                    const c = projRef.current.controllers.find((x) => x.id === sel.id);
                    removeController(sel.id);
                    if (c) setStatus(`Deleted ${c.name} (⌘Z brings it back, with its links)`);
                } else if (sel.kind === 'track') {
                    const t = projRef.current.tracks.find((x) => x.id === sel.id);
                    removeTrack(sel.id);
                    if (t) setStatus(`Deleted ${t.name || 'the track'} and its clips (⌘Z brings them back)`);
                }
                else if (sel.kind === 'object' && deletable(OBJECT_TYPES[projRef.current.objects.find((o) => o.id === sel.id)?.type])) removeObject(sel.id);
                return;
            }
            // S (or C) cuts what is selected at the playhead: a Switch on to
            // its next state, a clip in two. It is taken from the fly keys
            // (preventDefault: the engine leaves it alone), and holding it
            // makes one cut, not one per key repeat.
            const cutKey = e.code === 'KeyS' || e.code === 'KeyC';
            const switchSel = sel?.kind === 'controller'
                && isCut(projRef.current.controllers.find((x) => x.id === sel.id));
            if (cutKey && (switchSel || (e.code === 'KeyS' && sel?.kind === 'clip'))) {
                e.preventDefault();
                if (e.repeat) return;
                if (switchSel) cutSwitch(sel.id); else splitClip(sel.id);
                return;
            }
            if (sel?.kind === 'controller') {
                const c = projRef.current.controllers.find((x) => x.id === sel.id);
                if (isCut(c)) {
                    const n = parseInt(e.key, 10);
                    if (n >= 1 && n <= c.states.length) { cutSwitch(c.id, n - 1); return; }
                }
                if (c?.type === 'keys' && e.key.toLowerCase() === 'k') { addKey(c.id, transportRef.current.now(), 1); return; }
            }
            if (e.key.toLowerCase() === 'g') setGizmoMode('translate');
            if (e.key.toLowerCase() === 'r') setGizmoMode('rotate');
            if (e.key.toLowerCase() === 'y') setGizmoMode('scale');
            if (e.key.toLowerCase() === 'f') engineRef.current?.frameActive();
        };
        // Capture phase, ahead of the engine's fly keys.
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [leaving, recordingId, toggleRecord, roto.on, cornersOn, duplicateObject, removeController, removeTrack, undo, redo, save, togglePlay, playStop, restack, seek, removeClip, removeObject, removeVariable, removeScript, cutSwitch, addKey, splitClip, mode, copySelection, removeSelection, duplicateClip, duplicateController, pasteObjects, stopSceneFit]);

    // ---- Timeline splitter ----------------------------------------------------------------------

    const dragSplit = (e) => {
        const y0 = e.clientY;
        const h0 = tlHeight;
        const move = (ev) => setTlHeight(Math.max(120, Math.min(window.innerHeight - 220, h0 - (ev.clientY - y0))));
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };
    // ---- Sidebar width: dragged by its left edge, kept in this browser ----------------------------

    const [sideW, setSideW] = useState(() => {
        try { return Math.max(260, +window.localStorage.getItem('compositor.sideW') || 340); } catch (e) { return 340; }
    });
    const dragSide = (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const x0 = e.clientX;
        const w0 = sideW;
        let w = w0;
        const move = (ev) => {
            // As wide as leaves the viewport 200px; as narrow as 260px.
            w = Math.round(Math.max(260, Math.min(window.innerWidth - 200, w0 - (ev.clientX - x0))));
            setSideW(w);
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            try { window.localStorage.setItem('compositor.sideW', String(w)); } catch (err) { /* not kept */ }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };
    useEffect(() => { engineRef.current?.fit(); }, [tlHeight, sideOpen, sideW]);

    const missingMedia = engineRef.current?.missingMedia || new Set();

    const comp = {
        project,
        rev,
        selection,
        select,
        takes,
        library,
        librarySaved,
        looks,
        looksSaved,
        setLook,
        saveLooksNow,
        editAsset,
        saveLibraryNow,
        downloadLibrary: () => downloadLibrary(libraryRef.current),
        propModel: (id) => engineRef.current?.adapterOf(id)?.adapter?.model || null,
        // An imported model's adapter: whether it has loaded, and what is in it.
        modelOf: (id) => engineRef.current?.adapterOf(id)?.adapter || null,
        rig: (sceneId) => engineRef.current?.rig(sceneId) || null,
        adapterStatus: (id) => engineRef.current?.adapterOf(id)?.adapter?.status?.() || null,
        sceneFit,
        startSceneFit,
        stopSceneFit,
        fitGround,
        stageEl: engineRef.current?.stage || null,
        pulsePreset: (sceneId, kind, which, type) => engineRef.current?.pulsePreset(sceneId, kind, which, type) || null,
        roto,
        setRoto,
        meshEdit,
        setMeshEdit,
        meshEdits,
        meshEditsSaved,
        // Put a whole set of edits in place (a take's own, copied from the scan's), and save it.
        putMeshEdits: (key, take, doc) => engineRef.current?.emit('meshEdit', {
            fp: key, take, doc, save: true,
        }),
        meshEditor: engineRef.current?.meshEditor || null,
        mode,
        setMode,
        takeFrameAt,
        seekTakeFrame,
        cornerOn,
        setCornerOn,
        pickSplinePoint,
        cornerHandle,
        setCornerHandle,
        manifoldStrand,
        setManifoldStrand,
        uploads,
        analysis,
        duration,
        audioBuffers,
        missingMedia,
        recordingId,
        get playing() { return transportRef.current.playing; },
        get cue() { return cueRef.current; },
        ticker,
        now,
        seek,
        commit,
        setStatus,
        updateObject,
        setParam,
        setLink,
        addObject,
        removeObject,
        duplicateObject,
        curveToEquation,
        addVariable,
        updateVariable,
        removeVariable,
        setVariableLink,
        addScript,
        updateScript,
        removeScript,
        moveScript,
        setScriptId,
        moveEffect,
        restack,
        // The colour on the frame at a point, with `owner`'s grade left out (a grade's eyedropper).
        pickColor: (x, y, owner) => engineRef.current?.pickColor(x, y, owner) || null,
        // The last frame drawn (controllers and links at the playhead), for reading what a linked parameter is now.
        frameNow: () => engineRef.current?.lastFrame || null,
        engineCanvas: () => engineRef.current?.renderer?.domElement || null,
        // The scene shown now (the program's at the playhead, or the selection's while editing), for new 2D objects.
        activeScene: () => engineRef.current?.activeSceneId || projRef.current.scenes[0]?.id || null,
        addController,
        updateController,
        removeController,
        duplicateController,
        ...breakdowns,
        setDialog,
        bdFocus,
        setBdFocus,
        social,
        setSocial,
        addControllerGroup,
        ungroupControllers,
        renameControllerGroup,
        moveControllerTo,
        controllerGroupOpen,
        setControllerGroupOpen,
        selectController: (id) => setSelection({ kind: 'controller', id }),
        cutSwitch,
        addKey,
        newCutId,
        updateClip,
        setSemitones,
        setPitch,
        removeClip,
        splitClip,
        duplicateClip,
        editPoints,
        setSplineLabels,
        copyClip,
        updateTrack,
        renameTrack,
        addTrackControllers,
        moveTrack,
        setTrackLink,
        addTrack,
        removeTrack,
        updateMedia,
        removeMedia,
        removeScenes,
        relocateMedia,
        placeMedia,
        addMedia,
        importAudio,
        groupOpen,
        setGroupOpen,
        outlineOpen,
        setOutlineOpen,
        uploadScreenVideo,
        pickModel,
        importModels,
        replaceModel,
        setOutput: (patch) => apply((p) => ({ ...p, output: { ...p.output, ...patch } }), true),
        setTempo: (bpm) => apply((p) => ({ ...p, tempo: bpm }), true),
        // The timeline's tempo grid (model/grid.js); a run of edits to one field is one undo step.
        setGrid: (patch, coalesce = null) => apply((p) => ({ ...p, grid: normalizeGrid({ ...p.grid, ...patch }) }), !coalesce, coalesce),
        toggleRecord,
        cameraFromView,
        viewFromCamera,
    };

    const anyMissing = missingMedia.size > 0;
    const hasBase = project.clips.some((c) => is3D(project.media.find((m) => m.id === c.mediaId)));

    return (
        <Ctx.Provider value={comp}>
            <ModeWatch recordGone={recordGone} endRecord={toggleRecord} />
            <div className={styles.root} style={{ '--tl-h': `${tlHeight}px`, '--side-w': `${sideW}px` }}>
                <header className={styles.bar}>
                    <Link
                        to="/"
                        className={styles.home}
                        aria-label="Charles Miguel Henville, home"
                        onClick={(e) => {
                            e.preventDefault();
                            guard('leave the compositor', () => navigate('/'));
                        }}
                    >
                        <span className={styles.homeLogo}><Logo /></span>
                        <span className={styles.title} title={`Compositor ${COMPOSITOR_VERSION}`}>Compositor</span>
                    </Link>
                    <input
                        className={styles.projName}
                        value={project.name}
                        aria-label="Project name"
                        onChange={(e) => apply((p) => ({ ...p, name: e.target.value }), false, 'name')}
                        onBlur={commit}
                    />
                    {isDirty() && <span className={styles.dirty} title="Unsaved changes">●</span>}
                    <div className={styles.barGroup}>
                        <button type="button" className={styles.btn} title="New project" onClick={newProject}><FilePlus size={14} /></button>
                        <button type="button" className={styles.btn} title="Open…" onClick={() => { listProjects().then(setRepoProjects); setDeleting(null); setDialog('open'); }}><FolderOpen size={14} /></button>
                        <button type="button" className={styles.btn} title={repoProjects === null ? 'Save (download)' : 'Save to compositor-projects/ (⌘S)'} onClick={save}><Save size={14} /></button>
                        <button type="button" className={styles.btn} title="Download project file" onClick={() => downloadProject(withUi(projRef.current))}><Download size={14} /></button>
                        <button type="button" className={styles.btn} title="Undo (⌘Z)" disabled={!history.current.past.length} onClick={undo}><Undo2 size={14} /></button>
                        <button type="button" className={styles.btn} title="Redo (⇧⌘Z)" disabled={!history.current.future.length} onClick={redo}><Redo2 size={14} /></button>
                    </div>
                    <span className={styles.barSep} />
                    <div className={styles.barGroup}>
                        <button type="button" className={styles.btn} title="To start (Home)" onClick={() => seek(0)}><SkipBack size={14} /></button>
                        <button type="button" className={styles.btn} title="Play / pause (space). Shift + space plays from where you put the playhead, and stops back there." onClick={togglePlay}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
                        <button type="button" className={styles.btn} title="Stop, back to where you put the playhead; again, back to the start" onClick={stop}><Square size={12} fill="currentColor" /></button>
                        <button type="button" className={`${styles.btn} ${loop ? styles.btnOn : ''}`} title="Loop the timeline" onClick={() => setLoop(!loop)}><Repeat size={14} /></button>
                        <button type="button" className={styles.btn} title={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>
                        <span ref={timeReadout} className={styles.time}>00:00:00</span>
                    </div>
                    <span className={styles.barSep} />
                    <div className={styles.seg} role="group" aria-label="View mode">
                        {MODES.map(([id, label, Icon, tip]) => (
                            <button key={id} type="button" title={`${tip} (Tab)`} className={`${styles.btn} ${mode === id ? styles.btnOn : ''}`} onClick={() => setMode(id)}>
                                <Icon size={13} />
                                <span className={styles.btnLabel}>{label}</span>
                            </button>
                        ))}
                    </div>
                    {mode !== 'preview' && (
                        <button
                            type="button"
                            className={`${styles.btn} ${editView.outputShape ? styles.btnOn : ''}`}
                            aria-pressed={!!editView.outputShape}
                            title="Orbit and Edit show a take at its own resolution's shape; on, they show the output's shape instead (Preview always does)"
                            onClick={() => setEditView((v) => ({ ...v, outputShape: !v.outputShape }))}
                        >
                            <RectangleVertical size={13} />
                        </button>
                    )}
                    {mode === 'edit' && (
                        <div className={styles.seg} role="group" aria-label="Edit view">
                            {EDIT_VIEW_BUTTONS.map(([key, Icon, tip]) => (
                                <button
                                    key={key}
                                    type="button"
                                    title={tip}
                                    aria-pressed={!!editView[key]}
                                    className={`${styles.btn} ${editView[key] ? styles.btnOn : ''}`}
                                    onClick={() => setEditView((v) => ({ ...v, [key]: !v[key] }))}
                                >
                                    <Icon size={13} />
                                </button>
                            ))}
                        </div>
                    )}
                    <div className={styles.seg} role="group" aria-label="Gizmo">
                        {[['translate', Move3d, 'Move (G)'], ['rotate', Rotate3d, 'Rotate (R)'], ['scale', Scale3d, 'Scale (Y)']].map(([id, Icon, tip]) => (
                            <button key={id} type="button" title={tip} className={`${styles.btn} ${gizmoMode === id ? styles.btnOn : ''}`} onClick={() => setGizmoMode(id)}>
                                <Icon size={13} />
                            </button>
                        ))}
                    </div>
                    <button
                        type="button"
                        className={`${styles.btn} ${snap ? styles.btnOn : ''}`}
                        aria-pressed={snap}
                        title="Snap: a 2D box or a track's picture, dragged near the frame's middle or sides, lands on them (its middle on the middle, its sides on the sides, two at once in a corner); a handle dragged near them lands its side or corner there"
                        onClick={() => setSnap((v) => !v)}
                    >
                        <Magnet size={13} />
                    </button>
                    <span className={styles.spacer} />
                    {(anyMissing || status) && (
                        <span className={`${styles.status} ${anyMissing ? styles.warn : ''}`} title={status}>
                            {anyMissing ? `${missingMedia.size} media file${missingMedia.size > 1 ? 's' : ''} need relocating` : status}
                        </span>
                    )}
                    {/* Only under the dev server, which is what runs the pipeline (no repo projects: none here). */}
                    {repoProjects !== null && (
                        <button
                            type="button"
                            className={styles.btn}
                            title={`The take pipeline: make a depth take from a video, or a scan take from a video and its GLB, and watch takes run${pipelineCount ? ` (${pipelineCount} going)` : ''}`}
                            onClick={() => navigate('/vfx/compositor/pipeline')}
                        >
                            <Workflow size={14} />
                            <span className={styles.btnLabel}>Pipeline</span>
                            {pipelineCount > 0 && <span className={styles.plBadge}>{pipelineCount}</span>}
                        </button>
                    )}
                    <button type="button" className={styles.btn} title="Export an MP4, or one frame as a PNG" disabled={!project.clips.length} onClick={() => setDialog('export')}>
                        <Film size={14} />
                        <span className={styles.btnLabel}>Export</span>
                    </button>
                    <button
                        type="button"
                        className={`${styles.btn} ${social.on ? styles.btnOn : ''}`}
                        title={`${social.on ? 'Hide' : 'Show'} ${SOCIAL_UIS.find(([k]) => k === social.kind)?.[1] || 'the app'}'s UI over the frame (only while editing: never in an export). Which app: Output.`}
                        onClick={() => setSocial({ on: !social.on })}
                    >
                        <Smartphone size={14} />
                    </button>
                    <button
                        type="button"
                        className={`${styles.btn} ${social.guide ? styles.btnOn : ''}`}
                        title={`${social.guide ? 'Hide' : 'Show'} the safe zones of Reels, TikTok and Shorts at once: what their buttons, caption and tabs cover, shaded; keep text inside the solid line (only while editing: never in an export)`}
                        onClick={() => setSocial({ guide: !social.guide })}
                    >
                        <Scan size={14} />
                    </button>
                    <button type="button" className={`${styles.btn} ${sideOpen ? styles.btnOn : ''}`} title="Sidebar" onClick={() => setSideOpen(!sideOpen)}><PanelRight size={14} /></button>
                </header>

                <div
                    className={styles.view}
                    // A Bulbs or Fractalizer preset dropped on the picture adds its object (projects open from Open).
                    onDragOver={(e) => { if (Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); }}
                    onDrop={async (e) => {
                        if (!e.dataTransfer.files?.length) return;
                        e.preventDefault();
                        const f = Array.from(e.dataTransfer.files).find((x) => /\.json$/i.test(x.name));
                        if (!f) { setStatus('Drop a Bulbs or Fractalizer preset (.json) here'); return; }
                        const pr = studioPresetOf(await f.text(), f.name);
                        if (pr) openFile(f); else setStatus(`${f.name} is not a Bulbs or Fractalizer preset (open projects from Open)`);
                    }}
                >
                    <div ref={mountRef} className={styles.mount} />
                    <span className={styles.viewBadge}>{mode}</span>
                    {recordingId && <button type="button" className={styles.recBadge} title="Stop recording (Esc)" onClick={() => toggleRecord(recordingId)}>■ REC PATH · stop</button>}
                    {isPatchType(selectedObj?.type) && selectedObj.params.space === 'frame' && selectedObj.gizmo !== false && !roto.on
                        && engineRef.current?.activeSceneId === selectedObj.sceneId && (
                        <FrameTextOverlay obj={selectedObj} mount={engineRef.current?.stage} engine={engineRef.current} snap={snap} />
                    )}
                    {/* A video track selected: its picture's crop and frame, edited where it shows. */}
                    {selection?.kind === 'track' && !roto.on && (() => {
                        const tr = project.tracks.find((x) => x.id === selection.id && x.kind === 'video');
                        return tr ? <TrackFrameOverlay track={tr} mount={engineRef.current?.stage} engine={engineRef.current} snap={snap} /> : null;
                    })()}
                    {/* Over any frame: one of video tracks alone too. */}
                    {social.on && <SocialOverlay mount={engineRef.current?.stage} kind={social.kind} safe={social.safe} />}
                    {social.guide && <SafeZoneGuide mount={engineRef.current?.stage} />}
                    {!project.clips.length && <span className={styles.viewHint}>Add a take, a 3D stage or a video from Media to start.</span>}
                    {sceneFit && <span className={styles.viewHint}>{sceneFit.kind === 'area' ? 'Click a surface in the picture: light lands on all of it, through the take · Shift keeps picking · Alt-drag orbits · Esc stops' : sceneFit.kind === 'ground' ? 'Click the ground: it is followed through the whole take · Alt-drag orbits · Esc stops' : `Pick a ${sceneFit.kind} · click a surface, or drag a box round one · Shift keeps picking · Alt-drag orbits · Esc stops`}</span>}
                    {!sceneFit && hasBase && meshEdit.on && <span className={styles.viewHint}>Mesh edit · 1 Connect · 2 Hole · 3 Move · 4 Erase · Enter fills (⇧ round a centre point) · Esc clears · Alt-drag orbits</span>}
                    {!sceneFit && hasBase && mode !== 'preview' && !meshEdit.on && <span className={styles.viewHint}>Drag to orbit · WASD / Q E to fly · F to frame · click to select · G R Y gizmo</span>}
                </div>

                <Sidebar open={sideOpen} />
                {sideOpen && <div className={styles.sideGrip} onPointerDown={dragSide} onDoubleClick={() => { setSideW(340); try { window.localStorage.setItem('compositor.sideW', '340'); } catch (err) { /* not kept */ } }} title="Drag to widen the sidebar (double-click: back to its width)" role="separator" aria-orientation="vertical" />}

                <div className={styles.split} onPointerDown={dragSplit} role="separator" aria-orientation="horizontal" />
                <Timeline />
            </div>

            <input ref={fileRef} type="file" multiple accept={`video/*,audio/*,.mp4,.mov,.webm,.mp3,.wav,.m4a,${MODEL_ACCEPT}`} style={{ display: 'none' }} onChange={(e) => { importFiles(Array.from(e.target.files)); e.target.value = ''; }} />
            <input
                ref={modelRef}
                type="file"
                multiple
                accept={MODEL_ACCEPT}
                style={{ display: 'none' }}
                onChange={(e) => {
                    const list = Array.from(e.target.files);
                    const to = modelTarget.current;
                    e.target.value = '';
                    if (!list.length) return;
                    if (to && typeof to === 'object') replaceModel(to.replace, list);
                    else importModels(list, to);
                }}
            />
            <input ref={projectFileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); setDialog(null); }} />
            <input ref={relocateRef} type="file" style={{ display: 'none' }} />

            {leaving && (
                <div className={styles.modal} onClick={() => setLeaving(null)}>
                    <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                        <h2 className={styles.dialogTitle}>Save your work?</h2>
                        <p className={styles.hint}>
                            {`"${project.name || 'Untitled'}" has changes that aren't saved. Save before you ${leaving.label}?`}
                        </p>
                        <div className={styles.wideRow}>
                            <button
                                type="button"
                                className={`${styles.btn} ${styles.btnOn}`}
                                onClick={async () => {
                                    const go = leaving.go;
                                    if (await save()) { setLeaving(null); go(); }
                                }}
                            >
                                {repoProjects === null ? 'Download and continue' : 'Save and continue'}
                            </button>
                            <button type="button" className={styles.btn} onClick={() => { const go = leaving.go; savedRef.current = projRef.current; setLeaving(null); go(); }}>
                                Don&apos;t save
                            </button>
                            <button type="button" className={styles.btn} onClick={() => setLeaving(null)}>Cancel</button>
                        </div>
                    </div>
                </div>
            )}
            {dialog === 'open' && (
                <div className={styles.modal} onClick={() => setDialog(null)}>
                    <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                        <h2 className={styles.dialogTitle}>Open project</h2>
                        {repoProjects === null && <p className={styles.hint}>No dev server here, so only files can be opened.</p>}
                        {repoProjects?.length === 0 && <p className={styles.hint}>Nothing saved in compositor-projects/ yet.</p>}
                        {(repoProjects || []).map((p) => (
                            <div key={p.name} className={styles.projectRow}>
                                <button type="button" className={styles.listItem} onClick={() => { setDialog(null); guard(`open ${p.name}`, () => open(p.name)); }}>
                                    <span className={styles.olName}>{p.name}</span>
                                    {p.savedIn && <span className={styles.olTag} title={`Saved in compositor ${p.savedIn.join(', then ')} (this is ${COMPOSITOR_VERSION}). To see it as it was in an earlier one: git checkout v${p.savedIn[0]}`}>v{p.savedIn.join(' → ')}</span>}
                                    <span className={styles.olTag}>{new Date(p.updated).toLocaleString()}</span>
                                </button>
                                {deleting === p.name ? (
                                    <>
                                        <button type="button" className={`${styles.btn} ${styles.danger}`} onClick={() => deleteSaved(p.name)}>Delete</button>
                                        <button type="button" className={styles.btn} onClick={() => setDeleting(null)}>Keep</button>
                                    </>
                                ) : (
                                    <>
                                        <button type="button" className={styles.olToggle} title="Make a copy" onClick={() => copySaved(p.name)}><Copy size={13} /></button>
                                        <button type="button" className={styles.olToggle} title="Delete…" onClick={() => setDeleting(p.name)}><Trash2 size={13} /></button>
                                    </>
                                )}
                            </div>
                        ))}
                        <div className={styles.wideRow} style={{ marginTop: 10 }}>
                            <button type="button" className={styles.btn} onClick={() => projectFileRef.current.click()}><Upload size={13} /> Open a file…</button>
                            <button type="button" className={styles.btn} onClick={() => setDialog(null)}>Cancel</button>
                        </div>
                    </div>
                </div>
            )}
            {dialog === 'music' && (
                <div className={styles.modal} onClick={() => setDialog(null)}>
                    <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                        <h2 className={styles.dialogTitle}>Bundled music</h2>
                        {MUSIC_ASSETS.map((m) => (
                            <button key={m.id} type="button" className={styles.listItem} onClick={() => addBundledMusic(m.id)}>{m.name}</button>
                        ))}
                    </div>
                </div>
            )}
            {dialog === 'pair' && <PairDialog onClose={() => setDialog(null)} />}
            {onPipeline && (
                <Pipeline
                    takes={takes}
                    projectTakes={projectTakes}
                    onAddTake={addPublishedTake}
                    onTakesChanged={refreshTakes}
                    onEditor={() => navigate('/vfx/compositor')}
                    onHome={() => guard('leave the compositor', () => navigate('/'))}
                />
            )}
            {dialog === 'video' && (
                <div className={styles.modal} onClick={() => setDialog(null)}>
                    <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                        <h2 className={styles.dialogTitle}>Bundled video</h2>
                        {PUBLIC_VIDEOS.map((v) => (
                            <button key={v.id} type="button" className={styles.listItem} onClick={() => addBundledVideo(v.id)}>{v.name}</button>
                        ))}
                    </div>
                </div>
            )}
            {dialog === 'export' && (
                <ExportDialog
                    engine={engineRef.current}
                    transport={transportRef.current}
                    project={projRef.current}
                    analysis={analysis}
                    onClose={() => setDialog(null)}
                    onPause={() => setPlaying(false)}
                />
            )}
        </Ctx.Provider>
    );
}
