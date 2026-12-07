// The tempo grid: bars and beats at the project's tempo, from a first
// downbeat that can sit a few milliseconds in (a render from FL Studio starts
// with a little silence). The timeline draws it, numbers its bars, and snaps
// to it at a chosen division.
//
//   project.grid = { snap, div, offsetMs, beatsPerBar, clips, keys, cuts, playhead }
//
//   snap         snapping to the grid on or off
//   div          what to snap to: 'bar', '1/2', '1/4' (a beat), '1/8' … '1/64',
//                or triplets '1/4T', '1/8T', '1/16T'
//   offsetMs     where bar 1 starts, in milliseconds
//   beatsPerBar  beats (quarter notes) in a bar
//   clips keys cuts playhead   what snaps to it (each on unless set false)
//
// The tempo is the project's (model/tempo.js), the same one tempo fields follow.

import { projectTempo } from './tempo';

/** Divisions, in beats (a quarter note is one), with their labels. */
export const GRID_DIVS = [
    ['bar', 'Bar', null],
    ['1/2', '1/2', 2],
    ['1/4', '1/4 beat', 1],
    ['1/8', '1/8', 1 / 2],
    ['1/16', '1/16', 1 / 4],
    ['1/32', '1/32', 1 / 8],
    ['1/64', '1/64', 1 / 16],
    ['1/4T', '1/4 triplet', 2 / 3],
    ['1/8T', '1/8 triplet', 1 / 3],
    ['1/16T', '1/16 triplet', 1 / 6],
];

/** What snaps to the grid, each its own choice. */
export const GRID_TARGETS = [
    ['clips', 'Clips (moves, trims, drops)'],
    ['keys', 'Keyframes'],
    ['cuts', 'Switch and Text cuts'],
    ['playhead', 'The playhead (clicks and scrubs)'],
];

export const GRID_DEFAULTS = {
    snap: false, div: '1/16', offsetMs: 0, beatsPerBar: 4, clips: true, keys: true, cuts: true, playhead: true,
};

/** A project's grid settings, filled in. */
export function normalizeGrid(g) {
    const out = { ...GRID_DEFAULTS, ...(g && typeof g === 'object' ? g : {}) };
    if (!GRID_DIVS.some(([id]) => id === out.div)) out.div = GRID_DEFAULTS.div;
    out.offsetMs = Number.isFinite(out.offsetMs) ? out.offsetMs : 0;
    out.beatsPerBar = Number.isFinite(out.beatsPerBar) && out.beatsPerBar >= 1 ? Math.round(out.beatsPerBar) : 4;
    out.snap = !!out.snap;
    return out;
}

/**
 * The grid in seconds: `{ beat, bar, step, offset, ...settings }`, `step`
 * the division snapped to. Bar 1 starts at `offset`.
 */
export function gridOf(project) {
    const g = normalizeGrid(project?.grid);
    const beat = 60 / projectTempo(project);
    const bar = beat * g.beatsPerBar;
    const divBeats = GRID_DIVS.find(([id]) => id === g.div)?.[2];
    const step = divBeats === null || divBeats === undefined ? bar : beat * divBeats;
    return {
        ...g, beat, bar, step, offset: g.offsetMs / 1000, bpm: projectTempo(project),
    };
}

/** Whether `what` ('clips', 'keys', 'cuts', 'playhead') snaps to `grid` now. */
export const gridSnaps = (grid, what) => !!grid?.snap && grid[what] !== false;

/** `t` on the nearest line of `grid`'s division (never before 0). */
export function snapToGrid(t, grid, step = grid.step) {
    const k = Math.round((t - grid.offset) / step);
    let s = grid.offset + k * step;
    if (s < 0) s += step * Math.ceil(-s / step - 1e-9);
    // Kept exact to the nanosecond, not the float's noise.
    return Math.round(s * 1e9) / 1e9;
}

/**
 * The lines between t0 and t1: `[{ t, level, bar, beat }]`, level 'bar',
 * 'beat' or 'sub' (the division's, when finer than a beat). `minGap` in
 * seconds: a level whose lines would be closer than that is left out.
 * `bar` counts from 1 at the first downbeat; `beat` from 1 in its bar.
 */
export function gridLines(grid, t0, t1, minGap = 0) {
    const out = [];
    const { beat, bar, offset } = grid;
    const subStep = grid.step < beat - 1e-12 ? grid.step : null;
    const fine = subStep && subStep >= minGap ? subStep : (beat >= minGap ? beat : (bar >= minGap ? bar : null));
    if (!fine) {
        // Even bars are too close: every so many bars.
        let every = 2;
        while (bar * every < minGap && every < 4096) every *= 2;
        const k0 = Math.ceil((t0 - offset) / bar / every) * every;
        for (let k = k0; offset + k * bar <= t1 && out.length < 4000; k += every) {
            const t = offset + k * bar;
            if (t >= 0) {
                out.push({
                    t, level: 'bar', bar: k + 1, beat: 1,
                });
            }
        }
        return out;
    }
    const k0 = Math.floor((t0 - offset) / fine);
    const k1 = Math.ceil((t1 - offset) / fine);
    for (let k = k0; k <= k1 && out.length < 4000; k++) {
        const t = offset + k * fine;
        if (t < -1e-9) continue;
        const inBeats = (t - offset) / beat;
        const barN = Math.floor(inBeats / grid.beatsPerBar + 1e-9);
        const onBar = Math.abs((t - offset) / bar - Math.round((t - offset) / bar)) < 1e-6;
        const onBeat = Math.abs(inBeats - Math.round(inBeats)) < 1e-6;
        out.push({
            t,
            level: onBar ? 'bar' : onBeat ? 'beat' : 'sub',
            bar: barN + 1,
            beat: Math.floor(inBeats - barN * grid.beatsPerBar + 1e-9) + 1,
        });
    }
    return out;
}

/** Where `t` is in bars: `{ bar, beat, sixteenth }` (all from 1), as a DAW shows it. */
export function barBeatAt(t, grid) {
    const inBeats = (t - grid.offset) / grid.beat + 1e-9;
    const barN = Math.floor(inBeats / grid.beatsPerBar);
    const inBar = inBeats - barN * grid.beatsPerBar;
    const beatN = Math.floor(inBar);
    const six = Math.floor((inBar - beatN) * 4);
    return { bar: barN + 1, beat: beatN + 1, sixteenth: six + 1 };
}

/** The grid line `t` is on (within `tol` seconds, a millisecond by default), or null. */
export function onGridLine(t, grid, tol = 1e-3) {
    const s = snapToGrid(t, grid);
    return Math.abs(s - t) <= tol ? s : null;
}
