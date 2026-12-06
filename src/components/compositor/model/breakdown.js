// Sample breakdowns: where the pieces of a resample come from, drawn as the
// originals' whole waveforms with the parts that were sampled lit up.
//
// A breakdown is an audio media item (`media.breakdown`), so it is placed,
// trimmed, slowed and looped on an audio track like any sound: its clip is
// what moves its playhead. Its sound comes from its files (engine/
// breakdownAudio.js) and it is drawn by the Visualizer's Sample breakdown
// kind (engine/meters.js).
//
//   sources   the originals, one row each (`src`, a file)
//   samples   the resample (the one file made from the originals)
//   clips     where it plays its samples: song seconds [at, at + dur)
//             play the sample from `offset`, `rate` sample seconds a second
//             (a resample's one clip plays all of it)
//   matches   which stretch of a sample is which stretch of a source
//             (sampleStart..End -> sourceStart..End, straight in between):
//             found by the matcher (backend/samples/match.py) and set by hand
//
// What lights up is worked out from those (usesOf): each clip's stretch of
// its sample, through the matches that cover it, onto the sources.
//
//   play      'song': the resample; 'source': an original straight through
//             (`playSource`), its parts lit up as it passes them

import { clipSourceTime } from './timeline';

// The colours its rows and matches are given, in turn: the controllers'
// palette (deep and light blues, greens, whites, a deep purple now and then),
// so its lanes sit with theirs. Those given before it are moved onto these
// when a breakdown is opened (one picked by hand is left as it is).
export const BREAKDOWN_COLORS = ['#e9f2fb', '#5b9cf5', '#3fcf98', '#8ccff5', '#a8e6c4', '#7fa6ff', '#c4e1ff', '#6fe0b6', '#a58bff', '#4fb4f7'];
const OLD_BREAKDOWN_COLORS = ['#e2c23e', '#4e9a6b', '#3d6fa8', '#7a4fc8', '#d0684a', '#46b5c8', '#c64f9c', '#99c64a', '#e08a3c', '#5a5fd6'];
// (and this palette's own darker first cut, onto its brighter one)
const OLD_TO_NEW = {
    ...Object.fromEntries(OLD_BREAKDOWN_COLORS.map((c, i) => [c, BREAKDOWN_COLORS[i]])),
    '#7a4fc8': '#a58bff', '#3d6fa8': '#7fa6ff',
    '#2f6fd6': '#5b9cf5', '#2a9d74': '#3fcf98', '#1d4796': '#7fa6ff', '#5fc4a0': '#6fe0b6', '#5b3fb8': '#a58bff', '#3f8fe0': '#4fb4f7',
};
/** A row's or match's colour: one given before the palette moved onto its own, any other as it is. */
const recolor = (x) => (x?.color && OLD_TO_NEW[String(x.color).toLowerCase()] ? { ...x, color: OLD_TO_NEW[String(x.color).toLowerCase()] } : x);
/** The colour drawn where a row or match has none. */
export const BREAKDOWN_FALLBACK = BREAKDOWN_COLORS[0];

export const isBreakdown = (m) => !!m?.breakdown;

export const DEFAULT_MATCH = {
    semitones: [-12, 12],
    semitoneStep: 1,
    linked: true,
    stretch: [0.5, 2],
    stretchStep: 0.04,
    threshold: 0.5,
    distinct: 0.1,
    consensus: true,
    minLength: 0.08,
    refine: true,
};

let seq = 0;
export const bdId = (prefix) => `${prefix}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const colorAt = (i) => BREAKDOWN_COLORS[((i % BREAKDOWN_COLORS.length) + BREAKDOWN_COLORS.length) % BREAKDOWN_COLORS.length];

/** A new breakdown. */
export function newBreakdown(over = {}) {
    return {
        version: 2,
        mode: 'pair',
        play: 'song',
        playSource: null,
        sources: [],
        samples: [],
        clips: [],
        matches: [],
        match: { ...DEFAULT_MATCH },
        ...over,
    };
}

/**
 * A breakdown as saved, brought up to date; null for one that can't be any
 * more (made from an FL project, which breakdowns no longer read).
 */
export function normalizeBreakdown(bd) {
    if (!bd || bd.mode === 'flp') return null;
    const {
        tracks, bounce, songAudio, bpm, flp, ...rest
    } = bd;
    // Settings from the first matcher (no stretch, a different measure of
    // how sure) would find little with this one.
    const match = bd.match && 'context' in bd.match ? { ...DEFAULT_MATCH } : { ...DEFAULT_MATCH, ...(bd.match || {}) };
    const sources = (bd.sources || []).filter((s) => !s.sample).map(recolor);
    return {
        ...rest,
        version: 2,
        mode: 'pair',
        sources,
        samples: (bd.samples || []).map(recolor),
        clips: (bd.clips || []).map(({ track, ...c }) => c),
        matches: (bd.matches || []).filter((m) => sources.some((s) => s.id === m.source)).map(recolor),
        playSource: sources.some((s) => s.id === bd.playSource) ? bd.playSource : sources[0]?.id || null,
        match,
    };
}

export const sampleOf = (bd, id) => bd.samples.find((s) => s.id === id) || null;
export const sourceOf = (bd, id) => bd.sources.find((s) => s.id === id) || null;

/** A source's length in seconds. */
export const sourceDuration = (bd, src) => src?.duration || 0;

/** Every file a breakdown plays or draws: `{ list, id, item }`. */
export const filesOf = (bd) => [
    ...bd.samples.map((item) => ({ list: 'samples', id: item.id, item })),
    ...bd.sources.map((item) => ({ list: 'sources', id: item.id, item })),
];

/** How long the song is: to its last clip's end. */
export function songLength(bd) {
    let end = 0;
    bd.clips.forEach((c) => { end = Math.max(end, c.at + c.dur); });
    return end;
}

/** How long what it plays is: the song, or the source it plays straight. */
export function breakdownDuration(bd) {
    if (bd.play === 'source') {
        const s = sourceOf(bd, bd.playSource) || bd.sources[0];
        return sourceDuration(bd, s);
    }
    return songLength(bd);
}

const usesCache = new WeakMap();

/**
 * Every stretch of a source the song plays: `{ id, source, sample,
 * clip, match, at, dur, srcStart, srcEnd }`, song seconds [at, at + dur)
 * playing the source from srcStart to srcEnd. Sorted by `at`.
 */
export function usesOf(bd) {
    let u = usesCache.get(bd);
    if (u) return u;
    const bySample = new Map();
    (bd.matches || []).forEach((m) => {
        if (!(m.sampleEnd > m.sampleStart)) return;
        if (!bySample.has(m.sample)) bySample.set(m.sample, []);
        bySample.get(m.sample).push(m);
    });
    const shown = new Set(bd.sources.map((s) => s.id));
    u = [];
    bd.clips.forEach((c) => {
        const rate = c.rate > 0 ? c.rate : 1;
        const p0 = c.offset || 0;
        const p1 = p0 + c.dur * rate;
        (bySample.get(c.sample) || []).forEach((m) => {
            if (!shown.has(m.source)) return;
            const o0 = Math.max(p0, m.sampleStart);
            const o1 = Math.min(p1, m.sampleEnd);
            if (o1 - o0 < 1e-4) return;
            const k = (m.sourceEnd - m.sourceStart) / (m.sampleEnd - m.sampleStart);
            const at = c.at + (o0 - p0) / rate;
            u.push({
                id: `${c.id}:${m.id}`,
                source: m.source,
                sample: c.sample,
                clip: c.id,
                match: m.id,
                at,
                dur: (o1 - o0) / rate,
                srcStart: m.sourceStart + (o0 - m.sampleStart) * k,
                srcEnd: m.sourceStart + (o1 - m.sampleStart) * k,
            });
        });
    });
    u.sort((a, b) => a.at - b.at || a.srcStart - b.srcStart);
    usesCache.set(bd, u);
    return u;
}

/** Where on a source a use is at song time `T`. */
export const usePos = (use, T) => use.srcStart + ((T - use.at) / use.dur) * (use.srcEnd - use.srcStart);

/** The uses playing at song time `T`, each with where it is on its source. */
export function playingAt(bd, T) {
    if (!(T >= 0)) return [];
    const out = [];
    usesOf(bd).forEach((use) => {
        if (T >= use.at && T < use.at + use.dur) out.push({ use, pos: usePos(use, T) });
    });
    return out;
}

const regionsCache = new WeakMap();

/**
 * Each source's lit stretches: its uses' spans joined where they touch
 * (within `gap` seconds), in order along it, `{ a, b, uses, index }`;
 * `index` counts every region of every shown source in row order, so each
 * has a colour of its own.
 */
export function regionsOf(bd, gap = 0.05) {
    let byGap = regionsCache.get(bd);
    if (!byGap) regionsCache.set(bd, (byGap = new Map()));
    const key = Math.round(gap * 1e4);
    if (byGap.has(key)) return byGap.get(key);
    const out = new Map();
    let index = 0;
    const uses = usesOf(bd);
    bd.sources.forEach((s) => {
        const list = uses.filter((x) => x.source === s.id)
            .map((x) => ({ a: Math.min(x.srcStart, x.srcEnd), b: Math.max(x.srcStart, x.srcEnd), use: x }))
            .sort((x, y) => x.a - y.a);
        const regs = [];
        list.forEach((x) => {
            const last = regs[regs.length - 1];
            if (last && x.a <= last.b + gap) {
                last.b = Math.max(last.b, x.b);
                last.uses.push(x.use);
            } else {
                regs.push({ a: x.a, b: x.b, uses: [x.use] });
            }
        });
        regs.forEach((r) => { r.index = index++; });
        out.set(s.id, regs);
    });
    byGap.set(key, out);
    return out;
}

/**
 * What of each source has been heard by song time `T`: per source, the
 * stretches its uses that started before T have played so far, joined.
 */
export function heardBy(bd, T) {
    const out = new Map();
    usesOf(bd).forEach((use) => {
        if (use.at > T) return;
        const end = T >= use.at + use.dur ? use.srcEnd : usePos(use, T);
        const a = Math.min(use.srcStart, end);
        const b = Math.max(use.srcStart, end);
        if (!out.has(use.source)) out.set(use.source, []);
        out.get(use.source).push([a, b]);
    });
    return out;
}

/**
 * Where a breakdown is at timeline time `t`: its clip on the timeline under
 * `t` (the first, on a track that is on) gives the time in what it plays.
 * Null where none is.
 */
export function breakdownTimeAt(project, mediaId, t) {
    const media = project.media.find((m) => m.id === mediaId);
    if (!media) return null;
    const on = new Set(project.tracks.filter((tr) => tr.params?.visible !== false).map((tr) => tr.id));
    const clip = project.clips.find((c) => c.mediaId === mediaId && on.has(c.trackId) && t >= c.start && t < c.start + c.dur);
    if (!clip) return null;
    return clipSourceTime(clip, media, t)?.time ?? null;
}

// ---- Building one -----------------------------------------------------------------------

/** A breakdown of a resample (`resample`, a sample) and its original (`source`). */
export function breakdownFromPair(resample, source) {
    const smp = { id: bdId('smp'), color: colorAt(0), ...resample };
    const src = { id: bdId('src'), color: colorAt(1), show: true, ...source };
    return newBreakdown({
        sources: [src],
        samples: [smp],
        clips: [{ id: bdId('clp'), sample: smp.id, at: 0, dur: smp.duration || 0, offset: 0, rate: 1 }],
        playSource: src.id,
    });
}

/** The matcher's matches (backend/samples/match.py) as the breakdown's, coloured. */
export function matchesFromResult(bd, result, keepManual = true) {
    const kept = keepManual ? (bd.matches || []).filter((m) => !m.auto) : [];
    let i = kept.length;
    const made = (result?.matches || []).map((m) => ({
        id: bdId('mch'),
        sample: m.sample,
        source: m.source,
        sampleStart: m.sampleStart,
        sampleEnd: m.sampleEnd,
        sourceStart: m.sourceStart,
        sourceEnd: m.sourceEnd,
        semitones: m.semitones,
        score: m.score,
        lead: m.lead,
        auto: true,
        color: colorAt(i++),
    }));
    return [...kept, ...made];
}

/** A breakdown with one of its lists' items changed (`fn` of it), by id. */
export function withItem(bd, list, id, fn) {
    return { ...bd, [list]: bd[list].map((x) => (x.id === id ? fn(x) : x)) };
}
