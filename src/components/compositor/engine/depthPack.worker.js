/* eslint-disable no-restricted-globals */
// Decodes a depth take's frames off the main thread (depthPack.js asks).
// It fetches depth.bin itself and keeps the only copy; each decoded frame's
// 16-bit codes go back transferred.

import { decodeFrame } from './depthCodec';

let pack = null;

self.onmessage = async ({ data }) => {
    if (data.type === 'load') {
        try {
            const res = await fetch(data.url);
            if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
            pack = { bin: new Uint8Array(await res.arrayBuffer()), meta: data.meta };
            self.postMessage({ type: 'loaded' });
        } catch (e) {
            self.postMessage({ type: 'error', message: e.message });
        }
        return;
    }
    if (data.type === 'decode' && pack) {
        try {
            const codes = decodeFrame(pack.bin, pack.meta, data.i);
            self.postMessage({ type: 'frame', i: data.i, codes }, [codes.buffer]);
        } catch (e) {
            self.postMessage({ type: 'frameError', i: data.i, message: e.message });
        }
    }
};
