// Starts a depth pack's decoding worker. Apart from depthPack.js so that
// module (and depthCodec.js, which the worker imports) can be loaded where
// import.meta is not understood (Jest), with this one mocked out.

/** A new decoding worker, or null where workers can't be made. */
export function startDepthWorker() {
    try {
        return new Worker(new URL('./depthPack.worker.js', import.meta.url));
    } catch (e) {
        return null;
    }
}

export default startDepthWorker;
