// Manifolds presets. Under `npm start` they are files in the repo's
// manifolds-presets/ (src/setupProxy.js writes them; gitignored); a preset can
// always be downloaded or opened as a file too, which is all a deployed build
// can do. A preset is every parameter (edits and hand-drawn strands
// included) and the camera; never a backdrop or reflection image.

import { cleanParams } from './params';

const ROUTE = '/__manifolds/presets';
export const PRESET_FORMAT = 'manifolds-preset';

const cleanCamera = (c) => {
    const ok = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    return c && ok(c.position) && ok(c.target) ? { position: c.position, target: c.target } : null;
};

export function parsePreset(text) {
    const data = JSON.parse(text);
    if (!data || data.format !== PRESET_FORMAT || !data.params) throw new Error('Not a Manifolds preset.');
    return { name: data.name || 'preset', params: cleanParams(data.params), camera: cleanCamera(data.camera) };
}

const serialize = (name, params, camera) => JSON.stringify({
    format: PRESET_FORMAT, version: 1, name, params: cleanParams(params), camera: cleanCamera(camera),
}, null, 1);

/** Saved presets ({ name, updated }), or null where there is no dev server. */
export async function listPresets() {
    try {
        const r = await fetch(ROUTE, { cache: 'no-store' });
        if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
        const list = await r.json();
        return Array.isArray(list) ? list : null;
    } catch (e) {
        return null;
    }
}

export async function loadPreset(name) {
    const r = await fetch(`${ROUTE}/${encodeURIComponent(name)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Could not open ${name} (${r.status})`);
    return parsePreset(await r.text());
}

/** Write to the repo. Resolves to the path written, or throws. */
export async function savePreset(name, params, camera) {
    const r = await fetch(`${ROUTE}/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: serialize(name, params, camera),
    });
    if (!r.ok) throw new Error(`Save failed (${r.status})`);
    return (await r.json()).path;
}

export async function deletePreset(name) {
    const r = await fetch(`${ROUTE}/${encodeURIComponent(name)}`, { method: 'DELETE' });
    if (!r.ok) throw new Error(`Delete failed (${r.status})`);
}

export function downloadPreset(name, params, camera) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([serialize(name, params, camera)], { type: 'application/json' }));
    a.download = `${(name || 'preset').replace(/[^a-zA-Z0-9 _.-]+/g, '-')}.manifolds.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function readPresetFile(file) {
    return parsePreset(await file.text());
}
