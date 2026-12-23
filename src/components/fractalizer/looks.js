// Built-in looks: a starting point each, set over the defaults (the frame's
// size and where the backdrop was put are kept: studio/params STAGE_KEEPS).

export const LOOKS = [
    {
        id: 'growing-tree',
        name: 'Growing tree',
        note: 'A tree growing from the floor over the loop, bark to blossom by depth, a leaf at every tip.',
        set: {
            form: 'tree', levels: 7, grow: 7, growMotion: 'grow', growFrom: 0, branches: 3, spread: 32, leader: 0.4, gravity: 0.08,
            branchMode: 'tube', radius: 0.07, radiusDecay: 0.66, colorBy: 'depth', colorStops: 4,
            colorA: '#3d2a1e', colorB: '#7a4a2c', colorC: '#d98c5f', colorD: '#ffd9c2', roughness: 0.6,
            leafShape: 'icosa', leafStyle: 'solid', leafAt: 'tips', leafSize: 0.07, leafColorMode: 'scheme', leafMetal: 0, leafRough: 0.5,
            posY: -1.6, sway: 0.08, swayCycles: 1,
        },
    },
    {
        id: 'circuit-digits',
        name: 'Circuit digits',
        note: 'Axis-aligned traces stepping sideways, arrows down every line, a seven-segment number at every node, on paper.',
        set: {
            form: 'circuit', levels: 6, grow: 6, growMotion: 'swing', growFrom: 2, branches: 3, branchVar: 0.5, prune: 0.28, length: 0.75,
            lengthDecay: 0.86, lengthVar: 0.5, gnarl: 0.45, segments: 6, branchMode: 'line', lineWidth: 1.3, arrows: true, arrowSize: 0.06,
            colorBy: 'random', colorStops: 4, colorA: '#b8233a', colorB: '#7a6a1e', colorC: '#1f5c3d', colorD: '#2b2442', colorBias: 1,
            textOn: true, textContent: 'random', textMax: 60, textAt: 'nodes', glyphFont: 'segment', textSize: 0.2, textDepthScale: 0.6,
            textOffset: 0.08, textColorMode: 'scheme', backdrop: 'none', background: 'color', bgColor: '#f7f6f2', bloom: 0, vignette: 0,
            env: 'studio', posY: -0.2, scale: 0.66, rotY: 35, toneMap: 'clip',
        },
    },
    {
        id: 'blue-data',
        name: 'Blue data',
        note: 'Glowing traces on a 26-way grid, dot-matrix numbers ticking over and grids of dots at the tips, deep blue.',
        set: {
            form: 'circuit', snap: 'diagonals', levels: 5, grow: 5, branches: 3, branchVar: 0.6, prune: 0.2, length: 0.8, lengthDecay: 0.8,
            lengthVar: 0.5, gnarl: 0, branchMode: 'line', lineWidth: 0.9, colorBy: 'depth', colorStops: 3, colorA: '#7fe6ff',
            colorB: '#ffffff', colorC: '#ff7df0', emit: 0.35, roomGlow: 0, leafShape: 'dots', leafAt: 'ends', leafSize: 0.05,
            leafColorMode: 'fixed', leafColor: '#fff7d6', leafEmit: 0.5, textOn: true, textContent: 'ticker', textMax: 9, textRate: 3,
            textAt: 'nodes', glyphFont: 'pixel', textSize: 0.1, textColorMode: 'fixed', textColor: '#ffffff', textGlow: 0.4,
            backdrop: 'none', background: 'color', bgColor: '#0a2bb8', bloom: 0.6, bloomThreshold: 0.9, fringe: 0.35, grain: 0.25,
            vignette: 0.35, posY: -0.1, scale: 0.68, spinY: 11.25,
        },
    },
    {
        id: 'voxel-lattice',
        name: 'Voxel lattice',
        note: 'Branches as emissive voxels on a grid, scattered and broken, subtrees boxed two levels deep, in a grey room the voxels light.',
        set: {
            form: 'tree', levels: 6, grow: 6, growMotion: 'swing', branches: 3, spread: 40, radius: 0.12, radiusDecay: 0.7,
            branchMode: 'voxels', voxelSize: 0.06, voxelGap: 0.82, voxelSolid: true, scatter: 0.55, scatterRadius: 0.45, dropout: 0.22,
            colorBy: 'depth', colorStops: 3, colorA: '#1626d6', colorB: '#2f3cff', colorC: '#ff7a2f', colorJitter: 0.35, emit: 0.12,
            emitFlicker: 0.25, roomGlow: 0.6, metalness: 0, roughness: 0.55, boxOn: true, boxGroup: 'subtree', boxLevel: 2, boxNest: 2,
            boxStyle: 'wire', boxColorMode: 'fixed', boxColor: '#26272b', boxLabels: false, boxFill: 0.15, lineWidth: 1,
            roomColor: '#c9cacf', posY: -1.6, keyLight: 1.6, growFrom: 2,
        },
    },
    {
        id: 'neon-burst',
        name: 'Neon burst',
        note: 'Glowing tubes bursting every way from the middle, wire icosahedra at the tips, lighting a dark room.',
        set: {
            form: 'burst', rootBranches: 12, levels: 4, grow: 4, growMotion: 'swing', growFrom: 0.5, branches: 3, spread: 30, length: 0.75,
            lengthDecay: 0.72, curve: 0.5, gnarl: 0.15, branchMode: 'tube', radius: 0.035, radiusDecay: 0.7, colorBy: 'distance',
            colorStops: 3, colorA: '#00e5ff', colorB: '#7c4dff', colorC: '#ff2bd6', emit: 1.3, emitRamp: 0.5, roomGlow: 1.2,
            leafShape: 'icosa', leafStyle: 'wire', leafSize: 0.06, leafEmit: 1.2, lineWidth: 1.2, roomColor: '#2b2c30', keyLight: 0.5,
            fill: 0.05, bloom: 0.8, bloomThreshold: 1.1, sway: 0.12, scale: 0.85,
        },
    },
    {
        id: 'glass-coral',
        name: 'Glass coral',
        note: 'Branches of glass reaching up like coral, the room bent through them, chrome pearls at the ends.',
        set: {
            form: 'tree', levels: 6, grow: 6, branches: 3, spread: 28, gravity: 0.45, curve: 0.7, gnarl: 0.25, radius: 0.09,
            radiusDecay: 0.72, radiusMin: 0.012, radial: 10, segments: 12, branchMode: 'glass', ior: 1.45, dispersion: 0.07,
            refractDepth: 1, absorb: 0.9, colorBy: 'depth', colorStops: 3, colorA: '#d8f3ff', colorB: '#7fd0ff', colorC: '#ff8fd0',
            leafShape: 'sphere', leafAt: 'ends', leafSize: 0.06, leafColorMode: 'fixed', leafColor: '#e8ebef', leafMetal: 1,
            leafRough: 0.08, env: 'studio', roomColor: '#8c8f95', posY: -1.6, sway: 0.06,
        },
    },
    {
        id: 'lightning',
        name: 'Lightning',
        note: 'A bolt forking down through black, flickering as it strikes over the loop.',
        set: {
            form: 'lightning', levels: 9, grow: 9, growMotion: 'grow', growFrom: 0, branches: 2, prune: 0.4, length: 0.62,
            lengthDecay: 0.86, lengthVar: 0.6, spread: 38, gnarl: 0.7, gnarlFreq: 3, curve: 0.1, segments: 10, branchMode: 'line',
            lineWidth: 2, colorBy: 'depth', colorStops: 2, colorA: '#ffffff', colorB: '#8a6bff', emit: 5, emitFlicker: 0.6,
            flickerRate: 14, roomGlow: 0, backdrop: 'none', background: 'color', bgColor: '#05050a', bloom: 1.4, bloomThreshold: 0.8,
            bloomRadius: 0.8, posY: 2.4,
        },
    },
    {
        id: 'platonic-data',
        name: 'Platonic data',
        note: 'Wireframe branches tipped with every platonic solid, depth numbers beside them, the subtrees tracked with corners.',
        set: {
            form: 'burst', rootBranches: 6, levels: 4, grow: 4, growMotion: 'swing', growFrom: 1, branches: 3, spread: 36, length: 0.9,
            lengthDecay: 0.7, branchMode: 'wire', radius: 0.03, radial: 5, lineWidth: 0.8, colorBy: 'solid', colorA: '#1d1d1f',
            leafShape: 'mixed', leafStyle: 'both', leafAt: 'tips', leafSize: 0.1, leafColorMode: 'fixed', leafColor: '#ff5b2e',
            leafSpin: 45, textOn: true, textContent: 'depth', textAt: 'tips', glyphFont: 'mono', glyphWeight: 500, textSize: 0.09,
            textOffset: 0.17, textColorMode: 'fixed', textColor: '#1d1d1f', boxOn: true, boxGroup: 'subtree', boxLevel: 1, boxStyle: 'corners',
            boxColorMode: 'fixed', boxColor: '#1d1d1f', boxLabels: true, boxLabel: 'id', boxLinks: true, scale: 0.85,
        },
    },
];
