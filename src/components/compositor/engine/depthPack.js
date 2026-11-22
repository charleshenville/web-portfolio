// A depth take's depth pack, loaded for the compositor: depth.json up front,
// and frames decoded on request by a worker (depthPack.worker.js) that holds
// depth.bin - about a hundred megabytes for a long take, so it is held once.
//
// get(i) never blocks: it hands back frame i if it is decoded, and asks for
// it (and a few beyond, the way the take is playing) if not. The preview
// draws whatever it has and draws again when the frame arrives. ensure(i)
// waits for it, which is what an export does. Without workers (tests, an old
// browser) the main thread fetches depth.bin and decodes in place.

import { decodeFrame, depthTable } from './depthCodec';
import { startDepthWorker } from './depthWorker';

const CACHE = 16; // decoded frames kept (~1 MB each)
const AHEAD = 4; // frames asked for beyond the one wanted

export default class DepthPack {
    /** `dir` is the take's public folder (public/mv/<take>/). `onFrame` runs when a frame arrives. */
    constructor(dir, onFrame) {
        this.dir = dir;
        this.onFrame = onFrame;
        this.meta = null;
        this.table = null;
        this.cache = new Map(); // frame -> Uint16Array, oldest first
        this.waiting = new Map(); // frame -> [resolve]
        this.asked = new Set();
        this.worker = null;
        this.bin = null;
        this.disposed = false;
        this.loaded = this.load();
    }

    async load() {
        const res = await fetch(`${this.dir}depth.json`);
        if (!res.ok) throw new Error(`depth.json: ${res.status}`);
        const meta = await res.json();
        if (meta.format !== 'vidtrack-depth') throw new Error('not a depth pack');
        this.meta = meta;
        this.table = depthTable(meta);
        const url = new URL(`${this.dir}depth.bin`, window.location.href).href;
        this.worker = startDepthWorker();
        if (this.worker) {
            await new Promise((resolve, reject) => {
                this.worker.onmessage = ({ data }) => {
                    if (data.type === 'loaded') resolve();
                    else if (data.type === 'error') reject(new Error(`depth.bin: ${data.message}`));
                    else if (data.type === 'frame') this.arrive(data.i, data.codes);
                    else if (data.type === 'frameError') this.asked.delete(data.i);
                };
                this.worker.onerror = (e) => reject(e.error || new Error(e.message));
                const { offsets, width, height } = meta;
                this.worker.postMessage({ type: 'load', url, meta: { offsets, width, height } });
            });
        } else {
            const bin = await fetch(url);
            if (!bin.ok) throw new Error(`depth.bin: ${bin.status}`);
            this.bin = new Uint8Array(await bin.arrayBuffer());
        }
        return this;
    }

    get frameCount() { return this.meta?.frame_count || 0; }

    clampFrame(i) { return Math.max(0, Math.min(this.frameCount - 1, i | 0)); }

    arrive(i, codes) {
        this.asked.delete(i);
        if (this.disposed) return;
        this.cache.delete(i);
        this.cache.set(i, codes);
        while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value);
        const w = this.waiting.get(i);
        if (w) { this.waiting.delete(i); w.forEach((r) => r(codes)); }
        this.onFrame?.(i);
    }

    request(i) {
        if (!this.meta || this.cache.has(i) || this.asked.has(i)) return;
        if (this.worker) {
            this.asked.add(i);
            this.worker.postMessage({ type: 'decode', i });
        } else if (this.bin) {
            this.arrive(i, decodeFrame(this.bin, this.meta, i));
        }
    }

    /** Frame i's codes if decoded (null if not yet), asking for it and the next few in `dir` (1 or -1). */
    get(i, dir = 1) {
        if (!this.meta) return null;
        const f = this.clampFrame(i);
        const codes = this.cache.get(f) || null;
        if (codes) { this.cache.delete(f); this.cache.set(f, codes); }
        this.request(f);
        for (let k = 1; k <= AHEAD; k++) {
            const g = f + k * (dir < 0 ? -1 : 1);
            if (g >= 0 && g < this.frameCount) this.request(g);
        }
        return codes;
    }

    /** Frame i's codes, once decoded. */
    async ensure(i) {
        await this.loaded;
        const f = this.clampFrame(i);
        const have = this.cache.get(f);
        if (have) return have;
        const p = new Promise((resolve) => {
            if (!this.waiting.has(f)) this.waiting.set(f, []);
            this.waiting.get(f).push(resolve);
        });
        this.request(f);
        return p;
    }

    dispose() {
        this.disposed = true;
        this.worker?.terminate();
        this.worker = null;
        this.cache.clear();
        this.waiting.clear();
        this.bin = null;
    }
}
