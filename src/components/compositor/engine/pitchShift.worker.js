/* eslint-disable no-restricted-globals */
// Moves a sound's pitch off the main thread (media.js asks): its channels
// come in transferred, and go back the same way, the same length.

import { pitchShift } from './pitchShift';

self.onmessage = ({ data }) => {
    const { id, channels, cents } = data;
    try {
        const out = pitchShift(channels, cents);
        self.postMessage({ id, channels: out }, out.map((c) => c.buffer));
    } catch (e) {
        self.postMessage({ id, error: e.message });
    }
};
