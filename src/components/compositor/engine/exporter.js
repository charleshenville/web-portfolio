// Export: the timeline rendered frame by frame to an MP4, independent of
// how fast it runs. Pictures come from WebCodecs decoders walking each
// clip's file (lib/mp4Frames) rather than from seeking <video> elements;
// every controller and the spectrum are read for the exact frame time, so
// the export is what the preview showed. The program's sound is the same
// offline mix the transport plays. A still (openStills) is one such frame,
// drawn as large as the GPU allows, for a PNG.

import * as THREE from 'three';
import {
    Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget,
} from 'mp4-muxer';
import { Mp4FrameReader, drainEncoders } from '../../../lib/mp4Frames';
import { mattesFor } from '../../../lib/scanAssets/roto';
import { programAt, clipSourceTime, clipEnd } from '../model/timeline';
import { makeFrame, resolveTrack } from '../model/resolve';
import { mixProject, mediaUrl, takeBase } from './media';
import { whenReady } from './breakdownAudio';

const SS = 2;

async function pickCodec(w, h, bitrate, fps) {
    const list = ['avc1.640034', 'avc1.640033', 'avc1.640028', 'avc1.64001f', 'avc1.4d0028', 'avc1.42e01e'];
    for (const codec of list) {
        try {
            // eslint-disable-next-line no-await-in-loop
            const s = await window.VideoEncoder.isConfigSupported({ codec, width: w, height: h, bitrate, framerate: fps });
            if (s.supported) return codec;
        } catch (e) { /* next */ }
    }
    return null;
}

// An AAC encoder starts its output with a lead-in of 2112 samples (Apple's
// AudioToolbox, which Chrome's encoder is on a Mac, and the usual figure
// elsewhere): decoded, the sound comes that much late. An MP4 says to skip
// it with an edit list, which mp4-muxer doesn't write, so withEditList adds
// one; without it every export's sound was 48 ms behind its picture.
const AAC_PRIMING = 2112;

/**
 * `buf` (a finished MP4, its moov before its mdat) with an edit list on its
 * sound track that starts the sound `skip` seconds in: the encoder's lead-in
 * left out. The moov grows by the new boxes, so every chunk offset into the
 * mdat after it moves on by as much. Returns `buf` itself if it isn't laid
 * out that way.
 */
function withEditList(buf, skip) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    const type = (o) => String.fromCharCode(u8[o + 4], u8[o + 5], u8[o + 6], u8[o + 7]);
    const boxes = (from, to) => {
        const out = [];
        for (let o = from; o + 8 <= to;) {
            const size = dv.getUint32(o);
            if (size < 8 || o + size > to) break;
            out.push({ o, size, type: type(o) });
            o += size;
        }
        return out;
    };
    const top = boxes(0, u8.length);
    const moov = top.find((b) => b.type === 'moov');
    const mdat = top.find((b) => b.type === 'mdat');
    if (!moov || !mdat || mdat.o < moov.o) return buf;
    const inside = (b) => boxes(b.o + 8, b.o + b.size);
    const mvhd = inside(moov).find((b) => b.type === 'mvhd');
    const movieScale = dv.getUint32(mvhd.o + 8 + (u8[mvhd.o + 8] === 1 ? 20 : 12));
    const traks = inside(moov).filter((b) => b.type === 'trak');
    const mediaOf = (trak) => inside(inside(trak).find((b) => b.type === 'mdia'));
    const sound = traks.find((t) => {
        const hdlr = mediaOf(t).find((b) => b.type === 'hdlr');
        return hdlr && String.fromCharCode(...u8.subarray(hdlr.o + 16, hdlr.o + 20)) === 'soun';
    });
    if (!sound || inside(sound).some((b) => b.type === 'edts')) return buf;
    const mdhd = mediaOf(sound).find((b) => b.type === 'mdhd');
    const v1 = u8[mdhd.o + 8] === 1;
    const scale = dv.getUint32(mdhd.o + 8 + (v1 ? 20 : 12));
    const dur = v1 ? Number(dv.getBigUint64(mdhd.o + 8 + 24)) : dv.getUint32(mdhd.o + 8 + 16);
    // edts > elst (version 0, one entry): play from `skip` for the rest of the sound.
    const add = 36;
    const edts = new DataView(new ArrayBuffer(add));
    edts.setUint32(0, add);
    edts.setUint32(4, 0x65647473); // 'edts'
    edts.setUint32(8, 28);
    edts.setUint32(12, 0x656c7374); // 'elst'
    edts.setUint32(16, 0);
    edts.setUint32(20, 1);
    edts.setUint32(24, Math.max(0, Math.round((dur / scale - skip) * movieScale)));
    edts.setInt32(28, Math.round(skip * scale));
    edts.setUint16(32, 1);
    edts.setUint16(34, 0);
    // In after the sound track's tkhd.
    const tkhd = inside(sound).find((b) => b.type === 'tkhd');
    const at = tkhd.o + tkhd.size;
    const out = new Uint8Array(u8.length + add);
    out.set(u8.subarray(0, at), 0);
    out.set(new Uint8Array(edts.buffer), at);
    out.set(u8.subarray(at), at + add);
    const odv = new DataView(out.buffer);
    odv.setUint32(moov.o, moov.size + add);
    odv.setUint32(sound.o, sound.size + add);
    // Every chunk offset (they point past the moov) moves on by the boxes put in.
    const ob = (b) => (b.o >= at ? b.o + add : b.o);
    traks.forEach((t) => {
        const stbl = inside(inside(mediaOf(t).find((b) => b.type === 'minf')).find((b) => b.type === 'stbl'));
        stbl.filter((b) => b.type === 'stco' || b.type === 'co64').forEach((b) => {
            const o = ob(b);
            const n = odv.getUint32(o + 12);
            for (let i = 0; i < n; i++) {
                if (b.type === 'stco') odv.setUint32(o + 16 + i * 4, odv.getUint32(o + 16 + i * 4) + add);
                // eslint-disable-next-line no-undef
                else odv.setBigUint64(o + 16 + i * 8, odv.getBigUint64(o + 16 + i * 8) + BigInt(add));
            }
        });
    });
    return out.buffer;
}

async function pickAudioCodec(rate, channels) {
    if (typeof window.AudioEncoder === 'undefined') return null;
    for (const [enc, box] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
        try {
            // eslint-disable-next-line no-await-in-loop
            const s = await window.AudioEncoder.isConfigSupported({ codec: enc, sampleRate: rate, numberOfChannels: channels, bitrate: 192000 });
            if (s.supported) return [enc, box];
        } catch (e) { /* next */ }
    }
    return null;
}

/**
 * The pictures behind the program over [t0, t1), on their exact frames:
 * WebCodecs decoders for every clip's file (and a bounce's reversed take),
 * the screens' own decoders, and the mattes and depth a take needs.
 * `prepare(t)` readies timeline time `t` and resolves to the decoded
 * pictures by media id, for renderAt's `exportFrame`; `close()` frees it all.
 */
export async function openFrameSource(engine, project, t0, t1) {
    // Sample breakdowns draw their sounds' waveforms: every one decoded before a frame is.
    await Promise.all(project.media.filter((m) => m.breakdown).map((m) => whenReady(m.breakdown).catch(() => {})));
    const media = new Map(project.media.map((m) => [m.id, m]));
    const used = new Map();
    project.clips.forEach((c) => {
        const m = media.get(c.mediaId);
        const tr = project.tracks.find((t) => t.id === c.trackId);
        if (!m || tr?.kind !== 'video' || m.kind === 'stage') return;
        if (clipEnd(c) <= t0 || c.start >= t1) return;
        const u = used.get(m.id) || { media: m, back: false };
        if (c.loop === 'bounce') u.back = true;
        used.set(m.id, u);
    });
    const readers = new Map();
    await Promise.all(Array.from(used.values()).map(async (u) => {
        const url = await mediaUrl(u.media);
        const fwd = url ? await Mp4FrameReader.open(url) : null;
        const rev = fwd && u.back && u.media.kind === 'take' ? await Mp4FrameReader.open(`${takeBase(u.media.src.take)}_rev.mp4`) : null;
        // Made on the first decoded picture: three uploads a VideoFrame only
        // through a VideoTexture.
        readers.set(u.media.id, { fwd, rev, tex: null, el: null });
    }));

    // Screens decode their own pictures.
    const adapters = [];
    engine.scenes.forEach((s) => s.adapters.forEach((a) => { if (a.openExport) adapters.push(a); }));
    await Promise.all(adapters.map((a) => a.openExport()));

    const prepare = async (t) => {
        const frame = makeFrame(project, t, engine.analysis);
        const prog = programAt(project, t, (tr) => resolveTrack(tr, frame).visible !== false);
        // What is under the base shows only through a Transparent Background (and on through the scenes under it).
        const under = engine.allShownUnder(prog, frame);
        const shown = [prog.base, ...prog.overlays, ...under].filter((x) => x && x.media.kind !== 'stage');
        const ready = new Map();
        for (const x of shown) {
            const r = readers.get(x.media.id);
            const st = clipSourceTime(x.clip, x.media, t);
            if (!r || !st) continue;
            let vf = null;
            if (r.fwd) {
                if (st.dir < 0 && r.rev) {
                    const nF = r.fwd.frameCount;
                    const nR = r.rev.frameCount;
                    const k = r.fwd.indexAt(st.time);
                    const xr = nF > 1 ? (k * (nR - 1)) / (nF - 1) : 0;
                    // eslint-disable-next-line no-await-in-loop
                    vf = await r.rev.frame(Math.max(0, Math.min(nR - 1, nR - 1 - Math.round(xr))));
                } else {
                    // eslint-disable-next-line no-await-in-loop
                    vf = await r.fwd.frameAt(st.time);
                }
            }
            if (vf) {
                if (!r.tex) {
                    r.tex = new THREE.VideoTexture(vf);
                    r.tex.colorSpace = THREE.SRGBColorSpace;
                    r.tex.minFilter = THREE.LinearFilter;
                    r.tex.magFilter = THREE.LinearFilter;
                }
                r.tex.image = vf;
                r.tex.needsUpdate = true;
                ready.set(x.media.id, r.tex);
            } else {
                // No decoder for this file: seek the preview's element, and
                // wait for the picture itself, as a screen's video does
                // (screenVideo exportPicture): 'seeked' can fire before the
                // new frame is up, which would upload the old one.
                const it = engine.pool.get(x.media);
                if (it) {
                    const el = it.el;
                    // eslint-disable-next-line no-await-in-loop
                    await new Promise((res) => {
                        if (Math.abs(el.currentTime - st.time) < 1 / 240 && el.readyState >= 2) { res(); return; }
                        let tm = null;
                        const done = () => { clearTimeout(tm); el.removeEventListener('seeked', seeked); res(); };
                        const seeked = () => {
                            clearTimeout(tm);
                            if (el.requestVideoFrameCallback) {
                                tm = setTimeout(done, 250);
                                el.requestVideoFrameCallback(() => done());
                            } else done();
                        };
                        tm = setTimeout(done, 2000);
                        el.addEventListener('seeked', seeked);
                        el.currentTime = st.time;
                    });
                    it.tex.needsUpdate = true;
                    ready.set(x.media.id, it.tex);
                }
            }
        }
        // Each take drawn (the base's, and any scene's under it): its mattes,
        // and a depth take's depth, on their exact frame.
        const takes = [prog.base, ...under].filter((x) => x?.media.kind === 'take');
        for (const x of takes) {
            const scene = project.scenes.find((s) => s.take === x.media.src.take);
            const rig = engine.rig(scene?.id);
            const st = clipSourceTime(x.clip, x.media, t);
            const takeObj = project.objects.find((o) => o.sceneId === scene?.id && o.type === 'take');
            // Objects hidden behind the mattes want them all, holdouts or not.
            const hiding = project.objects.some((o) => o.sceneId === scene?.id && o.params?.matteHold === 'hidden');
            const holding = takeObj?.params.mattesOn !== false;
            if (rig?.track && !rig.track.unsolved && (holding || hiding)) {
                const hold = takeObj?.extra?.matteHoldout || {};
                const all = mattesFor(scene.take).map((m) => m.id);
                const ids = holding ? all.filter((id) => hold[id] !== false) : [];
                if (holding) project.objects.forEach((o) => { if (o.sceneId === scene.id && o.type === 'window' && o.params.matte) ids.push(o.params.matte); });
                if (hiding) ids.push(...all);
                if (ids.length && st) {
                    const set = engine.matteSet(scene.take);
                    set.set(scene.take, mattesFor(scene.take));
                    const idx = Math.max(0, Math.min(rig.track.frame_count - 1, Math.floor(st.time * rig.track.fps + 1e-3)));
                    // eslint-disable-next-line no-await-in-loop
                    await set.exact(Array.from(new Set(ids)), idx, st.dir < 0);
                }
            }
            // eslint-disable-next-line no-await-in-loop
            if (rig?.isDepth && st) {
                // eslint-disable-next-line no-await-in-loop
                await rig.ready(st.time);
                // Its stand-ins on its surfaces, smoothed across the take.
                // eslint-disable-next-line no-await-in-loop
                await engine.surfacesReady(scene.id);
                // (Finding those reads the whole take's depth, and may have let this frame's go.)
                // eslint-disable-next-line no-await-in-loop
                await rig.ready(st.time);
            }
        }
        await Promise.all(adapters.map((a) => a.exportFrame(t)));
        return ready;
    };

    const close = () => {
        readers.forEach((r) => { r.fwd?.close(); r.rev?.close(); r.tex?.dispose(); });
        adapters.forEach((a) => a.closeExport());
    };
    return { prepare, close };
}

/** The supersampling an export draws at: 2× up to about 1080p's 4×, else none. */
export const supersampleFor = (w, h) => (w * h <= 3_600_000 ? SS : 1);

/**
 * The largest picture the GPU and browser will draw: `side`, its longest
 * side, and `pixels`, its area. Chrome quietly shrinks a WebGL canvas past
 * about 33 megapixels however large its textures may be, so this asks for
 * a huge drawing buffer once and sees what it got.
 */
export function stillLimit(engine) {
    if (engine.stillLimit) return engine.stillLimit;
    const r = engine.renderer;
    const gl = r?.getContext?.();
    if (!gl) return { side: 4096, pixels: 4096 * 4096 };
    const side = Math.min(r.capabilities?.maxTextureSize || 8192, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192, ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    const size = r.getSize(new THREE.Vector2());
    const ratio = r.getPixelRatio();
    r.setPixelRatio(1);
    r.setSize(side, side, false);
    const pixels = gl.drawingBufferWidth * gl.drawingBufferHeight;
    r.setPixelRatio(ratio);
    r.setSize(size.x, size.y, false);
    engine.dirty = true;
    engine.stillLimit = { side, pixels };
    return engine.stillLimit;
}

/** Whether a w×h still, drawn at `ss`× and scaled down, fits `stillLimit`. */
export const stillFits = (limit, w, h, ss = 1) => Math.max(w, h) * ss <= limit.side && w * h * ss * ss <= limit.pixels;

/**
 * A still renderer over the whole timeline: `render(t, w, h, ss)` draws
 * timeline time `t` as the export would (the program, no editing furniture,
 * every picture on its exact frame) into a new w×h canvas. Renders run one
 * at a time; the live view pauses while one draws. `close()` when done.
 */
export async function openStills(engine, project, t0 = 0, t1 = Infinity) {
    const source = await openFrameSource(engine, project, t0, t1);
    let chain = Promise.resolve();
    const render = (t, w, h, ss = 1) => {
        const job = chain.then(async () => {
            engine.beginExport(w * ss, h * ss, ss);
            try {
                const gl = engine.renderer.getContext();
                if (gl.drawingBufferWidth !== w * ss || gl.drawingBufferHeight !== h * ss) {
                    throw new Error(`${w * ss}×${h * ss} is more than this browser will draw (it gave ${gl.drawingBufferWidth}×${gl.drawingBufferHeight}).`);
                }
                const ready = await source.prepare(t);
                engine.renderAt(t, { dt: 0, playing: true, exporting: true, exportFrame: (id) => ready.get(id) || null });
                const out = document.createElement('canvas');
                out.width = w;
                out.height = h;
                const ctx = out.getContext('2d', { alpha: false });
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(engine.renderer.domElement, 0, 0, w, h);
                return out;
            } finally {
                engine.endExport();
            }
        });
        chain = job.catch(() => {});
        return job;
    };
    return { render, close: () => chain.then(() => source.close()) };
}

/**
 * Render [t0, t1) of `project` through `engine`. `opts`: { scale, quality,
 * fps, t0, t1 }. `onProgress(fraction, label)`; `cancelled()` stops it.
 * Resolves to { blob } (or { savedToDisk: true }), or null if cancelled.
 */
export async function exportProject({
    engine, project, opts, onProgress, cancelled,
}) {
    if (typeof window.VideoEncoder === 'undefined' || typeof window.VideoFrame === 'undefined') {
        throw new Error('MP4 export needs WebCodecs (Chrome, Edge or a recent Safari).');
    }
    const fps = opts.fps || project.output.fps || 30;
    const w = Math.max(2, Math.round((project.output.width * opts.scale) / 2) * 2);
    const h = Math.max(2, Math.round((project.output.height * opts.scale) / 2) * 2);
    const t0 = Math.max(0, opts.t0 || 0);
    const t1 = Math.max(t0 + 1 / fps, opts.t1);
    const total = Math.max(1, Math.round((t1 - t0) * fps));
    const bitrate = Math.min(120_000_000, Math.round(w * h * fps * opts.quality));

    // Long renders stream to disk; the picker must open while the click is fresh.
    let fileStream = null;
    const est = (bitrate / 8) * (total / fps);
    if (est > 500_000_000 && window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: `${project.name || 'compositor'}.mp4`,
                types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
            });
            fileStream = await handle.createWritable();
        } catch (e) { fileStream = null; }
    }

    const codec = await pickCodec(w, h, bitrate, fps);
    if (!codec) throw new Error('No H.264 encoder for this size.');

    onProgress(0, 'Mixing sound…');
    const mix = await mixProject(project);
    let pcm = null;
    if (mix) {
        const rate = mix.sampleRate;
        const from = Math.round(t0 * rate);
        const length = Math.round((t1 - t0) * rate);
        const data = [0, 1].map((c) => {
            const src = mix.getChannelData(Math.min(c, mix.numberOfChannels - 1));
            const out = new Float32Array(length);
            out.set(src.subarray(Math.min(src.length, from), Math.min(src.length, from + length)));
            return out;
        });
        pcm = { data, sampleRate: rate, channels: 2, length };
    }
    const audioCodec = pcm ? await pickAudioCodec(pcm.sampleRate, pcm.channels) : null;

    onProgress(0, 'Opening footage…');
    const source = await openFrameSource(engine, project, t0, t1);

    const ntsc = Math.abs(fps * 1.001 - Math.round(fps * 1.001)) < 1e-3;
    const timescale = Number.isInteger(fps) ? fps : ntsc ? Math.round(fps * 1001) : 90000;
    const target = fileStream ? new FileSystemWritableFileStreamTarget(fileStream) : new ArrayBufferTarget();
    const muxer = new Muxer({
        target,
        video: { codec: 'avc', width: w, height: h, frameRate: timescale },
        ...(audioCodec ? { audio: { codec: audioCodec[1], numberOfChannels: pcm.channels, sampleRate: pcm.sampleRate } } : {}),
        fastStart: fileStream ? false : 'in-memory',
    });
    let failed = null;
    const encoder = new window.VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (e) => { failed = e; },
    });
    encoder.configure({ codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality' });
    let audioEncoder = null;
    if (audioCodec) {
        audioEncoder = new window.AudioEncoder({
            output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
            error: (e) => { failed = e; },
        });
        audioEncoder.configure({ codec: audioCodec[0], sampleRate: pcm.sampleRate, numberOfChannels: pcm.channels, bitrate: 192000 });
    }
    // The encoder's lead-in: skipped by an edit list (withEditList) in a file
    // made in memory; written straight to disk there is no going back to add
    // one, so the sound goes in that much early instead (its first 48 ms lost).
    const aac = audioCodec?.[1] === 'aac';
    const lead = aac && fileStream ? AAC_PRIMING : 0;
    let audioCursor = 0;
    const pumpAudio = (until) => {
        if (!audioEncoder) return;
        while (audioCursor < Math.min(until, pcm.length - lead)) {
            const n = Math.min(1024, pcm.length - lead - audioCursor);
            const planar = new Float32Array(n * pcm.channels);
            for (let c = 0; c < pcm.channels; c++) planar.set(pcm.data[c].subarray(lead + audioCursor, lead + audioCursor + n), c * n);
            const data = new window.AudioData({
                format: 'f32-planar', sampleRate: pcm.sampleRate, numberOfFrames: n, numberOfChannels: pcm.channels,
                timestamp: Math.round((audioCursor / pcm.sampleRate) * 1e6), data: planar,
            });
            audioEncoder.encode(data);
            data.close();
            audioCursor += n;
        }
    };

    const ss = supersampleFor(w, h);
    const down = document.createElement('canvas');
    down.width = w;
    down.height = h;
    const downCtx = down.getContext('2d', { alpha: false });
    downCtx.imageSmoothingEnabled = true;
    downCtx.imageSmoothingQuality = 'high';

    engine.beginExport(w * ss, h * ss, ss);
    const stamp = (i) => Math.round((i * 1_000_000) / fps);
    const gop = Math.max(1, Math.round(fps * 2));
    let started = 0;
    let lastReport = 0;
    let done = false;
    const isFailed = () => !!failed;
    try {
        for (let i = 0; i < total; i++) {
            if (cancelled() || failed) break;
            const t = t0 + i / fps;
            // eslint-disable-next-line no-await-in-loop
            const ready = await source.prepare(t);

            engine.renderAt(t, { dt: i ? 1 / fps : 0, playing: true, exporting: true, exportFrame: (id) => ready.get(id) || null });

            downCtx.drawImage(engine.renderer.domElement, 0, 0, w, h);
            const vfOut = new window.VideoFrame(down, { timestamp: stamp(i), duration: stamp(i + 1) - stamp(i) });
            encoder.encode(vfOut, { keyFrame: i % gop === 0 });
            vfOut.close();
            if (pcm) pumpAudio(Math.round(((i + 1) / fps) * pcm.sampleRate));
            // eslint-disable-next-line no-await-in-loop
            await drainEncoders([encoder, audioEncoder], [8, 40], isFailed);

            const now = performance.now();
            if (i === 0) started = now;
            if (i > 0 && now - lastReport > 250) {
                lastReport = now;
                const rate = i / Math.max(0.001, (now - started) / 1000);
                onProgress((i + 1) / total, `Rendering ${i + 1}/${total} · ${rate.toFixed(0)} fps · ${Math.ceil((total - i - 1) / rate)}s left`);
            }
        }
        done = !cancelled() && !failed;
        if (done) {
            onProgress(1, 'Finishing…');
            await encoder.flush();
            if (audioEncoder) { pumpAudio(Infinity); await audioEncoder.flush(); }
            muxer.finalize();
        }
    } finally {
        engine.endExport();
        try { encoder.close(); } catch (e) { /* closed */ }
        try { audioEncoder?.close(); } catch (e) { /* closed */ }
        source.close();
    }
    if (failed) throw failed;
    if (!done) { if (fileStream) await fileStream.close(); return null; }
    if (fileStream) { await fileStream.close(); return { savedToDisk: true }; }
    return { blob: new Blob([aac ? withEditList(target.buffer, AAC_PRIMING / pcm.sampleRate) : target.buffer], { type: 'video/mp4' }) };
}
