// The scene the fractal tools (Bulbs, Fractalizer) draw into, as parameters
// in the compositor's own definition format (compositor/model/schema.js):
// { key, label, type, min, max, step, def, rebuilds, when }. A tool's panel
// is drawn from its groups plus these, and every parameter is one flat key
// with a plain value, so a compositor controller can drive any of them once
// a tool is placed there.
//
//   TRANSFORM_GROUP, SPIN_GROUP   where the tool's object sits and how it turns
//                                 (the same keys as Manifolds, and the compositor's)
//   STAGE_GROUPS                  frame, backdrop, environment, light, camera, post:
//                                 the tool's own; in the compositor they are the project's
//
// Plain data: no three, no React.

export const num = (key, label, min, max, step, def, extra = {}) => ({ key, label, type: 'number', min, max, step, def, ...extra });
export const bool = (key, label, def, extra = {}) => ({ key, label, type: 'bool', def, ...extra });
export const color = (key, label, def, extra = {}) => ({ key, label, type: 'color', def, ...extra });
export const select = (key, label, options, def, extra = {}) => ({ key, label, type: 'select', options, def, ...extra });
/** Free text (a font's name, say). Not linkable to a controller; the panel draws a text field. */
export const text = (key, label, def, extra = {}) => ({ key, label, type: 'text', def, ...extra });

export const defaultsOf = (groups) => Object.fromEntries(groups.flatMap((g) => g.params.map((d) => [d.key, d.def])));

export const TRANSFORM_GROUP = {
    title: 'Transform',
    collapsed: true,
    hint: 'Or drag it with the gizmo (G; W move, E turn, R scale).',
    params: [
        num('posX', 'Pos X', -10, 10, 0.005, 0),
        num('posY', 'Pos Y', -10, 10, 0.005, 0),
        num('posZ', 'Pos Z', -10, 10, 0.005, 0),
        num('rotX', 'Rot X', -180, 180, 0.5, 0),
        num('rotY', 'Rot Y', -180, 180, 0.5, 0),
        num('rotZ', 'Rot Z', -180, 180, 0.5, 0),
        num('scale', 'Scale', 0.01, 8, 0.01, 1),
    ],
};

export const SPIN_GROUP = {
    title: 'Spin',
    collapsed: true,
    hint: 'Degrees a second. 360 ÷ the loop length turns once a loop.',
    params: [
        num('spinX', 'About X (°/s)', -720, 720, 0.5, 0),
        num('spinY', 'About Y (°/s)', -720, 720, 0.5, 0),
        num('spinZ', 'About Z (°/s)', -720, 720, 0.5, 0),
    ],
};

export const ASPECTS = [['16:9', '16:9'], ['9:16', '9:16'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:4', '3:4'], ['21:9', '21:9']];

const isRoom = (p) => p.backdrop === 'room';
const isModel = (p) => p.backdrop === 'model';
const hasBackdrop = (p) => p.backdrop !== 'none';

export const STAGE_GROUPS = [
    {
        title: 'Frame',
        params: [
            select('aspect', 'Aspect', ASPECTS, '4:5'),
            num('outLong', 'Long side (px)', 256, 4096, 2, 1600),
            num('previewScale', 'Preview res', 0.25, 1, 0.05, 0.75),
            select('background', 'Behind', [['color', 'Colour'], ['env', 'Environment'], ['transparent', 'Nothing (PNG alpha)']], 'color'),
            color('bgColor', 'Colour', '#e9e8e4', { when: (p) => p.background === 'color' }),
            num('envBlur', 'Blur', 0, 1, 0.01, 0, { when: (p) => p.background === 'env' }),
        ],
    },
    {
        title: 'Backdrop',
        hint: 'A white room (with the monkey) that catches the light and the glow, a model of your own (centred on the origin), or nothing. Move it with the gizmo.',
        params: [
            select('backdrop', 'Backdrop', [['room', 'White room'], ['model', 'Your model'], ['none', 'None']], 'room'),
            color('roomColor', 'Walls', '#ebeae6', { when: isRoom }),
            num('roomRough', 'Matte', 0, 1, 0.01, 0.82, { when: isRoom }),
            num('roomSize', 'Size', 0.4, 4, 0.01, 1, { when: isRoom }),
            bool('monkey', 'The monkey', true, { when: isRoom }),
            select('modelLook', 'Look', [['own', 'Its own'], ['clay', 'White clay'], ['dark', 'Dark']], 'own', { when: isModel }),
            num('bdPosX', 'Move X', -50, 50, 0.01, 0, { when: hasBackdrop }),
            num('bdPosY', 'Move Y', -50, 50, 0.01, 0, { when: hasBackdrop }),
            num('bdPosZ', 'Move Z', -50, 50, 0.01, 0, { when: hasBackdrop }),
            num('bdRotY', 'Turn (°)', -180, 180, 0.5, 0, { when: hasBackdrop }),
            num('bdScale', 'Scale', 0.01, 50, 0.01, 1, { when: hasBackdrop }),
        ],
    },
    {
        title: 'Environment',
        hint: 'What everything reflects and is lit by. The backdrop is captured from where the object is (so the room, the glow on its walls and your model show in chrome and glass); an HDRI is any equirectangular .hdr, .exr or picture.',
        params: [
            select('env', 'Reflect', [['room', 'The backdrop'], ['studio', 'Studio'], ['sky', 'Sky'], ['hdri', 'HDRI / image']], 'room', { rebuilds: true }),
            num('envIntensity', 'Strength', 0, 4, 0.01, 1),
            num('envRotate', 'Turn (°)', 0, 360, 1, 0, { rebuilds: true, when: (p) => p.env !== 'room' }),
            num('envBands', 'Lights', 1, 24, 1, 6, { rebuilds: true, when: (p) => p.env === 'studio' }),
            color('envColorA', 'Sky', '#2f6fd6', { rebuilds: true, when: (p) => p.env === 'sky' }),
            color('envColorB', 'Horizon', '#f3f5f8', { rebuilds: true, when: (p) => p.env === 'sky' }),
        ],
    },
    {
        title: 'Light',
        hint: 'A key light (it casts the shadows), a soft fill, and the glow: emissive parts light the room with a few lights of their own (Glow spill).',
        params: [
            num('keyLight', 'Key', 0, 10, 0.01, 2),
            color('keyColor', 'Key colour', '#fff5e8'),
            num('keyYaw', 'Key from (°)', -180, 180, 1, 35),
            num('keyPitch', 'Key height (°)', 5, 90, 1, 55),
            bool('shadows', 'Shadows', true),
            num('keySoft', 'Shadow soft', 0, 8, 0.1, 2.5, { when: (p) => p.shadows }),
            num('fill', 'Fill', 0, 3, 0.01, 0.45),
            color('fillColor', 'Fill colour', '#e4ebff'),
            num('glowSpill', 'Glow spill', 0, 4, 0.01, 1),
        ],
    },
    {
        title: 'Camera',
        collapsed: true,
        params: [
            num('fov', 'Lens (° fov)', 5, 100, 0.5, 38),
            num('orbit', 'Orbit (°/s)', -180, 180, 0.5, 0),
        ],
    },
    {
        title: 'Post',
        hint: 'Bloom spreads whatever is brighter than the threshold (emission, glints); Fringe splits colour towards the frame’s edges, as a lens does.',
        params: [
            num('exposure', 'Exposure', -3, 3, 0.01, 0),
            select('toneMap', 'Tone map', [['aces', 'Filmic'], ['clip', 'Clip']], 'aces'),
            num('bloom', 'Bloom', 0, 3, 0.01, 0.5),
            num('bloomRadius', 'Bloom size', 0, 1, 0.01, 0.65, { when: (p) => p.bloom > 0 }),
            num('bloomThreshold', 'Threshold', 0, 8, 0.01, 1, { when: (p) => p.bloom > 0 }),
            num('fringe', 'Fringe', 0, 1, 0.01, 0),
            num('vignette', 'Vignette', 0, 1, 0.01, 0.12),
            num('grain', 'Grain', 0, 1, 0.01, 0),
        ],
    },
];

export const STAGE_DEFAULTS = defaultsOf(STAGE_GROUPS);
export const PLACE_DEFAULTS = defaultsOf([TRANSFORM_GROUP, SPIN_GROUP]);

/** Keys a look never changes (the frame and where the backdrop was put). */
export const STAGE_KEEPS = ['aspect', 'outLong', 'previewScale', 'bdPosX', 'bdPosY', 'bdPosZ', 'bdRotY', 'bdScale'];

/**
 * A cleaner for a tool's parameters: only the keys it knows, each a value of
 * its definition's type (an old or foreign file can't add junk).
 */
export function makeCleaner(groups) {
    const defs = new Map(groups.flatMap((g) => g.params).map((d) => [d.key, d]));
    const defaults = defaultsOf(groups);
    return (p) => {
        const out = { ...defaults };
        if (!p || typeof p !== 'object') return out;
        defs.forEach((d, key) => {
            const v = p[key];
            if (v === undefined || v === null) return;
            if (d.type === 'number' && Number.isFinite(Number(v))) out[key] = Number(v);
            else if (d.type === 'bool') out[key] = !!v;
            else if (d.type === 'color' && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) out[key] = v;
            else if (d.type === 'select' && d.options.some(([o]) => o === v)) out[key] = v;
            else if (d.type === 'text' && typeof v === 'string') out[key] = v.slice(0, 200);
        });
        return out;
    };
}

// ---- In the compositor ---------------------------------------------------------------
//
// A studio tool's object placed in the compositor takes the tool's object
// groups, less what only the tool's own room uses (its glow lights: the
// compositor's Emission does that there), and these reflections in place of
// the tool's environment: its own sky (the Manifolds skies), or the scene
// around it, captured from its middle every frame.

const MANIFOLD_SKIES = [['studio', 'Studio'], ['sky', 'Sky'], ['stripes', 'Bands'], ['room', 'Room']];
const sceneReflect = (p) => p.reflect === 'scene';

/** The reflections group, with what it reflects by default. */
export function reflectGroup(reflect = 'sky') {
    return {
        title: 'Reflections',
        hint: 'Its own sky, or the scene around it: the take’s scan and the 3D in front of the footage, captured from its middle every frame, with its sky wherever the scene has nothing.',
        params: [
            select('reflect', 'Reflect', [['sky', 'Its own sky'], ['scene', 'The scene (its Background, else its own sky, behind)']], reflect),
            num('reflectSize', 'Scene detail (px)', 32, 1024, 32, 256, { rebuilds: true, when: sceneReflect }),
            select('env', 'Sky', MANIFOLD_SKIES, 'studio', { rebuilds: true }),
            num('envRotate', 'Turn (°)', 0, 360, 1, 0, { rebuilds: true }),
            num('envTilt', 'Tilt (°)', -90, 90, 1, 0, { rebuilds: true }),
            num('envBands', 'Lights', 1, 24, 1, 6, { rebuilds: true, when: (p) => p.env === 'studio' || p.env === 'stripes' }),
            color('envColorA', 'Sky colour', '#2f6fd6', { rebuilds: true, when: (p) => p.env === 'sky' || p.env === 'stripes' }),
            color('envColorB', 'Horizon', '#f3f5f8', { rebuilds: true, when: (p) => p.env === 'sky' || p.env === 'stripes' }),
            num('envIntensity', 'Strength', 0, 4, 0.01, 1),
        ],
    };
}

/** A tool's object groups as the compositor shows them: `drop` keys left out, `relabel` { key: label }. */
export function compositorGroups(groups, { drop = [], relabel = {} } = {}) {
    return groups.map((g) => ({
        ...g,
        params: g.params.filter((d) => !drop.includes(d.key)).map((d) => (relabel[d.key] ? { ...d, label: relabel[d.key] } : d)),
    })).filter((g) => g.params.length);
}

/**
 * A tool preset's parameters as a compositor object's: its object keys (as
 * `defaults` has them), and its environment turned into reflections (the
 * backdrop it reflected becomes the scene; an HDRI, the studio).
 */
export function presetToCompositor(params, defaults) {
    const out = {};
    Object.keys(defaults).forEach((k) => { if (params[k] !== undefined) out[k] = params[k]; });
    out.reflect = params.env === 'room' ? 'scene' : 'sky';
    out.env = params.env === 'sky' ? 'sky' : 'studio';
    return out;
}

const PLACE_KEYS = new Set(Object.keys(PLACE_DEFAULTS));

/**
 * The other way: a compositor object's parameters as its tool's preset
 * (`clean`, the tool's cleanParams). Its look and its reflections (the scene
 * it reflected becomes the tool's backdrop); not where the compositor put it
 * or how it spins there. What the object has no say in (the tool's room,
 * lights, post and frame, and its place there) is `base`'s (the preset it
 * came from, or one it replaces), else the tool's defaults.
 */
export function compositorToPreset(objParams, clean, base = null) {
    const p = objParams || {};
    const out = { ...(base || {}) };
    Object.keys(p).forEach((k) => { if (!PLACE_KEYS.has(k)) out[k] = p[k]; });
    // An HDRI stays one while the object reflects its own sky (it came in as the studio).
    if (p.reflect === 'scene') out.env = 'room';
    else if (base?.env === 'hdri' && p.env !== 'sky') out.env = 'hdri';
    else out.env = p.env === 'sky' ? 'sky' : 'studio';
    return clean(out);
}
