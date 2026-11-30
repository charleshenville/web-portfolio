// The program's layers: everything that is laid over the 3D picture, in the
// one order it is laid in. Bottom to top:
//
//   the 3D picture    always first: the footage, the scene, its windows (and
//                     the effects aimed at its track); not in the list
//   '@tracks'         the plain video tracks over it
//   2D objects        text, images and visualizers placed in the frame
//   effects           each works on everything below it
//
// 2D objects and effects (and the video tracks) go in any order among each
// other: a word over the lens distortion is not bent by it, a glow above a
// word blooms it, one under it doesn't. `project.stack` is that order, as
// ids, bottom first. It may be missing (projects from before it, where 2D
// objects went under every effect in their Order and the effects ran glows
// first, the rest after) or out of date (objects added, removed, or turned
// from 2D to 3D since): stackOf always gives the whole, current order.
//
// Pure: no three.js, no React.

import { OBJECT_TYPES, isPatchType } from './schema';

/** The plain video tracks' place in the stack. */
export const TRACKS = '@tracks';

/** An object laid over the frame (2D), in whichever scene. */
export const is2D = (o) => !!o && isPatchType(o.type) && o.params?.space === 'frame';

/** An effect (it has no scene). */
export const isEffect = (o) => !!o && !o.sceneId && OBJECT_TYPES[o.type]?.category === 'effect';

/** What a picture effect works on: 'program', or one track's id (it then runs on that track, not here). */
export function effectTarget(o) {
    if (!o) return 'program';
    const p = o.params || {};
    return (o.type === 'quadtree' ? p.qt_target : p.target) || 'program';
}

// The effects that ran before the rest, in the order the stack replaces.
const PICTURE = new Set(['quadtree', 'pixelsort', 'blobs', 'lines']);

/** The order before there was a stack: 2D by their Order, the tracks, picture effects, glows, the rest. */
function legacyOrder(project) {
    const flat = project.objects
        .map((o, i) => ({ o, i }))
        .filter(({ o }) => is2D(o))
        .sort((a, b) => (a.o.params.frameZ || 0) - (b.o.params.frameZ || 0) || a.i - b.i)
        .map(({ o }) => o.id);
    const fx = project.objects.filter(isEffect);
    return [
        ...flat,
        TRACKS,
        ...fx.filter((o) => PICTURE.has(o.type)).map((o) => o.id),
        ...fx.filter((o) => o.type === 'glow').map((o) => o.id),
        ...fx.filter((o) => o.type !== 'glow' && !PICTURE.has(o.type)).map((o) => o.id),
    ];
}

/**
 * The stack's ids, bottom first: the project's own order with what is gone
 * left out, and what is new put in. A new 2D object goes just above the
 * topmost 2D object (above the tracks if there is none); a new effect on top.
 */
export function stackOf(project) {
    const members = new Map([[TRACKS, null]]);
    project.objects.forEach((o) => { if (is2D(o) || isEffect(o)) members.set(o.id, o); });
    const base = Array.isArray(project.stack) ? project.stack : legacyOrder(project);
    const seen = new Set();
    const out = base.filter((id) => {
        if (!members.has(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    project.objects.forEach((o) => {
        if (!members.has(o.id) || seen.has(o.id)) return;
        seen.add(o.id);
        if (isEffect(o)) { out.push(o.id); return; }
        let at = -1;
        out.forEach((id, i) => { if (id === TRACKS || is2D(members.get(id))) at = i; });
        out.splice(at + 1, 0, o.id);
    });
    if (!seen.has(TRACKS)) out.unshift(TRACKS);
    return out;
}

/** The stack with `id` moved to just above (`where` 'above') or below ('below') `ref`; or `by` places (+1 up). */
export function restack(project, id, { ref = null, where = 'above', by = 0 } = {}) {
    const s = stackOf(project);
    const from = s.indexOf(id);
    if (from < 0) return s;
    if (ref != null) {
        if (ref === id) return s;
        s.splice(from, 1);
        const at = s.indexOf(ref);
        if (at < 0) { s.splice(from, 0, id); return s; }
        s.splice(where === 'above' ? at + 1 : at, 0, id);
        return s;
    }
    const to = Math.max(0, Math.min(s.length - 1, from + by));
    s.splice(from, 1);
    s.splice(to, 0, id);
    return s;
}

/** The stack with `id` put just above `ref` (a copy just above what it copies); unchanged if either isn't in it. */
export function placeAbove(project, id, ref) {
    const s = stackOf(project);
    if (!s.includes(id) || !s.includes(ref)) return s;
    return restack(project, id, { ref, where: 'above' });
}

/** Whether two stacks are the same order. */
export const sameStack = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
