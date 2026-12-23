// A compositor project: everything a session knows, as one JSON document.
//
//   media        what clips play: takes (footage + solve + scan, by take id),
//                plain videos and audio (by link: a public path, an upload
//                kept in this browser, or a URL), and empty 3D stages
//   tracks       video tracks (top first) and audio tracks, each with its
//                own linkable visibility / opacity / gain
//   clips        media placed on a track: start, in point, length, rate, loop
//   scenes       one per take used (in that take's scan frame), plus stages
//   objects      everything in a scene (and effects, which have no scene),
//                each with its parameters and its controller links
//   controllers  kick / band / LFO / keyframes / switch
//   variables    named numbers expressions read (θ, ω_1), each with its own
//                linkable value (model/globals.js)
//   tempo        the project's BPM, which every tempo field follows until it
//                is given its own (model/tempo.js)
//   grid         the tempo grid the timeline shows and snaps to: its
//                division, first downbeat (ms) and bar length (model/grid.js)
//   scripts      Python run every frame to override parameters
//                (model/scripts.js); objects, tracks and controllers may
//                carry a `sid`, the unique name scripts call them by
//
// Files that point at media this machine does not have still open; the
// missing media is flagged and can be relocated.

import { defaultParams, OBJECT_TYPES, PULSE_KEYS } from './schema';
import {
    stockControllers, makeController, CONTROLLER_TYPES, defaultsFor, trackControllers, paletteColor,
} from './controllers';
import { DEFAULT_TEMPO, projectTempo } from './tempo';
import { normalizeBreakdown } from './breakdown';
import { normalizeScript, dedupeScriptNames } from './scripts';
import { normalizeGrid } from './grid';
import { COMPOSITOR_VERSION, BEFORE_VERSIONS } from './version';

export const PROJECT_FORMAT = 'compositor-project';
// v2: the sound-driven spline 'manifold' became 'soundSpline' (a Manifold is the Manifolds tool's object now).
export const PROJECT_VERSION = 2;

let counter = 0;
export const newId = (prefix = 'o') => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// The objects a take's scene always has, in outliner order.
export const TAKE_OBJECTS = [
    ['take', 'Take'],
    ['footage', 'Footage'],
    ['scanPoints', 'Points'],
    ['scanMesh', 'Mesh'],
    ['scanWire', 'Wireframe'],
    ['sun', 'Sun'],
];

// A depth take's (backend/vidtrack/depth_take.py): footage, its depth as a
// colour-mapped layer over it, and its pixels as points at their depth.
export const DEPTH_TAKE_OBJECTS = [
    ['take', 'Take'],
    ['footage', 'Footage'],
    ['depthMap', 'Depth map'],
    ['depthPoints', 'Points'],
    ['sun', 'Sun'],
];

/** The kinds of take the manifest lists: a scan's (the default) or a depth take's. */
export const takeKind = (t) => (t?.kind === 'depth' ? 'depth' : 'scan');

export function makeObject(type, sceneId, over = {}) {
    return {
        id: newId(type),
        type,
        name: OBJECT_TYPES[type]?.label || type,
        sceneId,
        params: { ...defaultParams(type), ...(over.params || {}) },
        links: {},
        gizmo: true,
        ...(over.extra ? { extra: over.extra } : {}),
        ...Object.fromEntries(Object.entries(over).filter(([k]) => !['params', 'extra'].includes(k))),
    };
}

/**
 * The output frame once a video `width`×`height` comes in: the video's own
 * shape when it is the project's first picture (no video or take yet, other
 * than the take a fresh session opens on, `seed`) and the frame was never
 * sized by hand (`output.auto`), else as it was. Kept even (encoders need
 * it), the long side at most 3840.
 */
export function outputForFirstVideo(project, width, height) {
    const o = project.output;
    if (!o?.auto || !(width > 0 && height > 0)) return o;
    if ((project.media || []).some((m) => !m.seed && (m.kind === 'video' || m.kind === 'take'))) return o;
    const s = Math.min(1, 3840 / Math.max(width, height));
    const even = (x) => Math.max(16, Math.round((x * s) / 2) * 2);
    return { ...o, width: even(width), height: even(height) };
}

export function createProject(name = 'Untitled') {
    // Its audio track, and that track's own controllers (kick and bands) in a group of its own.
    const a1 = { id: newId('trk'), kind: 'audio', name: 'A1', params: { visible: true, gain: 1, vizGain: 1 }, links: {} };
    const g1 = { id: newId('cgp'), name: a1.name, track: a1.id };
    return {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        name,
        output: { width: 1440, height: 1080, fps: 30, auto: true },
        tempo: DEFAULT_TEMPO,
        media: [],
        tracks: [
            { id: newId('trk'), kind: 'video', name: 'V2', params: { visible: true, opacity: 1 }, links: {} },
            { id: newId('trk'), kind: 'video', name: 'V1', params: { visible: true, opacity: 1 }, links: {} },
            a1,
        ],
        clips: [],
        scenes: [],
        objects: [],
        controllers: [...trackControllers(() => newId('ctl'), a1, undefined, g1.id), ...stockControllers(() => newId('ctl'))],
        controllerGroups: [g1],
        variables: [],
        scripts: [],
        grid: normalizeGrid(null),
    };
}

/**
 * The scene for a take, with its standing objects; made if it is missing.
 * `kind` 'depth' makes a depth take's (its Take marked, so its lens shows).
 */
export function ensureTakeScene(project, takeId, label, kind = 'scan') {
    const found = project.scenes.find((s) => s.take === takeId);
    if (found) return { project, scene: found };
    const depth = kind === 'depth';
    const scene = { id: newId('scn'), name: label || takeId, take: takeId, ...(depth ? { kind: 'depth' } : {}) };
    const objects = (depth ? DEPTH_TAKE_OBJECTS : TAKE_OBJECTS).map(([type, name]) => makeObject(type, scene.id, {
        name, ...(depth && type === 'take' ? { params: { depthTake: true } } : {}),
    }));
    // A fresh take reads as the plain solve: footage on, scan layers off.
    return {
        project: { ...project, scenes: [...project.scenes, scene], objects: [...project.objects, ...objects] },
        scene,
    };
}

export function addStageScene(project, name = 'Stage') {
    const scene = { id: newId('scn'), name, take: null };
    const objects = [
        makeObject('stage', scene.id, { name: 'Stage' }),
        makeObject('sun', scene.id, { name: 'Sun' }),
        makeObject('camera', scene.id, { name: 'Camera' }),
    ];
    const media = { id: newId('med'), kind: 'stage', name, sceneId: scene.id, duration: Infinity };
    return {
        project: {
            ...project,
            scenes: [...project.scenes, scene],
            objects: [...project.objects, ...objects],
            media: [...project.media, media],
        },
        scene,
        media,
    };
}

export function takeMedia(project, takeId, label, duration, kind = 'scan') {
    const found = project.media.find((m) => m.kind === 'take' && m.src?.take === takeId);
    if (found) return { project, media: found };
    const src = { type: 'take', take: takeId, ...(kind === 'depth' ? { kind: 'depth' } : {}) };
    const media = { id: newId('med'), kind: 'take', name: label || takeId, src, duration };
    return { project: { ...project, media: [...project.media, media] }, media };
}

/**
 * Scenes live only as long as their media: a take's scene while the take is
 * in the media bin, a stage's while the stage is. Anything else is dropped
 * with its objects, and clips stop pointing at cameras that went with them.
 */
export function pruneScenes(project) {
    const takes = new Set(project.media.filter((m) => m.kind === 'take').map((m) => m.src?.take));
    const stages = new Set(project.media.filter((m) => m.kind === 'stage').map((m) => m.sceneId));
    const keep = project.scenes.filter((sc) => (sc.take ? takes.has(sc.take) : stages.has(sc.id)));
    if (keep.length === project.scenes.length) return project;
    const ids = new Set(keep.map((sc) => sc.id));
    const objects = project.objects.filter((o) => !o.sceneId || ids.has(o.sceneId));
    const alive = new Set(objects.map((o) => o.id));
    return {
        ...project,
        scenes: keep,
        objects,
        clips: project.clips.map((c) => (c.camera && c.camera !== 'solve' && !alive.has(c.camera) ? { ...c, camera: undefined } : c)),
    };
}

/** The media a scene lives by: its take's, or its stage's. */
export function sceneMedia(project, scene) {
    return project.media.filter((m) => (scene.take ? m.kind === 'take' && m.src?.take === scene.take : m.kind === 'stage' && m.sceneId === scene.id));
}

/** Scenes no clip on the timeline plays. */
export function unusedScenes(project) {
    const used = new Set(project.clips.map((c) => c.mediaId));
    return project.scenes.filter((sc) => !sceneMedia(project, sc).some((m) => used.has(m.id)));
}

/** `project` without scenes `ids`: their media, clips and objects go with them. */
export function removeScenes(project, ids) {
    const gone = new Set(project.scenes.filter((sc) => ids.includes(sc.id)).flatMap((sc) => sceneMedia(project, sc).map((m) => m.id)));
    if (!gone.size) return project;
    return pruneScenes({
        ...project,
        media: project.media.filter((m) => !gone.has(m.id)),
        clips: project.clips.filter((c) => !gone.has(c.mediaId)),
    });
}

// ---- Files -------------------------------------------------------------------

const finite = (v, d) => (Number.isFinite(v) ? v : d);

export function serializeProject(project) {
    const out = {
        ...project,
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        savedAt: new Date().toISOString(),
        // The compositor versions it has been saved in, the first first (model/version.js).
        savedIn: [...new Set([...(project.savedIn || []), COMPOSITOR_VERSION])],
        // Infinity does not survive JSON; a stage's length is open-ended.
        media: project.media.map((m) => ({ ...m, duration: Number.isFinite(m.duration) ? m.duration : null })),
    };
    return JSON.stringify(out, null, 2);
}

/**
 * A Sun's softness was in shadow-map texels, so it changed with whatever
 * cast a shadow; it is now centimetres in the scene. Older files convert
 * once, at about 2.5 mm a texel (what a typical scene's texels were).
 */
export function migrateSun(o) {
    if (o.type !== 'sun' || !o.params || o.params.shadowSoftUnits) return o;
    const k = 0.25;
    const params = { ...o.params, shadowSoftUnits: 'cm' };
    if (Number.isFinite(params.shadowSoftness)) params.shadowSoftness = Math.round(params.shadowSoftness * k * 100) / 100;
    const links = { ...(o.links || {}) };
    const l = links.shadowSoftness;
    if (l) links.shadowSoftness = { ...l, from: (l.from ?? 0) * k, to: (l.to ?? 1) * k };
    return { ...o, params, links };
}

/** `project` with its Suns' softness in centimetres; the same project if they already are. */
export function migrateSuns(project) {
    let changed = false;
    const objects = project.objects.map((o) => {
        const m = migrateSun(o);
        if (m !== o) changed = true;
        return m;
    });
    return changed ? { ...project, objects } : project;
}

const OVERLAY_KEYS = ['overscale', 'overlayX', 'overlayY', 'overlayZ'];

/**
 * The points and the wireframe were swollen and slid together by their
 * Take's Overlays, and the wireframe pulsed from the points' pulse. Each has
 * its own of both now: older objects take what they had then (values and
 * links), so nothing moves. The same objects back when there is nothing to do.
 */
export function migrateOverlays(objects) {
    const linksOf = (o, keys) => Object.fromEntries(Object.entries(o?.links || {}).filter(([k]) => keys.includes(k)));
    const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.params && k in o.params).map((k) => [k, o.params[k]]));
    let changed = false;
    const bySceneType = (sceneId, type) => objects.find((x) => x?.sceneId === sceneId && x.type === type);
    const out = objects.map((o) => {
        if (!o?.params) return o;
        if (o.type === 'take' && OVERLAY_KEYS.some((k) => k in o.params || o.links?.[k])) {
            changed = true;
            const params = { ...o.params };
            OVERLAY_KEYS.forEach((k) => { delete params[k]; });
            const links = Object.fromEntries(Object.entries(o.links || {}).filter(([k]) => !OVERLAY_KEYS.includes(k)));
            return { ...o, params, links };
        }
        if (o.type !== 'scanPoints' && o.type !== 'scanWire') return o;
        let params = o.params;
        let links = o.links || {};
        const take = bySceneType(o.sceneId, 'take');
        if (!OVERLAY_KEYS.some((k) => k in params) && take) {
            params = { ...params, ...pick(take, OVERLAY_KEYS) };
            links = { ...links, ...linksOf(take, OVERLAY_KEYS) };
        }
        const points = o.type === 'scanWire' && !('pulseMode' in params) ? bySceneType(o.sceneId, 'scanPoints') : null;
        if (points) {
            params = { ...params, ...pick(points, PULSE_KEYS) };
            links = { ...links, ...linksOf(points, PULSE_KEYS) };
        }
        if (params === o.params && links === (o.links || {})) return o;
        changed = true;
        return { ...o, params, links };
    });
    return changed ? out : objects;
}

/** `project` with its points' and wireframes' own Placement and pulse (migrateOverlays). */
export function migrateProjectOverlays(project) {
    const objects = migrateOverlays(project.objects);
    return objects === project.objects ? project : { ...project, objects };
}

// A window's "Size over time" (eased from a start to an end size between two
// times) gave way to its transform, which controllers drive.
const OLD_SIZE_KEYS = ['sizeOn', 'sizeClock', 'sizeFrom', 'sizeTo', 'startW', 'startH', 'endW', 'endH', 'sizeEase'];

/** A window (or Blob Tracker) saved with the old size settings, without them: one that animated keeps its end size. */
export function migrateWindowSize(o) {
    if (!o.params || !OLD_SIZE_KEYS.some((k) => k in o.params)) return o;
    const params = { ...o.params };
    if (o.type === 'window' && params.sizeOn) {
        params.winW = Number.isFinite(params.endW) ? params.endW : 1;
        params.winH = Number.isFinite(params.endH) ? params.endH : 1;
    }
    OLD_SIZE_KEYS.forEach((k) => { delete params[k]; });
    const links = o.links && Object.fromEntries(Object.entries(o.links).filter(([k]) => !OLD_SIZE_KEYS.includes(k)));
    return { ...o, params, ...(links ? { links } : {}) };
}

/**
 * A glyph swarm's spin was Spin (°/s, each at 0.5 to 1.5 times it) and
 * Tumble (turns every 4 s); it is the Spin group's Spin, Speeds vary ½ and
 * Tumble in °/s now, so nothing turns differently.
 */
export function migrateGlyphSpin(o) {
    if (o.type !== 'glyphSwarm' || !o.params || !('glyphSpin' in o.params || 'tumble' in o.params)) return o;
    const params = { ...o.params };
    const links = { ...(o.links || {}) };
    if (params.glyphSpin || links.glyphSpin) {
        params.spinRate = params.glyphSpin || 0;
        params.spinVar = 0.5;
        params.spinStart = 'together';
        if (links.glyphSpin) links.spinRate = links.glyphSpin;
    }
    if (params.tumble || links.tumble) {
        params.tumbleRate = (params.tumble || 0) * 90;
        const l = links.tumble;
        if (l) links.tumbleRate = { ...l, from: (l.from ?? 0) * 90, to: (l.to ?? 1) * 90 };
    }
    delete params.glyphSpin;
    delete params.tumble;
    delete links.glyphSpin;
    delete links.tumble;
    return { ...o, params, links };
}

/**
 * A file from before 1.8.0's lighting, as near as it can be to how it looked:
 *
 *   an emitter's Shine on dark surfaces is the surface's Added glow now (each
 *   stand-in's, the depth's, the scan's), in a lit surface's units (it was
 *   π too dim), each emitter's share of it its own (Its colour on the footage);
 *   what emitted did so whatever its Glow was: Intensity alone, still;
 *   shapes, models, lit text and lit dots had Roughness at most: no
 *   reflections, and highlights as three's plain material has them.
 *
 * What it had stays in the file, so 1.7.0 still opens it as it was.
 */
export function migrateLighting(data) {
    if (!data || data.savedIn || !Array.isArray(data.objects)) return data;
    const shine = new Map();
    data.objects.forEach((o) => {
        if (o?.params?.emitOn && o.params.emitOnHidden !== false) shine.set(o.sceneId, Math.max(shine.get(o.sceneId) || 0, o.params.emitShine || 0));
    });
    const world = new Set(data.objects.filter((o) => o?.params?.bgMode === 'env' && o.params.bgEnvLight).map((o) => o.sceneId));
    const objects = data.objects.map((o) => {
        if (!o?.params) return o;
        const add = Math.round(((shine.get(o.sceneId) || 0) / Math.PI) * 100) / 100;
        const plain = { specular: 1, reflect: world.has(o.sceneId) ? 1 : 0 };
        let more = {};
        if (o.params.emitOn) more.emitFrom = 'own';
        if (o.params.emitOn && shine.get(o.sceneId) > 0) more.emitTint = Math.round(((o.params.emitShine || 0) / shine.get(o.sceneId)) * 100) / 100;
        if (o.type === 'shape') more = { ...more, ...plain, surfAdd: add };
        else if (o.type === 'model') more = { ...more, ...plain };
        else if (o.type === 'take') more.depthAdd = add;
        else if (o.type === 'scanMesh') more.glowAdd = add;
        else if (o.params.lit && ['text', 'image', 'meter', 'splinePoint', 'equation', 'spline', 'soundSpline'].includes(o.type)) more = { ...more, roughness: 1, specular: 0, reflect: 0 };
        return Object.keys(more).length ? { ...o, params: { ...o.params, ...more } } : o;
    });
    return { ...data, objects, savedIn: [BEFORE_VERSIONS] };
}

/**
 * A file from before the project had a tempo: it gets 120, and the tempo
 * fields left at their old defaults follow it, where that changes nothing
 * that plays (a tempo LFO at 120; a nod at 96 that is off). A nod that is on
 * at 96, or any tempo set by hand, keeps its own.
 */
export function migrateTempo(data) {
    if (!data || data.tempo !== undefined) return data;
    const objects = (data.objects || []).map((o) => {
        if (!o?.params || !['protagonist', 'sackboy', 'cat'].includes(o.type)) return o;
        const p = o.params;
        if (p.bpm === undefined || (p.bpm === 96 && !p.nodOn)) return { ...o, params: { ...p, bpm: null } };
        return o;
    });
    const controllers = (data.controllers || []).map((c) => {
        if (c?.type !== 'lfo' || !c.params) return c;
        if (c.params.bpm === undefined || c.params.bpm === 120) return { ...c, params: { ...c.params, bpm: null } };
        return c;
    });
    return { ...data, tempo: DEFAULT_TEMPO, objects, controllers };
}

/** Before v2, a 'manifold' was the spline through a sound's keypoints: it is a Sound spline now. */
export function migrateSoundSplines(data) {
    if ((data.version || 1) >= 2) return data;
    return {
        ...data,
        objects: (data.objects || []).map((o) => (o?.type === 'manifold' ? { ...o, type: 'soundSpline' } : o)),
    };
}

/** A project read back from a file, with anything missing filled in. Throws on a file that is not one. */
export function parseProject(text) {
    const raw = typeof text === 'string' ? JSON.parse(text) : text;
    if (!raw || raw.format !== PROJECT_FORMAT) throw new Error('not a compositor project');
    if (raw.version > PROJECT_VERSION) throw new Error(`made by a newer version (v${raw.version})`);
    const data = migrateLighting(migrateSoundSplines(migrateTempo(raw)));
    const base = createProject(data.name || 'Untitled');
    const objects = migrateOverlays((data.objects || []).filter((o) => o && OBJECT_TYPES[o.type])).map(migrateSun).map(migrateWindowSize).map(migrateGlyphSpin).map((o) => ({
        ...o,
        params: { ...defaultParams(o.type), ...(o.params || {}) },
        links: o.links || {},
        gizmo: o.gizmo !== false,
    }));
    // Every controller in the palette's colours (model/controllers.js paletteColor).
    const controllers = (data.controllers || []).filter((c) => c && CONTROLLER_TYPES[c.type]).map((c) => makeController(c.id, c.type, {
        ...c, color: paletteColor(c.color), params: { ...defaultsFor(c.type), ...(c.params || {}) },
    }));
    const tracks = (data.tracks || base.tracks).map((t) => ({ params: {}, links: {}, ...t }));
    let controllerGroups = (data.controllerGroups || []).filter((g) => g && g.id).map((g) => ({ name: 'Group', ...g }));
    // Kicks and bands from before they listened to one track (in no group,
    // hearing every audio track): with one audio track, they are its own, in
    // its group; with several, they go in a group of their own, still hearing them all.
    const loose = controllers.filter((c) => (c.type === 'kick' || c.type === 'band') && !c.track && !controllerGroups.some((g) => g.id === c.group));
    const audio = tracks.filter((t) => t.kind === 'audio');
    if (loose.length && audio.length) {
        const one = audio.length === 1 ? audio[0] : null;
        let g = one ? controllerGroups.find((x) => x.track === one.id) : controllerGroups.find((x) => x.allAudio);
        if (!g) {
            g = one ? { id: newId('cgp'), name: one.name, track: one.id } : { id: newId('cgp'), name: 'All audio', allAudio: true };
            controllerGroups = [...controllerGroups, g];
        }
        loose.forEach((c) => {
            c.group = g.id;
            if (one) c.track = one.id;
        });
    }
    // Stages made before they had settings of their own get them.
    (data.scenes || []).forEach((sc) => {
        if (!sc.take && !objects.some((o) => o.sceneId === sc.id && o.type === 'stage')) {
            const i = objects.findIndex((o) => o.sceneId === sc.id);
            objects.splice(Math.max(0, i), 0, makeObject('stage', sc.id, { name: 'Stage' }));
        }
    });
    // Sample breakdowns brought up to date; ones made from FL projects
    // (no longer read) are dropped, with their clips.
    const dropped = new Set();
    const keptMedia = (data.media || []).flatMap((m) => {
        if (!m?.breakdown) return [m];
        const breakdown = normalizeBreakdown(m.breakdown);
        if (!breakdown) { dropped.add(m.id); return []; }
        return [{ ...m, breakdown }];
    });
    return dedupeScriptNames(pruneScenes({
        ...base,
        ...data,
        output: { ...base.output, ...(data.output || {}) },
        tempo: projectTempo(data),
        media: keptMedia.map((m) => ({ ...m, duration: m.kind === 'stage' ? Infinity : finite(m.duration, 0) })),
        tracks,
        clips: (data.clips || []).filter((c) => !dropped.has(c.mediaId)).map((c) => ({ rate: 1, loop: 'off', in: 0, ...c })),
        scenes: data.scenes || [],
        objects,
        controllers,
        controllerGroups,
        variables: (data.variables || []).filter((v) => v && v.symbol).map((v) => ({
            sub: '', set: 'real', min: -10, max: 10, step: 0.01, ...v, params: { value: 0, ...(v.params || {}) }, links: v.links || {},
        })),
        scripts: (data.scripts || []).filter((x) => x && typeof x === 'object').map(normalizeScript),
        grid: normalizeGrid(data.grid),
    }));
}

/** Every link in the project that points at a controller, for its usage list. */
export function linksTo(project, controllerId) {
    const out = [];
    project.objects.forEach((o) => Object.entries(o.links || {}).forEach(([key, l]) => {
        if (l.controller === controllerId) out.push({ owner: o, key });
    }));
    project.tracks.forEach((t) => Object.entries(t.links || {}).forEach(([key, l]) => {
        if (l.controller === controllerId) out.push({ owner: t, key });
    }));
    (project.variables || []).forEach((v) => Object.entries(v.links || {}).forEach(([key, l]) => {
        if (l.controller === controllerId) out.push({ owner: v, key, variable: true });
    }));
    return out;
}
