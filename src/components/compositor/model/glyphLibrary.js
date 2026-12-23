// The glyph library: sets of glyphs (model/glyphs.js), each a file the dev
// server keeps in glyph-library/ (src/setupProxy.js, gitignored like the
// tools' presets). Where there is no dev server (a deployed build) they are
// kept in this browser instead. The Starter set is in the code and never
// saved over: a glyph of it saved goes into a set of your own.
//
// A set's file: { format: 'glyph-set', version: 1, name, glyphs: [...] }.

import { cleanSet, STARTER_SET } from './glyphs';

const ROUTE = '/__compositor/glyphs';
const FORMAT = 'glyph-set';
const LOCAL_KEY = 'compositor.glyphSets';

export const fileName = (name) => String(name || 'Glyphs').replace(/[^a-zA-Z0-9 _.-]+/g, '-').trim() || 'Glyphs';

const serialize = (set) => JSON.stringify({ format: FORMAT, version: 1, ...cleanSet(set) }, null, 1);

export function parseSet(text) {
    const data = JSON.parse(text);
    if (!data || data.format !== FORMAT) throw new Error('Not a glyph set.');
    return cleanSet(data);
}

// ---- This browser's, where there is no dev server ----------------------------------------

function localSets() {
    try {
        const all = JSON.parse(window.localStorage.getItem(LOCAL_KEY) || '{}');
        return all && typeof all === 'object' ? all : {};
    } catch (e) {
        return {};
    }
}

function writeLocal(all) {
    try {
        window.localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
        return true;
    } catch (e) {
        return false;
    }
}

let serverUp = null; // null: not asked yet

async function server() {
    if (serverUp !== null) return serverUp;
    try {
        const r = await fetch(ROUTE, { cache: 'no-store' });
        serverUp = r.ok && (r.headers.get('content-type') || '').includes('json');
    } catch (e) {
        serverUp = false;
    }
    return serverUp;
}

/** Where sets are kept: 'repo' (the dev server's glyph-library/) or 'browser'. */
export async function whereKept() { return (await server()) ? 'repo' : 'browser'; }

/** Every set, the Starter set first: [{ name, glyphs, builtIn? }]. */
export async function loadAll() {
    const out = [STARTER_SET];
    if (await server()) {
        try {
            const list = await (await fetch(ROUTE, { cache: 'no-store' })).json();
            const sets = await Promise.all((Array.isArray(list) ? list : []).map(async ({ name }) => {
                try {
                    const r = await fetch(`${ROUTE}/${encodeURIComponent(name)}`, { cache: 'no-store' });
                    return r.ok ? { ...parseSet(await r.text()), file: name } : null;
                } catch (e) {
                    return null;
                }
            }));
            sets.filter(Boolean).forEach((s) => out.push(s));
        } catch (e) { /* listed as empty */ }
    } else {
        Object.entries(localSets()).forEach(([file, s]) => {
            const c = cleanSet(s);
            if (c) out.push({ ...c, file });
        });
    }
    return out;
}

/** Save a set (a new one, or over the one of its name). Resolves to where it went. */
export async function saveSet(set) {
    if (set.builtIn) throw new Error('The Starter set can’t be changed: save into a set of your own.');
    const file = fileName(set.name);
    if (await server()) {
        const r = await fetch(`${ROUTE}/${encodeURIComponent(file)}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: serialize(set),
        });
        if (!r.ok) throw new Error(`Save failed (${r.status})`);
        return (await r.json()).path;
    }
    const all = localSets();
    all[file] = cleanSet(set);
    if (!writeLocal(all)) throw new Error('This browser would not keep it (storage full or blocked).');
    return 'this browser';
}

/** Delete a set by its file name (a renamed set's old file). */
export async function removeSet(file) {
    if (await server()) {
        const r = await fetch(`${ROUTE}/${encodeURIComponent(fileName(file))}`, { method: 'DELETE' });
        if (!r.ok) throw new Error(`Delete failed (${r.status})`);
        return;
    }
    const all = localSets();
    delete all[fileName(file)];
    writeLocal(all);
}

export function downloadSet(set) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([serialize(set)], { type: 'application/json' }));
    a.download = `${fileName(set.name)}.glyphs.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function readSetFile(file) {
    return parseSet(await file.text());
}
