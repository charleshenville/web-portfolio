// A sample breakdown's sounds (model/breakdown.js): its sources' and
// samples' files decoded, what it plays made from them, and the waveforms
// its Visualizer draws.
//
// What it plays: in 'song', the resample (a breakdown's one clip of it plays
// it whole; others are put together from its clips); in 'source', the
// chosen original straight through.
//
// Drawing reads buffers as they are now (bufferNow): one not yet decoded
// starts decoding and reads as nothing until it is, when `version` moves on
// and anything drawn from it is drawn again. An export waits for them all
// (whenReady).

import { audioContext, mediaUrl, decodeUrl, setBreakdownSound } from './media';
import { sampleOf, sourceOf, songLength } from '../model/breakdown';

const RATE = 44100;

const now = new Map(); // url -> AudioBuffer | null (decoded, or failed)
let version = 0;
const listeners = new Set();

/** Moves on whenever a buffer finishes decoding. */
export const breakdownVersion = () => version;
export const onBreakdownLoad = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

const urlOf = (src) => (src ? mediaUrl({ src }) : Promise.resolve(null));

async function load(src) {
    const url = await urlOf(src);
    if (!url) return null;
    if (now.has(url)) return now.get(url);
    const buf = await decodeUrl(url);
    if (!now.has(url)) {
        now.set(url, buf);
        version++;
        listeners.forEach((fn) => fn());
    }
    return buf;
}

// Synchronous reads key on the link, its URL being a promise for uploads.
const syncUrl = (src) => {
    if (!src) return null;
    if (src.type === 'disk') return `/__compositor/disk?path=${encodeURIComponent(src.path)}`;
    if (src.type === 'public') return `${process.env.PUBLIC_URL || ''}/${src.path.replace(/^\//, '')}`;
    if (src.type === 'url') return src.url;
    return `upload:${src.id}`;
};
const pending = new Set();
const keyed = new Map(); // syncUrl -> AudioBuffer | null

/** A file's decoded sound if it is ready, else null (and decoding started). */
export function bufferNow(src) {
    const k = syncUrl(src);
    if (!k) return null;
    if (keyed.has(k)) return keyed.get(k);
    if (!pending.has(k)) {
        pending.add(k);
        load(src).then((b) => { keyed.set(k, b); pending.delete(k); version++; listeners.forEach((fn) => fn()); });
    }
    return null;
}

/** A source's sound, if it is ready. */
export const sourceBufferNow = (bd, source) => (source ? bufferNow(source.src) : null);

/**
 * Whether a file can't be had here: false while it is loading or loaded,
 * true once it has failed (an upload kept in another browser, a file moved).
 */
export function isMissing(src) {
    if (!src) return true;
    const k = syncUrl(src);
    if (!keyed.has(k)) { bufferNow(src); return false; }
    return keyed.get(k) === null;
}

export const sampleBuffer = (bd, id) => load(sampleOf(bd, id)?.src);
export const sourceBuffer = (bd, id) => load(sourceOf(bd, id)?.src);

/** Every file a breakdown draws from, decoded. */
export async function whenReady(bd) {
    const srcs = [...bd.sources.map((s) => s.src), ...bd.samples.map((s) => s.src)].filter(Boolean);
    await Promise.all(srcs.map((s) => load(s).then((b) => { keyed.set(syncUrl(s), b); })));
}

// ---- What it plays --------------------------------------------------------------------

const built = new Map(); // key -> Promise<AudioBuffer|null>

/** What a breakdown's sound depends on: it is built again only when this changes. */
export const breakdownSoundKey = (bd) => JSON.stringify([
    bd.play, bd.playSource,
    bd.play === 'song' ? bd.clips.map((c) => [c.sample, c.at, c.dur, c.offset, c.rate, c.gain]) : null,
    bd.samples.map((s) => [s.id, s.src]), bd.sources.map((s) => [s.id, s.src]),
]);

/** What a breakdown plays, as one buffer (cached while it stays the same). */
export function breakdownSound(bd) {
    const key = breakdownSoundKey(bd);
    if (!built.has(key)) {
        if (built.size > 12) built.delete(built.keys().next().value);
        built.set(key, build(bd));
    }
    return built.get(key);
}

async function build(bd) {
    if (bd.play === 'source') return sourceBuffer(bd, bd.playSource || bd.sources[0]?.id);
    const { clips } = bd;
    // A resample played whole: its file as it is.
    const one = clips.length === 1 && clips[0];
    if (one && !one.at && !one.offset && (one.rate || 1) === 1 && Math.abs(one.dur - (sampleOf(bd, one.sample)?.duration || 0)) < 1e-3 && !Number.isFinite(one.gain)) {
        return sampleBuffer(bd, one.sample);
    }
    const length = Math.max(1, Math.ceil((songLength(bd) + 0.05) * RATE));
    if (!clips.length) return null;
    const bufs = new Map();
    await Promise.all([...new Set(clips.map((c) => c.sample))].map(async (id) => bufs.set(id, await sampleBuffer(bd, id))));
    const off = new OfflineAudioContext(2, length, RATE);
    let any = false;
    clips.forEach((c) => {
        const buf = bufs.get(c.sample);
        const rate = c.rate > 0 ? c.rate : 1;
        if (!buf || c.offset >= buf.duration) return;
        const src = off.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
        const g = off.createGain();
        g.gain.value = Number.isFinite(c.gain) ? c.gain : 1;
        src.connect(g).connect(off.destination);
        const plays = Math.min(c.dur, (buf.duration - (c.offset || 0)) / rate);
        if (!(plays > 0)) return;
        src.start(c.at, c.offset || 0, plays * rate);
        // A short fade out, so a cut sample doesn't click.
        g.gain.setValueAtTime(g.gain.value, Math.max(c.at, c.at + plays - 0.004));
        g.gain.linearRampToValueAtTime(0, c.at + plays);
        any = true;
    });
    if (!any) return null;
    return off.startRendering();
}

setBreakdownSound(breakdownSound);

// ---- Waveforms ------------------------------------------------------------------------

const PEAK_RATE = 400; // buckets a second
const peakCache = new WeakMap();

/**
 * A buffer's envelope, PEAK_RATE buckets a second: each bucket's lowest
 * and highest sample (both channels) and its RMS.
 */
export function peaksOf(buf) {
    let p = peakCache.get(buf);
    if (p) return p;
    const n = Math.max(1, Math.ceil(buf.duration * PEAK_RATE));
    const lo = new Float32Array(n);
    const hi = new Float32Array(n);
    const rms = new Float32Array(n);
    const chans = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c));
    const per = buf.sampleRate / PEAK_RATE;
    for (let i = 0; i < n; i++) {
        const a = Math.floor(i * per);
        const b = Math.min(buf.length, Math.floor((i + 1) * per));
        let mn = 0;
        let mx = 0;
        let sq = 0;
        let cnt = 0;
        chans.forEach((d) => {
            for (let k = a; k < b; k++) {
                const v = d[k];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
                sq += v * v;
                cnt++;
            }
        });
        lo[i] = mn;
        hi[i] = mx;
        rms[i] = cnt ? Math.sqrt(sq / cnt) : 0;
    }
    p = { lo, hi, rms, rate: PEAK_RATE, duration: buf.duration };
    peakCache.set(buf, p);
    return p;
}

/** Mono PCM at `rate`, for the matcher. */
export async function monoAt(buf, rate = 22050) {
    if (!buf) return null;
    const len = Math.max(1, Math.ceil(buf.duration * rate));
    const off = new OfflineAudioContext(1, len, rate);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const out = await off.startRendering();
    return out.getChannelData(0);
}

/** A file picked here, decoded, for its length (and kept as an upload by the caller). */
export async function decodeFile(file) {
    const buf = await file.arrayBuffer();
    return audioContext().decodeAudioData(buf);
}
