// Built-in looks: a starting point each, set over the defaults (the frame's
// size and where the backdrop was put are kept: studio/params STAGE_KEEPS).

export const LOOKS = [
    {
        id: 'chrome-bulb',
        name: 'Chrome bulb',
        note: 'The power-8 Mandelbulb in polished metal, reflecting the room it floats in.',
        set: {
            mode: 'mandelbulb', material: 'surface', colorMode: 'trap', colorA: '#2c3036', colorB: '#8d96a1', colorC: '#f0f1f3',
            metalness: 1, roughness: 0.2, ao: 0.85, phaseCycles: 0, powerWave: 0.6, powerCycles: 1, spinY: 11.25, bloomThreshold: 2,
        },
    },
    {
        id: 'liquid-glass',
        name: 'Liquid glass',
        note: 'Metaballs in glass: the room bent through them and split into colour at the edges.',
        set: {
            mode: 'metaballs', material: 'glass', colorMode: 'solid', ior: 1.45, dispersion: 0.08, refractDepth: 1.4, absorb: 0.5,
            tint: '#bfe3ff', balls: 8, ballSize: 0.42, ballSpread: 0.85, ballSmooth: 0.45, ballCycles: 1, bloom: 0.35,
            env: 'studio', roomColor: '#9a9ca1', roomRough: 0.6,
        },
    },
    {
        id: 'spiked-chrome',
        name: 'Spiked chrome',
        note: 'Liquid chrome with spikes pushed out of it, the spikes drifting through w.',
        set: {
            mode: 'metaballs', material: 'surface', colorMode: 'solid', colorA: '#dfe3ea', metalness: 1, roughness: 0.05, clearcoat: 0.4,
            balls: 6, ballSize: 0.44, ballSpread: 0.8, ballSmooth: 0.5, spikes: 0.5, spikeFreq: 3, spikeSharp: 3.5, spikeSpeed: 0.08, stepScale: 0.5,
        },
    },
    {
        id: 'bone-box',
        name: 'Bone box',
        note: 'A Mandelbox at scale −1.8, matte and deeply occluded, lit hard against black.',
        set: {
            mode: 'mandelbox', material: 'surface', colorMode: 'cavity', colorA: '#f2ede3', colorB: '#c8c0b1', colorC: '#4a4845',
            metalness: 0, roughness: 0.62, ao: 1, shadowSoft: 16, backdrop: 'none', background: 'color', bgColor: '#050505',
            env: 'studio', keyLight: 2.2, fill: 0.25, size: 0.95, detail: 0.0007, steps: 220, vignette: 0.3, bloom: 0, rotY: 30, rotX: 18,
        },
    },
    {
        id: 'thin-film',
        name: 'Thin-film blob',
        note: 'One noise blob drifting through its fourth dimension, its metal sheened like oil on water.',
        set: {
            mode: 'noise', noiseType: 'simplex', noiseShape: 'blob', material: 'surface', colorMode: 'solid', colorA: '#d9dee6',
            metalness: 1, roughness: 0.14, iridescence: 0.85, noiseScale: 1.3, noiseAmp: 0.6, octaves: 3, wMotion: 'swing', wSpeed: 0.18,
            stepScale: 0.7,
        },
    },
    {
        id: 'ember-julia',
        name: 'Ember Julia',
        note: 'A quaternion Julia glowing in its own colours in a dark room: its glow lights the walls.',
        set: {
            mode: 'julia', juliaKind: 'quat', material: 'surface', colorMode: 'trap', colorA: '#ffe2a0', colorB: '#ff5a1f', colorC: '#250812',
            colorScale: 1.4, metalness: 0.1, roughness: 0.5, emit: 0.55, emitPalette: true, cOrbit: 0.05, cCycles: 1,
            keyLight: 0.6, fill: 0.05, roomGlow: 2.5, bloom: 0.8, bloomThreshold: 0.9, roomColor: '#3b3a3c',
        },
    },
    {
        id: 'neon-sponge',
        name: 'Neon sponge',
        note: 'A Menger sponge turning between its folds, its cavities glowing blue.',
        set: {
            mode: 'ifs', ifsKind: 'menger', ifsScale: 3, ifsIters: 4, ifsRotY: 8, ifsCycles: 1, material: 'surface', colorMode: 'cavity',
            colorA: '#101218', colorB: '#2b6cff', colorC: '#a8f4ff', colorScale: 1.2, metalness: 0.6, roughness: 0.3, emitPalette: true,
            size: 0.95, keyLight: 0.8, fill: 0.06, bloom: 0.8, roomGlow: 1.6, roomColor: '#34363b', emit: 1, rotX: 20, rotY: 35,
        },
    },
    {
        id: 'glass-lattice',
        name: 'Glass lattice',
        note: 'A gyroid lattice cut to a sphere, in pink-tinted glass, flowing through itself.',
        set: {
            mode: 'gyroid', gyShape: 'sphere', gyScale: 6.5, gyThick: 0.1, gyCycles: 1, material: 'glass', colorMode: 'solid',
            ior: 1.5, dispersion: 0.1, absorb: 1.4, tint: '#ff9fd2', refractDepth: 1.2, env: 'studio', roomColor: '#8f9196',
        },
    },
];
