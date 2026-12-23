// Every Bulbs parameter, in the compositor's definition format (see
// studio/params.js). The panel is drawn from these groups; in the compositor
// a Bulb object will spread the same groups into its schema, so any of them
// (the noise's 4th dimension, the bulb's power, a Julia constant) can follow
// a controller.
//
//   OBJECT_GROUPS  the shape (its mode and that mode's own), deformation,
//                  material, glow and motion
//
// Motion is a pure function of (params, t): cycles are whole numbers per
// `loop`, so the preview and an export agree and loops are seamless (the
// noise's 4th dimension scrolling is the exception: it never repeats).
//
// Plain data: no three, no React.

import {
    num, bool, color, select, defaultsOf, makeCleaner, TRANSFORM_GROUP, SPIN_GROUP, STAGE_GROUPS, STAGE_DEFAULTS, PLACE_DEFAULTS,
    reflectGroup, compositorGroups, presetToCompositor, compositorToPreset,
} from '../studio/params';

export const MODES = [
    ['noise', 'Noise blobs'],
    ['metaballs', 'Metaballs'],
    ['mandelbulb', 'Mandelbulb'],
    ['julia', 'Julia'],
    ['mandelbox', 'Mandelbox'],
    ['ifs', 'Folded IFS'],
    ['gyroid', 'Gyroid'],
];
export const MODE_INDEX = Object.fromEntries(MODES.map(([id], i) => [id, i]));

const mode = (...m) => (p) => m.includes(p.mode);
const isGlass = (p) => p.material === 'glass';
const notGlass = (p) => p.material !== 'glass';
const usesColour = (p) => p.colorMode !== 'solid';

export const OBJECT_GROUPS = [
    {
        title: 'Shape',
        hint: 'Every shape is a distance field, ray-marched per pixel. Precision and Steps trade detail for speed; lower Step when a shape tears (displacement and spikes stretch the field).',
        params: [
            select('mode', 'Mode', MODES, 'mandelbulb', { rebuilds: true }),
            num('size', 'Size', 0.1, 4, 0.01, 1.2),
            num('seed', 'Seed', 0, 9999, 1, 7),
            num('detail', 'Precision', 0.0001, 0.01, 0.0001, 0.0012),
            num('steps', 'Steps', 24, 400, 1, 160),
            num('stepScale', 'Step', 0.1, 1, 0.01, 0.9),
        ],
    },
    {
        title: 'Noise',
        when: mode('noise'),
        hint: 'Fractal noise in four dimensions: the three of space and a fourth, w, that the shape moves through. Scroll it, swing it back and forth (seamless), or hold it and drive w yourself.',
        params: [
            select('noiseType', 'Noise', [['simplex', 'Perlin'], ['value', 'Random'], ['ridged', 'Ridged'], ['billow', 'Billow'], ['cells', 'Cells']], 'simplex', { rebuilds: true }),
            select('noiseShape', 'Shape', [['blob', 'One blob'], ['field', 'Islands']], 'blob', { rebuilds: true }),
            num('noiseScale', 'Frequency', 0.1, 8, 0.01, 1.4),
            num('noiseAmp', 'Amount', 0, 2, 0.01, 0.55),
            num('noiseRadius', 'Radius', 0.1, 1.5, 0.01, 0.75, { when: (p) => p.noiseShape === 'blob' }),
            num('noiseThreshold', 'Threshold', -1, 1, 0.01, 0.1, { when: (p) => p.noiseShape === 'field' }),
            num('octaves', 'Octaves', 1, 6, 1, 3),
            num('lacunarity', 'Lacunarity', 1.2, 3.5, 0.01, 2),
            num('gain', 'Gain', 0.1, 0.9, 0.01, 0.5),
            num('w', 'w', -100, 100, 0.01, 0),
            select('wMotion', 'w moves', [['scroll', 'Scroll'], ['swing', 'Swing'], ['still', 'Still']], 'scroll'),
            num('wSpeed', 'w speed (/s)', -4, 4, 0.01, 0.12, { when: (p) => p.wMotion !== 'still' }),
        ],
    },
    {
        title: 'Metaballs',
        when: mode('metaballs'),
        hint: 'Balls melting into each other on looping paths (whole cycles a loop).',
        params: [
            num('balls', 'Balls', 1, 16, 1, 7),
            num('ballSize', 'Size', 0.05, 1, 0.01, 0.42),
            num('ballSizeVar', 'Size var', 0, 1, 0.01, 0.5),
            num('ballSpread', 'Spread', 0, 1.5, 0.01, 0.8),
            num('ballSmooth', 'Melt', 0, 1, 0.01, 0.4),
            num('ballCycles', 'Cycles', 0, 8, 1, 1),
        ],
    },
    {
        title: 'Mandelbulb',
        when: mode('mandelbulb'),
        hint: 'z → zⁿ + c in spherical coordinates. Power 8 is the classic; the phases twist its petals. Waves and turns are whole cycles a loop.',
        params: [
            num('power', 'Power', 1, 16, 0.01, 8),
            num('iters', 'Iterations', 2, 24, 1, 8),
            num('phaseTheta', 'Phase θ', -3.1416, 3.1416, 0.001, 0),
            num('phasePhi', 'Phase φ', -3.1416, 3.1416, 0.001, 0),
            num('powerWave', 'Power wave', 0, 6, 0.01, 0),
            num('powerCycles', 'Wave cycles', 0, 8, 1, 1, { when: (p) => p.powerWave > 0 }),
            num('phaseCycles', 'Phase turns', -8, 8, 1, 0),
        ],
    },
    {
        title: 'Julia',
        when: mode('julia'),
        hint: 'A Julia set: the same iteration with a fixed constant c. Quaternion Julias are 4D (a 3D slice of one, at Slice); a bulb Julia is the Mandelbulb’s. c can circle (seamless).',
        params: [
            select('juliaKind', 'Kind', [['quat', 'Quaternion'], ['bulb', 'Bulb']], 'quat', { rebuilds: true }),
            num('cx', 'c x', -1.5, 1.5, 0.001, -0.291),
            num('cy', 'c y', -1.5, 1.5, 0.001, -0.399),
            num('cz', 'c z', -1.5, 1.5, 0.001, 0.339),
            num('cw', 'c w', -1.5, 1.5, 0.001, 0.437, { when: (p) => p.juliaKind === 'quat' }),
            num('slice', 'Slice', -1.5, 1.5, 0.001, 0, { when: (p) => p.juliaKind === 'quat' }),
            num('juliaPower', 'Power', 2, 16, 0.01, 8, { when: (p) => p.juliaKind === 'bulb' }),
            num('juliaIters', 'Iterations', 2, 24, 1, 11),
            num('cOrbit', 'c circles', 0, 0.5, 0.001, 0.04),
            num('cCycles', 'Circle cycles', 0, 8, 1, 1, { when: (p) => p.cOrbit > 0 }),
        ],
    },
    {
        title: 'Mandelbox',
        when: mode('mandelbox'),
        hint: 'Box folds and sphere folds, scaled. Negative scales grow bone and coral; positive ones architecture. Zoom fits it to the size.',
        params: [
            num('boxScale', 'Scale', -3, 3, 0.001, -1.8),
            num('boxMinR', 'Inner radius', 0, 1, 0.001, 0.5),
            num('boxFixR', 'Outer radius', 0.2, 2, 0.001, 1),
            num('boxFold', 'Fold', 0.2, 2, 0.001, 1),
            num('boxIters', 'Iterations', 2, 24, 1, 12),
            num('boxZoom', 'Zoom', 0.1, 4, 0.01, 1),
            num('boxWave', 'Scale wave', 0, 1, 0.001, 0),
            num('boxCycles', 'Wave cycles', 0, 8, 1, 1, { when: (p) => p.boxWave > 0 }),
        ],
    },
    {
        title: 'Folded IFS',
        when: mode('ifs'),
        hint: 'A shape folded into itself again and again (kaleidoscopic IFS), turned a little between folds. Turns are whole cycles a loop.',
        params: [
            select('ifsKind', 'Fold', [['menger', 'Menger'], ['sierpinski', 'Sierpiński'], ['octa', 'Octahedral']], 'menger', { rebuilds: true }),
            num('ifsScale', 'Scale', 1.2, 4, 0.001, 3),
            num('ifsOffset', 'Offset', 0, 2, 0.001, 1),
            num('ifsIters', 'Iterations', 1, 12, 1, 5),
            num('ifsRotX', 'Turn X (°)', -180, 180, 0.1, 0),
            num('ifsRotY', 'Turn Y (°)', -180, 180, 0.1, 0),
            num('ifsRotZ', 'Turn Z (°)', -180, 180, 0.1, 0),
            num('ifsCycles', 'Turn cycles', -8, 8, 1, 0),
        ],
    },
    {
        title: 'Gyroid',
        when: mode('gyroid'),
        hint: 'A triply periodic minimal surface (a lattice) cut to a sphere, a box or a blob. Flow slides it through itself, whole cycles a loop.',
        params: [
            select('gyShape', 'Cut to', [['sphere', 'Sphere'], ['box', 'Box'], ['blob', 'Blob']], 'sphere'),
            num('gyScale', 'Cells', 1, 30, 0.01, 7),
            num('gyThick', 'Thickness', 0.005, 0.6, 0.001, 0.09),
            num('gyShell', 'Shell', 0, 0.3, 0.001, 0),
            num('gyCycles', 'Flow cycles', -8, 8, 1, 1),
        ],
    },
    {
        title: 'Deform',
        collapsed: true,
        hint: 'On every mode: twisted about its up, bent, its surface pushed by noise (moving through w), spikes pushed out from the middle.',
        params: [
            num('twist', 'Twist', -3, 3, 0.001, 0),
            num('bend', 'Bend', -2, 2, 0.001, 0),
            num('disp', 'Displace', 0, 0.5, 0.001, 0),
            num('dispScale', 'Displace freq', 0.2, 16, 0.01, 3, { when: (p) => p.disp > 0 }),
            num('dispSpeed', 'Displace w /s', -4, 4, 0.01, 0.2, { when: (p) => p.disp > 0 }),
            num('spikes', 'Spikes', 0, 1, 0.001, 0),
            num('spikeFreq', 'Spike count', 0.5, 16, 0.01, 4, { when: (p) => p.spikes > 0 }),
            num('spikeSharp', 'Sharpness', 1, 24, 0.1, 6, { when: (p) => p.spikes > 0 }),
            num('spikeSpeed', 'Spike w /s', -4, 4, 0.01, 0.1, { when: (p) => p.spikes > 0 }),
        ],
    },
    {
        title: 'Material',
        hint: 'Surface: lit, metal to matte, with clearcoat and a thin-film sheen. Liquid glass: bent light (refraction through the whole shape), split into colour (fringe), tinted the deeper it goes. Emissive: light of its own, which the room catches.',
        params: [
            select('material', 'Material', [['surface', 'Surface'], ['glass', 'Liquid glass'], ['emissive', 'Emissive']], 'surface', { rebuilds: true }),
            select('colorMode', 'Colour', [['solid', 'Solid'], ['trap', 'Orbit trap'], ['height', 'Height'], ['cavity', 'Cavity'], ['normal', 'Normals']], 'trap'),
            color('colorA', 'Colour A', '#e8e4dc'),
            color('colorB', 'Colour B', '#8f99a8', { when: usesColour }),
            color('colorC', 'Colour C', '#2b2f36', { when: usesColour }),
            num('colorScale', 'Spread', 0.1, 8, 0.01, 1, { when: usesColour }),
            num('colorShift', 'Shift', -1, 1, 0.001, 0, { when: usesColour }),
            num('colorCycles', 'Shift cycles', -8, 8, 1, 0, { when: usesColour }),
            num('metalness', 'Metal', 0, 1, 0.01, 0.2, { when: notGlass }),
            num('roughness', 'Roughness', 0, 1, 0.01, 0.35, { when: notGlass }),
            num('clearcoat', 'Clearcoat', 0, 1, 0.01, 0, { when: notGlass }),
            num('iridescence', 'Thin film', 0, 1, 0.01, 0),
            num('ior', 'IOR', 1, 2.4, 0.001, 1.45, { when: isGlass }),
            num('dispersion', 'Fringe', 0, 0.3, 0.001, 0.04, { when: isGlass }),
            num('refractDepth', 'Bend depth', 0, 4, 0.01, 1.2, { when: isGlass }),
            num('absorb', 'Depth tint', 0, 8, 0.01, 0.6, { when: isGlass }),
            color('tint', 'Tint', '#bfe6ff', { when: isGlass }),
            num('frost', 'Frost', 0, 1, 0.01, 0, { when: isGlass }),
            num('emit', 'Glow', 0, 20, 0.01, 0),
            color('emitColor', 'Glow colour', '#ff9a3c', { when: (p) => p.emit > 0 && p.colorMode === 'solid' }),
            bool('emitPalette', 'Glow in its colours', true, { when: (p) => p.emit > 0 && p.colorMode !== 'solid' }),
            num('reflections', 'Reflections', 0, 4, 0.01, 1),
        ],
    },
    {
        title: 'Light & glow',
        collapsed: true,
        hint: 'Ambient occlusion and its own soft shadows (marched through the field), a halo around it, its shadow on the room, and how much its glow lights the room.',
        params: [
            num('ao', 'Occlusion', 0, 1, 0.01, 0.7),
            bool('selfShadow', 'Self-shadow', true),
            num('shadowSoft', 'Softness', 1, 64, 0.1, 10, { when: (p) => p.selfShadow }),
            num('halo', 'Halo', 0, 2, 0.001, 0),
            color('haloColor', 'Halo colour', '#7fc4ff', { when: (p) => p.halo > 0 }),
            num('haloFalloff', 'Halo falloff', 1, 60, 0.1, 14, { when: (p) => p.halo > 0 }),
            bool('castShadow', 'Shadow on the room', true),
            num('roomGlow', 'Lights the room', 0, 10, 0.01, 1),
        ],
    },
    {
        title: 'Motion',
        params: [
            num('loop', 'Loop (s)', 0.5, 60, 0.5, 8),
        ],
    },
];

export const OBJECT_DEFAULTS = defaultsOf(OBJECT_GROUPS);
export const DEFAULTS = { ...OBJECT_DEFAULTS, ...PLACE_DEFAULTS, ...STAGE_DEFAULTS };
export const cleanParams = makeCleaner([...OBJECT_GROUPS, TRANSFORM_GROUP, SPIN_GROUP, ...STAGE_GROUPS]);

// ---- In the compositor -----------------------------------------------------------------

/** A Bulb's groups in the compositor (its glow lights the scene through Emission there). */
export const COMPOSITOR_GROUPS = [
    ...compositorGroups(OBJECT_GROUPS, { drop: ['roomGlow'], relabel: { castShadow: 'Casts a shadow' } }),
    reflectGroup('scene'),
];
// (Its glow's strength on the scene is the Emission group's there: the room's own setting stays at 1.)
export const COMPOSITOR_DEFAULTS = { ...defaultsOf(COMPOSITOR_GROUPS), roomGlow: 1 };

/** A Bulbs preset's parameters as a compositor Bulb's. */
export const presetToObjectParams = (params) => presetToCompositor(cleanParams(params), COMPOSITOR_DEFAULTS);
/** A compositor Bulb's parameters as a Bulbs preset's (to save or download from there). */
export const objectToPresetParams = (params, base = null) => compositorToPreset(params, cleanParams, base);
