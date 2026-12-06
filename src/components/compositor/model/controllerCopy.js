// Copying controllers. A pasted controller is the same as the one copied
// (type, settings, keys, cuts, states, inputs) under a new id, so nothing is
// linked to it yet: every parameter that followed the original still does.
//
// What a Logic's or an Expression's inputs read is kept. Pasted where an
// input's controller is missing (another project), that controller comes
// along too, as a new controller of its own (and what it reads, in turn).

import { newId } from './project';
import { paletteColor } from './controllers';

export const CONTROLLER_COPY_FORMAT = 'compositor-controllers';

const clone = (v) => JSON.parse(JSON.stringify(v));

/** What goes on the clipboard for the controllers `ids`, or null. */
export function copyControllers(project, ids) {
    const byId = new Map(project.controllers.map((c) => [c.id, c]));
    const controllers = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!controllers.length) return null;
    // Everything they read, however deep, for a paste where it is missing.
    const deps = new Map();
    const walk = (c) => (c.inputs || []).forEach((inp) => {
        const d = inp?.controller && byId.get(inp.controller);
        if (!d || deps.has(d.id) || ids.includes(d.id)) return;
        deps.set(d.id, d);
        walk(d);
    });
    controllers.forEach(walk);
    return {
        format: CONTROLLER_COPY_FORMAT,
        version: 1,
        controllers: clone(controllers),
        deps: clone([...deps.values()]),
    };
}

/** `name` with " copy" on the end, unless it is free here as it is. */
function copyName(name, taken) {
    if (!taken.has(name)) return name;
    const base = `${name.replace(/ copy( \d+)?$/, '')} copy`;
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
}

/**
 * `project` with the clipboard's controllers pasted, each just after the one
 * it copies (when that is here), else at the end. Returns
 * `{ project, controllers }` (the pasted ones, not what came along with
 * them), or null for a payload that can't go here.
 */
export function pasteControllers(project, payload, makeId = () => newId('ctl')) {
    if (!payload || payload.format !== CONTROLLER_COPY_FORMAT || !Array.isArray(payload.controllers) || !payload.controllers.length) return null;
    const here = new Set(project.controllers.map((c) => c.id));
    const src = new Map([...(payload.deps || []), ...payload.controllers].map((c) => [c.id, c]));
    const ids = new Map(); // copied id -> pasted id
    const order = []; // copied ids, in the order they paste
    // The copied controllers, then whatever they read that this project lacks.
    const want = (id, top) => {
        if (ids.has(id)) return;
        if (!top && here.has(id)) return;
        if (!src.has(id)) return;
        ids.set(id, makeId());
        order.push(id);
        (src.get(id).inputs || []).forEach((inp) => { if (inp?.controller) want(inp.controller, false); });
    };
    payload.controllers.forEach((c) => want(c.id, true));
    const taken = new Set(project.controllers.map((c) => c.name));
    const made = order.map((id) => {
        const c = clone(src.get(id));
        const nid = ids.get(id);
        const name = copyName(c.name, taken);
        taken.add(name);
        // An input reads the pasted controller, the one here, or (neither) nothing.
        let inputs = c.inputs;
        if (Array.isArray(inputs)) {
            const to = (cid) => (ids.has(cid) ? ids.get(cid) : (here.has(cid) ? cid : null));
            inputs = inputs.map((inp) => (inp?.controller ? { ...inp, controller: to(inp.controller) } : inp));
            // A Logic drops an input with nothing to read; an Expression's reads a constant.
            if (c.type === 'logic') inputs = inputs.filter((inp) => inp?.controller);
        }
        // In its group, if this project has it.
        if (c.group && !(project.controllerGroups || []).some((g) => g.id === c.group)) delete c.group;
        // Listening to its audio track, if this project has it (or else to every one).
        if (c.track && !(project.tracks || []).some((t) => t.id === c.track)) delete c.track;
        return {
            ...c,
            id: nid,
            name,
            // In the palette's colours, wherever it came from.
            color: paletteColor(c.color),
            ...(inputs ? { inputs } : {}),
            keys: (c.keys || []).map((k) => ({ ...k, id: newId('key') })),
            cuts: (c.cuts || []).map((k) => ({ ...k, id: newId('cut') })),
        };
    });
    // Each just after its original (and the copies of it already there), if
    // that is here; the rest at the end.
    const controllers = [...project.controllers];
    made.forEach((c, i) => {
        let j = controllers.findIndex((x) => x.id === order[i]);
        if (j < 0) { controllers.push(c); return; }
        const base = `${controllers[j].name.replace(/ copy( \d+)?$/, '')} copy`;
        while (j + 1 < controllers.length && (controllers[j + 1].name === base || controllers[j + 1].name.startsWith(`${base} `))) j++;
        controllers.splice(j + 1, 0, c);
    });
    const top = new Set(payload.controllers.map((c) => ids.get(c.id)));
    return { project: { ...project, controllers }, controllers: made.filter((c) => top.has(c.id)) };
}
