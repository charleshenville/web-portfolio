// Every Fractalizer parameter, in the compositor's definition format (see
// studio/params.js). The panel is drawn from these groups; in the compositor
// a Fractal tree object will spread the same groups into its schema, so any
// of them can follow a controller: `grow` (the depth it has grown to, any
// fraction) is the one made for that, the tree evolving as it changes.
//
//   OBJECT_GROUPS   the tree (its structure), how it grows and moves, its
//                   branches' look and texture, colour, leaves, text and boxes
//
// Changing a parameter marked `rebuilds` regenerates the tree (a few ms);
// everything else, growth included, is drawn from what is built.
//
// Plain data: no three, no React.

import {
    num, bool, color, select, text, defaultsOf, makeCleaner, TRANSFORM_GROUP, SPIN_GROUP, STAGE_GROUPS, STAGE_DEFAULTS, PLACE_DEFAULTS,
    reflectGroup, compositorGroups, presetToCompositor, compositorToPreset,
} from '../studio/params';
import { GLYPH_FONTS, GLYPH_WEIGHTS } from '../quadtree/fonts';

export const FORMS = [['tree', 'Tree'], ['burst', 'Burst'], ['circuit', 'Circuit'], ['lightning', 'Lightning']];
export const BRANCH_MODES = [['tube', 'Solid'], ['wire', 'Wireframe'], ['line', 'Lines'], ['glass', 'Glass'], ['voxels', 'Voxels'], ['none', 'None']];
export const LEAF_SHAPES = [
    ['none', 'None'], ['tetra', 'Tetrahedron'], ['cube', 'Cube'], ['octa', 'Octahedron'], ['dodeca', 'Dodecahedron'], ['icosa', 'Icosahedron'],
    ['mixed', 'Mixed platonics'], ['sphere', 'Sphere'], ['dots', 'Dot grid'], ['blossom', 'Blossom'],
];
export const LEAF_STYLES = [['solid', 'Solid'], ['wire', 'Wire'], ['both', 'Solid + wire'], ['glass', 'Glass'], ['glasswire', 'Glass + wire']];
export const FONTS = [['segment', 'Seven-segment'], ['pixel', 'Dot matrix'], ...GLYPH_FONTS.map(([id, label]) => [id, label])];
const SITES = [['tips', 'Growing tips'], ['ends', 'Ends'], ['nodes', 'Every node']];
const SCHEME = [['scheme', 'The colour scheme'], ['fixed', 'One colour']];

const mode = (...m) => (p) => m.includes(p.branchMode);
const leaves = (p) => p.leafShape !== 'none';
const blossom = (p) => p.leafShape === 'blossom';
/** Blossoms on voxel branches are voxels too (built with the branches): the leaf styles don't apply. */
export const voxelBlossom = (p) => p.leafShape === 'blossom' && p.branchMode === 'voxels';
const meshLeaves = (p) => leaves(p) && !voxelBlossom(p);
const leafHas = (...st) => (p) => meshLeaves(p) && st.includes(p.leafStyle);
const glassVoxels = (p) => p.branchMode === 'voxels' && p.voxelLook === 'glass';
const glassy = (p) => p.branchMode === 'glass' || glassVoxels(p) || leafHas('glass', 'glasswire')(p);
const texting = (p) => !!p.textOn;
const boxing = (p) => !!p.boxOn;
const labelling = (p) => !!p.boxOn && p.boxLabels !== false;
export const TEXT_TOKENS = '{random} {tick} {depth} {index} {dist} {children} {x} {y} {z}';
export const BOX_TOKENS = '{id} {depth} {nodes} {w} {h} {d} {x} {y} {z} {vol} {net} {rnd}';
const stops = (n) => (p) => p.colorBy !== 'solid' && p.colorStops >= n;

export const OBJECT_GROUPS = [
    {
        title: 'Tree',
        hint: 'Grown from the start node (the object’s position: move it with the gizmo). Every branch is random from the seed and its own path, so more levels keep the branches already there. Organic scales all the randomness: 0 is a perfectly regular fractal.',
        params: [
            select('form', 'Form', FORMS, 'tree', { rebuilds: true }),
            num('seed', 'Seed', 0, 9999, 1, 7, { rebuilds: true }),
            num('levels', 'Levels', 1, 12, 1, 6, { rebuilds: true }),
            num('branches', 'Branches', 1, 8, 1, 3, { rebuilds: true }),
            num('branchVar', 'Branch var', 0, 1, 0.01, 0.3, { rebuilds: true }),
            num('rootBranches', 'From the root', 1, 48, 1, 10, { rebuilds: true, when: (p) => p.form === 'burst' }),
            num('prune', 'Prune', 0, 0.9, 0.01, 0.08, { rebuilds: true }),
            num('leader', 'Leader', 0, 1, 0.01, 0.35, { rebuilds: true, when: (p) => p.form !== 'burst' }),
            num('length', 'Length', 0.02, 3, 0.001, 0.85, { rebuilds: true }),
            num('lengthDecay', 'Length decay', 0.3, 1.2, 0.001, 0.74, { rebuilds: true }),
            num('lengthVar', 'Length var', 0, 1, 0.01, 0.25, { rebuilds: true }),
            num('spread', 'Spread (°)', 0, 180, 0.1, 34, { rebuilds: true }),
            num('spreadVar', 'Spread var', 0, 1, 0.01, 0.3, { rebuilds: true }),
            num('twist', 'Twist (°)', 0, 360, 0.1, 137.5, { rebuilds: true }),
            num('gravity', 'Gravity', -1, 1, 0.01, 0.1, { rebuilds: true }),
            num('curve', 'Curviness', 0, 1, 0.01, 0.35, { rebuilds: true }),
            num('gnarl', 'Gnarl', 0, 1, 0.01, 0.12, { rebuilds: true }),
            num('gnarlFreq', 'Gnarl freq', 0.5, 8, 0.01, 2, { rebuilds: true, when: (p) => p.gnarl > 0 }),
            num('organic', 'Organic', 0, 1, 0.01, 0.6, { rebuilds: true }),
            select('snap', 'Directions', [['free', 'Free'], ['axes', 'Axes'], ['diagonals', 'Axes & diagonals']], 'free', { rebuilds: true }),
            num('maxNodes', 'Most nodes', 50, 30000, 1, 6000, { rebuilds: true }),
        ],
    },
    {
        title: 'Growth',
        hint: 'Max depth is how far it has grown, any fraction of a level: each branch grows over one level. Leave it still and link it to a controller (in the compositor), or let it grow or swing over the loop.',
        params: [
            num('grow', 'Max depth', 0, 12, 0.001, 6),
            select('growMotion', 'Over the loop', [['still', 'Still'], ['grow', 'Grow'], ['swing', 'Swing']], 'still'),
            num('growFrom', 'From depth', 0, 12, 0.01, 0, { when: (p) => p.growMotion !== 'still' }),
            num('growCycles', 'Cycles', 1, 8, 1, 1, { when: (p) => p.growMotion !== 'still' }),
            num('growTip', 'Tip taper', 0, 1, 0.01, 0.25),
        ],
    },
    {
        title: 'Branches',
        hint: 'Solid tubes, their wireframe, lines of a fixed width (in output pixels), glass, or voxels on a grid (solid or glass; emissive, they light the room). Arrows point down the lines.',
        params: [
            select('branchMode', 'Branches', BRANCH_MODES, 'tube', { rebuilds: true }),
            num('radius', 'Thickness', 0.002, 0.4, 0.001, 0.05, { rebuilds: true }),
            num('radiusDecay', 'Thinning', 0.3, 1, 0.001, 0.68, { rebuilds: true }),
            num('radiusMin', 'Thinnest', 0, 0.05, 0.0005, 0.004, { rebuilds: true }),
            num('segments', 'Detail', 2, 32, 1, 8, { rebuilds: true }),
            num('radial', 'Sides', 3, 16, 1, 6, { rebuilds: true, when: mode('tube', 'wire', 'glass') }),
            num('lineWidth', 'Line width (px)', 0.25, 12, 0.05, 1.5, { when: (p) => ['wire', 'line'].includes(p.branchMode) || p.boxOn || leafHas('wire', 'both', 'glasswire')(p) }),
            bool('arrows', 'Arrows', false, { rebuilds: true, when: mode('line', 'wire') }),
            num('arrowSize', 'Arrow size', 0.01, 0.5, 0.001, 0.06, { rebuilds: true, when: (p) => p.arrows && ['line', 'wire'].includes(p.branchMode) }),
            select('voxelLook', 'Voxels are', [['solid', 'Solid'], ['glass', 'Glass']], 'solid', { when: mode('voxels') }),
            num('metalness', 'Metal', 0, 1, 0.01, 0.1, { when: (p) => p.branchMode === 'tube' || (p.branchMode === 'voxels' && !glassVoxels(p)) }),
            num('roughness', 'Roughness', 0, 1, 0.01, 0.45, { when: (p) => p.branchMode === 'tube' || (p.branchMode === 'voxels' && !glassVoxels(p)) }),
            num('clearcoat', 'Clearcoat', 0, 1, 0.01, 0, { when: (p) => p.branchMode === 'tube' || (p.branchMode === 'voxels' && !glassVoxels(p)) }),
            num('opacity', 'Opacity', 0, 1, 0.01, 1, { when: (p) => ['tube', 'wire', 'line'].includes(p.branchMode) || (p.branchMode === 'voxels' && !glassVoxels(p)) }),
            num('ior', 'IOR', 1, 2.4, 0.001, 1.5, { when: glassy }),
            num('dispersion', 'Fringe', 0, 0.3, 0.001, 0.05, { when: glassy }),
            num('refractDepth', 'Bend', 0, 2, 0.01, 0.4, { when: glassy }),
            num('frost', 'Frost', 0, 1, 0.01, 0, { when: glassy }),
            num('absorb', 'Tint amount', 0, 1, 0.01, 0.4, { when: glassy }),
            num('voxelSize', 'Voxel size', 0.005, 0.5, 0.001, 0.05, { rebuilds: true, when: mode('voxels') }),
            num('voxelGap', 'Voxel fill', 0.2, 1, 0.01, 0.86, { when: mode('voxels') }),
            bool('voxelSolid', 'Fill the thickness', true, { rebuilds: true, when: mode('voxels') }),
            bool('voxelQuant', 'Sway on the grid', true, { when: mode('voxels') }),
        ],
    },
    {
        title: 'Texture',
        collapsed: true,
        hint: 'Randomness in the branches themselves: bumpy tubes, jagged lines, voxels scattered off the branches and missing from them.',
        params: [
            num('roughen', 'Bumps', 0, 1, 0.01, 0, { rebuilds: true, when: mode('tube', 'wire', 'glass') }),
            num('roughenFreq', 'Bump freq', 0.5, 40, 0.1, 8, { rebuilds: true, when: (p) => p.roughen > 0 }),
            num('jitter', 'Jagged', 0, 1, 0.01, 0, { rebuilds: true, when: mode('line', 'wire') }),
            num('scatter', 'Scatter', 0, 1, 0.01, 0, { rebuilds: true, when: mode('voxels') }),
            num('scatterRadius', 'Scatter reach', 0, 2, 0.01, 0.3, { rebuilds: true, when: (p) => p.branchMode === 'voxels' && p.scatter > 0 }),
            num('dropout', 'Missing', 0, 0.95, 0.01, 0, { rebuilds: true, when: mode('voxels') }),
        ],
    },
    {
        title: 'Colour',
        hint: 'A scheme of up to four colours laid along the tree: by depth (levels from the root), by distance travelled from the root, by height, or at random per branch. Flow moves the scheme along it (whole cycles a loop). The glow is the scheme’s colours.',
        params: [
            select('colorBy', 'Colour by', [['depth', 'Depth'], ['distance', 'Distance'], ['height', 'Height'], ['random', 'Random'], ['solid', 'One colour']], 'depth'),
            num('colorStops', 'Colours', 2, 4, 1, 3, { when: (p) => p.colorBy !== 'solid' }),
            color('colorA', 'Root', '#3d2b1f'),
            color('colorB', 'Colour 2', '#c2724a', { when: stops(2) }),
            color('colorC', 'Colour 3', '#f2d16b', { when: stops(3) }),
            color('colorD', 'Colour 4', '#ffffff', { when: stops(4) }),
            num('colorBias', 'Bias', 0.2, 4, 0.01, 1, { when: (p) => p.colorBy !== 'solid' }),
            num('colorJitter', 'Jitter', 0, 1, 0.01, 0, { when: (p) => p.colorBy !== 'solid' }),
            num('colorCycles', 'Flow cycles', -8, 8, 1, 0, { when: (p) => p.colorBy !== 'solid' }),
            num('emit', 'Glow', 0, 20, 0.01, 0),
            num('emitRamp', 'Glow to tips', -1, 1, 0.01, 0, { when: (p) => p.emit > 0 }),
            num('emitFlicker', 'Flicker', 0, 1, 0.01, 0, { when: (p) => p.emit > 0 }),
            num('flickerRate', 'Flicker rate', 0.5, 30, 0.1, 8, { when: (p) => p.emit > 0 && p.emitFlicker > 0 }),
            num('roomGlow', 'Lights the room', 0, 10, 0.01, 1, { when: (p) => p.emit > 0 }),
            num('glowLights', 'Glow lights', 1, 6, 1, 4, { when: (p) => p.emit > 0 }),
        ],
    },
    {
        title: 'Leaves',
        hint: 'A platonic solid (or a sphere, a grid of dots, or a blossom) at each growing tip, each end, or every node: solid, wire, glass, or glass with a wire. A wire can glow on its own, and what glows lights the room and the tree. A blossom opens out of its branch as the branch finishes growing (on voxel branches it is voxels, on their grid).',
        params: [
            select('leafShape', 'Shape', LEAF_SHAPES, 'none'),
            select('leafStyle', 'Style', LEAF_STYLES, 'solid', { when: meshLeaves }),
            select('leafAt', 'At', SITES, 'tips', { when: leaves }),
            num('leafSize', 'Size', 0.005, 1, 0.001, 0.09, { when: leaves }),
            num('leafSizeVar', 'Size var', 0, 1, 0.01, 0.3, { when: leaves }),
            num('leafDepthScale', 'Bigger at root', -1, 1, 0.01, 0, { when: leaves }),
            num('leafSpin', 'Spin (°/s)', -360, 360, 0.5, 30, { when: meshLeaves }),
            select('leafColorMode', 'Colour', SCHEME, 'scheme', { when: (p) => meshLeaves(p) && !blossom(p) }),
            color('leafColor', 'Leaf colour', '#ffffff', { when: (p) => meshLeaves(p) && !blossom(p) && p.leafColorMode === 'fixed' }),
            num('leafEmit', 'Glow', 0, 20, 0.01, 0, { when: leafHas('solid', 'wire', 'both') }),
            num('leafMetal', 'Metal', 0, 1, 0.01, 0.3, { when: leafHas('solid', 'both') }),
            num('leafRough', 'Roughness', 0, 1, 0.01, 0.35, { when: leafHas('solid', 'both') }),
            select('leafWireColorMode', 'Wire colour', [['dark', 'The leaf’s, darker'], ['leaf', 'The leaf’s'], ['fixed', 'One colour']], 'dark', { when: leafHas('both', 'glasswire') }),
            color('leafWireColor', 'Wire', '#ffffff', { when: (p) => leafHas('both', 'glasswire')(p) && p.leafWireColorMode === 'fixed' }),
            num('leafWireGlow', 'Wire glow', 0, 20, 0.01, 0, { when: leafHas('both', 'glasswire') }),
            num('leafLight', 'Lights the room', 0, 10, 0.01, 1, { when: (p) => meshLeaves(p) && ((p.leafEmit > 0 && p.leafStyle !== 'glass' && p.leafStyle !== 'glasswire') || (p.leafWireGlow > 0 && ['both', 'glasswire'].includes(p.leafStyle))) }),
        ],
    },
    {
        title: 'Blossom',
        hint: 'Petals in rings about the end of each branch, riding it as it grows: a closed bud opening to a blossom as the whole tree grows (Max depth over its levels, from From to To), or as each branch finishes (over Opens over, in levels). Open is how far they fall back from the branch’s line when fully open (0° closed, 90° flat); Curl bends them along, Cup across. Their own colour (blended to the tip colour along each petal) and a middle of its own, as voxels too on voxel branches.',
        when: blossom,
        params: [
            num('petals', 'Petals', 2, 24, 1, 6),
            num('petalRings', 'Rings', 1, 4, 1, 2),
            num('petalLength', 'Length', 0.2, 3, 0.01, 1),
            num('petalWidth', 'Width', 0.05, 1.5, 0.01, 0.5),
            num('petalOpen', 'Open (°)', 0, 150, 0.5, 70),
            num('petalCurl', 'Curl', -1, 1, 0.01, 0.35),
            num('petalCup', 'Cup', 0, 1, 0.01, 0.35),
            num('petalTwist', 'Twist (°)', -90, 90, 0.5, 0),
            select('bloomBy', 'Opens with', [['tree', 'The tree’s growth'], ['branch', 'Its branch finishing']], 'tree'),
            num('bloomFrom', 'From (of the growth)', 0, 1, 0.01, 0, { when: (p) => p.bloomBy !== 'branch' }),
            num('bloomTo', 'To (of the growth)', 0, 1, 0.01, 1, { when: (p) => p.bloomBy !== 'branch' }),
            num('bloomTime', 'Opens over', 0.05, 2, 0.01, 0.6, { when: (p) => p.bloomBy === 'branch' }),
            num('budSize', 'Bud size', 0.1, 1, 0.01, 0.35),
            select('petalColorMode', 'Petals', [['fixed', 'Their own colour'], ['scheme', 'The colour scheme']], 'fixed'),
            color('petalColor', 'Petal colour', '#f6b8d0', { when: (p) => p.petalColorMode !== 'scheme' }),
            color('petalTip', 'Tip colour', '#ffffff'),
            num('petalTipMix', 'Tip blend', 0, 1, 0.01, 0.5),
            num('blossomCentre', 'Centre', 0, 1, 0.01, 0.3),
            color('blossomCentreColor', 'Centre colour', '#ffd34d', { when: (p) => p.blossomCentre > 0 }),
        ],
    },
    {
        title: 'Text',
        hint: 'A number at each site: random (fixed, or ticking over), its depth (how many branches it took to get there), its index, its distance from the root, how many children it has, or your own template. Facing the camera, or set in the scene like a sign. Offsets move it across, up and out (towards the camera, or out of the sign).',
        params: [
            bool('textOn', 'On', false),
            select('textContent', 'Shows', [['random', 'Random number'], ['ticker', 'Ticking number'], ['depth', 'Depth'], ['index', 'Index'], ['distance', 'Distance'], ['children', 'Children'], ['custom', 'Template…']], 'random', { when: texting }),
            text('textTemplate', 'Template', 'D{depth} #{index}', { when: (p) => texting(p) && p.textContent === 'custom', placeholder: TEXT_TOKENS }),
            num('textMax', 'Up to', 1, 99999, 1, 99, { when: (p) => texting(p) && (['random', 'ticker'].includes(p.textContent) || p.textContent === 'custom') }),
            num('textRate', 'Ticks /s', 0.1, 30, 0.1, 4, { when: (p) => texting(p) && (p.textContent === 'ticker' || p.textContent === 'custom') }),
            num('textDecimals', 'Decimals', 0, 4, 1, 2, { when: (p) => texting(p) && (p.textContent === 'distance' || p.textContent === 'custom') }),
            select('textAt', 'At', SITES, 'tips', { when: texting }),
            select('glyphFont', 'Font', FONTS, 'segment', { when: texting }),
            text('glyphFontCustom', 'Font name', '', { when: (p) => texting(p) && p.glyphFont === 'custom' }),
            select('glyphWeight', 'Weight', GLYPH_WEIGHTS.map((w) => [w, String(w)]), 400, { when: (p) => texting(p) && !['segment', 'pixel'].includes(p.glyphFont) }),
            bool('glyphItalic', 'Italic', false, { when: (p) => texting(p) && !['segment', 'pixel'].includes(p.glyphFont) }),
            num('textSize', 'Size', 0.01, 1, 0.001, 0.12, { when: texting }),
            num('textDepthScale', 'Bigger at root', -1, 1, 0.01, 0, { when: texting }),
            num('textSpacing', 'Letter spacing', -0.3, 1, 0.005, 0, { when: texting }),
            num('textStretch', 'Width', 0.2, 4, 0.01, 1, { when: texting }),
            select('textAlign', 'Align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], 'center', { when: texting }),
            num('textRotate', 'Rotate (°)', -180, 180, 0.5, 0, { when: texting }),
            select('textFacing', 'Facing', [['camera', 'The camera'], ['front', 'Front'], ['side', 'Side'], ['top', 'Up'], ['branch', 'Along its branch']], 'camera', { when: texting }),
            num('textOffsetX', 'Offset across', -1, 1, 0.001, 0, { when: texting }),
            num('textOffset', 'Offset up', -1, 1, 0.001, 0.07, { when: texting }),
            num('textOffsetZ', 'Offset out', -1, 1, 0.001, 0, { when: texting }),
            select('textColorMode', 'Colour', SCHEME, 'scheme', { when: texting }),
            color('textColor', 'Text colour', '#111111', { when: (p) => texting(p) && p.textColorMode === 'fixed' }),
            num('textGlow', 'Glow', 0, 20, 0.01, 0, { when: texting }),
            num('textOpacity', 'Opacity', 0, 1, 0.01, 1, { when: texting }),
            num('textOutline', 'Outline', 0, 0.14, 0.001, 0, { when: texting }),
            color('textOutlineColor', 'Outline colour', '#000000', { when: (p) => texting(p) && p.textOutline > 0 }),
            num('textOutlineOpacity', 'Outline opacity', 0, 1, 0.01, 1, { when: (p) => texting(p) && p.textOutline > 0 }),
            num('textBg', 'Backing', 0, 1, 0.01, 0, { when: texting }),
            select('textBgMode', 'Backing colour', [['fixed', 'One colour'], ['scheme', 'The text’s colour']], 'fixed', { when: (p) => texting(p) && p.textBg > 0 }),
            color('textBgColor', 'Backing', '#000000', { when: (p) => texting(p) && p.textBg > 0 && p.textBgMode === 'fixed' }),
            num('textBgPadX', 'Padding across', 0, 1, 0.005, 0.15, { when: (p) => texting(p) && p.textBg > 0 }),
            num('textBgPadY', 'Padding down', 0, 1, 0.005, 0.08, { when: (p) => texting(p) && p.textBg > 0 }),
            num('textBgRadius', 'Corner radius', 0, 1, 0.005, 0.1, { when: (p) => texting(p) && p.textBg > 0 }),
        ],
    },
    {
        title: 'Boxes',
        hint: 'Bounding boxes, as the Blob Tracker draws them: around each subtree from a level down (nested a few levels deep), around each leaf, or each node. In the scene (wire boxes) or over the frame (boxes or corners), labelled and linked parent to child. They grow as the tree does.',
        params: [
            bool('boxOn', 'On', false),
            select('boxGroup', 'Around', [['subtree', 'Subtrees'], ['leaves', 'Leaves'], ['nodes', 'Nodes']], 'subtree', { when: boxing }),
            num('boxLevel', 'From level', 0, 12, 1, 2, { when: (p) => boxing(p) && p.boxGroup !== 'leaves' }),
            num('boxNest', 'Levels nested', 1, 4, 1, 1, { when: (p) => boxing(p) && p.boxGroup === 'subtree' }),
            select('boxStyle', 'Style', [['wire', 'Wire boxes (3D)'], ['rect', 'Boxes (2D)'], ['corners', 'Corners (2D)']], 'wire', { when: boxing }),
            num('boxPad', 'Padding', 0, 0.5, 0.001, 0.03, { when: boxing }),
            select('boxColorMode', 'Colour', SCHEME, 'fixed', { when: boxing }),
            color('boxColor', 'Box colour', '#111111', { when: (p) => boxing(p) && p.boxColorMode === 'fixed' }),
            num('boxOpacity', 'Opacity', 0, 1, 0.01, 0.9, { when: boxing }),
            num('boxFill', 'Fill', 0, 1, 0.01, 0, { when: (p) => boxing(p) && p.boxStyle === 'wire' }),
            bool('boxLinks', 'Links', false, { when: boxing }),
            num('boxMax', 'Most boxes', 1, 600, 1, 150, { when: boxing }),
        ],
    },
    {
        title: 'Box labels',
        hint: `As the Blob Tracker's labels (sizes are output pixels at 1280 wide, as there). Templates can use ${BOX_TOKENS}: Volume is the box's, Net volume what of the tree is inside it (its branches as far as they have grown, its leaves).`,
        when: boxing,
        params: [
            bool('boxLabels', 'Labels', true),
            select('boxLabel', 'Says', [['id', 'Id'], ['depth', 'Depth'], ['size', 'Size'], ['count', 'Nodes'], ['coords', 'Position'], ['volume', 'Volume'], ['net', 'Net volume'], ['random', 'Random'], ['custom', 'Template…']], 'id', { when: labelling }),
            text('boxLabelTemplate', 'Template', '#{id} {net}', { when: (p) => labelling(p) && p.boxLabel === 'custom', placeholder: BOX_TOKENS }),
            num('boxLabelDecimals', 'Decimals', 0, 5, 1, 2, { when: labelling }),
            select('boxLabelFont', 'Font', [['text', 'As the text'], ...FONTS], 'text', { when: labelling }),
            text('boxLabelFontCustom', 'Font name', '', { when: (p) => labelling(p) && p.boxLabelFont === 'custom' }),
            select('boxLabelWeight', 'Weight', GLYPH_WEIGHTS.map((w) => [w, String(w)]), 400, { when: (p) => labelling(p) && !['text', 'segment', 'pixel'].includes(p.boxLabelFont) }),
            select('boxLabelPlace', 'Place', [['auto', 'On the box (a corner, in 3D)'], ['above', 'Above'], ['below', 'Below'], ['inside', 'Inside'], ['centre', 'Centre']], 'auto', { when: labelling }),
            num('boxLabelSize', 'Text size', 4, 64, 0.5, 11, { when: labelling }),
            num('boxLabelSpacing', 'Letter spacing', -0.3, 1, 0.005, 0, { when: labelling }),
            num('boxLabelGap', 'Gap to box', -40, 80, 0.5, 1, { when: labelling }),
            num('boxLabelPadX', 'Padding across', 0, 40, 0.5, 4, { when: labelling }),
            num('boxLabelPadY', 'Padding down', 0, 40, 0.5, 2.5, { when: labelling }),
            num('boxLabelRadius', 'Radius', 0, 48, 0.5, 0, { when: labelling }),
            bool('boxLabelBg', 'Fill', true, { when: labelling }),
            select('boxLabelFillMode', 'Fill colour', [['box', 'The box’s'], ['fixed', 'One colour']], 'box', { when: (p) => labelling(p) && p.boxLabelBg }),
            color('boxLabelFill', 'Fill', '#2b4bdf', { when: (p) => labelling(p) && p.boxLabelBg && p.boxLabelFillMode === 'fixed' }),
            num('boxLabelFillOpacity', 'Fill opacity', 0, 1, 0.01, 1, { when: (p) => labelling(p) && p.boxLabelBg }),
            select('boxLabelTextMode', 'Text colour', [['auto', 'Clear against its fill'], ['box', 'The box’s'], ['fixed', 'One colour']], 'auto', { when: labelling }),
            color('boxLabelTextColor', 'Text', '#ffffff', { when: (p) => labelling(p) && p.boxLabelTextMode === 'fixed' }),
            num('boxLabelOpacity', 'Text opacity', 0, 1, 0.01, 1, { when: labelling }),
            bool('boxLabelOutline', 'Outline', false, { when: labelling }),
            color('boxLabelOutlineColor', 'Outline colour', '#ffffff', { when: (p) => labelling(p) && p.boxLabelOutline }),
            num('boxLabelOutlineWidth', 'Outline width', 0, 8, 0.25, 1, { when: (p) => labelling(p) && p.boxLabelOutline }),
            num('boxLabelOutlineOpacity', 'Outline opacity', 0, 1, 0.01, 0.85, { when: (p) => labelling(p) && p.boxLabelOutline }),
            num('boxLabelGlow', 'Glow', 0, 40, 0.5, 0, { when: labelling }),
        ],
    },
    {
        title: 'Motion',
        hint: 'Sway bends the tree more the further from the root, in whole cycles a loop (seamless).',
        params: [
            num('loop', 'Loop (s)', 0.5, 60, 0.5, 8),
            num('sway', 'Sway', 0, 1, 0.001, 0),
            num('swayScale', 'Sway size', 0.05, 4, 0.01, 0.8, { when: (p) => p.sway > 0 }),
            num('swayCycles', 'Sway cycles', 0, 8, 1, 1, { when: (p) => p.sway > 0 }),
        ],
    },
];

export const OBJECT_DEFAULTS = defaultsOf(OBJECT_GROUPS);
export const DEFAULTS = { ...OBJECT_DEFAULTS, ...PLACE_DEFAULTS, ...STAGE_DEFAULTS };
export const cleanParams = makeCleaner([...OBJECT_GROUPS, TRANSFORM_GROUP, SPIN_GROUP, ...STAGE_GROUPS]);

/** The depth shown at time t: the parameter, or grown / swung over the loop. */
export function growAt(p, t) {
    if (p.growMotion === 'still') return p.grow;
    const loop = Math.max(0.05, p.loop);
    const u = ((t / loop) * Math.max(1, Math.round(p.growCycles))) % 1;
    const k = p.growMotion === 'grow' ? u : 0.5 - 0.5 * Math.cos(u * Math.PI * 2);
    return p.growFrom + (p.grow - p.growFrom) * k;
}

// ---- In the compositor -----------------------------------------------------------------

/** A Fractal tree's groups in the compositor (its glow lights the scene through Emission there). */
export const COMPOSITOR_GROUPS = [
    ...compositorGroups(OBJECT_GROUPS, { drop: ['roomGlow', 'glowLights'] }),
    reflectGroup('sky'),
];
// (Its glow's strength and lights on the scene are the Emission group's there: the room's own settings stay fixed, with as many
// glow clusters as Emission can use.)
export const COMPOSITOR_DEFAULTS = {
    ...defaultsOf(COMPOSITOR_GROUPS), castShadow: true, roomGlow: 1, glowLights: 6,
};

/** A Fractalizer preset's parameters as a compositor Fractal tree's. */
export const presetToObjectParams = (params) => presetToCompositor(cleanParams(params), COMPOSITOR_DEFAULTS);
/** A compositor Fractal tree's parameters as a Fractalizer preset's (to save or download from there). */
export const objectToPresetParams = (params, base = null) => compositorToPreset(params, cleanParams, base);
