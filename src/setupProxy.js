// Dev-server middleware (create-react-app loads this file by itself when
// `npm start` runs; it is not part of the build).
//
// The Compositor's asset library - which placed assets are screens and
// where each screen's surface sits - is edited in the tool and has to outlive
// the browser. This lets the tool write it straight back into the repo, to
// the JSON the build bundles, so an edit made once is committed like any
// other change and ships with the site. It writes that one file and nothing
// else, and only for requests from this machine.
//
// The file lives in src rather than public on purpose: the dev server reloads
// the page whenever anything under public changes, which would throw away the
// session on every save. (A change in src is picked up by webpack, and the
// library module accepts it without refreshing the tool.)
//
// It also forwards /__scan-compositor/roto/* to the rotoscoping server
// (backend/vidtrack/roto_server.py: SAM 2, kept loaded on 127.0.0.1), and
// starts that server the first time it is asked for, so `npm start` is all
// the Roto panel needs. Like the library endpoint it answers only this
// machine, and none of it exists in the build. So do the sample breakdowns'
// routes (their audio kept and served, matches found), and the Pipeline
// page's (/__compositor/pipeline/*: backend/utils/pipeline_server.py, the
// take runs, uploads and the queue, started the same way).

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const LIBRARY = path.join(__dirname, 'data', 'scanAssetLibrary.json');
const ROUTE = '/__scan-compositor/library';
const MAX_BYTES = 1024 * 1024;

const isLocal = (req) => {
    const a = req.socket && req.socket.remoteAddress;
    return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
};

// ---- Roto ------------------------------------------------------------------

const ROTO_ROUTE = '/__scan-compositor/roto';
const ROTO_PORT = Number(process.env.ROTO_PORT) || 8765;
const BACKEND = path.join(__dirname, '..', 'backend');
const ROTO_PY = path.join(BACKEND, 'venv', 'bin', 'python');
const ROTO_SERVER = path.join(BACKEND, 'vidtrack', 'roto_server.py');
const ROTO_LOG = path.join(BACKEND, 'vidtrack', 'roto_server.log');

let rotoProc = null;
let rotoStarting = null;

function rotoRequest(method, url, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1',
            port: ROTO_PORT,
            method,
            path: url,
            headers: { ...headers, 'Content-Length': body ? body.length : 0 },
        }, resolve);
        req.on('error', reject);
        req.setTimeout(600000, () => req.destroy(new Error('roto server timed out')));
        if (body) req.write(body);
        req.end();
    });
}

const rotoUp = () => rotoRequest('GET', '/health').then((r) => { r.resume(); return r.statusCode === 200; }, () => false);

// Start the server, unless one is already listening (say, run by hand with
// another model). It dies with the dev server.
function startRoto() {
    if (rotoStarting) return rotoStarting;
    rotoStarting = (async () => {
        if (await rotoUp()) return true;
        if (!fs.existsSync(ROTO_PY)) throw new Error(`no Python at ${ROTO_PY}`);
        const log = fs.openSync(ROTO_LOG, 'a');
        rotoProc = spawn(ROTO_PY, [ROTO_SERVER, '--port', String(ROTO_PORT)], {
            cwd: path.dirname(ROTO_SERVER),
            stdio: ['ignore', log, log],
            env: { ...process.env, PYTHONUNBUFFERED: '1' },
        });
        rotoProc.on('exit', () => { rotoProc = null; rotoStarting = null; });
        for (let i = 0; i < 120; i++) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 250));
            // eslint-disable-next-line no-await-in-loop
            if (await rotoUp()) return true;
            if (!rotoProc) break;
        }
        throw new Error(`the roto server did not start; see ${path.relative(process.cwd(), ROTO_LOG)}`);
    })();
    rotoStarting.catch(() => { rotoStarting = null; });
    return rotoStarting;
}

// react-scripts exits on SIGINT/SIGTERM itself; take the model down with it.
process.on('exit', () => { if (rotoProc) rotoProc.kill(); });

function rotoProxy(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
        const body = chunks.length ? Buffer.concat(chunks) : null;
        const headers = { 'Content-Type': req.headers['content-type'] || 'application/json' };
        let up;
        try {
            up = await rotoRequest(req.method, req.url, body, headers);
        } catch (e) {
            if (e.code !== 'ECONNREFUSED') { res.status(502).json({ error: e.message }); return; }
            try {
                await startRoto();
                up = await rotoRequest(req.method, req.url, body, headers);
            } catch (e2) {
                res.status(502).json({ error: e2.message });
                return;
            }
        }
        res.status(up.statusCode);
        ['content-type', 'content-length', 'x-roto-rev'].forEach((h) => {
            if (up.headers[h] != null) res.set(h, up.headers[h]);
        });
        res.set('Cache-Control', 'no-store');
        up.pipe(res);
    });
}

// ---- Compositor projects -----------------------------------------------------
//
// The compositor's project files live in the repo, in compositor-projects/,
// so a project is committed like any other change. Outside src and public on
// purpose: neither webpack nor the dev server's public watcher reloads the
// page when one is saved. Like everything here it answers only this machine.

const PROJECTS = path.join(__dirname, '..', 'compositor-projects');
const PROJECTS_ROUTE = '/__compositor/projects';
const PROJECT_MAX = 32 * 1024 * 1024; // camera paths add up
const slug = (name) => String(name || '').trim().replace(/\.json$/i, '').replace(/[^a-zA-Z0-9 _.-]+/g, '-').slice(0, 80);

function projectsRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    const name = slug(decodeURIComponent((req.path || '/').slice(1)));
    if (req.method === 'GET' && !name) {
        if (!fs.existsSync(PROJECTS)) { res.json([]); return; }
        const list = fs.readdirSync(PROJECTS).filter((f) => f.endsWith('.json')).map((f) => {
            const st = fs.statSync(path.join(PROJECTS, f));
            // The compositor versions it was saved in (model/version.js); with none, 1.7.0 or before.
            const m = /"savedIn":\s*\[([^\]]*)\]/.exec(fs.readFileSync(path.join(PROJECTS, f), 'utf8'));
            const savedIn = m ? m[1].split(',').map((v) => v.replace(/["\s]/g, '')).filter(Boolean) : ['1.7.0'];
            return { name: f.replace(/\.json$/, ''), updated: st.mtimeMs, size: st.size, savedIn };
        }).sort((a, b) => b.updated - a.updated);
        res.json(list);
        return;
    }
    if (!name) { res.status(400).json({ error: 'no project name' }); return; }
    const file = path.join(PROJECTS, `${name}.json`);
    if (req.method === 'GET') {
        if (!fs.existsSync(file)) { res.status(404).json({ error: 'no such project' }); return; }
        res.type('application/json').send(fs.readFileSync(file, 'utf8'));
        return;
    }
    // Deleting moves the file into compositor-projects/.trash/ (the folder
    // is not in git, so this is the only way back), stamped so it never
    // overwrites an earlier one of the same name.
    if (req.method === 'DELETE') {
        if (!fs.existsSync(file)) { res.status(404).json({ error: 'no such project' }); return; }
        const trash = path.join(PROJECTS, '.trash');
        fs.mkdirSync(trash, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const to = path.join(trash, `${name} ${stamp}.json`);
        fs.renameSync(file, to);
        res.json({ ok: true, name, path: path.relative(path.join(__dirname, '..'), to) });
        return;
    }
    // POST ?copy: a copy beside it, as "<name> copy" (or "copy 2", ...),
    // with the name inside the file to match.
    if (req.method === 'POST' && req.query && 'copy' in req.query) {
        if (!fs.existsSync(file)) { res.status(404).json({ error: 'no such project' }); return; }
        let data;
        try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { res.status(500).json({ error: 'unreadable project' }); return; }
        const base = slug(`${name.slice(0, 70)} copy`);
        let copy = base;
        for (let i = 2; fs.existsSync(path.join(PROJECTS, `${copy}.json`)); i++) copy = `${base} ${i}`;
        const out = path.join(PROJECTS, `${copy}.json`);
        const tmp = `${out}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify({ ...data, name: copy }, null, 2)}\n`);
        fs.renameSync(tmp, out);
        res.json({ ok: true, name: copy, path: path.relative(path.join(__dirname, '..'), out) });
        return;
    }
    if (req.method !== 'PUT' && req.method !== 'POST') { res.status(405).end(); return; }
    let size = 0;
    const chunks = [];
    let failed = false;
    req.on('data', (c) => {
        size += c.length;
        if (size > PROJECT_MAX) { failed = true; res.status(413).end(); req.destroy(); return; }
        chunks.push(c);
    });
    req.on('end', () => {
        if (failed) return;
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(text); } catch (e) { res.status(400).json({ error: 'not JSON' }); return; }
        if (!data || data.format !== 'compositor-project') { res.status(400).json({ error: 'not a compositor project' }); return; }
        fs.mkdirSync(PROJECTS, { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`);
        fs.renameSync(tmp, file);
        res.json({ ok: true, name, path: path.relative(path.join(__dirname, '..'), file) });
    });
}

// ---- Tool presets ---------------------------------------------------------------
//
// Looks saved from the Quad Trees and Manifolds tools, each into its own
// folder at the repo root (gitignored, like compositor-projects/). The
// compositor's Quad Tree effect and windows load quad tree presets from here
// too. Only settings are saved, never a seed's or backdrop's file.

const PRESET_MAX = 2 * 1024 * 1024;

const presetsRoute = (PRESETS, format) => (req, res) => {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    const name = slug(decodeURIComponent((req.path || '/').slice(1)));
    if (req.method === 'GET' && !name) {
        if (!fs.existsSync(PRESETS)) { res.json([]); return; }
        const list = fs.readdirSync(PRESETS).filter((f) => f.endsWith('.json')).map((f) => {
            const st = fs.statSync(path.join(PRESETS, f));
            return { name: f.replace(/\.json$/, ''), updated: st.mtimeMs };
        }).sort((a, b) => a.name.localeCompare(b.name));
        res.json(list);
        return;
    }
    if (!name) { res.status(400).json({ error: 'no preset name' }); return; }
    const file = path.join(PRESETS, `${name}.json`);
    if (req.method === 'GET') {
        if (!fs.existsSync(file)) { res.status(404).json({ error: 'no such preset' }); return; }
        res.type('application/json').send(fs.readFileSync(file, 'utf8'));
        return;
    }
    if (req.method === 'DELETE') {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        res.json({ ok: true, name });
        return;
    }
    if (req.method !== 'PUT' && req.method !== 'POST') { res.status(405).end(); return; }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (c) => {
        size += c.length;
        if (size > PRESET_MAX) { failed = true; res.status(413).end(); req.destroy(); return; }
        chunks.push(c);
    });
    req.on('end', () => {
        if (failed) return;
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(text); } catch (e) { res.status(400).json({ error: 'not JSON' }); return; }
        if (!data || data.format !== format) { res.status(400).json({ error: `not a ${format}` }); return; }
        fs.mkdirSync(PRESETS, { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`);
        fs.renameSync(tmp, file);
        res.json({ ok: true, name, path: path.relative(path.join(__dirname, '..'), file) });
    });
};

// ---- Scan colour corrections ----------------------------------------------------
//
// Per take, saved into src/data/takeLooks.json (in src so saving never
// reloads the page; lib/scanAssets/takeLooks.js accepts the update).

const LOOKS = path.join(__dirname, 'data', 'takeLooks.json');
const LOOKS_ROUTE = '/__compositor/take-looks';
const LOOK_KEYS = ['exposure', 'contrast', 'gamma', 'saturation', 'temperature'];

function looksRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET') { res.type('application/json').send(fs.readFileSync(LOOKS, 'utf8')); return; }
    if (req.method !== 'POST') { res.status(405).end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size < MAX_BYTES) chunks.push(c); });
    req.on('end', () => {
        if (size >= MAX_BYTES) { res.status(413).end(); return; }
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { res.status(400).json({ error: 'not JSON' }); return; }
        const part = (x) => x && typeof x === 'object' && LOOK_KEYS.every((k) => x[k] === undefined || Number.isFinite(x[k]));
        // Each take: { mesh, points } corrections (or an older single one).
        const ok = data && typeof data === 'object' && !Array.isArray(data)
            && Object.values(data).every((l) => part(l) && (l.mesh === undefined || part(l.mesh)) && (l.points === undefined || part(l.points)));
        if (!ok) { res.status(400).json({ error: 'not a set of take looks' }); return; }
        const tmp = `${LOOKS}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
        fs.renameSync(tmp, LOOKS);
        res.json({ ok: true, path: 'src/data/takeLooks.json' });
    });
}

// ---- Scan mesh edits ---------------------------------------------------------------
//
// Holes filled and junk cut away in a scan, per scan (by its fingerprint),
// saved into src/data/meshEdits.json (lib/scanAssets/meshEdits.js accepts
// the update, like the looks). Triangles are one per line, so an edit is a
// short diff.

const MESH_EDITS = path.join(__dirname, 'data', 'meshEdits.json');
const MESH_EDITS_ROUTE = '/__compositor/mesh-edits';
const MESH_EDITS_MAX = 16 * 1024 * 1024;

function meshEditsRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET') { res.type('application/json').send(fs.readFileSync(MESH_EDITS, 'utf8')); return; }
    if (req.method !== 'POST') { res.status(405).end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= MESH_EDITS_MAX) chunks.push(c); });
    req.on('end', () => {
        if (size > MESH_EDITS_MAX) { res.status(413).end(); return; }
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { res.status(400).json({ error: 'not JSON' }); return; }
        const list = (x) => x === undefined || Array.isArray(x);
        const ok = data && typeof data === 'object' && !Array.isArray(data)
            && Object.values(data).every((e) => e && typeof e === 'object' && list(e.add) && list(e.remove) && list(e.verts)
                && (e.moved === undefined || (e.moved && typeof e.moved === 'object')));
        if (!ok) { res.status(400).json({ error: 'not a set of mesh edits' }); return; }
        // Short arrays (a triangle, a run, a vertex) stay on one line.
        const text = JSON.stringify(data, null, 2)
            .replace(/\[\s+(-?[\d.e+-]+(?:,\s+-?[\d.e+-]+){1,5})\s+\]/g, (m, inner) => `[${inner.split(/,\s+/).join(', ')}]`);
        const tmp = `${MESH_EDITS}.tmp`;
        fs.writeFileSync(tmp, `${text}\n`);
        fs.renameSync(tmp, MESH_EDITS);
        res.json({ ok: true, path: 'src/data/meshEdits.json' });
    });
}

// ---- Sample breakdowns ---------------------------------------------------------------
//
// A breakdown's audio files kept in compositor-audio/ at the repo root
// (gitignored, like compositor-projects/), so a project opens with them in
// any browser on this machine; audio files served from where they are on
// this machine; and match jobs: the audio sent as PCM (backend/samples/
// match.py's job format), run in the background, their progress polled the
// way the Roto panel's propagation is.

const SAMPLES_PY = path.join(BACKEND, 'samples');
const AUDIO_DIR = path.join(__dirname, '..', 'compositor-audio');
const DISK_ROUTE = '/__compositor/disk';
const AUDIO_ROUTE = '/__compositor/audio';
const MATCH_ROUTE = '/__compositor/samplematch';
const AUDIO_EXT = /\.(wav|mp3|flac|aiff?|ogg|m4a|aac|opus|webm)$/i;
const AUDIO_MAX = 512 * 1024 * 1024;
const MATCH_MAX = 1024 * 1024 * 1024;
const TMP = path.join(require('os').tmpdir(), 'compositor-samples');

const readBody = (req, max) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
        size += c.length;
        if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
});

function diskRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    const file = String(req.query.path || '');
    if (!path.isAbsolute(file) || !AUDIO_EXT.test(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.status(404).json({ error: 'no such audio file' });
        return;
    }
    res.set('Cache-Control', 'no-store');
    res.sendFile(file);
}

/** POST ?name=: an audio file kept in compositor-audio/ (once, by its contents); its path back. */
async function audioRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') { res.status(405).end(); return; }
    try {
        const body = await readBody(req, AUDIO_MAX);
        if (!body.length) { res.status(400).json({ error: 'empty file' }); return; }
        const name = String(req.query.name || 'audio.wav');
        const ext = (AUDIO_EXT.exec(name)?.[0] || '.wav').toLowerCase();
        const base = path.basename(name, path.extname(name)).replace(/[^a-zA-Z0-9 _.-]+/g, '-').slice(0, 60) || 'audio';
        const hash = require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 10);
        const file = path.join(AUDIO_DIR, `${base}-${hash}${ext}`);
        if (!fs.existsSync(file)) {
            fs.mkdirSync(AUDIO_DIR, { recursive: true });
            const tmp = `${file}.tmp`;
            fs.writeFileSync(tmp, body);
            fs.renameSync(tmp, file);
        }
        res.json({ path: file });
    } catch (e) {
        res.status(e.status || 500).json({ error: e.message });
    }
}

const matchJobs = new Map(); // id -> { proc, status, progress, message, result, error, file }

async function matchRoute(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    res.set('Cache-Control', 'no-store');
    const id = decodeURIComponent((req.path || '/').slice(1));
    if (req.method === 'GET') {
        const job = matchJobs.get(id);
        if (!job) { res.status(404).json({ error: 'no such job' }); return; }
        const { proc, file, ...rest } = job;
        res.json(rest);
        return;
    }
    if (req.method === 'DELETE') {
        const job = matchJobs.get(id);
        if (job?.proc) job.proc.kill();
        matchJobs.delete(id);
        res.json({ ok: true });
        return;
    }
    if (req.method !== 'POST') { res.status(405).end(); return; }
    let body;
    try { body = await readBody(req, MATCH_MAX); } catch (e) { res.status(e.status || 500).json({ error: e.message }); return; }
    if (!fs.existsSync(ROTO_PY)) { res.status(500).json({ error: `no Python at ${ROTO_PY}` }); return; }
    fs.mkdirSync(TMP, { recursive: true });
    const jobId = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const file = path.join(TMP, `${jobId}.bin`);
    fs.writeFileSync(file, body);
    const proc = spawn(ROTO_PY, [path.join(SAMPLES_PY, 'match.py'), file], { cwd: SAMPLES_PY, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    const job = { status: 'running', progress: 0, message: 'Starting', result: null, error: null, proc, file };
    matchJobs.set(jobId, job);
    const out = [];
    let errTail = '';
    proc.stdout.on('data', (c) => out.push(c));
    proc.stderr.on('data', (c) => {
        const text = c.toString('utf8');
        errTail = (errTail + text).slice(-4000);
        text.split('\n').forEach((line) => {
            const m = /^PROGRESS ([\d.]+) ?(.*)$/.exec(line.trim());
            if (m) { job.progress = Number(m[1]); job.message = m[2]; }
        });
    });
    proc.on('close', (code) => {
        job.proc = null;
        fs.unlink(file, () => {});
        try {
            job.result = JSON.parse(Buffer.concat(out).toString('utf8'));
            job.status = job.result.error ? 'error' : 'done';
            job.error = job.result.error || null;
        } catch (e) {
            job.status = 'error';
            job.error = errTail.trim().split('\n').filter((l) => !l.startsWith('PROGRESS')).pop() || `the matcher exited ${code}`;
        }
        // Forgotten after a while, collected or not.
        setTimeout(() => matchJobs.delete(jobId), 30 * 60 * 1000);
    });
    res.json({ id: jobId });
}

process.on('exit', () => { matchJobs.forEach((j) => j.proc?.kill()); });

// ---- Pipeline ------------------------------------------------------------------------
//
// The compositor's Pipeline page (ui/Pipeline.js) talks to backend/utils/
// pipeline_server.py: the take runs, uploads, the queue. Forwarded as a
// stream, so a video upload is never held in memory here. The server is
// started the first time it is asked for, in its own session: the takes it
// runs outlive the dev server, and it stops itself once nothing is going.
// `?peek` asks without starting it (the editor's bar, checking for runs).

const PIPELINE_ROUTE = '/__compositor/pipeline';
const PIPELINE_PORT = Number(process.env.PIPELINE_PORT) || 8790;
const PIPELINE_SERVER = path.join(BACKEND, 'utils', 'pipeline_server.py');
const PIPELINE_LOG = path.join(BACKEND, 'vidtrack', 'work', '_runs', 'pipeline_server.log');

let pipelineStarting = null;

const pipelineUp = () => new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PIPELINE_PORT, path: '/health', timeout: 1000 }, (r) => {
        let body = '';
        r.on('data', (c) => { body += c; });
        r.on('end', () => resolve(r.statusCode === 200 && body.includes('pipeline-server')));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
});

function startPipeline() {
    if (pipelineStarting) return pipelineStarting;
    pipelineStarting = (async () => {
        if (await pipelineUp()) return true;
        if (!fs.existsSync(ROTO_PY)) throw new Error(`no Python at ${ROTO_PY}`);
        fs.mkdirSync(path.dirname(PIPELINE_LOG), { recursive: true });
        const log = fs.openSync(PIPELINE_LOG, 'a');
        const proc = spawn(ROTO_PY, [PIPELINE_SERVER, '--port', String(PIPELINE_PORT)], {
            cwd: path.dirname(PIPELINE_SERVER),
            stdio: ['ignore', log, log],
            env: { ...process.env, PYTHONUNBUFFERED: '1' },
            detached: true,
        });
        proc.unref();
        let exited = false;
        proc.on('exit', () => { exited = true; });
        for (let i = 0; i < 60; i++) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 150));
            // eslint-disable-next-line no-await-in-loop
            if (await pipelineUp()) return true;
            if (exited) break;
        }
        throw new Error(`the pipeline server did not start; see ${path.relative(process.cwd(), PIPELINE_LOG)}`);
    })();
    pipelineStarting.then(() => { pipelineStarting = null; }, () => { pipelineStarting = null; });
    return pipelineStarting;
}

async function pipelineProxy(req, res) {
    if (!isLocal(req)) { res.status(403).end(); return; }
    const peek = req.query && 'peek' in req.query;
    if (!(await pipelineUp())) {
        if (peek) { res.status(503).json({ error: 'not running' }); return; }
        try {
            await startPipeline();
        } catch (e) {
            res.status(502).json({ error: e.message });
            return;
        }
    }
    const headers = {};
    ['content-type', 'content-length', 'range'].forEach((h) => { if (req.headers[h] != null) headers[h] = req.headers[h]; });
    const up = http.request({
        host: '127.0.0.1', port: PIPELINE_PORT, method: req.method, path: req.url, headers,
    }, (r) => {
        res.status(r.statusCode);
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((h) => {
            if (r.headers[h] != null) res.set(h, r.headers[h]);
        });
        res.set('Cache-Control', 'no-store');
        r.pipe(res);
    });
    up.on('error', (e) => { if (!res.headersSent) res.status(502).json({ error: e.message }); else res.end(); });
    req.on('aborted', () => up.destroy());
    req.pipe(up);
}

module.exports = function compositorDevServer(app) {
    app.use(DISK_ROUTE, diskRoute);
    app.use(AUDIO_ROUTE, audioRoute);
    app.use(MATCH_ROUTE, matchRoute);
    app.use(PIPELINE_ROUTE, pipelineProxy);
    app.use(LOOKS_ROUTE, looksRoute);
    app.use(MESH_EDITS_ROUTE, meshEditsRoute);
    app.use(ROTO_ROUTE, rotoProxy);
    app.use(PROJECTS_ROUTE, projectsRoute);
    app.use('/__quadtree/presets', presetsRoute(path.join(__dirname, '..', 'quadtree-presets'), 'quadtree-preset'));
    app.use('/__manifolds/presets', presetsRoute(path.join(__dirname, '..', 'manifolds-presets'), 'manifolds-preset'));
    app.use('/__bulbs/presets', presetsRoute(path.join(__dirname, '..', 'bulbs-presets'), 'bulbs-preset'));
    app.use('/__fractalizer/presets', presetsRoute(path.join(__dirname, '..', 'fractalizer-presets'), 'fractalizer-preset'));
    // The compositor's glyph library: sets of bitmap glyphs (model/glyphLibrary.js).
    app.use('/__compositor/glyphs', presetsRoute(path.join(__dirname, '..', 'glyph-library'), 'glyph-set'));

    app.get(ROUTE, (req, res) => {
        if (!isLocal(req)) { res.status(403).end(); return; }
        res.set('Cache-Control', 'no-store');
        res.type('application/json').send(fs.readFileSync(LIBRARY, 'utf8'));
    });

    app.post(ROUTE, (req, res) => {
        if (!isLocal(req)) { res.status(403).end(); return; }
        let size = 0;
        const chunks = [];
        let failed = false;
        req.on('data', (c) => {
            size += c.length;
            if (size > MAX_BYTES) {
                failed = true;
                res.status(413).end();
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => {
            if (failed) return;
            let data;
            try {
                data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch (e) {
                res.status(400).json({ error: 'not JSON' });
                return;
            }
            if (!data || data.version !== 1 || !Array.isArray(data.assets)
                || !data.assets.every((a) => a && typeof a.id === 'string' && typeof a.file === 'string')) {
                res.status(400).json({ error: 'not an asset library' });
                return;
            }
            // Written beside and renamed over, so a crash mid-write can never
            // leave half a file for the build to choke on.
            const tmp = `${LIBRARY}.tmp`;
            // Corners stay one per line, so an edit is a one-line diff.
            const text = JSON.stringify(data, null, 2)
                .replace(/\[\s+(-?[\d.e+-]+(?:,\s+-?[\d.e+-]+){1,3})\s+\]/g, (m, inner) => `[${inner.split(/,\s+/).join(', ')}]`);
            fs.writeFileSync(tmp, `${text}\n`);
            fs.renameSync(tmp, LIBRARY);
            res.json({ ok: true, path: 'src/data/scanAssetLibrary.json' });
        });
    });
};
