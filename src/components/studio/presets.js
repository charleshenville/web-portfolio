// Presets for a studio tool. Under `npm start` they are files in the repo
// (src/setupProxy.js writes them to <tool>-presets/, gitignored); a preset
// can always be downloaded or opened as a file too, which is all a deployed
// build can do. A preset is every parameter and the camera; never an
// uploaded model or HDRI.

const cleanCamera = (c) => {
    const ok = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    return c && ok(c.position) && ok(c.target) ? { position: c.position, target: c.target } : null;
};

/** `{ list, load, save, remove, download, readFile }` for one tool. */
export function makePresets({ route, format, label, clean, ext }) {
    const parse = (txt) => {
        const data = JSON.parse(txt);
        if (!data || data.format !== format || !data.params) throw new Error(`Not a ${label} preset.`);
        return { name: data.name || 'preset', params: clean(data.params), camera: cleanCamera(data.camera) };
    };
    const serialize = (name, params, camera) => JSON.stringify({
        format, version: 1, name, params: clean(params), camera: cleanCamera(camera),
    }, null, 1);

    return {
        /** A preset file's text: { name, params, camera }, or throws. */
        parse,
        /** Saved presets ({ name, updated }), or null where there is no dev server. */
        async list() {
            try {
                const r = await fetch(route, { cache: 'no-store' });
                if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
                const l = await r.json();
                return Array.isArray(l) ? l : null;
            } catch (e) {
                return null;
            }
        },
        async load(name) {
            const r = await fetch(`${route}/${encodeURIComponent(name)}`, { cache: 'no-store' });
            if (!r.ok) throw new Error(`Could not open ${name} (${r.status})`);
            return parse(await r.text());
        },
        /** Write to the repo. Resolves to the path written, or throws. */
        async save(name, params, camera) {
            const r = await fetch(`${route}/${encodeURIComponent(name)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: serialize(name, params, camera),
            });
            if (!r.ok) throw new Error(`Save failed (${r.status})`);
            return (await r.json()).path;
        },
        async remove(name) {
            const r = await fetch(`${route}/${encodeURIComponent(name)}`, { method: 'DELETE' });
            if (!r.ok) throw new Error(`Delete failed (${r.status})`);
        },
        download(name, params, camera) {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([serialize(name, params, camera)], { type: 'application/json' }));
            a.download = `${(name || 'preset').replace(/[^a-zA-Z0-9 _.-]+/g, '-')}.${ext}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        },
        async readFile(file) {
            return parse(await file.text());
        },
    };
}
