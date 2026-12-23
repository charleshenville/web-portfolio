// Starts the pitch worker. Apart from media.js so that module can be loaded
// where import.meta is not understood (Jest), with this one mocked out.

/** A new pitch worker, or null where workers can't be made. */
export function startPitchWorker() {
    try {
        return new Worker(new URL('./pitchShift.worker.js', import.meta.url));
    } catch (e) {
        return null;
    }
}

export default startPitchWorker;
