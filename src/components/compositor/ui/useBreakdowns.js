// The compositor's sample breakdown actions (model/breakdown.js): making
// one from a resample and its original, adding originals to it, finding
// its files again, and matching its resample to its originals with the
// matcher (backend/samples/match.py, run by the dev server, its progress
// polled as the Roto panel's propagation is).
//
// Its files are kept by the dev server in compositor-audio/ (served from
// there as `disk` links), so a project opens with them in any browser on
// this machine. An older breakdown's uploads (kept only in the browser they
// were added in) move there when it is opened where they are.

import { useCallback, useEffect, useRef, useState } from 'react';
import { importFile } from '../engine/media';
import {
    sampleBuffer, sourceBuffer, monoAt, decodeFile,
} from '../engine/breakdownAudio';
import {
    breakdownFromPair, breakdownDuration, matchesFromResult, bdId, colorAt, filesOf, withItem,
} from '../model/breakdown';
import { newId } from '../model/project';
import { sourceUrl } from '../../../lib/scanAssets/screenVideo';

const MATCH_RATE = 22050;
const AUDIO_URL = '/__compositor/audio';
const MATCH_URL = '/__compositor/samplematch';

const baseName = (name) => String(name || '').replace(/\.[a-z0-9]+$/i, '');

async function json(res) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `${res.status} ${res.statusText}`);
    return data;
}

/** A file (or blob) kept by the dev server, as a link; null where there is none. */
async function storeOnDisk(blob, name) {
    try {
        const res = await fetch(`${AUDIO_URL}?name=${encodeURIComponent(name || 'audio.wav')}`, { method: 'POST', body: blob });
        if (!res.ok) return null;
        const { path } = await res.json();
        return path ? { type: 'disk', path, name } : null;
    } catch (e) {
        return null;
    }
}

/** A picked audio file kept (on disk by the dev server, else in this browser) and measured. */
async function keepAudio(file) {
    const [disk, buf] = await Promise.all([storeOnDisk(file, file.name), decodeFile(file).catch(() => null)]);
    if (!buf) throw new Error(`${file.name}: not a sound this browser can read.`);
    const src = disk || await importFile(file);
    return { src, duration: buf.duration || 0, name: baseName(file.name) };
}

/** The matcher's job file: a header and the audio, mono, as float32 (see match.py). */
function jobBody(rate, params, samples, sources) {
    let offset = 0;
    const entry = ({ id, name, pcm }) => {
        const e = { id, name, offset, length: pcm.length };
        offset += pcm.length;
        return e;
    };
    const head = new TextEncoder().encode(JSON.stringify({
        rate, params, samples: samples.map(entry), sources: sources.map(entry),
    }));
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, head.length, true);
    return new Blob([len, head, ...[...samples, ...sources].map((x) => x.pcm)], { type: 'application/octet-stream' });
}

export default function useBreakdowns({
    apply, project, projRef, placeMedia, addObject, setStatus, setSelection, engineRef,
}) {
    // Match jobs by breakdown (media id): { status, progress, message, error, id }.
    const [jobs, setJobs] = useState({});
    const jobRef = useRef({});
    const setJob = useCallback((mediaId, job) => {
        jobRef.current = { ...jobRef.current, [mediaId]: job };
        setJobs(jobRef.current);
    }, []);

    /** Change breakdown `mediaId` (`fn` of it); its media's length follows what it plays. */
    const updateBreakdown = useCallback((mediaId, fn, done = true, coalesce = null) => apply((p) => {
        const m = p.media.find((x) => x.id === mediaId);
        if (!m?.breakdown) return p;
        const bd = fn(m.breakdown);
        if (bd === m.breakdown) return p;
        const was = m.duration || 0;
        const duration = breakdownDuration(bd) || was;
        const media = p.media.map((x) => (x.id === mediaId ? { ...x, breakdown: bd, duration } : x));
        // A clip that played all of it still does.
        const clips = Math.abs(duration - was) > 1e-6
            ? p.clips.map((c) => (c.mediaId === mediaId && !c.in && Math.abs(c.dur * (c.rate || 1) - was) < 1e-3 && c.loop === 'off' ? { ...c, dur: duration / (c.rate || 1) } : c))
            : p.clips;
        return { ...p, media, clips };
    }, done, coalesce), [apply]);

    /** A new breakdown placed on an audio track at the playhead, and a visualizer of it over the frame. */
    const addBreakdown = useCallback((name, bd, { visualizer = true } = {}) => {
        const media = {
            id: newId('med'), kind: 'audio', name, src: null, duration: breakdownDuration(bd), breakdown: bd,
        };
        apply((p) => ({ ...p, media: [...p.media, media] }), true);
        placeMedia(media.id);
        const scene = engineRef.current?.activeSceneId || projRef.current.scenes[0]?.id;
        if (visualizer && scene) {
            const obj = addObject('frame:meter:breakdown', scene);
            if (obj) {
                apply((p) => ({
                    ...p,
                    objects: p.objects.map((o) => (o.id === obj.id ? { ...o, name: `${name} breakdown`, params: { ...o.params, bdMedia: media.id } } : o)),
                }), true);
            }
        }
        setSelection({ kind: 'media', id: media.id });
        return media;
    }, [apply, placeMedia, addObject, engineRef, projRef, setSelection]);

    const addPairBreakdown = useCallback(async (resampleFile, originalFile) => {
        setStatus('Reading the files…');
        const [r, o] = await Promise.all([keepAudio(resampleFile), keepAudio(originalFile)]);
        const bd = breakdownFromPair(r, o);
        setStatus('');
        return addBreakdown(r.name, bd);
    }, [addBreakdown, setStatus]);

    /** An original added as a source (a row), from a file picked. */
    const addBreakdownSource = useCallback(async (mediaId, file) => {
        const kept = await keepAudio(file);
        let made;
        updateBreakdown(mediaId, (bd) => {
            made = { id: bdId('src'), color: colorAt(bd.sources.length), show: true, ...kept };
            return { ...bd, sources: [...bd.sources, made] };
        });
        return made;
    }, [updateBreakdown]);

    /** A breakdown's file found again (or another put in its place): `list` 'samples' or 'sources'. */
    const relinkBreakdownFile = useCallback(async (mediaId, list, id, file) => {
        try {
            const { src, duration } = await keepAudio(file);
            updateBreakdown(mediaId, (bd) => withItem(bd, list, id, (x) => ({ ...x, src, duration: duration || x.duration })));
            // The resample's clip follows its length.
            if (list === 'samples') {
                updateBreakdown(mediaId, (bd) => ({
                    ...bd,
                    clips: bd.clips.map((c) => (c.sample === id && !c.at && !c.offset && (c.rate || 1) === 1 ? { ...c, dur: duration || c.dur } : c)),
                }));
            }
        } catch (e) {
            setStatus(e.message);
        }
    }, [updateBreakdown, setStatus]);

    // Uploads (kept only in this browser) moved to disk, where any browser
    // here finds them: once each, where this browser has them.
    const moving = useRef(new Set());
    useEffect(() => {
        project.media.forEach((m) => {
            if (!m.breakdown) return;
            filesOf(m.breakdown).forEach(({ list, id, item }) => {
                const up = item.src?.type === 'upload' ? item.src : null;
                const key = `${m.id}:${id}:${up?.id}`;
                if (!up || moving.current.has(key)) return;
                moving.current.add(key);
                (async () => {
                    const url = await sourceUrl(up.id);
                    if (!url) return;
                    const blob = await (await fetch(url)).blob();
                    const src = await storeOnDisk(blob, up.name);
                    if (!src) return;
                    updateBreakdown(m.id, (bd) => withItem(bd, list, id, (x) => (x.src?.type === 'upload' && x.src.id === up.id ? { ...x, src } : x)));
                })().catch(() => {});
            });
        });
    }, [project.media, updateBreakdown]);

    const cancelMatch = useCallback((mediaId) => {
        const job = jobRef.current[mediaId];
        if (job?.id) fetch(`${MATCH_URL}/${job.id}`, { method: 'DELETE' }).catch(() => {});
        setJob(mediaId, { status: 'cancelled', progress: 0, message: 'Stopped' });
    }, [setJob]);

    /**
     * Match the breakdown's samples (those with matching on, or `only`) to its
     * originals. The matches found replace the earlier automatic ones of those
     * samples (ones set by hand stay), and a sample that matched stops being
     * shown as itself.
     */
    const matchBreakdown = useCallback(async (mediaId, only = null) => {
        const media = projRef.current.media.find((m) => m.id === mediaId);
        const bd = media?.breakdown;
        if (!bd) return;
        const samples = bd.samples.filter((s) => s.src && (!only || only.includes(s.id)));
        const sources = bd.sources.filter((s) => s.src);
        if (!sources.length) { setJob(mediaId, { status: 'error', error: 'Add an original to match the resample to first.' }); return; }
        if (!samples.length) { setJob(mediaId, { status: 'error', error: 'No resample to match.' }); return; }
        setJob(mediaId, { status: 'running', progress: 0, message: 'Reading the sounds' });
        try {
            const pcm = async (getBuf, x) => ({ id: x.id, name: x.name, pcm: await monoAt(await getBuf(bd, x.id), MATCH_RATE) });
            const sm = (await Promise.all(samples.map((s) => pcm(sampleBuffer, s)))).filter((x) => x.pcm);
            const sr = (await Promise.all(sources.map((s) => pcm(sourceBuffer, s)))).filter((x) => x.pcm);
            if (sm.length < samples.length || sr.length < sources.length) throw new Error('A file is missing or unreadable here: find it again first.');
            if (jobRef.current[mediaId]?.status !== 'running') return;
            setJob(mediaId, { status: 'running', progress: 0.02, message: 'Sending them to the matcher' });
            const { id } = await json(await fetch(MATCH_URL, { method: 'POST', body: jobBody(MATCH_RATE, bd.match || {}, sm, sr) }));
            setJob(mediaId, { status: 'running', progress: 0.03, message: 'Matching', id });
            let res;
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                await new Promise((r) => setTimeout(r, 400));
                if (jobRef.current[mediaId]?.id !== id || jobRef.current[mediaId]?.status !== 'running') return;
                // eslint-disable-next-line no-await-in-loop
                res = await json(await fetch(`${MATCH_URL}/${id}`, { cache: 'no-store' }));
                if (res.status !== 'running') break;
                setJob(mediaId, { status: 'running', progress: res.progress, message: res.message, id });
            }
            if (res.status === 'error') throw new Error(res.error || 'The matcher failed.');
            const done = new Set(sm.map((x) => x.id));
            const found = res.result?.matches || [];
            updateBreakdown(mediaId, (b) => {
                // Those set by hand stay; the automatic ones are the new ones.
                const others = b.matches.filter((m) => !m.auto || !done.has(m.sample));
                return {
                    ...b,
                    matches: [...others, ...matchesFromResult({ matches: [] }, res.result, false).map((m, i) => ({ ...m, color: colorAt(others.length + i) }))],
                };
            });
            const covered = found.reduce((t, m) => t + (m.sampleEnd - m.sampleStart), 0);
            setJob(mediaId, {
                status: 'done', progress: 1, message: `${found.length} match${found.length === 1 ? '' : 'es'}, ${covered.toFixed(1)} s of the resample (${res.result?.seconds ?? '?'} s)`,
            });
        } catch (e) {
            setJob(mediaId, { status: 'error', error: e.message });
        }
    }, [projRef, setJob, updateBreakdown]);

    // A job left running is stopped when the compositor goes.
    useEffect(() => () => {
        Object.values(jobRef.current).forEach((j) => { if (j?.status === 'running' && j.id) fetch(`${MATCH_URL}/${j.id}`, { method: 'DELETE' }).catch(() => {}); });
    }, []);

    return {
        breakdownJobs: jobs,
        updateBreakdown,
        addPairBreakdown,
        addBreakdownSource,
        relinkBreakdownFile,
        matchBreakdown,
        cancelMatch,
    };
}
