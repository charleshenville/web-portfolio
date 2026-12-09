// Controllers: objects that put out a signal over the timeline, which any
// parameter can be linked to (model/maps.js shapes it on the way in).
//
// Every controller is a pure function of timeline time and the project's
// audio analysis, so the preview and an export read exactly the same value
// for the same frame, whatever order frames are drawn in.
//
//   kick     hits found in a band of the mix: an attack up to 1 on each hit,
//            then a release back down (lib/scanAssets/modulate's kick)
//   band     the level of a band of the mix, through an attack/release
//            follower and an input window
//   lfo      a periodic wave, free-running in Hz or locked to a tempo
//   keys     keyframes drawn in the controller's timeline lane
//   switch   named states, cut between in the timeline lane (by hand or by
//            the auto-cut tools); linking to one picks the state it is on in
//   logic    a switch worked out from others: On when its inputs (each a
//            switch or another logic in a chosen state, or a number signal
//            (keyframes, an expression, an LFO, a kick or band) compared
//            with a number: > ≥ < ≤ = ≠; optionally NOT-ed) combine to true under AND, OR or XOR.
//            Anything that can follow a switch can follow one.
//   text     a switch whose states are pieces of text, cut the same way;
//            a text variable shows the one it is on (and anything that can
//            follow a switch can follow it).
//   expr     two inputs, A and B, combined (A + B, A × B, min, …), scaled,
//            offset and clipped to 0..1 (or, with Clip off, left as it is or
//            normalized: the range it can reach stretched onto 0..1). An
//            input is any other controller (an
//            Expression too), or a constant; a switch input (Switch, Text,
//            Logic) gives one value when in a chosen state and another when
//            not, 1 and 0 unless changed (0.8 and 0.2, say).

import { kickEnvelope, kickHits, kickLevelAt } from '../../../lib/protagonist/kicks';
import { modulate, MOD_DEFAULTS } from '../../../lib/scanAssets/modulate';
import { bpmOr } from './tempo';
import {
    EASES, ease, segmentEase,
} from './easing';

// The one palette every controller, switch state and keyframe lane is
// coloured from: deep and light blues, greens, whites, and (now and then) a
// deep purple, so the lanes read as one set. New controllers take them in
// turn; a project made with the old colours has each moved onto its nearest.
export const CONTROLLER_COLORS = [
    '#e9f2fb', // white
    '#5b9cf5', // blue
    '#3fcf98', // green
    '#8ccff5', // light blue
    '#a8e6c4', // light green
    '#7fa6ff', // periwinkle blue
    '#c4e1ff', // ice
    '#6fe0b6', // sea green
    '#a58bff', // purple, the occasional one
];
// Every one at least 5:1 against the dark UI (#111), so lanes, swatches and keys read on it.
// The colours before it, onto theirs here: the first palette's (the stock
// controllers kept apart as they were), and this one's own darker first cut.
const OLD_COLORS = {
    '#ecebe6': '#e9f2fb', '#e8553d': '#5b9cf5', '#e8c547': '#3fcf98', '#6fd3ff': '#8ccff5',
    '#9b7bff': '#a58bff', '#5fd39a': '#6fe0b6', '#ff7bd0': '#7fa6ff', '#ffb347': '#a8e6c4',
    '#2f6fd6': '#5b9cf5', '#2a9d74': '#3fcf98', '#1d4796': '#7fa6ff', '#5fc4a0': '#6fe0b6', '#5b3fb8': '#a58bff',
};

/** Colour `c` (any hex) as one of the palette's: itself, its old counterpart, or the nearest. */
export function paletteColor(c) {
    const hex = String(c || '').toLowerCase();
    if (CONTROLLER_COLORS.includes(hex)) return hex;
    if (OLD_COLORS[hex]) return OLD_COLORS[hex];
    const rgb = (h) => {
        const m = /^#?([0-9a-f]{6})$/.exec(h);
        if (!m) return null;
        const n = parseInt(m[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const a = rgb(hex);
    if (!a) return CONTROLLER_COLORS[0];
    let best = CONTROLLER_COLORS[0];
    let bd = Infinity;
    CONTROLLER_COLORS.forEach((p) => {
        const b = rgb(p);
        const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
        if (d < bd) { bd = d; best = p; }
    });
    return best;
}

/** The palette's colour for the `n`th new controller. */
export const nthColor = (n) => CONTROLLER_COLORS[((n % CONTROLLER_COLORS.length) + CONTROLLER_COLORS.length) % CONTROLLER_COLORS.length];

/**
 * The states of a Switch a link (or a logic or expression input) is on in:
 * its `states` (several), else its one `state`, else `dflt` (none if null).
 */
export function statesOf(x, dflt = null) {
    if (Array.isArray(x?.states)) {
        const list = x.states.filter(Number.isInteger);
        if (list.length) return list;
    }
    if (Number.isInteger(x?.state)) return [x.state];
    return Number.isInteger(dflt) ? [dflt] : [];
}

/**
 * `x` on in the states `list`: `state` the first (so anything that only knows
 * one still reads one of them), `states` all of them when there are several.
 */
export function withStates(x, list) {
    const sorted = Array.from(new Set(list.filter(Number.isInteger))).sort((a, b) => a - b);
    const { states, ...rest } = x; // eslint-disable-line no-unused-vars
    if (!sorted.length) return rest;
    return sorted.length > 1 ? { ...rest, state: sorted[0], states: sorted } : { ...rest, state: sorted[0] };
}

// A switch's states in its lane, from the same palette: state 0 (off) a deep
// steel blue (dimmest, still clear on the dark UI), the rest in turn, by index alone so adding a state never recolours
// the cuts already there.
const STATE_COLORS = ['#5b9cf5', '#3fcf98', '#8ccff5', '#a8e6c4', '#a58bff', '#e9f2fb', '#7fa6ff', '#6fe0b6', '#c4e1ff'];
export const stateColor = (i) => (i <= 0 ? '#5d86b8' : STATE_COLORS[(i - 1) % STATE_COLORS.length]);

const num = (key, label, min, max, step, def, extra = {}) => ({ key, label, type: 'number', min, max, step, def, ...extra });

// How an Expression combines its inputs a and b.
export const EXPR_OPS = [
    ['add', 'A + B', (a, b) => a + b],
    ['sub', 'A \u2212 B', (a, b) => a - b],
    ['mul', 'A \u00d7 B', (a, b) => a * b],
    ['div', 'A \u00f7 B', (a, b) => (Math.abs(b) > 1e-6 ? a / b : (a > 0 ? 1 : 0))],
    ['min', 'Smaller of A, B', Math.min],
    ['max', 'Larger of A, B', Math.max],
    ['avg', 'Average of A, B', (a, b) => (a + b) / 2],
    ['diff', '|A \u2212 B|', (a, b) => Math.abs(a - b)],
    ['screen', 'Screen (1 \u2212 (1\u2212A)(1\u2212B))', (a, b) => 1 - (1 - a) * (1 - b)],
    ['pow', 'A ^ B', (a, b) => (a <= 0 ? 0 : a ** b)],
];
const EXPR_FN = Object.fromEntries(EXPR_OPS.map(([v, , f]) => [v, f]));

export const CONTROLLER_TYPES = {
    kick: {
        label: 'Kick',
        params: [
            num('low', 'Low (Hz)', 20, 400, 1, 40),
            num('high', 'High (Hz)', 40, 800, 1, 130),
            num('threshold', 'Threshold', 0, 1, 0.005, 0.85),
            num('gap', 'Min gap (s)', 0.03, 1, 0.01, 0.18),
            num('attack', 'Attack (s)', 0, 0.2, 0.001, 0.01),
            num('release', 'Release (s)', 0.02, 2, 0.01, 0.3),
            num('every', 'Every Nth', 1, 16, 1, 1),
            // Its hits moved later (+) or earlier (−) against the sound.
            num('offset', 'Offset (s)', -2, 2, 0.001, 0),
        ],
    },
    band: {
        label: 'Band',
        params: [
            num('low', 'Low (Hz)', 20, 16000, 1, 30),
            num('high', 'High (Hz)', 40, 20000, 1, 150),
            num('attack', 'Attack (s)', 0, 1, 0.005, 0.03),
            num('release', 'Release (s)', 0, 2, 0.005, 0.25),
            num('floor', 'Floor', 0, 1, 0.01, 0.15),
            num('ceiling', 'Ceiling', 0, 1, 0.01, 0.9),
            num('offset', 'Offset (s)', -2, 2, 0.001, 0),
        ],
    },
    lfo: {
        label: 'LFO',
        params: [
            {
                key: 'shape', label: 'Shape', type: 'select', def: 'sine',
                options: [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Saw'], ['square', 'Square'], ['random', 'Random']],
            },
            {
                key: 'sync', label: 'Clock', type: 'select', def: 'hz',
                options: [['hz', 'Free (Hz)'], ['bpm', 'Tempo']],
            },
            num('rate', 'Rate (Hz)', 0.01, 60, 0.01, 0.5, { when: (p) => p.sync !== 'bpm' }),
            num('bpm', 'BPM', 30, 240, 0.001, null, { tempo: true, when: (p) => p.sync === 'bpm' }),
            // Down to 1/16: sixteen cycles a beat.
            num('beats', 'Beats / cycle', 0.0625, 32, 0.0625, 1, { when: (p) => p.sync === 'bpm' }),
            num('phase', 'Phase', 0, 1, 0.01, 0),
            num('duty', 'Duty', 0.01, 0.99, 0.01, 0.5, { when: (p) => p.shape === 'square' }),
            // The wave runs in the first `width` of each cycle, then rests at
            // the bottom or the top (1: all cycle, as it always was). Kept
            // apart from the square's duty, which LFOs already saved at 0.5.
            num('width', 'Duty', 0.01, 1, 0.01, 1, { when: (p) => p.shape === 'sine' || p.shape === 'saw' || p.shape === 'triangle' }),
            {
                key: 'rest', label: 'Off duty', type: 'select', def: 'low',
                options: [['low', 'Rests at the bottom (0)'], ['high', 'Rests at the top (1)']],
                when: (p) => (p.shape === 'sine' || p.shape === 'saw' || p.shape === 'triangle') && (p.width ?? 1) < 1,
            },
            // Upside down: 1 − its value (a pulse that dips on the beat).
            { key: 'invert', label: 'Invert (1 − x)', type: 'bool', def: false },
        ],
    },
    keys: {
        label: 'Keyframes',
        lane: true,
        params: [
            {
                key: 'interp', label: 'Between keys', type: 'select', def: 'linear',
                options: EASES,
                hint: 'How the value travels from one key to the next, unless a key sets its own (right-click it in the lane). Cubic bezier is CSS\u2019s cubic-bezier(x1, y1, x2, y2): x is time, held to 0..1; y may leave it to overshoot.',
            },
            num('bx1', 'Bezier x1', 0, 1, 0.01, 0.42, { when: (p) => p.interp === 'bezier' }),
            num('by1', 'Bezier y1', -1, 2, 0.01, 0, { when: (p) => p.interp === 'bezier' }),
            num('bx2', 'Bezier x2', 0, 1, 0.01, 0.58, { when: (p) => p.interp === 'bezier' }),
            num('by2', 'Bezier y2', -1, 2, 0.01, 1, { when: (p) => p.interp === 'bezier' }),
        ],
    },
    switch: {
        label: 'Switch',
        lane: true,
        params: [],
    },
    text: {
        label: 'Text',
        lane: true,
        params: [],
    },
    expr: {
        label: 'Expression',
        params: [
            {
                key: 'op', label: 'Combine', type: 'select', def: 'mul',
                options: EXPR_OPS.map(([v, l]) => [v, l]),
            },
            num('gain', 'Then \u00d7', -4, 4, 0.01, 1),
            num('offset', 'Then +', -2, 2, 0.01, 0),
            { key: 'clip', label: 'Clip to 0\u20131', type: 'bool', def: true },
            {
                key: 'normalize', label: 'Normalize to 0\u20131', type: 'bool', def: false, when: (p) => p.clip === false,
            },
        ],
    },
    logic: {
        label: 'Logic',
        lane: true,
        params: [
            {
                key: 'op', label: 'Combine', type: 'select', def: 'and',
                options: [['and', 'AND (all are)'], ['or', 'OR (any is)'], ['xor', 'XOR (an odd number are)']],
            },
        ],
    },
};

/** Whether a controller has states to be on in: a Switch (or Text), or a Logic worked out from them. */
export const isSwitch = (c) => c?.type === 'switch' || c?.type === 'text' || c?.type === 'logic';

/** Whether a controller is cut by hand in its lane: a Switch, or a Text. */
export const isCut = (c) => c?.type === 'switch' || c?.type === 'text';

export const defaultsFor = (type) => Object.fromEntries(
    (CONTROLLER_TYPES[type]?.params || []).map((p) => [p.key, p.def]),
);

export function makeController(id, type, over = {}) {
    const base = {
        id,
        type,
        name: CONTROLLER_TYPES[type]?.label || type,
        color: CONTROLLER_COLORS[0],
        params: defaultsFor(type),
        keys: [],
        cuts: [],
        states: ['Off', 'On'],
    };
    if (type === 'keys') base.keys = [];
    if (type === 'switch' || type === 'text') base.cuts = [{ id: `${id}_c0`, t: 0, s: 0 }];
    if (type === 'text') base.states = ['Hello', 'World'];
    if (type === 'logic') base.inputs = [];
    if (type === 'expr') base.inputs = [exprInput(null), exprInput(null, 1)];
    return { ...base, ...over, params: { ...base.params, ...(over.params || {}) } };
}

/**
 * One of an Expression's inputs: `controller` (an id, or null for the
 * constant `value`), and for a switch the `state` it counts as on in and the
 * values it gives `on` and `off` it.
 */
export function exprInput(controller, value = 0.5, state = 1) {
    return {
        controller, value, state, on: 1, off: 0,
    };
}

// What an audio track's own controllers can be: a kick and three bands.
export const TRACK_LISTENERS = [
    { key: 'kick', label: 'Kick', type: 'kick', color: '#e9f2fb' },
    { key: 'lows', label: 'Lows', type: 'band', color: '#5b9cf5', params: { low: 30, high: 150 } },
    { key: 'mids', label: 'Mids', type: 'band', color: '#3fcf98', params: { low: 250, high: 2000 } },
    { key: 'highs', label: 'Highs', type: 'band', color: '#8ccff5', params: { low: 5000, high: 16000, release: 0.15 } },
];

/**
 * Audio track `track`'s own controllers (those of TRACK_LISTENERS whose
 * keys are in `keys`), listening to it alone, in its group `groupId`.
 */
export function trackControllers(nextId, track, keys = TRACK_LISTENERS.map((l) => l.key), groupId = null) {
    return TRACK_LISTENERS.filter((l) => keys.includes(l.key)).map((l) => makeController(nextId(), l.type, {
        name: l.label, color: l.color, params: l.params || {}, track: track.id, ...(groupId ? { group: groupId } : {}),
    }));
}

/** The controllers a new project starts with, besides its audio track's own: a pulse on the beat. */
export function stockControllers(nextId) {
    // Its tempo is the project's.
    return [makeController(nextId(), 'lfo', { name: 'Pulse', color: '#a58bff', params: { sync: 'bpm', bpm: null, beats: 1 } })];
}

// ---- Evaluation -------------------------------------------------------------

const smoothCache = new WeakMap(); // envelope -> Map(key -> Float32Array)

function smoothed(env, attack, release) {
    let byKey = smoothCache.get(env);
    if (!byKey) smoothCache.set(env, (byKey = new Map()));
    const key = `${attack.toFixed(4)}|${release.toFixed(4)}`;
    let s = byKey.get(key);
    if (s) return s;
    const L = env.level;
    s = new Float32Array(L.length);
    const ca = attack > 0 ? Math.exp(-1 / (attack * env.rate)) : 0;
    const cr = release > 0 ? Math.exp(-1 / (release * env.rate)) : 0;
    let y = 0;
    for (let k = 0; k < L.length; k++) {
        const x = L[k];
        const c = x > y ? ca : cr;
        y = c * y + (1 - c) * x;
        s[k] = y;
    }
    if (byKey.size >= 8) byKey.delete(byKey.keys().next().value);
    byKey.set(key, s);
    return s;
}

function sampleAt(arr, rate, t) {
    const x = t * rate;
    const k = Math.floor(x);
    if (k < 0 || !arr.length) return 0;
    if (k >= arr.length - 1) return arr[arr.length - 1];
    return arr[k] + (arr[k + 1] - arr[k]) * (x - k);
}

/** Hash noise for the random LFO: one value per cycle. */
const hash = (n) => {
    let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
};

/** An LFO's cycles a second. */
export function lfoHz(p, tempo) {
    return p.sync === 'bpm' ? (bpmOr(p.bpm, tempo) / 60) / Math.max(0.0625, p.beats || 1) : Math.max(0, p.rate || 0);
}

function lfoAt(p, t, tempo) {
    const hz = lfoHz(p, tempo);
    const x = t * hz + (p.phase || 0);
    let f = x - Math.floor(x);
    if (p.shape === 'sine' || p.shape === 'saw' || p.shape === 'triangle' || !p.shape) {
        // Duty: the whole wave squeezed into the start of the cycle, then rest.
        const w = Math.min(1, Math.max(0.01, p.width ?? 1));
        if (w < 1) {
            if (f >= w) return p.rest === 'high' ? 1 : 0;
            f /= w;
        }
    }
    switch (p.shape) {
        case 'triangle': return f < 0.5 ? f * 2 : 2 - f * 2;
        case 'saw': return f;
        case 'square': return f < (p.duty ?? 0.5) ? 1 : 0;
        case 'random': return hash(Math.floor(x));
        default: return 0.5 - 0.5 * Math.cos(f * Math.PI * 2);
    }
}

/**
 * Keys sorted by time; held before the first and after the last. Between
 * two, the first key's own transition if it has one (`ease`), else `interp`
 * (the controller's), a bezier's points from `params` (model/easing.js).
 */
export function keysAt(keys, t, interp = 'linear', params = null) {
    if (!keys || !keys.length) return 0;
    if (t <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (t >= last.t) return last.v;
    let lo = 0;
    let hi = keys.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (keys[mid].t <= t) lo = mid; else hi = mid;
    }
    const a = keys[lo];
    const b = keys[hi];
    const { kind, bez } = segmentEase(a, interp, params);
    if (kind === 'hold') return a.v;
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return a.v + (b.v - a.v) * ease(kind, f, bez);
}

// How a Logic compares a keyframes input's value with its number. = and ≠
// count within ± the input's tolerance (`tol`).
export const LOGIC_CMPS = [
    ['gt', '>'], ['gte', '\u2265'], ['lt', '<'], ['lte', '\u2264'], ['eq', '='], ['ne', '\u2260'],
];
export const LOGIC_TOL = 0.005;

const NUMBER_TYPES = new Set(['keys', 'expr', 'lfo', 'kick', 'band']);

/** Whether a controller can be a Logic's number input (its 0..1 value compared, not a state): any but a switch. */
export const isNumberInput = (c) => NUMBER_TYPES.has(c?.type);

/** A keyframes controller's value at `t`, 0..1, as anything linked to it reads. */
const keysValue = (c, t) => Math.max(0, Math.min(1, keysAt(c.keys, t, c.params?.interp, c.params)));

/**
 * A number input's value at `t`, 0..1. Those that read the soundtrack find
 * it on `lookup.ctx` (model/resolve's frame puts it there); without it they
 * read as silence.
 */
function numberAt(c, t, lookup, seen) {
    if (c.type === 'keys') return keysValue(c, t);
    // eslint-disable-next-line no-use-before-define
    return controllerValue(c, t, lookup?.ctx || null, lookup, seen);
}

/** Whether `v` meets a Logic number input's condition (`cmp` against `value`). */
export function compareInput(inp, v) {
    const x = Number.isFinite(inp.value) ? inp.value : 0.5;
    const tol = Number.isFinite(inp.tol) ? Math.max(0, inp.tol) : LOGIC_TOL;
    switch (inp.cmp) {
        case 'gte': return v >= x;
        case 'lt': return v < x;
        case 'lte': return v <= x;
        case 'eq': return Math.abs(v - x) <= tol;
        case 'ne': return Math.abs(v - x) > tol;
        default: return v > x;
    }
}

/**
 * Whether a Logic controller is on at `t`. `lookup(id)` finds the controllers
 * it reads; `seen` stops a loop of Logics reading each other (a Logic already
 * being worked out counts as off).
 */
export function logicAt(ctrl, t, lookup, seen = new Set()) {
    if (!lookup || seen.has(ctrl.id)) return false;
    seen.add(ctrl.id);
    let count = 0;
    let on = 0;
    (ctrl.inputs || []).forEach((inp) => {
        const c = lookup(inp.controller);
        let v;
        if (isNumberInput(c)) v = compareInput(inp, numberAt(c, t, lookup, seen));
        // eslint-disable-next-line no-use-before-define
        else if (isSwitch(c)) v = statesOf(inp, 1).includes(switchAt(c, t, lookup, seen));
        else return;
        if (inp.not) v = !v;
        count++;
        if (v) on++;
    });
    seen.delete(ctrl.id);
    if (!count) return false;
    const op = ctrl.params?.op || 'and';
    if (op === 'or') return on > 0;
    if (op === 'xor') return on % 2 === 1;
    return on === count;
}

/**
 * The state a switch is in at `t` (an index into its states). A Logic is in
 * state 1 (On) or 0 (Off), and needs `lookup(id)` to read its inputs.
 */
export function switchAt(ctrl, t, lookup = null, seen = undefined) {
    if (ctrl.type === 'logic') return logicAt(ctrl, t, lookup, seen) ? 1 : 0;
    const cuts = ctrl.cuts || [];
    let s = cuts.length ? cuts[0].s : 0;
    for (let i = 0; i < cuts.length; i++) {
        if (cuts[i].t <= t + 1e-6) s = cuts[i].s; else break;
    }
    return Math.max(0, Math.min((ctrl.states?.length || 1) - 1, s));
}

// The lowest and highest an Expression's op gives for inputs in [a0, a1]
// and [b0, b1] (null where it has no bound: a divide by a B that can be 0).
const corners = (f, a, b) => {
    const v = [f(a[0], b[0]), f(a[0], b[1]), f(a[1], b[0]), f(a[1], b[1])];
    return [Math.min(...v), Math.max(...v)];
};
const EXPR_RANGE = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1]],
    sub: (a, b) => [a[0] - b[1], a[1] - b[0]],
    mul: (a, b) => corners((x, y) => x * y, a, b),
    div: (a, b) => (b[0] > 1e-6 || b[1] < -1e-6 ? corners((x, y) => x / y, a, b) : null),
    min: (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
    max: (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
    avg: (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
    diff: (a, b) => {
        const d0 = a[0] - b[1];
        const d1 = a[1] - b[0];
        if (d0 <= 0 && d1 >= 0) return [0, Math.max(-d0, d1)];
        return [Math.min(Math.abs(d0), Math.abs(d1)), Math.max(Math.abs(d0), Math.abs(d1))];
    },
    screen: (a, b) => {
        const [lo, hi] = corners((x, y) => x * y, [1 - a[1], 1 - a[0]], [1 - b[1], 1 - b[0]]);
        return [1 - hi, 1 - lo];
    },
    pow: (a, b) => {
        // Monotone in each away from a = 0 (where it is 0): its corners, and just above 0.
        const f = EXPR_FN.pow;
        const v = [f(a[0], b[0]), f(a[0], b[1]), f(a[1], b[0]), f(a[1], b[1])];
        if (a[0] <= 0 && a[1] > 0) v.push(f(1e-9, b[0]), f(1e-9, b[1]));
        return [Math.min(...v), Math.max(...v)];
    },
};

/**
 * The range an Expression can give, [lo, hi], from the ranges its inputs
 * can (a constant its value, a switch its On and Off, another Expression
 * its own range, anything else 0..1), before it is clipped or normalized.
 * Null where that has no bound.
 */
export function exprRange(ctrl, lookup, seen = new Set()) {
    if (!ctrl || seen.has(ctrl.id)) return [0, 0];
    seen.add(ctrl.id);
    const fin = (v, d) => (Number.isFinite(v) ? v : d);
    const span = (inp) => {
        if (!inp) return [0, 0];
        const c = inp.controller && lookup ? lookup(inp.controller) : null;
        if (!c) return inp.controller ? [0, 0] : [fin(inp.value, 0), fin(inp.value, 0)];
        if (isSwitch(c)) { const on = fin(inp.on, 1); const off = fin(inp.off, 0); return [Math.min(on, off), Math.max(on, off)]; }
        if (c.type === 'expr') return exprOut(c, lookup, seen);
        return [0, 1];
    };
    const [A, B] = ctrl.inputs || [];
    const a = span(A);
    const b = span(B);
    const p = ctrl.params || {};
    const r = a && b ? (EXPR_RANGE[p.op] || EXPR_RANGE.mul)(a, b) : null;
    seen.delete(ctrl.id);
    if (!r || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) return null;
    const g = fin(p.gain, 1);
    const o = fin(p.offset, 0);
    const x = r[0] * g + o;
    const y = r[1] * g + o;
    return [Math.min(x, y), Math.max(x, y)];
}

/** The range an Expression's output spans: 0..1 clipped or normalized, its own range (exprRange) free. */
function exprOut(ctrl, lookup, seen) {
    const p = ctrl.params || {};
    if (p.clip !== false || p.normalize) return [0, 1];
    return exprRange(ctrl, lookup, seen);
}

/** Whether an Expression's value can leave 0..1 (its clip and normalize are off). */
export const exprFree = (ctrl) => ctrl?.type === 'expr' && ctrl.params?.clip === false && !ctrl.params?.normalize;

/**
 * An Expression's value at `t`: its inputs combined, scaled and offset,
 * then clipped to 0..1 (unless its `clip` is off: then, with `normalize`,
 * the range it can reach, exprRange, is stretched onto 0..1, or else it is
 * left as it is). `seen` stops Expressions reading each other in a loop (one
 * already being worked out reads as 0).
 */
export function exprAt(ctrl, t, ctx, lookup, seen = new Set()) {
    if (seen.has(ctrl.id)) return 0;
    seen.add(ctrl.id);
    const fin = (v, d) => (Number.isFinite(v) ? v : d);
    const read = (inp) => {
        if (!inp) return 0;
        const c = inp.controller && lookup ? lookup(inp.controller) : null;
        if (!c) return inp.controller ? 0 : fin(inp.value, 0);
        if (isSwitch(c)) {
            return statesOf(inp, 1).includes(switchAt(c, t, lookup)) ? fin(inp.on, 1) : fin(inp.off, 0);
        }
        // eslint-disable-next-line no-use-before-define
        return controllerValue(c, t, ctx, lookup, seen);
    };
    const [A, B] = ctrl.inputs || [];
    const p = ctrl.params || {};
    const f = EXPR_FN[p.op] || EXPR_FN.mul;
    const v = f(read(A), read(B)) * fin(p.gain, 1) + fin(p.offset, 0);
    seen.delete(ctrl.id);
    if (!Number.isFinite(v)) return 0;
    const clip = (x) => Math.max(0, Math.min(1, x));
    if (p.clip !== false) return clip(v);
    if (!p.normalize) return v;
    // Normalized: its range onto 0..1 (clipped where it has none to stretch).
    const r = exprRange(ctrl, lookup);
    return r && r[1] - r[0] > 1e-9 ? clip((v - r[0]) / (r[1] - r[0])) : clip(v);
}

/**
 * What an audio controller (kick, band) listens to in analysis or frame
 * context `ctx`: its audio track's own sound (`ctrl.track`, an audio track's
 * id; ctx.tracks), or, with none, every audio track mixed (ctx.music).
 * Null with nothing to hear (no audio, or its track gone).
 */
export function musicFor(ctrl, ctx) {
    if (ctrl?.track) return ctx?.tracks?.get?.(ctrl.track) || null;
    return ctx?.music || null;
}

/**
 * A controller's signal at timeline time `t`, 0..1. `ctx.music` is the
 * project's mixed soundtrack (an AudioBuffer starting at timeline 0), or
 * null with no audio, in which case the audio controllers sit at 0; a kick
 * or band with a `track` hears that track alone (musicFor).
 * `lookup(id)` finds the controllers a Logic or an Expression reads.
 */
/** A kick's or band's Offset: how much later (+) or earlier (−) than the sound it moves, in seconds. */
const offsetOf = (p) => (Number.isFinite(p?.offset) ? p.offset : 0);

export function controllerValue(ctrl, t, ctx, lookup = null, seen = undefined) {
    if (!ctrl) return 0;
    const p = ctrl.params || {};
    switch (ctrl.type) {
        case 'kick': {
            const music = musicFor(ctrl, ctx);
            if (!music) return 0;
            const m = modulate({
                ...MOD_DEFAULTS,
                source: 'kick',
                low: p.low,
                high: p.high,
                threshold: p.threshold,
                gap: p.gap,
                attack: p.attack,
                release: p.release,
                every: p.every,
            }, music, t - offsetOf(p));
            return Math.max(0, Math.min(1, m.value));
        }
        case 'band': {
            const music = musicFor(ctrl, ctx);
            if (!music) return 0;
            const env = kickEnvelope(music, p.low, p.high);
            const s = smoothed(env, p.attack || 0, p.release || 0);
            const v = sampleAt(s, env.rate, t - offsetOf(p));
            const span = Math.max(1e-3, (p.ceiling ?? 1) - (p.floor ?? 0));
            return Math.max(0, Math.min(1, (v - (p.floor ?? 0)) / span));
        }
        case 'lfo': {
            const v = lfoAt(p, t, ctx?.tempo);
            return p.invert ? 1 - v : v;
        }
        case 'keys': return Math.max(0, Math.min(1, keysAt(ctrl.keys, t, p.interp, p)));
        case 'switch':
        case 'text': {
            const n = Math.max(1, (ctrl.states?.length || 1) - 1);
            return switchAt(ctrl, t) / n;
        }
        case 'logic': return logicAt(ctrl, t, lookup) ? 1 : 0;
        case 'expr': return exprAt(ctrl, t, ctx, lookup, seen);
        default: return 0;
    }
}

/** The text a switch is showing at `t`: a Text's words, or a Switch's (or Logic's) state name. */
export function textAt(ctrl, t, lookup = null) {
    if (!isSwitch(ctrl)) return null;
    const states = ctrl.type === 'logic' ? ['Off', 'On'] : (ctrl.states || []);
    return String(states[switchAt(ctrl, t, lookup)] ?? '');
}

/**
 * Where keyframes `keys` (sorted) pass level `x`: the times between two keys
 * it crosses it at. A held stretch only steps at its end (a cut there, as
 * for any key). Every other transition is followed along its curve, which a
 * bezier can take past either key and back, so a stretch may cross more
 * than once: it is sampled, and each sign change halved down to its time.
 */
function crossings(keys, interp, x, out, params = null) {
    for (let i = 0; i + 1 < keys.length; i++) {
        const a = keys[i];
        const b = keys[i + 1];
        if (b.t <= a.t) continue;
        const { kind, bez } = segmentEase(a, interp, params);
        if (kind === 'hold') continue;
        const v = (f) => a.v + (b.v - a.v) * ease(kind, f, bez) - x;
        const N = kind === 'linear' ? 1 : 48;
        let f0 = 0;
        let v0 = v(0);
        for (let k = 1; k <= N; k++) {
            const f1 = k / N;
            const v1 = v(f1);
            if (v0 * v1 < 0 || (v1 === 0 && k < N)) {
                let lo = f0;
                let hi = f1;
                for (let j = 0; j < 40; j++) {
                    const m = (lo + hi) / 2;
                    if ((v(m) < 0) === (v0 < 0)) lo = m; else hi = m;
                }
                out.add(a.t + ((lo + hi) / 2) * (b.t - a.t));
            }
            f0 = f1;
            v0 = v1;
        }
    }
}

/**
 * A Logic's state as cuts, `[{ t, s }]` from 0: it can only change where one
 * of the switches it reads (however deep) cuts, at a keyframe of a keyframes
 * input, or where one passes its number, so it is worked out between those.
 * Any other number input (an Expression, an LFO, the music) is looked at
 * every `step` seconds up to `end`, each change narrowed to a millisecond.
 */
export function logicCuts(ctrl, lookup, { end = 0, step = 1 / 60 } = {}) {
    const times = new Set([0]);
    let sampled = false;
    const walk = (c, seen) => {
        if (!c || seen.has(c.id)) return;
        seen.add(c.id);
        if (isCut(c)) (c.cuts || []).forEach((k) => times.add(Math.max(0, k.t)));
        if (c.type !== 'logic') return;
        (c.inputs || []).forEach((inp) => {
            const n = lookup(inp.controller);
            if (!isNumberInput(n)) { walk(n, seen); return; }
            if (n.type !== 'keys') { sampled = true; return; }
            const keys = [...(n.keys || [])].sort((a, b) => a.t - b.t);
            keys.forEach((k) => times.add(Math.max(0, k.t)));
            const x = Number.isFinite(inp.value) ? inp.value : 0.5;
            const tol = Number.isFinite(inp.tol) ? Math.max(0, inp.tol) : LOGIC_TOL;
            const levels = inp.cmp === 'eq' || inp.cmp === 'ne' ? [x - tol, x + tol] : [x];
            levels.forEach((l) => crossings(keys, n.params?.interp, l, times, n.params));
        });
    };
    walk(ctrl, new Set());
    if (sampled && end > 0) {
        const dt = Math.max(step, end / 20000);
        const at = (t) => logicAt(ctrl, t, lookup);
        let prev = at(0);
        for (let t = dt; t < end + dt; t += dt) {
            const cur = at(t);
            if (cur !== prev) {
                let lo = t - dt;
                let hi = t;
                while (hi - lo > 1e-3) {
                    const m = (lo + hi) / 2;
                    if (at(m) === prev) lo = m; else hi = m;
                }
                times.add(hi);
                prev = cur;
            }
        }
    }
    const ts = Array.from(times).filter((t) => t >= 0).sort((a, b) => a - b);
    const out = [];
    ts.forEach((t, i) => {
        // Between this change and the next (a value only touching its number
        // there counts as passing it).
        const probe = i + 1 < ts.length ? (t + ts[i + 1]) / 2 : t + 1;
        const s = logicAt(ctrl, probe, lookup) ? 1 : 0;
        if (!out.length || out[out.length - 1].s !== s) out.push({ id: `${ctrl.id}_${t}`, t, s });
    });
    return out;
}

/** Whether `ctrl` reads `id`, directly or through Logics and Expressions (so it cannot be one of id's inputs). */
export function dependsOn(ctrl, id, lookup, seen = new Set()) {
    if (!ctrl || seen.has(ctrl.id)) return false;
    if (ctrl.id === id) return true;
    seen.add(ctrl.id);
    return (ctrl.type === 'logic' || ctrl.type === 'expr')
        && (ctrl.inputs || []).some((inp) => inp.controller && dependsOn(lookup(inp.controller), id, lookup, seen));
}

/** Kick hits for the auto-cut tools and the lane display. */
export function kickTimes(ctrl, music) {
    if (!music || ctrl.type !== 'kick') return [];
    const p = ctrl.params;
    const env = kickEnvelope(music, p.low, p.high);
    const hits = kickHits(env, p.threshold, p.gap);
    const n = Math.max(1, Math.round(p.every || 1));
    const off = offsetOf(p);
    const kept = n > 1 ? hits.filter((_, i) => i % n === 0) : hits;
    return off ? kept.map((t) => t + off).filter((t) => t >= 0) : kept;
}

/** The fastest LFO a controller is (or an Expression reads, however deep), in Hz; 0 for none. */
export function traceHz(ctrl, lookup, tempo, seen = new Set()) {
    if (!ctrl || seen.has(ctrl.id)) return 0;
    seen.add(ctrl.id);
    if (ctrl.type === 'lfo') return lfoHz(ctrl.params || {}, tempo);
    if (ctrl.type !== 'expr' || !lookup) return 0;
    return Math.max(0, ...(ctrl.inputs || []).map((inp) => (inp?.controller ? traceHz(lookup(inp.controller), lookup, tempo, seen) : 0)));
}

/**
 * A controller's signal across [t0, t1] in `buckets` slices, as the lowest
 * and highest it reaches in each (and at what times, in order), so a wave
 * faster than the slices are wide shows as the band it fills instead of
 * aliasing into a slow false one. Each slice is looked at `sub` times.
 * Returns [t, v, t, v, …]: one point a slice where the signal is flat
 * across it, two (in time order) where it is not.
 */
export function controllerEnvelope(ctrl, t0, t1, buckets, sub, ctx, lookup = null) {
    const out = [];
    const span = Math.max(1e-6, t1 - t0);
    const m = Math.max(1, Math.round(sub));
    for (let i = 0; i < buckets; i++) {
        const a = t0 + (span * i) / buckets;
        const w = span / buckets;
        let lo = Infinity;
        let hi = -Infinity;
        let tLo = a;
        let tHi = a;
        for (let j = 0; j <= m; j++) {
            const t = a + (w * j) / m;
            const v = controllerValue(ctrl, t, ctx, lookup);
            if (v < lo) { lo = v; tLo = t; }
            if (v > hi) { hi = v; tHi = t; }
        }
        if (hi - lo < 1e-3) out.push(a, lo);
        else if (tLo <= tHi) out.push(tLo, lo, tHi, hi);
        else out.push(tHi, hi, tLo, lo);
    }
    return out;
}

export { kickLevelAt };
