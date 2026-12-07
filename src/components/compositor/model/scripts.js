// Script overrides: a project's scripts (model/script.js's Python), run once
// a frame after controller links, whose writes win over everything else.
//
//   project.scripts   [{ id, name, on, src }], run top to bottom; a later
//                     write to the same parameter wins
//
// What a script can name:
//   objects, tracks, controllers   by their script id: `sid` if given one
//                     (unique, editable in the inspector), else their own id
//   variables         by symbol, as expressions write them: θ, γ_0 (read only)
//   time frame fps beat bpm        the moment (see SCRIPT_GLOBALS)
//
// An object's or track's parameters read as they are this frame (links
// applied, and anything an earlier script or line wrote); text reads with its
// {{…}} filled in, as it shows. Writing one overrides it. A controller reads
// as .value, .state (its state's name) and .state_index.
//
// A script that fails part way leaves nothing written for that frame: its
// writes count all together or not at all.

import {
    compileScript, runScript, Ref, ScriptError, lex, isIdentifier, BUILTINS, walk, typeName, repr,
} from './script';
import { paramDefs, trackDefs } from './schema';
import { switchAt, textAt, isSwitch } from './controllers';
import { globalsOf, variableKey } from './globals';
import { isTemplate, fillTemplate, GREEK } from './expr';
import { clipSourceTime } from './timeline';
import { projectTempo } from './tempo';
import { gridOf, barBeatAt } from './grid';

let counter = 0;
const newScriptId = () => `scr_${Date.now().toString(36)}${(counter++).toString(36)}`;

export function makeScript(name = 'Script', src = '') {
    return {
        id: newScriptId(), name, on: true, src,
    };
}

/** A script as kept in a file: whatever it was, with its fields. */
export const normalizeScript = (s) => ({
    id: s.id || newScriptId(), name: String(s.name ?? 'Script'), on: s.on !== false, src: String(s.src ?? ''),
});

/** The name scripts call an object, track or controller by. */
export const scriptName = (e) => e?.sid || e?.id;

/** What a script can read about the moment, with a line on each. */
export const SCRIPT_GLOBALS = {
    time: 'the timeline, in seconds',
    frame: 'the frame number (time × fps, rounded)',
    fps: "the project's frame rate",
    beat: "beats since bar 1 of the timeline's tempo grid (fractional)",
    bar: 'the bar the playhead is in (from 1, as the timeline numbers them)',
    bpm: "the project's tempo",
};

/** Attributes every object, track and controller has, besides parameters. */
const COMMON_ATTRS = {
    name: 'its name, as the outliner shows it',
    id: 'its script id',
};
const OBJECT_ATTRS = { ...COMMON_ATTRS, type: 'what kind of object it is' };
const TRACK_ATTRS = { ...COMMON_ATTRS, kind: "'video' or 'audio'", time: "where the clip playing on it is in its media, in seconds (None between clips)" };
const CONTROLLER_ATTRS = {
    ...COMMON_ATTRS,
    type: 'what kind of controller it is',
    value: 'its value now (0 to 1 for most)',
    state: "the name of the state it's on (a Switch, a Text or a Logic), else None",
    state_index: "the number of the state it's on (from 0), else None",
};

// ---- Names -----------------------------------------------------------------------------

const ENTITY_KINDS = [['object', 'objects'], ['track', 'tracks'], ['controller', 'controllers']];

// A greek letter's name, as a script can spell it on a keyboard without them: θ → theta, Ω → Omega.
const LATIN = new Map(GREEK.flatMap(([n, l, u]) => [[l, n], [u, n[0].toUpperCase() + n.slice(1)]]));
/** A variable's name spelled in latin letters (γ_0 → gamma_0), or null if it has none. */
export function latinName(v) {
    const base = LATIN.get(v.symbol);
    return base ? variableKey({ ...v, symbol: base }) : null;
}

const namesCache = new WeakMap();
/**
 * Every name a script can use for something in `project`:
 * name -> { kind, entity, label }. Cached on the project.
 */
export function namesOf(project) {
    let m = namesCache.get(project);
    if (m) return m;
    m = new Map();
    ENTITY_KINDS.forEach(([kind, key]) => (project[key] || []).forEach((e) => {
        const name = scriptName(e);
        if (name && !m.has(name)) m.set(name, { kind, entity: e, label: e.name || name });
    }));
    (project.variables || []).forEach((v) => {
        const name = variableKey(v);
        if (isIdentifier(name) && !m.has(name)) m.set(name, { kind: 'variable', entity: v, label: name });
    });
    // And by their letters' names (gamma_0 for γ_0), where nothing else is called that.
    (project.variables || []).forEach((v) => {
        const name = latinName(v);
        if (name && isIdentifier(name) && !m.has(name) && !isReservedName(name)) {
            m.set(name, {
                kind: 'variable', entity: v, label: variableKey(v), spelled: true,
            });
        }
    });
    namesCache.set(project, m);
    return m;
}

/** Names nothing in a project may take: the moment's, and the built-ins. */
export const isReservedName = (name) => Object.prototype.hasOwnProperty.call(SCRIPT_GLOBALS, name)
    || Object.prototype.hasOwnProperty.call(BUILTINS, name);

/**
 * Why `name` can't be the script id of the thing whose id is `selfId`, or
 * null if it can.
 */
export function nameProblem(project, name, selfId) {
    if (!name) return 'It needs a name.';
    if (/^\d/.test(name)) return "It can't start with a digit.";
    if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) return 'Letters, digits and _ only (no spaces).';
    if (!isIdentifier(name)) return `'${name}' is a Python keyword.`;
    if (isReservedName(name)) return `'${name}' is a built-in name.`;
    const hit = namesOf(project).get(name);
    if (hit && hit.entity.id !== selfId) return `${hit.kind === 'variable' ? 'The variable' : `“${hit.label}”`} is called that.`;
    // Nor another's own id, which it would answer to again if its script id were cleared.
    const raw = ENTITY_KINDS.some(([, key]) => (project[key] || []).some((e) => e.id === name && e.id !== selfId));
    if (raw) return "That's another thing's own id.";
    return null;
}

/** `base` made free in `taken`: base_2, base_3… */
function freeName(base, taken) {
    const stem = base.replace(/_\d+$/, '');
    for (let k = 2; ; k++) {
        const n = `${stem}_${k}`;
        if (!taken.has(n)) return n;
    }
}

/**
 * Script ids kept unique: one a copy brought with it (a duplicate, a paste)
 * becomes name_2, name_3…; the one that had it before keeps it. Returns
 * `next` itself when nothing needs to change.
 */
export function dedupeScriptNames(next, prev = null) {
    const lists = ENTITY_KINDS.map(([, key]) => next[key] || []);
    if (!lists.some((l) => l.some((e) => e.sid))) return next;
    const had = new Map();
    if (prev) ENTITY_KINDS.forEach(([, key]) => (prev[key] || []).forEach((e) => { if (e.sid) had.set(e.id, e.sid); }));
    const taken = new Set();
    (next.variables || []).forEach((v) => { taken.add(variableKey(v)); const l = latinName(v); if (l) taken.add(l); });
    // Own ids first (they're unique), then the script ids that were already theirs.
    lists.forEach((l) => l.forEach((e) => { if (!e.sid) taken.add(e.id); }));
    const keep = new Set();
    lists.forEach((l) => l.forEach((e) => {
        if (e.sid && had.get(e.id) === e.sid && !taken.has(e.sid) && !isReservedName(e.sid)) {
            taken.add(e.sid);
            keep.add(e.id);
        }
    }));
    const renamed = new Map();
    lists.forEach((l) => l.forEach((e) => {
        if (!e.sid || keep.has(e.id)) return;
        let s = e.sid;
        if (taken.has(s) || isReservedName(s) || !isIdentifier(s)) s = isIdentifier(s) ? freeName(s, taken) : null;
        if (s) taken.add(s);
        if (s !== e.sid) renamed.set(e.id, s);
    }));
    if (!renamed.size) return next;
    const fix = (e) => {
        if (!renamed.has(e.id)) return e;
        const s = renamed.get(e.id);
        const out = { ...e };
        if (s) out.sid = s; else delete out.sid;
        return out;
    };
    const out = { ...next };
    ENTITY_KINDS.forEach(([, key]) => { if (next[key]) out[key] = next[key].map(fix); });
    return out;
}

// ---- References in scripts -------------------------------------------------------------

/** An f-string body's expressions, as [start, end] offsets into `text`. */
export function fstringExprs(text) {
    const m = /^([rRbBuUfF]*)(['"]{3}|['"])/.exec(text);
    if (!m || !/f/i.test(m[1])) return [];
    const out = [];
    const startBody = m[0].length;
    const endBody = text.length - m[2].length;
    let i = startBody;
    while (i < endBody) {
        if (text[i] === '{' && text[i + 1] === '{') { i += 2; continue; }
        if (text[i] !== '{') { i++; continue; }
        let j = i + 1;
        let depth = 0;
        let quote = null;
        for (; j < endBody; j++) {
            const d = text[j];
            if (quote) { if (d === quote) quote = null; continue; }
            if (d === '"' || d === "'") { quote = d; continue; }
            if ('([{'.includes(d)) depth++;
            else if (')]'.includes(d)) depth--;
            else if (d === '}') { if (depth === 0) break; depth--; } else if (depth === 0 && (d === ':' || d === '!')) break;
        }
        out.push([i + 1, j]);
        while (j < endBody && text[j] !== '}') j++;
        i = j + 1;
    }
    return out;
}

/**
 * Where `src` names `name` (not as an attribute after a dot), as
 * [start, end] offsets, f-strings' expressions included.
 */
export function nameRefs(src, name) {
    const out = [];
    const scan = (text, base) => {
        const toks = lex(text);
        let prev = null;
        toks.forEach((t) => {
            if (t.type === 'ws' || t.type === 'comment' || t.type === 'nl' || t.type === 'cont') return;
            if (t.type === 'name' && t.text === name && !(prev && prev.type === 'op' && prev.text === '.')) out.push([base + t.start, base + t.end]);
            if (t.type === 'str') fstringExprs(t.text).forEach(([a, b]) => scan(t.text.slice(a, b), base + t.start + a));
            prev = t;
        });
    };
    scan(String(src || ''), 0);
    return out;
}

/** `src` with every reference to `from` made `to`. */
export function renameInSource(src, from, to) {
    const refs = nameRefs(src, from);
    if (!refs.length) return src;
    let out = '';
    let at = 0;
    refs.forEach(([a, b]) => { out += src.slice(at, a) + to; at = b; });
    return out + src.slice(at);
}

/** The scripts that name `name`, with how many times: [{ script, count }]. */
export function scriptsNaming(project, name) {
    return (project.scripts || []).map((s) => ({ script: s, count: nameRefs(s.src, name).length })).filter((r) => r.count > 0);
}

// ---- Values ------------------------------------------------------------------------------

/** A parameter's value as a script sees it: lists copied, so a script can't change the project. */
function toScript(v) {
    if (Array.isArray(v)) return v.map(toScript);
    if (v === undefined) return null;
    if (v !== null && typeof v === 'object') return null;
    return v;
}

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** `v` as parameter `def` takes it, or a ScriptError saying why it can't be. */
function fromScript(def, v, what, node) {
    const bad = (kind, msg) => new ScriptError(kind, msg, node.at, node.end);
    const got = typeName(v);
    switch (def.type) {
        case 'number': {
            if (typeof v !== 'number' && typeof v !== 'boolean') throw bad('TypeError', `${what} needs a number, not '${got}'`);
            const x = Number(v);
            if (!Number.isFinite(x)) throw bad('ValueError', `${what} needs a finite number, not ${repr(v)}`);
            return x;
        }
        case 'bool':
            if (typeof v === 'boolean') return v;
            if (v === 0 || v === 1) return v === 1;
            throw bad('TypeError', `${what} needs True or False, not ${repr(v)}`);
        case 'color': {
            if (typeof v !== 'string' || !HEX.test(v.trim())) throw bad('ValueError', `${what} needs a colour like '#ff8800', not ${repr(v)}`);
            const s = v.trim().toLowerCase();
            return s.length === 4 ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}` : s;
        }
        case 'select': {
            const opts = def.options || [];
            const hit = opts.find(([o]) => o === v || (typeof o === 'number' && typeof v === 'number' && o === v))
                || opts.find(([, label]) => typeof v === 'string' && String(label).toLowerCase() === v.toLowerCase());
            if (!hit) {
                const list = opts.slice(0, 8).map(([o]) => repr(o)).join(', ');
                throw bad('ValueError', `${what} can't be ${repr(v)}: one of ${list}${opts.length > 8 ? '…' : ''}`);
            }
            return hit[0];
        }
        case 'text': case 'string':
            if (typeof v !== 'string') throw bad('TypeError', `${what} needs a str, not '${got}': use str(…)`);
            return v;
        default: {
            // Anything else only as what it already is (a number for a number…).
            const cur = def.def;
            if (typeof cur === 'number' && typeof v === 'number' && Number.isFinite(v)) return v;
            if (typeof cur === 'string' && typeof v === 'string') return v;
            if (typeof cur === 'boolean' && typeof v === 'boolean') return v;
            throw bad('TypeError', `${what} can't be set from a script`);
        }
    }
}

/** Closest of `names` to `name`, for "did you mean". */
function closest(name, names) {
    const lower = name.toLowerCase();
    let best = null;
    let bestD = Infinity;
    names.forEach((n) => {
        const l = n.toLowerCase();
        let d;
        if (l === lower) d = 0;
        else if (l.startsWith(lower) || lower.startsWith(l)) d = 1 + Math.abs(l.length - lower.length) * 0.1;
        else {
            // Edit distance, cut short.
            const a = lower;
            const b = l;
            if (Math.abs(a.length - b.length) > 3) return;
            let row = Array.from({ length: b.length + 1 }, (_, j) => j);
            for (let i = 1; i <= a.length; i++) {
                const nr = [i];
                for (let j = 1; j <= b.length; j++) nr[j] = Math.min(row[j] + 1, nr[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
                row = nr;
            }
            d = row[b.length];
            if (d > Math.max(2, Math.floor(b.length / 3))) return;
        }
        if (d < bestD) { bestD = d; best = n; }
    });
    return best;
}

/** What `kind` of thing `e` has to read and set: [attrs, defs]. */
export function membersOf(kind, e) {
    if (kind === 'object') return [OBJECT_ATTRS, paramDefs(e.type)];
    if (kind === 'track') return [TRACK_ATTRS, trackDefs(e.kind)];
    if (kind === 'controller') return [CONTROLLER_ATTRS, new Map()];
    return [{}, new Map()];
}

/** Where the clip on `track` is in its media at `t`, in seconds, or null between clips. */
function trackTime(project, track, t) {
    const clip = project.clips.find((c) => c.trackId === track.id && t >= c.start && t < c.start + c.dur);
    if (!clip) return null;
    const media = project.media.find((m) => m.id === clip.mediaId);
    const at = media ? clipSourceTime(clip, media, t) : null;
    return at ? at.time : null;
}

// ---- Running ----------------------------------------------------------------------------

const EMPTY = { over: new Map(), report: new Map() };

/**
 * Run `frame`'s project's scripts: `{ over, report }`, `over` each owner's
 * id to the parameters scripts set on it, `report` each script's id to
 * `{ error, writes }`. `base(owner, defs)` is an owner's parameters with
 * links but no scripts.
 */
export function runScripts(frame, base) {
    const P = frame.project;
    const scripts = (P?.scripts || []).filter((s) => s.on !== false && String(s.src || '').trim());
    if (!scripts.length) return EMPTY;
    const names = namesOf(P);
    const over = new Map();
    const report = new Map();
    const baseCache = new Map();
    const refs = new Map();
    const fps = P.output?.fps || 30;
    const bpm = projectTempo(P);
    const t = frame.t || 0;
    const grid = gridOf(P);
    const moment = {
        time: t, frame: Math.round(t * fps), fps, beat: (t - grid.offset) / grid.beat, bar: barBeatAt(t, grid).bar, bpm,
    };
    let staged = null;
    let writes = null;
    let globals = null;

    const ownerParams = (kind, e) => {
        let p = baseCache.get(e.id);
        if (!p) {
            p = base(e, membersOf(kind, e)[1]);
            baseCache.set(e.id, p);
        }
        return p;
    };
    const filled = (text) => {
        if (!isTemplate(text)) return text;
        if (!globals) globals = globalsOf(frame, P);
        return globals ? fillTemplate(text, (src) => globals.evaluate(src), globals.digitsFor) : text;
    };
    const host = {
        global(name) {
            if (Object.prototype.hasOwnProperty.call(moment, name)) return moment[name];
            const hit = names.get(name);
            if (!hit) return undefined;
            if (hit.kind === 'variable') {
                if (!globals) globals = globalsOf(frame, P);
                const v = globals?.value(variableKey(hit.entity));
                return v === undefined ? null : v;
            }
            let r = refs.get(name);
            if (!r) { r = new Ref(hit.kind, name, hit); refs.set(name, r); }
            return r;
        },
        getAttr(ref, key, node) {
            const { kind, entity: e } = ref.data;
            const [attrs, defs] = membersOf(kind, e);
            if (key === 'name') return e.name ?? ref.name;
            if (key === 'id') return ref.name;
            if (kind === 'object' && key === 'type') return e.type;
            if (kind === 'track' && key === 'kind') return e.kind;
            if (kind === 'track' && key === 'time') return trackTime(P, e, t);
            if (kind === 'controller') {
                if (key === 'type') return e.type;
                if (key === 'value') return frame.value(e.id);
                if (key === 'state' || key === 'state_index') {
                    if (!isSwitch(e)) return null;
                    const i = switchAt(e, t, frame.controller);
                    if (key === 'state_index') return i;
                    const words = textAt(e, t, frame.controller);
                    return words === null ? null : words;
                }
            }
            if (defs.has(key)) {
                const def = defs.get(key);
                let v;
                const st = staged.get(e.id);
                if (st && Object.prototype.hasOwnProperty.call(st, key)) v = st[key];
                else if (over.get(e.id) && Object.prototype.hasOwnProperty.call(over.get(e.id), key)) v = over.get(e.id)[key];
                else v = ownerParams(kind, e)[key];
                if (v === undefined) v = def.def;
                if ((def.type === 'text' || def.type === 'string') && typeof v === 'string') v = filled(v);
                return toScript(v);
            }
            const guess = closest(key, [...Object.keys(attrs), ...defs.keys()]);
            throw new ScriptError('AttributeError', `${ref.name} (${kind}) has no attribute '${key}'${guess ? `: did you mean '${guess}'?` : ''}`, node.at, node.end);
        },
        setAttr(ref, key, v, node) {
            const { kind, entity: e } = ref.data;
            const [attrs, defs] = membersOf(kind, e);
            if (kind === 'controller' || kind === 'variable') {
                throw new ScriptError('AttributeError', `${kind}s can only be read in scripts (${ref.name}.${key})`, node.at, node.end);
            }
            if (!defs.has(key)) {
                if (Object.prototype.hasOwnProperty.call(attrs, key)) throw new ScriptError('AttributeError', `${ref.name}.${key} can only be read`, node.at, node.end);
                const guess = closest(key, [...defs.keys()]);
                throw new ScriptError('AttributeError', `${ref.name} (${kind}) has no parameter '${key}'${guess ? `: did you mean '${guess}'?` : ''}`, node.at, node.end);
            }
            const val = fromScript(defs.get(key), v, `${ref.name}.${key}`, node);
            staged.set(e.id, { ...(staged.get(e.id) || {}), [key]: val });
            writes.push({
                owner: e.id, name: ref.name, key, value: val,
            });
        },
    };

    scripts.forEach((s) => {
        const c = compileScript(s.src);
        staged = new Map();
        writes = [];
        try {
            runScript(c, host);
            staged.forEach((kv, id) => over.set(id, { ...(over.get(id) || {}), ...kv }));
            report.set(s.id, { writes });
        } catch (e) {
            const error = e instanceof ScriptError ? e : new ScriptError('Error', String(e?.message || e));
            report.set(s.id, { error, writes: [] });
        }
    });
    return { over, report };
}

/** Whether a script set `owner`'s `key` at `frame` (that is, it shows what a script wrote). */
export function scriptWrote(frame, ownerId, key) {
    const run = frame?.scriptRun;
    const ov = run && run.over.get(ownerId);
    return !!ov && Object.prototype.hasOwnProperty.call(ov, key);
}

// ---- Checking, for the editor --------------------------------------------------------------

/**
 * What's wrong with `src` before it runs: `[{ at, end, message, level }]`,
 * level 'error' (it won't run) or 'warn' (a name nothing has, an attribute
 * something hasn't).
 */
export function checkScript(src, project) {
    const c = compileScript(src);
    if (c.error) return [{ at: c.error.at, end: c.error.end, message: String(c.error), level: 'error' }];
    const out = [];
    const names = namesOf(project);
    const locals = new Set();
    walk(c.body, (n) => {
        const mark = (t) => {
            if (t.k === 'name') locals.add(t.id);
            if (t.k === 'tuple' || t.k === 'list') t.items.forEach(mark);
        };
        if (n.k === 'assign') n.targets.forEach(mark);
        if (n.k === 'aug') mark(n.target);
    });
    const known = (id) => locals.has(id) || names.has(id) || isReservedName(id);
    // Assigning to a project name makes a name of the script's own; it changes nothing outside it.
    walk(c.body, (n) => {
        const shadow = (t) => {
            if (t.k === 'tuple' || t.k === 'list') { t.items.forEach(shadow); return; }
            if (t.k !== 'name') return;
            const hit = names.get(t.id);
            if (!hit) return;
            out.push({
                at: t.at,
                end: t.end,
                message: hit.kind === 'variable'
                    ? `${t.id} is a variable: scripts can only read variables, so this is a name of the script's own from here on`
                    : `${t.id} is ${hit.kind === 'object' ? 'an' : 'a'} ${hit.kind}: this replaces it with a name of the script's own from here on (set one of its parameters with ${t.id}.…)`,
                level: 'warn',
            });
        };
        if (n.k === 'assign') n.targets.forEach(shadow);
        if (n.k === 'aug') shadow(n.target);
    });
    walk(c.body, (n) => {
        if (n.k === 'name' && !known(n.id)) {
            out.push({
                at: n.at, end: n.end, message: `NameError: name '${n.id}' is not defined`, level: 'warn',
            });
        }
        if (n.k === 'attr' && n.obj.k === 'name' && !locals.has(n.obj.id)) {
            const hit = names.get(n.obj.id);
            if (!hit || hit.kind === 'variable') return;
            const [attrs, defs] = membersOf(hit.kind, hit.entity);
            if (!Object.prototype.hasOwnProperty.call(attrs, n.name) && !defs.has(n.name)) {
                const guess = closest(n.name, [...Object.keys(attrs), ...defs.keys()]);
                out.push({
                    at: n.nameAt, end: n.end, message: `AttributeError: ${n.obj.id} has no attribute '${n.name}'${guess ? `: did you mean '${guess}'?` : ''}`, level: 'warn',
                });
            }
        }
    });
    return out;
}
