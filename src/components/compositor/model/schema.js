// Object types: what each kind of thing in a compositor project is, the
// parameters it has, and how the inspector lays them out.
//
// A parameter definition:
//   { key, label, type: 'number' | 'bool' | 'color' | 'select',
//     min, max, step, def, options: [[value, label]],
//     rebuilds: true - changing it rebuilds something (geometry, a texture,
//                    a buffer). It can still be linked to a controller like
//                    anything else; a linked value moves in its own steps, so
//                    it only rebuilds when it crosses one (a Switch, only at
//                    its cuts). Everything checks for a change before it
//                    rebuilds, so a value held still costs nothing.
//     when: (params) => bool - only shown when this holds }
//
// Every object has `visible`, which is a parameter like any other, so it can
// be linked to a controller (a Switch flicking it, a kick gating it).
//
// The engine's adapters (engine/adapters.js) read the same keys; the libs
// they wrap (protagonist, sackboy, props, windows, audioScene) keep their own
// parameter names, so a resolved parameter set is handed straight to them.

import { OBJECT_DEFAULTS, CURVE_DEFAULTS, ASSETS, CURVES } from '../../../lib/audioScene';
import {
    MODEL_DEFAULTS, BODY_FIELDS, COLOUR_FIELDS, FINISH_FIELDS, TEXTURE_FIELDS,
} from '../../../lib/protagonist/poser';
import { SACKBOY_DEFAULTS } from '../../../lib/scanAssets/sackboy';
import {
    CAT_DEFAULTS, CAT_ANIMS, CAT_TEXTURE_FIELDS, CAT_BLEND_MENU,
} from '../../../lib/scanAssets/headphoneCat/model';
import {
    CAT_SHAPE_GROUPS, CAT_MORPHS, CAT_EYES, CAT_MOUTHS,
} from '../../../lib/scanAssets/headphoneCat/rig';
import { PROP_DEFAULTS } from '../../../lib/scanAssets/props';
import { FONTS, TEXT_BLENDS, PATCH_MOVE } from '../engine/textObject';
import { ZZZ_DEFAULTS } from '../engine/sleepZs';
import { WINDOW_DEFAULTS } from '../../../lib/scanAssets/windows';
import { WISP_DEFAULTS } from '../engine/wisps';
import { SIM_DEFAULTS } from '../engine/particleFlow';
import { QT_GROUPS, QT_DEFAULTS } from '../../quadtree/fxParams';
import {
    BLOB_DEFAULTS, LABEL_TEXTS, LABEL_PLACES, LABEL_TOKENS,
} from '../../../lib/blobTracker';
import { GLYPH_FONTS, GLYPH_WEIGHTS } from '../../quadtree/fonts';
import { SPLINE_DEGREES, SPLINE_ENDS, SPLINE_SPACING } from './spline';
import { MANIFOLD_FEATURES, MAX_KEYPOINTS } from './acoustics';
import { MESH_SOURCES, MESH_PART_SOURCES } from './meshEdits';
import { PALETTE_MENU } from '../engine/depthPalettes';
import { METER_KINDS, METER_DEFAULTS, METER_PALETTES } from '../engine/meters';
import {
    TRACK_BLENDS, TRACK_KEYS, TRACK_FITS, BASE_PICTURES,
} from '../engine/videoFrame';
import { GLASS_DEFAULTS } from '../engine/glass';
import { SURFACES, SURFACE_DEFAULTS } from '../engine/glowCatcher';
import { VOXEL_SHAPES, REVEAL_ORDERS, DEFAULT_GLYPH } from './glyphs';
import { GRADIENT_DEFAULTS } from './gradient';
import { BACKDROP_KINDS } from '../engine/backdrop';
import { MODEL_LOOKS } from '../engine/modelFormats';
import { GRADE_FIELDS, GRADE_DEFAULTS, VIGNETTE_FIELD } from '../../../lib/gradeParams';
import {
    COMPOSITOR_OBJECT_GROUPS as MANIFOLD_GROUPS, OBJECT_LINE_GROUPS as MANIFOLD_LINE_GROUPS,
    COMPOSITOR_OBJECT_DEFAULTS as MANIFOLD_DEFAULTS, EFFECT_LINE_GROUPS, EFFECT_LINE_DEFAULTS,
} from '../../manifolds/params';
import { COMPOSITOR_GROUPS as BULB_GROUPS, COMPOSITOR_DEFAULTS as BULB_DEFAULTS } from '../../bulbs/params';
import { COMPOSITOR_GROUPS as TREE_GROUPS, COMPOSITOR_DEFAULTS as TREE_DEFAULTS } from '../../fractalizer/params';

// The colour grade (lib/pictureGrade.js): the one grade the Grade effect,
// the footage, video tracks and screens all use, shown by the Grade panel
// (ui/GradePanel.js) wherever a group says `panel: 'grade'`.

const num = (key, label, min, max, step, def, extra = {}) => ({ key, label, type: 'number', min, max, step, def, ...extra });
const bool = (key, label, def, extra = {}) => ({ key, label, type: 'bool', def, ...extra });
const color = (key, label, def, extra = {}) => ({ key, label, type: 'color', def, ...extra });
const select = (key, label, options, def, extra = {}) => ({ key, label, type: 'select', options, def, ...extra });
const text = (key, label, def, extra = {}) => ({ key, label, type: 'text', def, ...extra });

// A grade of the picture's own, for the footage and each video track: the
// Grade effect's, without the vignette (a picture's grade is its colour).
const graded = (p) => !!p.gradeOn;
const PICTURE_GRADE = [
    bool('gradeOn', 'Grade', false),
    ...GRADE_FIELDS.map((f) => ({ ...f, when: graded })),
];
const PICTURE_GRADE_DEFAULTS = { gradeOn: false, ...GRADE_DEFAULTS };
// The same grade on what a take's mesh or points draw: their colour as seen
// (after their lighting), on top of the take's own Scan colour.
const GRADE_HINT = 'The video\u2019s grade, on what this draws as it is seen (lit, shaded or in its own colours), on top of the take\u2019s Scan colour.';
// The same grade on a screen's video (a prop's, a window's), before its
// brightness: its own group, shown while `shown(p)`.
const SCREEN_GRADE_GROUP = (shown, extra = {}) => ({
    title: 'Screen grade',
    collapsed: true,
    panel: 'grade',
    when: shown,
    ...extra,
    params: PICTURE_GRADE.map((d) => (d.key === 'gradeOn' ? { ...d, label: 'Grade the video' } : d)),
});
const string = (key, label, def, extra = {}) => ({ key, label, type: 'string', def, ...extra });

// A video across a patch, as prop screens show one.
const SCREEN_GROUP = (hint) => ({
    title: 'Screen',
    collapsed: true,
    hint,
    custom: 'screenSource',
    params: [
        bool('screenOn', 'Show the video', false),
        num('videoOffset', 'Start (s)', 0, 120, 0.01, 0, { when: (p) => p.screenOn }),
        num('videoRate', 'Rate', 0, 4, 0.01, 1, { when: (p) => p.screenOn }),
        num('brightness', 'Brightness', 0, 4, 0.01, 1.4, { when: (p) => p.screenOn }),
        num('videoSaturation', 'Saturation', 0, 3, 0.01, 1, { when: (p) => p.screenOn }),
        select('fit', 'Fit', [['cover', 'Cover'], ['contain', 'Contain'], ['stretch', 'Stretch']], 'cover', { when: (p) => p.screenOn }),
        select('rotate', 'Rotate', [[0, '0\u00b0'], [90, '90\u00b0'], [180, '180\u00b0'], [270, '270\u00b0']], 0, { when: (p) => p.screenOn }),
        bool('flipX', 'Mirror', false, { when: (p) => p.screenOn, rebuilds: true }),
    ],
});

// Glass (engine/glass.js): what is behind it seen through it, bent, split
// into colour at its edges, frosted, tinted and mirrored. A shape's Shading
// can be Glass; text, pictures and visualizers in the scene have it as a
// switch (their drawing's outline its shape, its edges bevelled).
const GLASS_HINT = 'What is behind it (the footage, the scan, other objects) seen through it. Refraction is how much it bends the view (1 none, 1.5 window glass, 2.4 diamond), Thickness how far through it the bent view carries (more: a stronger lens). Fringe splits its edges into colour. Frost blurs what is seen through it and spreads its glint. Tint colours the light through it; Reflection mirrors the surroundings in it at grazing angles; Highlights is the sun\u2019s glint. It is drawn over the rest of the 3D, so glass seen through glass shows the frame without it.';
const glassParams = (when, patch) => [
    num('glassIor', 'Refraction', 1, 2.5, 0.005, GLASS_DEFAULTS.glassIor, { when, swing: 0.3 }),
    num('glassThickness', 'Thickness', 0, 2, 0.005, GLASS_DEFAULTS.glassThickness, { when, swing: 0.2 }),
    num('glassFringe', 'Fringe', 0, 1, 0.005, GLASS_DEFAULTS.glassFringe, { when }),
    num('glassFrost', 'Frost', 0, 1, 0.005, GLASS_DEFAULTS.glassFrost, { when }),
    color('glassTint', 'Tint', GLASS_DEFAULTS.glassTint, { when }),
    num('glassTintAmt', 'Tint amount', 0, 1, 0.005, GLASS_DEFAULTS.glassTintAmt, { when }),
    ...(patch ? [
        num('glassColors', 'Its own colours', 0, 1, 0.005, GLASS_DEFAULTS.glassColors, { when }),
        num('glassBevel', 'Bevel', 0, 0.2, 0.001, GLASS_DEFAULTS.glassBevel, { when, swing: 0.03 }),
    ] : []),
    num('glassReflect', 'Reflection', 0, 1, 0.005, GLASS_DEFAULTS.glassReflect, { when }),
    num('glassShine', 'Highlights', 0, 4, 0.01, GLASS_DEFAULTS.glassShine, { when }),
];
// ---- A surface's look and its voxels (engine/surfaceLook.js) ---------------------------
//
// Shared by glyphs (their Voxels and Look) and curves drawn as tubes or as
// voxels, with the Fractalizer's branches' properties: lit (Roughness,
// Metalness, Specular, Clear coat, Reflections), flat colour, normals or
// glass, and a Glow in their own colours. `on` limits when they show.
const litShading = (p) => (p.shading || 'lit') === 'lit';
const onAnd = (on, f) => (on ? (p) => on(p) && f(p) : f);
const shadingParam = (on = null) => select('shading', 'Shading', [['lit', 'Lit'], ['flat', 'Flat colour'], ['normal', 'Normals'], ['glass', 'Glass']], 'lit', { when: on || undefined });
// (`lit`: when it is lit, where that isn't its Shading; `d`: its defaults, where they aren't these.)
const surfaceParams = (on = null, lit = litShading, d = {}) => [
    num('roughness', 'Roughness', 0, 1, 0.01, d.roughness ?? 0.4, { when: onAnd(on, lit) }),
    num('metalness', 'Metalness', 0, 1, 0.01, d.metalness ?? 0, { when: onAnd(on, lit) }),
    num('specular', 'Specular', 0, 1, 0.01, d.specular ?? 0.5, { when: onAnd(on, lit) }),
    num('clearcoat', 'Clear coat', 0, 1, 0.01, d.clearcoat ?? 0, { when: onAnd(on, lit) }),
    num('reflect', 'Reflections', 0, 3, 0.01, d.reflect ?? 0.6, { when: onAnd(on, lit) }),
    num('glow', 'Glow', 0, 10, 0.01, 0, { when: onAnd(on, (p) => lit(p) || p.shading === 'flat' || p.shading === 'glass') }),
];
const SURFACE_HINT = 'Lit: Roughness, Metalness, Specular and Clear coat are its surface (Reflections: the Background’s world, or a plain studio, in it). Flat colour ignores the light; Normals shows which way it faces. Glow makes it shine in its own colours, glass too (a Glow effect blooms it), and with Emission on it lights what is around it by it. The scene\u2019s light (Lights, and what emits) lands on lit and glass alike. Glass sees what is behind it through it (its own group).';
const surfaceGlassGroup = (on = null) => ({
    title: 'Glass',
    when: onAnd(on, (p) => p.shading === 'glass'),
    hint: `${GLASS_HINT} Its own colours tints it by each part’s own colour as well (a curve’s along it, a glyph’s per voxel), as a Fractal tree’s glass takes its scheme: with Tint amount at 0 it is all its own colours.`,
    params: [...glassParams(undefined, false), num('glassColors', 'Its own colours', 0, 1, 0.005, 0)],
});
// The voxels themselves (glyphs' cells, curves' voxels).
const voxelNotFacing = (p) => p.voxelShape !== 'square' && p.voxelShape !== 'disc';
const voxelShapeParams = (on = null) => [
    select('voxelShape', 'Shape', VOXEL_SHAPES, 'cube', { when: on || undefined }),
    num('radius', 'Radius', 0, 1, 0.01, 0, { when: onAnd(on, (p) => (p.voxelShape || 'cube') === 'cube') }),
    num('fill', 'Fill', 0, 1.5, 0.005, 0.9, { when: on || undefined }),
];
const voxelSpinParams = (on = null) => [
    num('voxelSpin', 'Voxel spin (°/s)', -720, 720, 1, 0, { when: onAnd(on, voxelNotFacing) }),
    select('voxelSpinAxis', 'Voxels spin about', [['random', 'An axis of each one’s own'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], 'random', { when: onAnd(on, (p) => !!p.voxelSpin && voxelNotFacing(p)) }),
    bool('voxelSpinTogether', 'Voxels in step', false, { when: onAnd(on, (p) => !!p.voxelSpin && voxelNotFacing(p)) }),
    num('voxelDetail', 'Detail', 0, 6, 1, 0, { when: onAnd(on, (p) => ['cube', 'sphere', 'dot', 'disc'].includes(p.voxelShape || 'cube')) }),
];

// How a colour gradient runs along it (model/gradient.js): curves' and glyphs'.
const GRADIENT_HINT = 'Colours: 2 to 4, evenly between the start and the end (as a Fractal tree’s scheme); Bias leans it toward the start colour (above 1) or the end (below 1). Runs: start colour to end colour, or there and back (the start colour at both ends, the end colour in the middle: no seam where a loop’s ends meet). Starts and Finishes changing at are how far along (of each half, there and back) the blend begins and is done: the start colour is held before, the end colour after, so 0.4 to 0.6 is a short blend in the middle and 0 to 1 the whole way. Blend eases it. Repeats runs it that many times along; Shift slides it along (link it to a controller to make the colours travel).';
const gradientParams = (on = null) => [
    num('colorStops', 'Colours', 2, 4, 1, GRADIENT_DEFAULTS.colorStops, { when: on || undefined }),
    color('colorMidA', 'Colour 2', GRADIENT_DEFAULTS.colorMidA, { when: onAnd(on, (p) => (p.colorStops || 2) >= 3) }),
    color('colorMidB', 'Colour 3', GRADIENT_DEFAULTS.colorMidB, { when: onAnd(on, (p) => (p.colorStops || 2) >= 4) }),
    num('colorBias', 'Bias', 0.2, 4, 0.01, GRADIENT_DEFAULTS.colorBias, { when: on || undefined }),
    select('colorRun', 'Runs', [['ramp', 'Start → end'], ['mirror', 'Start → end → start (no seam on a loop)']], GRADIENT_DEFAULTS.colorRun, { when: on || undefined }),
    num('colorFrom', 'Starts changing at', 0, 1, 0.001, GRADIENT_DEFAULTS.colorFrom, { when: on || undefined }),
    num('colorTo', 'Finishes changing at', 0, 1, 0.001, GRADIENT_DEFAULTS.colorTo, { when: on || undefined }),
    select('colorEase', 'Blend', [['linear', 'Even'], ['smooth', 'Smooth (eased both ends)'], ['in', 'Slow, then fast'], ['out', 'Fast, then slow']], GRADIENT_DEFAULTS.colorEase, { when: on || undefined }),
    num('colorRepeat', 'Repeats', 0.1, 32, 0.01, GRADIENT_DEFAULTS.colorRepeat, { when: on || undefined }),
    num('colorShift', 'Shift', -4, 4, 0.001, GRADIENT_DEFAULTS.colorShift, { when: on || undefined }),
];

const glassOn = (p) => !!p.glassOn;
// Text's, a picture's and a visualizer's, in the scene.
const PATCH_GLASS_GROUP = {
    title: 'Glass',
    when: (p) => p.space !== 'frame',
    hint: `${GLASS_HINT} Its drawing\u2019s outline is the glass\u2019s shape: Bevel rounds its edges (a fraction of its height), so letters bend the light at their rims; Its own colours tints it with what it draws. Give it Depth to make it a solid block.`,
    params: [bool('glassOn', 'Glass', false), ...glassParams(glassOn, true)],
};
// What it draws, extruded (a Visualizer's, text's and a picture's, in the scene).
const EXTRUDE_GROUP = {
    title: 'Depth',
    when: (p) => p.space !== 'frame' && !p.faceCamera,
    hint: 'In the scene, what it draws is extruded: stacked back along its face so it stands as a solid, its ends in its own colours and its sides darker. Depth is a fraction of the box\u2019s height (scaled with it). Not while it faces the camera or is wrapped onto the scan.',
    params: [
        num('extrude', 'Depth', 0, 2, 0.005, 0),
        select('extrudeGrow', 'Goes', [['back', 'Behind its face'], ['both', 'Both ways (centred)'], ['front', 'Out of its face']], 'back', { when: (p) => p.extrude > 0 }),
        num('extrudeShade', 'Sides', 0, 1, 0.01, 0.55, { when: (p) => p.extrude > 0 }),
        num('extrudeFade', 'Darker towards the back', 0, 1, 0.01, 0, { when: (p) => p.extrude > 0 }),
    ],
};

// A take's or stage's Background (engine/backdrop.js): its Backdrop colour,
// or a world around it, a sky or a 360° picture or HDRI, behind everything.
const worldOn = (p) => p.bgMode === 'env';
const BACKGROUND_DEFAULTS = {
    bgMode: 'color', bgEnv: 'sky', bgImage: null, bgEnvRotate: 0, bgEnvTilt: 0, bgEnvBands: 6,
    bgEnvColorA: '#2f6fd6', bgEnvColorB: '#f3f5f8', bgEnvIntensity: 1, bgEnvLight: false,
};
const BACKGROUND_GROUP = {
    title: 'Background',
    custom: 'backdropImage',
    hint: 'Behind everything, wherever the footage and the 3D leave the frame showing: a colour, nothing (Transparent: the video tracks under this one in the timeline show through, black where they leave the frame), or a world around the camera (one of the Manifolds skies, or a 360\u00b0 picture: an equirectangular JPEG, PNG or WebP, or an HDRI, .hdr), which turns as the camera does. It can also light the shiny objects (lit shapes, props, models), which then reflect it.',
    params: [
        select('bgMode', 'Background', [['color', 'A colour'], ['env', 'A sky or 360\u00b0 picture'], ['clear', 'Transparent (the video tracks under it)']], 'color'),
        color('bgColor', 'Colour', '#000000', { when: (p) => !worldOn(p) && p.bgMode !== 'clear' }),
        select('bgEnv', 'World', BACKDROP_KINDS, 'sky', { when: worldOn }),
        color('bgEnvColorA', 'Sky', '#2f6fd6', { when: (p) => worldOn(p) && (p.bgEnv === 'sky' || p.bgEnv === 'stripes') }),
        color('bgEnvColorB', 'Horizon', '#f3f5f8', { when: (p) => worldOn(p) && (p.bgEnv === 'sky' || p.bgEnv === 'stripes') }),
        num('bgEnvBands', 'Bands', 1, 24, 1, 6, { when: (p) => worldOn(p) && (p.bgEnv === 'stripes' || p.bgEnv === 'studio'), rebuilds: true }),
        num('bgEnvRotate', 'Turn (\u00b0)', 0, 360, 0.5, 0, { when: worldOn }),
        num('bgEnvTilt', 'Tilt (\u00b0)', -90, 90, 0.5, 0, { when: worldOn }),
        num('bgEnvIntensity', 'Brightness', 0, 4, 0.01, 1, { when: worldOn, rebuilds: true }),
        bool('bgEnvLight', 'Lights shiny objects', false, { when: worldOn }),
    ],
};

// The Background's own grade: on the world it draws (a sky, a 360\u00b0 picture
// or HDRI), as it is seen and as it lights and is reflected in shiny objects.
const BACKGROUND_GRADE_GROUP = {
    title: 'Background grade',
    collapsed: true,
    panel: 'grade',
    when: worldOn,
    hint: 'Grades the Background\u2019s world (a sky, a 360\u00b0 picture or HDRI): as it is seen behind everything, and (with Lights shiny objects) its light and reflections in them. An HDRI\u2019s brights past white keep their strength: the grade colours them without clipping them.',
    params: PICTURE_GRADE.map((d) => (d.key === 'gradeOn' ? { ...d, label: 'Grade the background' } : d)),
};

const VISIBLE = bool('visible', 'Visible', true);
const DEPTH_LAYER = select('depthLayer', 'Layer', [['front', 'In front of footage'], ['behind', 'Behind footage']], 'front');
// What the take's mattes (its real objects, roto'd) do to it: as the take's
// holdouts say; hidden wherever any of them is, holdouts or not (and
// nothing else with it); or drawn over them. (Older objects have true/false.)
export const MATTE_MODES = [['take', 'As the take\u2019s holdouts'], ['hidden', 'Hidden behind them'], ['over', 'Drawn over them']];
export const matteModeOf = (p) => (p?.matteHold === false || p?.matteHold === 'over' ? 'over' : p?.matteHold === 'hidden' ? 'hidden' : 'take');
const MATTE_HOLD = select('matteHold', 'Mattes', MATTE_MODES, 'take', { when: (p) => p.depthLayer !== 'behind' });
const LAYER = [DEPTH_LAYER, MATTE_HOLD];
// A placed object can also be drawn at the footage's depth: with a depth
// take, its depth; with a scan take, the scan. Whatever of the real scene is
// nearer the camera than it (footage included) is drawn in front of it.
// (Seen through the take's camera; with a free camera it is drawn as in front.)
const PLACED_LAYER = [
    select('depthLayer', 'Layer', [
        ['front', 'In front of footage'],
        ['behind', 'Behind footage'],
        ['depth', 'At depth (the footage in front hides it)'],
    ], 'front'),
    MATTE_HOLD,
];
// Text, pictures and visualizers: in the scene, placed as above; over the
// frame (2D), one of the Layers, where only the mattes are left to say:
// held off as the take's holdouts, hidden by every matte, or on top of
// them (in its place in the Layers like everything else there).
const inFrame = (p) => p.space === 'frame';
const PATCH_LAYER = PLACED_LAYER.map((d) => ({ ...d, when: (p) => !inFrame(p) && (!d.when || d.when(p)) }));
const FRAME_MATTE_HOLD = select('matteHold', 'Mattes', [
    ['take', 'Behind the take\u2019s holdouts'],
    ['hidden', 'Hidden behind every matte'],
    ['over', 'On top (ignores the mattes)'],
], 'take', { when: inFrame });

// Wisps: ribbons streaming off a cloud's points (engine/wisps.js), for scan
// points and point clouds alike. Distances are in the cloud's own units
// (metres, for a scan); speeds are those a second.
const wisping = (p) => !!p.wispOn;
// Flow: the points themselves set loose as particles (engine/particleFlow.js).
const simming = (p) => !!p.simOn;
const releasing = (p) => simming(p) && p.simMode === 'once';
const SIM_GROUPS = [
    {
        title: 'Flow',
        hint: 'The points move as particles: splashed off, then carried by the flow and drift. Continuous: each leaves and re-forms. Release: they let go from a time and flow away.',
        params: [
            bool('simOn', 'On', false),
            select('simMode', 'Kind', [['loop', 'Continuous (leave and re-form)'], ['once', 'Release (dissolve)']], 'loop', { when: simming }),
            num('simAmount', 'Amount', 0, 1, 0.01, 1, { when: simming }),
            num('simStart', 'Release at (s)', 0, 600, 0.01, 0, { when: releasing }),
            num('simSpread', 'Release over (s)', 0, 60, 0.01, 2, { when: releasing }),
            select('simOrder', 'Release order', [['random', 'Random'], ['top', 'Top first'], ['bottom', 'Bottom first']], 'random', { when: releasing }),
            num('simLife', 'Life (s)', 0.05, 20, 0.01, 4, { when: simming }),
            bool('simFadeOut', 'Fade out at the end', true, { when: releasing }),
        ],
    },
    {
        title: 'Flow forces',
        when: simming,
        hint: 'Flow swirls the particles, drift pushes them one way, splash throws each off in its own direction, inertia is how long they take to give in to the flow, and gather draws neighbours into strands.',
        params: [
            num('simFlow', 'Flow', 0, 4, 0.01, 0.4),
            num('simScale', 'Flow scale', 0.02, 10, 0.01, 0.6),
            num('simChange', 'Flow change', 0, 5, 0.01, 0.3),
            num('simDrift', 'Drift', 0, 4, 0.01, 0.2),
            select('simDriftDir', 'Drift toward', [['up', 'Up'], ['down', 'Down'], ['right', '+X'], ['left', '−X'], ['toward', '+Z'], ['away', '−Z']], 'up'),
            num('simSplash', 'Splash', 0, 6, 0.01, 0.5),
            num('simInertia', 'Inertia (s)', 0.01, 5, 0.01, 0.4),
            num('simGather', 'Gather', 0, 1, 0.01, 0),
            num('simGatherSize', 'Strand size', 0.01, 2, 0.01, 0.15, { rebuilds: true, when: (p) => p.simGather > 0 }),
        ],
    },
];

const WISP_GROUPS = [
    {
        title: 'Wisps',
        hint: 'Ribbons that stream off the points. Strands stay rooted and sway; streams break away and are reborn.',
        params: [
            bool('wispOn', 'On', false),
            select('wispStyle', 'Kind', [['strands', 'Strands (rooted)'], ['streams', 'Streams (break away)']], 'strands', { when: wisping }),
            num('wispCount', 'Ribbons', 100, 100000, 100, 6000, { rebuilds: true, when: wisping }),
            num('wispDetail', 'Segments', 4, 64, 1, 24, { rebuilds: true, when: wisping }),
            num('wispFrom', 'Emit from height', 0, 1, 0.01, 0, { rebuilds: true, when: wisping }),
            num('wispTo', 'Emit to height', 0, 1, 0.01, 1, { rebuilds: true, when: wisping }),
            num('wispLength', 'Length (s of travel)', 0, 10, 0.01, 1.2, { when: wisping }),
            num('wispLife', 'Life (s)', 0.1, 20, 0.01, 3, { when: (p) => wisping(p) && p.wispStyle === 'streams' }),
            num('wispWidth', 'Width (px)', 0.05, 8, 0.05, 0.8, { when: wisping }),
            num('wispTaper', 'Taper', 0, 1, 0.01, 0.8, { when: wisping }),
            select('wispColorMode', 'Colour', [['points', 'From the points'], ['solid', 'Solid']], 'points', { when: wisping }),
            color('wispColor', 'Solid', '#ffffff', { when: (p) => wisping(p) && p.wispColorMode === 'solid' }),
            num('wispBright', 'Brightness', 0, 4, 0.01, 1, { when: wisping }),
            num('wispOpacity', 'Opacity', 0, 1, 0.01, 0.5, { when: wisping }),
            select('wispBlend', 'Blend', [['add', 'Add (glows)'], ['normal', 'Normal']], 'add', { when: wisping }),
        ],
    },
    {
        title: 'Wisp motion',
        when: wisping,
        hint: 'Flow swirls them, drift carries them one way, splash flings each off in its own direction, and gather bundles them into strands.',
        params: [
            num('wispFlow', 'Flow', 0, 4, 0.01, 0.35),
            num('wispFlowScale', 'Flow scale', 0.02, 10, 0.01, 0.6),
            num('wispEvolve', 'Flow change', 0, 5, 0.01, 0.3),
            num('wispDrift', 'Drift', 0, 4, 0.01, 0.2),
            select('wispDriftDir', 'Drift toward', [['up', 'Up'], ['down', 'Down'], ['right', '+X'], ['left', '−X'], ['toward', '+Z'], ['away', '−Z']], 'up'),
            num('wispSplash', 'Splash', 0, 6, 0.01, 0),
            num('wispSplashDecay', 'Splash fades (s)', 0.01, 5, 0.01, 0.3, { when: (p) => p.wispSplash > 0 }),
            num('wispGather', 'Gather', 0, 1, 0.01, 0.5),
            num('wispGatherSize', 'Strand size', 0.01, 2, 0.01, 0.15, { rebuilds: true, when: (p) => p.wispGather > 0 }),
        ],
    },
];
const OPACITY = num('opacity', 'Opacity', 0, 1, 0.01, 1);

// Emission: what it draws lights what is near it (engine/emission.js), as
// the scene's Lights do (engine/lighting.js). Reach is in the scene's units.
const emitting = (p) => !!p.emitOn;
// Whether it is drawn with a Glow of its own for its light to follow (a ribbon, dots and normals aren't).
const glowing = (p) => {
    if (p.glow === undefined) return false;
    if (p.look !== undefined) return p.look !== 'own' && p.look !== 'normal';
    if (p.shading === 'normal' && !(p.mode !== undefined && wireMode(p))) return false;
    return p.mode === undefined || surfaced(p) || wireMode(p);
};
const EMIT_HINT = 'It lights everything lit or glass, fog, and the footage on stand-ins, the scan and the depth. From its Glow, it lights as brightly as it glows (none at 0). Its colour on the footage is its share of a surface\u2019s Added glow and reflections. Up to four things in a scene cast shadows, the Lights first.';
const EMIT_GROUP = {
    title: 'Emission',
    collapsed: true,
    hint: `The light comes from all of what is drawn: a curve\u2019s from its whole line. ${EMIT_HINT}`,
    params: [
        bool('emitOn', 'Emits light', false),
        select('emitFrom', 'Strength from', [['glow', 'Its Glow'], ['own', 'Intensity alone']], 'glow', { when: (p) => emitting(p) && glowing(p) }),
        num('emitIntensity', 'Intensity', 0, 20, 0.01, 1, { when: emitting }),
        num('emitReach', 'Reach', 0.01, 20, 0.01, 1.5, { when: emitting }),
        num('emitFalloff', 'Falloff', 0, 4, 0.01, 2, { when: emitting }),
        select('emitColorMode', 'Light colour', [['points', 'Its own'], ['solid', 'Solid']], 'points', { when: emitting }),
        color('emitColor', 'Solid', '#ffd9a0', { when: (p) => emitting(p) && p.emitColorMode === 'solid' }),
        bool('emitOnHidden', 'Lights the footage', true, { when: emitting }),
        num('emitTint', 'Its colour on the footage', 0, 4, 0.01, 1, { when: (p) => emitting(p) && p.emitOnHidden !== false }),
        bool('emitShadows', 'Casts shadows', false, { when: emitting }),
        num('emitSoft', 'Shadow softness', 0, 10, 0.01, 3, { when: (p) => emitting(p) && p.emitShadows }),
        bool('emitSelf', 'Lights itself', false, { when: emitting }),
    ],
};
const EMIT_DEFAULTS = {
    emitOn: false, emitFrom: 'glow', emitIntensity: 1, emitReach: 1.5, emitFalloff: 2, emitColorMode: 'points', emitColor: '#ffd9a0', emitOnHidden: true, emitTint: 1, emitShadows: false, emitSoft: 3, emitSelf: false,
};
// Text's: its letters (and its box, where that is filled). Not over the frame, where it isn't in the scene.
const TEXT_EMIT_GROUP = {
    ...EMIT_GROUP,
    when: (p) => p.space !== 'frame',
    hint: `Its letters light what is near them, in their own colours, as if they glowed. ${EMIT_HINT}`,
};
// A Bulb's or a Fractal tree's: its glow, in its own colours (where its glow is, as much as has grown).
const STUDIO_EMIT_GROUP = {
    ...EMIT_GROUP,
    hint: `Its glow lights what is near it, in its own colours (a tree\u2019s as far as it has grown), as strong as it glows: Glow (in its Material or Colour) has to be on. ${EMIT_HINT}`,
    params: EMIT_GROUP.params.filter((d) => !['emitFrom', 'emitColorMode', 'emitColor'].includes(d.key)),
};
const { emitColor: _skipColor, emitFrom: _skipFrom, ...STUDIO_EMIT_DEFAULTS } = { ...EMIT_DEFAULTS, emitColorMode: 'points' };

const transform = (range = 10, step = 0.005) => ({
    title: 'Transform',
    hint: 'Stretch scales along its own axes (in Scale mode, the gizmo\u2019s axis handles set it); Scale scales it all.',
    params: [
        num('posX', 'Pos X', -range, range, step, 0),
        num('posY', 'Pos Y', -range, range, step, 0),
        num('posZ', 'Pos Z', -range, range, step, 0),
        num('rotX', 'Rot X', -180, 180, 0.5, 0),
        num('rotY', 'Rot Y', -180, 180, 0.5, 0),
        num('rotZ', 'Rot Z', -180, 180, 0.5, 0),
        num('scale', 'Scale', 0.01, 8, 0.01, 1, { swing: 0.3 }),
        num('stretchX', 'Stretch X', 0.01, 10, 0.001, 1, { swing: 0.3 }),
        num('stretchY', 'Stretch Y', 0.01, 10, 0.001, 1, { swing: 0.3 }),
        num('stretchZ', 'Stretch Z', 0.01, 10, 0.001, 1, { swing: 0.3 }),
    ],
});
const STRETCH_KEYS = new Set(['scale', 'stretchX', 'stretchY', 'stretchZ']);

// Move: on top of where something is placed, so a controller can move it
// without changing where it is placed (the gizmo, its corners, its Transform).
// The same parameters as text's, so links carry over between them.
const MOVE_PARAMS = [
    num('xfMoveX', 'Move X', -20, 20, 0.001, 0),
    num('xfMoveY', 'Move Y', -20, 20, 0.001, 0),
    num('xfMoveZ', 'Move Z', -20, 20, 0.001, 0),
    num('xfTurn', 'Turn (\u00b0)', -180, 180, 0.5, 0),
    num('xfTilt', 'Tilt (\u00b0)', -180, 180, 0.5, 0),
    num('xfSpin', 'Spin (\u00b0)', -180, 180, 0.5, 0),
    num('xfScale', 'Scale', 0.01, 10, 0.01, 1),
];
// For equations and splines: about their origin (where Pos puts it), in their own axes.
const CURVE_MOVE = {
    title: 'Move',
    hint: 'On top of its Transform, so a controller can move it: moved along the scene\u2019s axes, turned about its origin and its own axes (turn about its Y, tilt about its X, spin about its Z), and scaled. Its Transform (and the gizmo) stay as they are.',
    params: MOVE_PARAMS,
};

const fromFields = (fields, extra = {}) => fields.map(([key, label, min, max, step]) => num(key, label, min, max, step, undefined, extra));

// Nod, as the protagonist, Sackboy and the cat share it.
const NOD = {
    title: 'Head nod',
    collapsed: true,
    params: [
        bool('nodOn', 'Nod', false),
        select('nodMode', 'Timing', [['bpm', 'Tempo'], ['kick', 'Kicks']], 'bpm', { when: (p) => p.nodOn }),
        // Unset, it is the project's tempo (model/tempo.js).
        num('bpm', 'BPM', 30, 240, 0.001, null, { tempo: true, when: (p) => p.nodOn && p.nodMode === 'bpm', rebuilds: true }),
        num('nodEvery', 'Every N', 1, 8, 1, 1, { when: (p) => p.nodOn, rebuilds: true }),
        num('nodDepth', 'Depth', 0, 40, 0.5, 12, { when: (p) => p.nodOn }),
        num('nodSharpness', 'Snap', 0.5, 6, 0.05, 1.6, { when: (p) => p.nodOn && p.nodMode === 'bpm' }),
        num('nodPhase', 'Beat offset', 0, 1, 0.01, 0, { when: (p) => p.nodOn && p.nodMode === 'bpm' }),
        num('nodGroove', 'Groove', 0, 1.5, 0.01, 0.35, { when: (p) => p.nodOn }),
        num('kickThreshold', 'Threshold', 0, 1, 0.005, 0.85, { when: (p) => p.nodOn && p.nodMode === 'kick', rebuilds: true }),
        num('kickLow', 'Low (Hz)', 20, 300, 1, 40, { when: (p) => p.nodOn && p.nodMode === 'kick', rebuilds: true }),
        num('kickHigh', 'High (Hz)', 40, 500, 1, 130, { when: (p) => p.nodOn && p.nodMode === 'kick', rebuilds: true }),
        num('kickGap', 'Min gap (s)', 0.05, 1, 0.01, 0.18, { when: (p) => p.nodOn && p.nodMode === 'kick', rebuilds: true }),
        num('nodRelease', 'Release (s)', 0.05, 1.2, 0.01, 0.3, { when: (p) => p.nodOn && p.nodMode === 'kick' }),
    ],
};

const VIEWS = (pointMax, sizeMax) => ({
    title: 'Draw as',
    params: [
        bool('viewTextured', 'Textured', true),
        bool('viewWire', 'Wireframe', false),
        bool('viewPoints', 'Points', false),
        bool('selfOcclude', 'Hide far side', true, { when: (p) => !p.viewTextured && (p.viewWire || p.viewPoints) }),
        select('wireColorMode', 'Wire colour', [['model', 'Model'], ['solid', 'Solid']], 'model', { when: (p) => p.viewWire }),
        color('wireColor', 'Wire', '#9fd8ff', { when: (p) => p.viewWire && p.wireColorMode === 'solid' }),
        num('wireThickness', 'Wire width', 0.0002, 0.008, 0.0001, 0.0016, { when: (p) => p.viewWire }),
        select('pointColorMode', 'Point colour', [['model', 'Model'], ['solid', 'Solid']], 'model', { when: (p) => p.viewPoints }),
        color('pointColor', 'Points', '#f2f0e6', { when: (p) => p.viewPoints }),
        num('pointCount', 'Points', 2000, pointMax, 1000, 24000, { when: (p) => p.viewPoints, rebuilds: true }),
        num('pointSize', 'Point size', 0.001, sizeMax, 0.0005, 0.014, { when: (p) => p.viewPoints }),
        OPACITY,
        bool('castShadow', 'Casts a shadow', true),
        ...PLACED_LAYER,
    ],
});

// A model's points can flow as the scan's do (engine/particleFlow.js), shown when he is drawn as points.
const MODEL_FLOW = SIM_GROUPS.map((g) => ({ ...g, when: (p) => !!p.viewPoints && (!g.when || g.when(p)) }));
// Their nod's tempo is the project's until given its own.
const MODEL_EXTRA_DEFAULTS = { ...SIM_DEFAULTS, bpm: null };

// A Sound spline's axes, as it starts: time across, loudness up, brightness in depth.
const MANIFOLD_AXIS_DEFAULTS = { axisX: 'time', axisY: 'loudness', axisZ: 'centroid' };

// ---- Equations and splines: how a curve is drawn ---------------------------------------
//
// Shared by the Equation and Spline types (engine/curveObject.js draws both).

export const CURVE_MODES = [
    ['points', 'Points'], ['solid', 'Solid'], ['wire', 'Wireframe'], ['voxels', 'Voxels'],
    ['seriesSolid', 'Series of solids'], ['seriesPoints', 'Series of points'], ['seriesWire', 'Series of wireframes'], ['seriesVoxels', 'Series of voxels'],
];
// What a mode draws, series or not: points, solid, wire or voxels.
const SERIES_OF = {
    seriesSolid: 'solid', seriesPoints: 'points', seriesWire: 'wire', seriesVoxels: 'voxels',
};
export const curveDraws = (p) => SERIES_OF[p.mode] || (['points', 'solid', 'wire', 'voxels'].includes(p.mode) ? p.mode : 'solid');
export const POINT_SHAPES = [
    ['square', 'Flat square'], ['disc', 'Flat disc'], ['tetra', 'Tetrahedron'], ['cube', 'Cube'],
    ['octa', 'Octahedron'], ['dodeca', 'Dodecahedron'], ['icosa', 'Icosahedron'], ['sphere', 'Sphere'],
];
// A curve's points can also be characters: little glyphs from a set you type.
const CURVE_POINT_SHAPES = [...POINT_SHAPES, ['glyphs', 'Characters']];
const glyphing = (p) => isPointsMode(p) && p.pointShape === 'glyphs';
// Wireframe draws a shape's own edges (a cube's twelve), not its triangles'.
export const POINT_STYLES = [['solid', 'Solid'], ['wire', 'Wireframe (edges)']];
export const isSeries = (p) => !!SERIES_OF[p.mode];
export const isPointsMode = (p) => curveDraws(p) === 'points';
const solidMode = (p) => !isPointsMode(p);
const tubeMode = (p) => curveDraws(p) === 'solid' && p.solidShape === 'tube';
const wireMode = (p) => curveDraws(p) === 'wire';
const voxelMode = (p) => curveDraws(p) === 'voxels';
// Drawn with a surface of its own (surfaceLook.js): a tube, or voxels.
const surfaced = (p) => tubeMode(p) || voxelMode(p);
const litDots = (p) => isPointsMode(p) && !!p.lit && p.pointStyle !== 'wire';
const growing = (p) => !!p.growOn;

const CURVE_LOOK_DEFAULTS = {
    visible: true,
    mode: 'solid',
    samples: 400,
    thickness: 0.02,
    thicknessUnits: 'world',
    widthStart: 1,
    widthEnd: 1,
    dotCount: 240,
    pointShape: 'tetra',
    pointStyle: 'solid',
    pointWire: 1.5,
    glyphChars: '0123456789',
    glyphOrder: 'random',
    glyphSeed: 0,
    glyphRate: 0,
    glyphFont: 'mono',
    glyphFontCustom: '',
    glyphWeight: 500,
    glyphItalic: false,
    dotSize: 0.04,
    spin: 0,
    jitter: 0,
    flowSpeed: 0,
    reactivity: 0,
    lit: false,
    opacity: 1,
    fadeStart: 1,
    fadeEnd: 1,
    depthLayer: 'front',
    castShadow: false,
    colorStart: '#ffffff',
    colorEnd: '#ffffff',
    reveal: 1,
    revealFrom: 'start',
    growOn: false,
    growStart: 0,
    growDur: 2,
    growEase: 'inOut',
    seriesCount: 6,
    seriesDX: 0,
    seriesDY: 0.15,
    seriesDZ: 0,
    seriesCentre: false,
    seriesLen: 0,
    seriesLenAt: 'end',
    seriesStagger: 0,
    seriesColors: true,
    seriesColorA: '#ff3b3b',
    seriesColorB: '#3bb0ff',
    posX: 0, posY: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 0, scale: 1,
};

// A spline's or an equation's spin: turning about the middle of its defining
// points (an equation's: of its curve), about the scene's own axes, at rates
// a controller can drive (model/spin.js).
const SPIN_DEFAULTS = { spinX: 0, spinY: 0, spinZ: 0 };
const SPIN_GROUP = {
    title: 'Spin',
    hint: 'Degrees a second about the scene\u2019s axes, around its centre (a spline\u2019s points\u2019, an equation\u2019s curve\u2019s). Linked rates ease rather than jump.',
    params: [
        num('spinX', 'About X (\u00b0/s)', -720, 720, 0.5, 0),
        num('spinY', 'About Y (\u00b0/s)', -720, 720, 0.5, 0),
        num('spinZ', 'About Z (\u00b0/s)', -720, 720, 0.5, 0),
    ],
};

// ---- Shapes ---------------------------------------------------------------------

export const SHAPE_KINDS = [
    ['box', 'Cube'], ['sphere', 'Sphere'], ['cylinder', 'Cylinder'], ['cone', 'Cone'], ['capsule', 'Capsule'],
    ['torus', 'Torus'], ['plane', 'Plane'], ['tetra', 'Tetrahedron'], ['octa', 'Octahedron'],
    ['dodeca', 'Dodecahedron'], ['icosa', 'Icosahedron'],
];
/** The ones the Add menu offers directly (the rest are a choice in the Shape menu). */
export const SHAPE_MENU = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'torus', 'plane'];
export const SHAPE_ROLES = [['solid', 'A real object (visible)'], ['occluder', 'An invisible stand-in (hides what’s behind)']];
const POLYHEDRA = ['tetra', 'octa', 'dodeca', 'icosa'];
const shapeIs = (...kinds) => (p) => kinds.includes(p.shape);
const shapeSolid = (p) => p.role !== 'occluder';
// What kind of surface a stand-in stands in for (engine/glowCatcher.js SURFACES).
const SURFACE_KINDS = [['matte', 'Matte (walls, ground)'], ['water', 'Water'], ['wet', 'Wet or glossy'], ['metal', 'Metal']];
const catching = (p) => p.catchGlow !== false;
const mirrors = (p) => catching(p) && p.surfReflect > 0;
// How a real surface takes the light (engine/glowCatcher.js), a stand-in's and a Lit area's.
const SURFACE_PARAMS = [
    select('surfKind', 'It is', SURFACE_KINDS, 'matte', { when: catching }),
    num('surfLit', 'Takes light', 0, 4, 0.01, SURFACE_DEFAULTS.surfLit, { when: catching }),
    num('surfAdd', 'Added glow', 0, 2, 0.01, SURFACE_DEFAULTS.surfAdd, { when: catching }),
    num('surfReflect', 'Reflects', 0, 10, 0.01, SURFACE_DEFAULTS.surfReflect, { when: catching, swing: 1 }),
    num('surfFacing', 'Head-on', 0, 1, 0.01, SURFACE_DEFAULTS.surfFacing, { when: mirrors }),
    num('surfRough', 'Blur', 0, 1, 0.01, SURFACE_DEFAULTS.surfRough, { when: mirrors }),
    num('surfRipple', 'Ripples', 0, 2, 0.01, SURFACE_DEFAULTS.surfRipple, { when: mirrors }),
    num('surfRippleSize', 'Ripple size', 0.01, 10, 0.01, SURFACE_DEFAULTS.surfRippleSize, { when: (p) => mirrors(p) && p.surfRipple > 0 }),
    num('surfRippleSpeed', 'Ripple speed', 0, 5, 0.01, SURFACE_DEFAULTS.surfRippleSpeed, { when: (p) => mirrors(p) && p.surfRipple > 0 }),
];

/** The groups that say how a curve is drawn; `v` is its parameter's name (t or u). */
function curveLookGroups(v) {
    return [
        {
            title: 'Draw as',
            hint: 'Sizes are in the curve\u2019s own units. Solid: a flat ribbon facing the camera, or a round tube (lit, glass, with its own Material) Thickness across. Wireframe: that tube\u2019s edges, its rings and the lines along it, in lines of a fixed width. Voxels: the curve, Thickness across, made of voxels Voxel size apart, on the scene\u2019s grid (they hop from cell to cell as it moves) or along it (turned with it); Fill the thickness fills it through, else one voxel across; Missing leaves some out, Scatter throws some off it (up to Scatter reach). Points: dots of a shape along it.',
            params: [
                VISIBLE,
                select('mode', 'Mode', CURVE_MODES, 'solid'),
                num('samples', 'Resolution', 8, 4000, 1, 400, { rebuilds: true, when: solidMode }),
                select('solidShape', 'Shape', [['ribbon', 'Flat ribbon (faces the camera)'], ['tube', 'Round tube']], 'ribbon', { when: (p) => curveDraws(p) === 'solid' }),
                num('thickness', 'Thickness', 0, 0.5, 0.0005, 0.02, { when: solidMode, swing: 0.02 }),
                select('thicknessUnits', 'Thickness in', [['world', 'Scene units'], ['pixels', 'Pixels (of 1080)']], 'world', { when: solidMode }),
                num('tubeSides', 'Sides', 3, 32, 1, 8, { when: (p) => tubeMode(p) || wireMode(p) }),
                bool('tubeCaps', 'Closed ends', true, { when: tubeMode }),
                num('wireRings', 'Rings', 0, 1000, 1, 48, { when: wireMode }),
                bool('wireAlong', 'Lines along it', true, { when: wireMode }),
                num('wireWidth', 'Line width (px)', 0.25, 12, 0.05, 1.5, { when: wireMode }),
                bool('arrows', 'Arrows', false, { when: wireMode }),
                num('arrowSize', 'Arrow size', 0.001, 1, 0.001, 0.06, { when: (p) => wireMode(p) && p.arrows }),
                num('voxelSize', 'Voxel size', 0.001, 1, 0.0005, 0.02, { when: voxelMode, swing: 0.02 }),
                select('voxelGrid', 'Voxels sit', [['grid', 'On a grid (the scene’s)'], ['along', 'Along it (turned with it)']], 'grid', { when: voxelMode }),
                bool('voxelSolid', 'Fill the thickness', true, { when: voxelMode }),
                num('dropout', 'Missing', 0, 0.95, 0.01, 0, { when: voxelMode }),
                num('scatter', 'Scatter', 0, 1, 0.01, 0, { when: voxelMode }),
                num('scatterReach', 'Scatter reach', 0, 2, 0.001, 0.1, { when: (p) => voxelMode(p) && p.scatter > 0 }),
                ...voxelShapeParams(voxelMode),
                ...voxelSpinParams(voxelMode),
                num('dotCount', 'Points', 1, 5000, 1, 240, { rebuilds: true, when: isPointsMode }),
                select('pointShape', 'Point shape', CURVE_POINT_SHAPES, 'tetra', { when: isPointsMode }),
                // Each point is one of these; spaces are skipped, and one typed twice counts once.
                string('glyphChars', 'Characters', '0123456789', { when: glyphing }),
                select('glyphOrder', 'Picked', [['random', 'Evenly at random'], ['order', 'In turn along it']], 'random', { when: glyphing }),
                num('glyphSeed', 'Shuffle', 0, 999, 1, 0, { when: (p) => glyphing(p) && p.glyphOrder !== 'order' }),
                num('glyphRate', 'Change (/s)', 0, 30, 0.1, 0, { when: glyphing }),
                select('glyphFont', 'Font', FONTS.map(([id, label]) => [id, label]), 'mono', { when: glyphing }),
                string('glyphFontCustom', 'Font name', '', { when: (p) => glyphing(p) && p.glyphFont === 'custom' }),
                select('glyphWeight', 'Weight', [100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [w, String(w)]), 500, { when: glyphing }),
                bool('glyphItalic', 'Italic', false, { when: glyphing }),
                select('pointStyle', 'Points drawn', POINT_STYLES, 'solid', { when: (p) => isPointsMode(p) && p.pointShape !== 'glyphs' }),
                num('pointWire', 'Edge width (px)', 0.25, 12, 0.05, 1.5, { when: (p) => isPointsMode(p) && p.pointStyle === 'wire' && p.pointShape !== 'glyphs' }),
                num('dotSize', 'Point size', 0.001, 0.5, 0.001, 0.04, { when: isPointsMode }),
                num('spin', 'Spin (\u00b0/s)', -720, 720, 1, 0, { when: (p) => isPointsMode(p) && p.pointShape !== 'square' && p.pointShape !== 'disc' }),
                num('jitter', 'Jitter', 0, 1, 0.001, 0, { when: isPointsMode }),
                num('flowSpeed', 'Flow', -2, 2, 0.01, 0, { when: isPointsMode }),
                num('reactivity', 'Bass pulse', 0, 3, 0.01, 0, { when: isPointsMode }),
                bool('lit', 'Lit', false, { when: isPointsMode }),
                num('widthStart', 'Start size \u00d7', 0, 4, 0.01, 1),
                num('widthEnd', 'End size \u00d7', 0, 4, 0.01, 1),
                OPACITY,
                num('fadeStart', 'Start opacity \u00d7', 0, 1, 0.01, 1),
                num('fadeEnd', 'End opacity \u00d7', 0, 1, 0.01, 1),
                bool('castShadow', 'Casts a shadow', false),
                ...PLACED_LAYER,
            ],
        },
        {
            title: 'Colour',
            hint: `From Start to End along the curve (each copy of a series its own colour if Colour by copy). ${GRADIENT_HINT}`,
            params: [
                color('colorStart', 'Start', '#ffffff'),
                color('colorEnd', 'End', '#ffffff'),
                ...gradientParams((p) => !(isSeries(p) && p.seriesColors !== false)),
                bool('seriesColors', 'Colour by copy', true, { when: isSeries }),
                color('seriesColorA', 'First copy', '#ff3b3b', { when: (p) => isSeries(p) && p.seriesColors }),
                color('seriesColorB', 'Last copy', '#3bb0ff', { when: (p) => isSeries(p) && p.seriesColors }),
            ],
        },
        {
            title: 'Material',
            when: (p) => surfaced(p) || wireMode(p) || litDots(p),
            hint: `${SURFACE_HINT} Its colour is the curve\u2019s (Colour), along it. A wireframe takes only Glow.`,
            params: [
                shadingParam(surfaced),
                ...surfaceParams(surfaced),
                ...surfaceParams(litDots, () => true).filter((d) => d.key !== 'glow'),
                num('glow', 'Glow', 0, 10, 0.01, 0, { when: wireMode }),
                num('glowRamp', 'Glow toward the end', -1, 1, 0.01, 0, { when: (p) => (surfaced(p) || wireMode(p)) && p.glow > 0 && (wireMode(p) || p.shading !== 'normal') }),
                bool('receiveShadow', 'Takes shadows', true, { when: (p) => surfaced(p) && litShading(p) }),
            ],
        },
        surfaceGlassGroup(surfaced),
        {
            title: 'Series',
            when: isSeries,
            hint: 'k is the copy number (0 first) in equations.',
            params: [
                num('seriesCount', 'Copies', 1, 64, 1, 6, { rebuilds: true }),
                num('seriesDX', 'Step X', -5, 5, 0.001, 0),
                num('seriesDY', 'Step Y', -5, 5, 0.001, 0.15),
                num('seriesDZ', 'Step Z', -5, 5, 0.001, 0),
                bool('seriesCentre', 'Centred on the original', false),
                num('seriesLen', 'Length change', -10, 10, 0.001, 0),
                select('seriesLenAt', 'At', [['end', 'The end'], ['start', 'The start'], ['both', 'Both ends']], 'end', { when: (p) => p.seriesLen !== 0 }),
                num('seriesStagger', 'Grow stagger (s)', 0, 5, 0.01, 0, { when: growing }),
            ],
        },
        EMIT_GROUP,
        {
            title: 'Growth',
            params: [
                num('reveal', 'Drawn', 0, 1, 0.001, 1),
                select('revealFrom', 'Grows from', [['start', 'The start'], ['end', 'The end'], ['centre', 'The middle']], 'start'),
                bool('growOn', 'Grow over time', false),
                num('growStart', 'Starts at (s)', 0, 600, 0.01, 0, { when: growing }),
                num('growDur', 'Takes (s)', 0.01, 60, 0.01, 2, { when: growing }),
                select('growEase', 'Ease', [['linear', 'Linear'], ['in', 'In'], ['out', 'Out'], ['inOut', 'In-out']], 'inOut', { when: growing }),
            ],
        },
    ];
}

// Text and images laid onto the scan: shrunk onto its mesh, and painted
// into its texture (shaded by the scan's own picture of the surface there).
const onScan = (p) => p.space !== 'frame' && !p.faceCamera;
const ON_SCAN_DEFAULTS = {
    wrapOn: false,
    wrapAmount: 1,
    wrapLift: 0.2,
    wrapReach: 0.5,
    wrapDetail: 24,
    paintOn: false,
    paintAmount: 1,
    paintLight: 1.6,
    paintTint: 0.3,
};
const ON_SCAN_GROUP = {
    title: 'On the scan',
    when: onScan,
    hint: 'Shrink: each point of it moves onto the nearest surface of the scan\u2019s mesh, so it follows the wall or ground it is on. Paint: shaded by the scan\u2019s own texture where it lies, so the surface\u2019s light and grain come through it, as on paint, instead of it glowing over the shot.',
    params: [
        bool('wrapOn', 'Shrink to the mesh', false),
        num('wrapAmount', 'How far', 0, 1, 0.01, 1, { when: (p) => p.wrapOn }),
        num('wrapLift', 'Lift (cm)', 0, 5, 0.01, 0.2, { when: (p) => p.wrapOn }),
        num('wrapReach', 'Reach', 0.01, 3, 0.01, 0.5, { rebuilds: true, when: (p) => p.wrapOn || p.paintOn }),
        num('wrapDetail', 'Detail', 2, 96, 1, 24, { rebuilds: true, when: (p) => p.wrapOn || p.paintOn }),
        bool('paintOn', 'Paint into the scan texture', false),
        num('paintAmount', 'Amount', 0, 1, 0.01, 1, { when: (p) => p.paintOn }),
        num('paintLight', 'Brightness', 0, 4, 0.01, 1.6, { when: (p) => p.paintOn }),
        num('paintTint', 'Takes its colour', 0, 1, 0.01, 0.3, { when: (p) => p.paintOn }),
    ],
};

// The scan's points and its wireframe each have their own placement against
// the scan (swollen a little, slid a little: they sit on its surface, so
// drawn exactly there they flicker against it) and their own spectrum pulse,
// so either can move without the other.
const OVERLAY_DEFAULTS = { overscale: 1, overlayX: 0, overlayY: 0, overlayZ: 0 };
const OVERLAY_GROUP = {
    title: 'Placement',
    collapsed: true,
    hint: 'Against the scan: swell grows it about the scan\u2019s origin, the offsets slide it.',
    params: [
        num('overscale', 'Swell', 1, 1.08, 0.0005, 1),
        num('overlayX', 'Offset X', -0.3, 0.3, 0.001, 0),
        num('overlayY', 'Offset Y', -0.3, 0.3, 0.001, 0),
        num('overlayZ', 'Offset Z', -0.3, 0.3, 0.001, 0),
    ],
};
export const PULSE_KEYS = ['scatter', 'freqLow', 'freqHigh', 'pulseMode', 'pulseX', 'pulseY', 'pulseZ', 'pulseDir', 'pulsePlane', 'pulseLine'];
const PULSE_DEFAULTS = {
    scatter: 0.002, freqLow: 0, freqHigh: 1,
    pulseMode: 'radial', pulseX: 0, pulseY: 0, pulseZ: 0, pulseDir: 'up', pulsePlane: null, pulseLine: null,
};
const PULSE_GROUPS = [
    {
        title: 'Spectrum pulse',
        params: [
            num('react', 'Amount', 0, 3, 0.01, 0),
            num('scatter', 'Scatter', 0, 1, 0.001, 0.002),
            num('freqLow', 'Freq low', 0, 1, 0.01, 0),
            num('freqHigh', 'Freq high', 0, 1, 0.01, 1),
            select('pulseMode', 'From', [['radial', 'Point'], ['directional', 'Direction'], ['plane', 'Plane'], ['line', 'Line']], 'radial'),
            num('pulseX', 'Origin X', -4, 4, 0.01, 0, { when: (p) => p.pulseMode === 'radial' }),
            num('pulseY', 'Origin Y', -4, 4, 0.01, 0, { when: (p) => p.pulseMode === 'radial' }),
            num('pulseZ', 'Origin Z', -4, 4, 0.01, 0, { when: (p) => p.pulseMode === 'radial' }),
            select('pulseDir', 'Direction', [['up', 'Up'], ['down', 'Down'], ['right', '+X'], ['left', '\u2212X'], ['toward', '+Z'], ['away', '\u2212Z']], 'up', { when: (p) => p.pulseMode === 'directional' }),
        ],
    },
    { title: 'Pulse shape', custom: 'pulseShape', when: (p) => p.pulseMode === 'plane' || p.pulseMode === 'line' },
];

/** An effect working on the whole program (not aimed at one video track: its Apply to). */
const onProgram = (p) => !p.target || p.target === 'program';

/**
 * The Blob Tracker's own settings (what it finds; how its boxes, labels
 * and connections look): the effect's (`k` none), or a window's (keys
 * prefixed `k`, titled after `title`, shown when `on`).
 */
function blobGroups(k = '', title = '', on = null) {
    const labelsOn = (p) => p[`${k}showLabels`] !== false;
    const groups = [
        {
            title: `${title}Detection`,
            params: [
                num(`${k}threshold`, 'Threshold', 0, 255, 1, BLOB_DEFAULTS.threshold),
                bool(`${k}invert`, 'Track dark', BLOB_DEFAULTS.invert),
                num(`${k}minArea`, 'Min size', 1, 120, 1, BLOB_DEFAULTS.minArea),
                num(`${k}maxSize`, 'Max size (% of frame)', 0.1, 100, 0.1, BLOB_DEFAULTS.maxSize),
                num(`${k}maxBoxes`, 'Max boxes', 1, 30, 1, BLOB_DEFAULTS.maxBoxes, { rebuilds: true }),
                num(`${k}smoothing`, 'Smoothing', 0, 0.95, 0.01, BLOB_DEFAULTS.smoothing),
            ],
        },
        {
            title: `${title}Boxes`,
            params: [
                bool(`${k}showBoxes`, 'Show boxes', true),
                select(`${k}boxStyle`, 'Style', [['corners', 'Corners'], ['box', 'Box'], ['cross', 'Cross']], BLOB_DEFAULTS.boxStyle),
                num(`${k}crossSize`, 'Cross size', 1, 200, 0.5, BLOB_DEFAULTS.crossSize, { when: (p) => p[`${k}boxStyle`] === 'cross' }),
                color(`${k}boxColor`, 'Colour', BLOB_DEFAULTS.boxColor),
                num(`${k}lineWidth`, 'Line width', 0.5, 12, 0.5, BLOB_DEFAULTS.lineWidth),
                num(`${k}boxOpacity`, 'Opacity', 0, 1, 0.01, BLOB_DEFAULTS.boxOpacity),
                num(`${k}borderRadius`, 'Radius', 0, 48, 1, BLOB_DEFAULTS.borderRadius),
                num(`${k}glow`, 'Glow', 0, 40, 1, BLOB_DEFAULTS.glow),
                num(`${k}blur`, 'Blur', 0, 10, 0.1, BLOB_DEFAULTS.blur),
            ],
        },
        {
            title: `${title}Labels`,
            hint: `Sizes are pixels at 1280 wide. Labels can use ${LABEL_TOKENS}.`,
            params: [
                bool(`${k}showLabels`, 'Show labels', true),
                select(`${k}labelText`, 'Says', LABEL_TEXTS.map(([id, name]) => [id, name]), BLOB_DEFAULTS.labelText, { when: labelsOn }),
                string(`${k}labelTemplate`, 'Template', BLOB_DEFAULTS.labelTemplate, { when: (p) => labelsOn(p) && p[`${k}labelText`] === 'custom', placeholder: '#{id}  {area}' }),
                select(`${k}labelFont`, 'Font', GLYPH_FONTS.map(([id, name]) => [id, name]), BLOB_DEFAULTS.labelFont, { when: labelsOn }),
                string(`${k}labelFontCustom`, 'Font name', '', { when: (p) => labelsOn(p) && p[`${k}labelFont`] === 'custom', placeholder: 'Installed font' }),
                select(`${k}labelWeight`, 'Weight', GLYPH_WEIGHTS.map((w) => [w, String(w)]), BLOB_DEFAULTS.labelWeight, { when: labelsOn }),
                select(`${k}labelPlace`, 'Place', LABEL_PLACES, BLOB_DEFAULTS.labelPlace, { when: labelsOn }),
                num(`${k}labelSize`, 'Text size', 4, 64, 0.5, BLOB_DEFAULTS.labelSize, { when: labelsOn }),
                num(`${k}labelGap`, 'Gap to box', -40, 80, 0.5, BLOB_DEFAULTS.labelGap, { when: labelsOn }),
                num(`${k}labelPadX`, 'Padding across', 0, 40, 0.5, BLOB_DEFAULTS.labelPadX, { when: labelsOn }),
                num(`${k}labelPadY`, 'Padding down', 0, 40, 0.5, BLOB_DEFAULTS.labelPadY, { when: labelsOn }),
                num(`${k}labelRadius`, 'Radius', -1, 48, 1, BLOB_DEFAULTS.labelRadius, { when: labelsOn }),
                color(`${k}labelColor`, 'Fill', BLOB_DEFAULTS.labelColor, { when: labelsOn }),
                num(`${k}labelOpacity`, 'Fill opacity', 0, 1, 0.01, BLOB_DEFAULTS.labelOpacity, { when: labelsOn }),
                color(`${k}labelTextColor`, 'Text', BLOB_DEFAULTS.labelTextColor, { when: labelsOn }),
                bool(`${k}labelOutline`, 'Outline', BLOB_DEFAULTS.labelOutline, { when: labelsOn }),
                color(`${k}labelOutlineColor`, 'Outline colour', BLOB_DEFAULTS.labelOutlineColor, { when: (p) => labelsOn(p) && p[`${k}labelOutline`] }),
                num(`${k}labelOutlineWidth`, 'Outline width', 0, 8, 0.25, BLOB_DEFAULTS.labelOutlineWidth, { when: (p) => labelsOn(p) && p[`${k}labelOutline`] }),
                num(`${k}labelOutlineOpacity`, 'Outline opacity', 0, 1, 0.01, BLOB_DEFAULTS.labelOutlineOpacity, { when: (p) => labelsOn(p) && p[`${k}labelOutline`] }),
            ],
        },
        {
            title: `${title}Connections`,
            collapsed: true,
            params: [
                bool(`${k}showConnections`, 'Show', BLOB_DEFAULTS.showConnections),
                color(`${k}connectionColor`, 'Colour', BLOB_DEFAULTS.connectionColor, { when: (p) => p[`${k}showConnections`] }),
                num(`${k}connectionCurve`, 'Curvature', 0, 1, 0.01, BLOB_DEFAULTS.connectionCurve, { when: (p) => p[`${k}showConnections`] }),
                num(`${k}connectionShuffle`, 'Reshuffle (s)', 0, 10, 0.1, BLOB_DEFAULTS.connectionShuffle, { when: (p) => p[`${k}showConnections`] }),
            ],
        },
    ];
    return on ? groups.map((g) => ({ ...g, collapsed: true, when: on })) : groups;
}

/** `defaults` with every key prefixed `k`. */
const prefixed = (defaults, k) => Object.fromEntries(Object.entries(defaults).map(([key, v]) => [`${k}${key}`, v]));


// ---- Glyphs -------------------------------------------------------------------------
//
// A bitmap made of voxels (engine/glyphObject.js): one glyph from the
// library, text in a font or in a bitmap font set, or a swarm of glyphs.

const glyphText = (p) => p.source === 'text' || p.source === 'set';
const fontText = (p) => p.source === 'text';
const swarmFont = (p) => p.glyphFrom === 'font';
const notGlassOrNormal = (p) => p.shading !== 'glass' && p.shading !== 'normal';
const GLYPH_WEIGHT_MENU = [100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [w, String(w)]);
const GLYPH_CURVE_DEFAULT = [[0, 1], [1, 1]];

const glyphFontParams = (on) => [
    select('fontFamily', 'Font', FONTS.map(([id, label]) => [id, label]), 'grotesk', { when: on }),
    string('fontCustom', 'Font name', '', { when: (p) => on(p) && p.fontFamily === 'custom', placeholder: 'An installed font' }),
    select('weight', 'Weight', GLYPH_WEIGHT_MENU, 700, { when: on }),
    bool('italic', 'Italic', false, { when: on }),
    num('textRows', 'Height (cells)', 4, 64, 1, 12, { when: on }),
    num('threshold', 'Threshold', 0.05, 0.95, 0.01, 0.45, { when: on }),
];

const glyphVoxelGroup = (swarm) => ({
    title: 'Voxels',
    hint: `Each filled cell is a voxel${swarm ? ' (every glyph’s the same size: the tallest glyph is Size high)' : ''}. Radius rounds a cube from sharp (0) to a sphere (1). Fill is how much of its cell each voxel fills: shrunk or grown about the cell’s middle. Depth stacks the glyph in layers, a whole number of voxels deep. Voxel spin turns every voxel on its own, about an axis of each one’s own or one of the glyph’s (the whole ${swarm ? 'glyph’s' : 'glyph’s, or each letter’s,'} spin is under Spin); Voxels in step turns them all alike. Detail is how finely round shapes are made (0: by how many voxels there are).`,
    params: [
        ...voxelShapeParams(),
        num('layers', 'Depth (voxels)', 1, 32, 1, 1),
        select('layersGo', 'Goes', [['back', 'Behind its face'], ['both', 'Both ways (centred)'], ['front', 'Out of its face']], 'back', { when: (p) => p.layers > 1 }),
        num('layerGap', 'Layer spacing', 0, 4, 0.01, 1, { when: (p) => p.layers > 1 }),
        num('layerFade', 'Darker towards the back', 0, 1, 0.01, 0, { when: (p) => p.layers > 1 }),
        ...voxelSpinParams(),
    ],
});

const glyphLookGroups = (swarm) => [
    {
        title: 'Look',
        hint: `Lit: Roughness, Metalness and Specular are its surface (Reflections: the Background’s world, or a plain studio, in it); Glow makes it shine in its own colours (a Glow effect blooms it). Colour can be one, a gradient${swarm ? ' up each glyph' : ''} or random between A and B${swarm ? ', or by depth (near A, far B)' : ''}. A gradient (and by depth) runs as Runs, Starts and Finishes changing at, Blend, Repeats and Shift say: ${GRADIENT_HINT}`,
        params: [
            shadingParam(),
            select('colorMode', 'Colour', [
                ['solid', 'One colour'], ['gradient', swarm ? 'Gradient up each glyph (A → B)' : 'Gradient (A → B)'], ['random', 'Random between A and B'],
                ...(swarm ? [['depth', 'By depth (near A, far B)']] : []),
            ], 'solid', { when: notGlassOrNormal }),
            color('color', 'Colour', '#ffffff', { when: notGlassOrNormal }),
            color('colorB', 'Colour B', '#ff4fa3', { when: (p) => notGlassOrNormal(p) && (p.colorMode !== 'solid' || (p.flowOn && p.flowColor > 0)) }),
            ...(swarm ? [] : [select('gradientAxis', 'Gradient runs', [['up', 'Bottom to top'], ['across', 'Left to right'], ['out', 'Middle out'], ['depth', 'Front to back']], 'up', { when: (p) => notGlassOrNormal(p) && p.colorMode === 'gradient' })]),
            ...gradientParams((p) => notGlassOrNormal(p) && (p.colorMode === 'gradient' || p.colorMode === 'depth')),
            ...surfaceParams(),
            OPACITY,
            bool('castShadow', 'Casts a shadow', true, { when: (p) => p.shading !== 'glass' }),
            bool('receiveShadow', 'Takes shadows', true, { when: (p) => (p.shading || 'lit') === 'lit' }),
            ...PLACED_LAYER,
        ],
    },
    surfaceGlassGroup(),
];

const glyphFlowGroup = (swarm) => {
    const on = (p) => !!p.flowOn;
    const stream = (p) => on(p) && p.flowMode === 'stream';
    return {
        title: 'Flow field',
        hint: swarm
            ? 'A field of swirls the glyphs move through. Sway: each moves about its place (Move, in scene units). Stream: each leaves its place along the flow and re-forms there, a Life at a time (Move is its speed, Drift pushes them all one way). Each of the rest is how much the field does that to them where they are: Swell grows and shrinks them, Turn turns them, Colour pulls them toward Colour B. Scale is the size of its swirls (scene units).'
            : 'A field of swirls through the glyph, changing over time. Each of these is how much it does that to every voxel where it is: Move pushes them (in voxels), Swell grows and shrinks them, Turn turns them, Colour pulls them toward Colour B. Scale is the size of its swirls, in voxels.',
        params: [
            bool('flowOn', 'On', false),
            ...(swarm ? [select('flowMode', 'Kind', [['sway', 'Sway about their places'], ['stream', 'Stream (leave and re-form)']], 'sway', { when: on })] : []),
            num('flowScale', 'Scale', swarm ? 0.02 : 0.5, swarm ? 20 : 64, 0.01, swarm ? 1 : 6, { when: on }),
            num('flowChange', 'Change', 0, 5, 0.01, 0.4, { when: on }),
            num('flowMove', 'Move', 0, swarm ? 10 : 16, 0.001, swarm ? 0.1 : 0.5, { when: on }),
            num('flowLife', 'Life (s)', 0.1, 30, 0.01, 4, { when: stream }),
            num('drift', 'Drift', 0, 4, 0.01, 0, { when: stream }),
            select('driftDir', 'Drift toward', [['up', 'Up'], ['down', 'Down'], ['right', '+X'], ['left', '−X'], ['toward', '+Z'], ['away', '−Z']], 'up', { when: (p) => stream(p) && p.drift > 0 }),
            num('flowFill', 'Swell', 0, 2, 0.01, 0, { when: on }),
            num('flowTurn', 'Turn', 0, 2, 0.01, 0, { when: on }),
            num('flowColor', 'Colour (toward B)', 0, 2, 0.01, 0, { when: on }),
        ],
    };
};

// The whole glyph's spin (a swarm's: each glyph's; text's: as a whole, or
// each letter or line). Rates are integrated (model/spin.js integralsAt), so
// a rate linked to a controller speeds up and slows down rather than jumping.
export const GLYPH_SPIN_RATES = ['spinRate', 'turnRate', 'tiltRate', 'tumbleRate', 'rockRate'];
const glyphSpinGroup = (swarm) => {
    const each = (p) => swarm || (glyphText(p) && (p.spinEach || 'whole') !== 'whole');
    const turning = (p) => !!(p.spinRate || p.turnRate || p.tiltRate || p.tumbleRate || p.rockAmt);
    const anySpin = (p) => !!(p.spinRate || p.turnRate || p.tiltRate);
    return {
        title: 'Spin',
        hint: swarm
            ? 'Turns each glyph as a whole, about its own axes, in degrees a second: Spin about its face, Turn about its up, Tilt about its width; Tumble about an axis of each one’s own. Rock swings it back and forth (degrees each way, swings a second) about one of its axes. About is where in each glyph it turns. Speeds vary makes some faster and some slower (Some the other way turns half of them backwards); Start angles: each its own, all in step, or a wave across, up or through the depth (Stagger is how far ahead one end is of the other). Steps makes it tick round, that many degrees at a time. Linked rates speed up and slow down rather than jump. Facing (under Each glyph) comes first: a glyph facing the camera spins on its face.'
            : 'Turns the whole glyph (or text: each letter, or each line, on its own) about its own axes, in degrees a second: Spin about its face, Turn about its up, Tilt about its width; Tumble about an axis of its own. Rock swings it back and forth (degrees each way, swings a second) about one of its axes. About is where in it (in each letter) it turns. With letters or lines, Speeds vary makes some faster (Some the other way turns half backwards), and Start angles sets them each their own, all in step, or a wave across or up (Stagger is how far ahead one end is of the other). Steps makes it tick round, that many degrees at a time. Linked rates speed up and slow down rather than jump. It turns inside its Transform and Move, and with Face the camera on, on its face to the camera.',
        params: [
            ...(swarm ? [] : [select('spinEach', 'Spins', [['whole', 'As a whole'], ['letter', 'Each letter'], ['line', 'Each line']], 'whole', { when: glyphText })]),
            num('spinRate', 'Spin (°/s)', -1440, 1440, 0.5, 0),
            num('turnRate', 'Turn (°/s)', -1440, 1440, 0.5, 0),
            num('tiltRate', 'Tilt (°/s)', -1440, 1440, 0.5, 0),
            num('tumbleRate', 'Tumble (°/s)', -1440, 1440, 0.5, 0),
            num('rockAmt', 'Rock (°)', 0, 180, 0.5, 0),
            num('rockRate', 'Rock speed (/s)', 0, 20, 0.01, 1, { when: (p) => !!p.rockAmt }),
            select('rockAxis', 'Rocks about', [['face', 'Its face (Z)'], ['up', 'Its up (Y)'], ['width', 'Its width (X)']], 'face', { when: (p) => !!p.rockAmt }),
            select('pivot', 'About', [['middle', 'Its middle'], ['bottom', 'Its foot'], ['top', 'Its top'], ['left', 'Its left side'], ['right', 'Its right side']], 'middle', { when: turning }),
            num('spinStep', 'Steps (°)', 0, 180, 0.5, 0, { when: anySpin }),
            num('spinVar', 'Speeds vary', 0, 1, 0.01, 0, { when: (p) => each(p) && turning(p) }),
            bool('spinBoth', 'Some the other way', false, { when: (p) => each(p) && turning(p) }),
            select('spinStart', 'Start angles', [
                ['random', 'Each its own'], ['together', 'All in step'], ['across', 'A wave across'], ['up', 'A wave up'],
                ...(swarm ? [['depth', 'A wave through the depth']] : []),
            ], 'random', { when: (p) => each(p) && turning(p) }),
            num('spinStagger', 'Stagger (°)', -1440, 1440, 1, 180, { when: (p) => each(p) && turning(p) && ['across', 'up', 'depth'].includes(p.spinStart) }),
        ],
    };
};

const GLYPH_EMIT_GROUP = {
    ...EMIT_GROUP,
    hint: `Its voxels light what is near them, in their own colours, where they are now. ${EMIT_HINT}`,
};

const GLYPH_COMMON_DEFAULTS = {
    visible: true, opacity: 1, depthLayer: 'front', ...EMIT_DEFAULTS, ...PATCH_MOVE,
    fontFamily: 'grotesk', fontCustom: '', weight: 700, italic: false, textRows: 12, threshold: 0.45,
    spinEach: 'whole', spinRate: 0, turnRate: 0, tiltRate: 0, tumbleRate: 0, rockAmt: 0, rockRate: 1, rockAxis: 'face', pivot: 'middle',
    spinStep: 0, spinVar: 0, spinBoth: false, spinStart: 'random', spinStagger: 180, voxelSpinAxis: 'random', voxelSpinTogether: false,
};

export const OBJECT_TYPES = {
    // ---- A take's own scene --------------------------------------------------

    // A depth take's Take has `depthTake: true` among its params (set when
    // the scene is made, never shown): its lens shows, its scan colour doesn't.
    take: {
        label: 'Take',
        category: 'scene',
        unique: true,
        gizmo: 'offset',
        defaults: {
            offsetX: 0, offsetY: 0, offsetZ: 0, rotX: 0, rotY: 0, rotZ: 0, scale: 1,
            bgColor: '#000000', ...BACKGROUND_DEFAULTS, ...PICTURE_GRADE_DEFAULTS, mattesOn: true, mattesOverHidden: false, occlude: false, focalScale: 1,
        },
        groups: [
            {
                title: 'Lens',
                when: (p) => !!p.depthTake,
                custom: 'depthLens',
                hint: 'The depth is unprojected through this lens, and the take\u2019s camera films through it, so the points stay on the footage whatever it is. A wider lens (lower) spreads the scene out sideways; a longer one (higher) narrows it.',
                params: [num('focalScale', 'Focal length \u00d7', 0.25, 4, 0.001, 1)],
            },
            {
                title: 'Alignment nudge',
                hint: 'Nudges the scan against its footage.',
                params: [
                    num('offsetX', 'Offset X', -0.5, 0.5, 0.001, 0),
                    num('offsetY', 'Offset Y', -0.5, 0.5, 0.001, 0),
                    num('offsetZ', 'Offset Z', -0.5, 0.5, 0.001, 0),
                    num('rotX', 'Rotate X', -15, 15, 0.1, 0),
                    num('rotY', 'Rotate Y', -15, 15, 0.1, 0),
                    num('rotZ', 'Rotate Z', -15, 15, 0.1, 0),
                    num('scale', 'Scale', 0.8, 1.25, 0.001, 1),
                ],
            },
            {
                title: 'Scene',
                params: [
                    bool('occlude', 'Hide behind scan', false, { when: (p) => !p.depthTake }),
                    bool('occlude', 'Hide behind the depth', false, { when: (p) => !!p.depthTake }),
                    bool('mattesOn', 'Use mattes (holdouts & windows)', true),
                    bool('mattesOverHidden', 'Mattes show over hidden footage', false, { when: (p) => p.mattesOn !== false }),
                ],
            },
            {
                title: 'Scene geometry',
                when: (p) => !!p.depthTake,
                custom: 'sceneGeometry',
                hint: 'What of the real scene light and shadow land on. The depth takes them itself; fitted geometry (invisible stand-ins on its ground, walls and surfaces) takes them cleaner, each as the kind of surface it is (its Surface), and takes over from the depth wherever it covers. Added glow is how much of the light shows in its own colour, on ground too dark to brighten.',
                params: [
                    bool('depthShadows', 'The depth catches shadows', true),
                    bool('depthGlow', 'The depth takes light', true),
                    num('depthAdd', 'Added glow on it', 0, 2, 0.01, 0.2, { when: (p) => p.depthGlow !== false }),
                ],
            },
            {
                title: 'Scan colour',
                custom: 'scanLook',
                when: (p) => !p.depthTake,
                collapsed: true,
                hint: 'Saved with the take, not the project.',
            },
            BACKGROUND_GROUP,
            BACKGROUND_GRADE_GROUP,
            { title: 'Roto', custom: 'roto', collapsed: true },
        ],
    },

    // An empty 3D stage's own settings (a take's are on its Take).
    stage: {
        label: 'Stage',
        category: 'scene',
        unique: true,
        defaults: { bgColor: '#000000', ...BACKGROUND_DEFAULTS, ...PICTURE_GRADE_DEFAULTS },
        groups: [BACKGROUND_GROUP, BACKGROUND_GRADE_GROUP],
    },

    footage: {
        label: 'Footage',
        category: 'scene',
        unique: true,
        defaults: { visible: true, opacity: 1, ...PICTURE_GRADE_DEFAULTS },
        groups: [
            { title: 'Footage', params: [VISIBLE, OPACITY] },
            { title: 'Grade', panel: 'grade', params: PICTURE_GRADE },
        ],
    },

    scanPoints: {
        label: 'Scan points',
        category: 'scene',
        unique: true,
        gizmo: 'pulse',
        defaults: {
            visible: false, depthLayer: 'front', colorMode: 'scan', color: '#f2f0e6', size: 1.6, opacity: 1,
            density: 0.6, attenuate: true, react: 0,
            ...PICTURE_GRADE_DEFAULTS,
            ...PULSE_DEFAULTS,
            ...OVERLAY_DEFAULTS,
            ...SIM_DEFAULTS,
            ...WISP_DEFAULTS,
        },
        groups: [
            {
                title: 'Points',
                hint: 'Density 1 is every point the scan was published with; above 1, more are sampled from the scan mesh itself (every part, with its edits), up to 8 times as many.',
                params: [
                    VISIBLE,
                    select('colorMode', 'Colour', [['scan', 'Scan'], ['solid', 'Solid']], 'scan'),
                    color('color', 'Solid', '#f2f0e6', { when: (p) => p.colorMode === 'solid' }),
                    num('size', 'Size', 0.1, 8, 0.1, 1.6),
                    num('density', 'Density', 0.01, 8, 0.01, 0.6),
                    OPACITY,
                    bool('attenuate', 'Perspective size', true),
                    ...LAYER,
                ],
            },
            { title: 'Grade', panel: 'grade', hint: GRADE_HINT, params: PICTURE_GRADE },
            ...PULSE_GROUPS,
            OVERLAY_GROUP,
            EMIT_GROUP,
            ...SIM_GROUPS,
            ...WISP_GROUPS,
        ],
    },

    scanMesh: {
        label: 'Scan mesh',
        category: 'scene',
        unique: true,
        defaults: {
            visible: false, depthLayer: 'front', shading: 'matte', color: '#2b4bdf', opacity: 1, meshSource: 'shared',
            occludeSource: 'drawn', shadowSource: 'drawn', glowSource: 'drawn',
            meshNormals: 'scan', meshDetail: 0, meshRelax: 0,
            ...PICTURE_GRADE_DEFAULTS,
        },
        groups: [{
            title: 'Mesh',
            params: [
                VISIBLE,
                select('meshSource', 'Geometry', MESH_SOURCES, 'shared'),
                select('shading', 'Shading', [['textured', 'Scan'], ['matte', 'Matte'], ['shaded', 'Shaded'], ['normal', 'Normal']], 'matte'),
                color('color', 'Colour', '#2b4bdf', { when: (p) => p.shading === 'matte' || p.shading === 'shaded' }),
                OPACITY,
                ...LAYER,
            ],
        }, {
            title: 'Surface',
            hint: 'How smooth it is drawn (engine/scanSmooth.js). Normals: smooth joins the scan\u2019s pieces across their texture seams, so it shades as one surface instead of in patches; as the scan keeps the seams; faceted shades each triangle flat. Detail splits every triangle in four (each step), rounding its outline while the scan\u2019s own points stay where they are, so it still sits on the footage (up to 3 million triangles). Relax irons out bumps, but moves the surface a little. Mesh edits are made on the scan as it is; what is drawn follows them. A big scan takes a moment to remake.',
            params: [
                select('meshNormals', 'Normals', [['scan', 'As the scan (seams show)'], ['smooth', 'Smooth (across seams)'], ['faceted', 'Faceted']], 'scan'),
                num('meshDetail', 'Detail', 0, 3, 1, 0, { rebuilds: true }),
                num('meshRelax', 'Relax', 0, 30, 1, 0, { rebuilds: true }),
            ],
        }, { title: 'Grade', panel: 'grade', hint: GRADE_HINT, params: PICTURE_GRADE }, {
            title: 'Versions',
            hint: 'Which version of the mesh each part uses: one with its holes filled can hide what\u2019s behind it, or catch shadows and light, while what\u2019s drawn is the scan as it was. Added glow is how much of the light (Lights, and what emits) shows on it in its own colour, where the footage is too dark to brighten. Hiding also counts for windows and text that hide behind the scan.',
            params: [
                select('occludeSource', 'Hides what\u2019s behind', MESH_PART_SOURCES, 'drawn'),
                select('shadowSource', 'Catches shadows', MESH_PART_SOURCES, 'drawn'),
                select('glowSource', 'Takes light', MESH_PART_SOURCES, 'drawn'),
                num('glowAdd', 'Added glow on it', 0, 2, 0.01, 0.2),
            ],
        }, {
            title: 'Edit mesh',
            custom: 'meshEdit',
            hint: 'Saved with the scan, not the project.',
        }],
    },

    scanWire: {
        label: 'Scan wireframe',
        category: 'scene',
        unique: true,
        defaults: {
            visible: false, depthLayer: 'front', level: 'medium', color: '#e8c56a', opacity: 0.5, thickness: 0.0015, react: 0,
            glow: 0, glowSpread: 6,
            ...PULSE_DEFAULTS,
            ...OVERLAY_DEFAULTS,
        },
        groups: [{
            title: 'Wireframe',
            params: [
                VISIBLE,
                select('level', 'Density', [['coarse', 'Coarse'], ['medium', 'Medium'], ['fine', 'Fine']], 'medium'),
                color('color', 'Colour', '#e8c56a'),
                num('thickness', 'Thickness', 0.0002, 0.012, 0.0002, 0.0015),
                num('opacity', 'Opacity', 0, 1, 0.01, 0.5),
                ...LAYER,
            ],
        }, {
            title: 'Glow',
            params: [
                num('glow', 'Glow', 0, 4, 0.01, 0),
                num('glowSpread', 'Glow spread', 1, 30, 0.1, 6, { when: (p) => p.glow > 0 }),
            ],
        },
        ...PULSE_GROUPS,
        OVERLAY_GROUP],
    },

    // ---- A depth take's own scene (backend/vidtrack/depth_take.py) ---------------
    //
    // Footage with depth for every frame, in place of a scan: its points
    // and its depth through a colour map (engine/depthRig.js, depthMapLayer.js).

    depthPoints: {
        label: 'Depth points',
        category: 'scene',
        unique: true,
        gizmo: 'pulse',
        defaults: {
            visible: false, depthLayer: 'front', colorMode: 'footage', color: '#f2f0e6', palette: 'turbo',
            paletteNear: '#ffe9b0', paletteMid: '#d04a8a', paletteFar: '#0a0a2a',
            size: 1.6, opacity: 1, density: 0.5, attenuate: true,
            depthAmount: 1, edgeCutOn: false, edgeTolerance: 0.06, nearCut: 0, farCut: 0, react: 0,
            ...PICTURE_GRADE_DEFAULTS,
            ...PULSE_DEFAULTS,
            ...OVERLAY_DEFAULTS,
            ...SIM_DEFAULTS,
            ...WISP_DEFAULTS,
        },
        groups: [
            {
                title: 'Points',
                hint: 'A point for each pixel of the depth, density 1 being every one. From the take\u2019s camera they are the picture; from anywhere else, the scene in 3D.',
                params: [
                    VISIBLE,
                    select('colorMode', 'Colour', [['footage', 'Footage'], ['depth', 'Colour map by depth'], ['solid', 'Solid']], 'footage'),
                    color('color', 'Solid', '#f2f0e6', { when: (p) => p.colorMode === 'solid' }),
                    select('palette', 'Colour map', PALETTE_MENU, 'turbo', { when: (p) => p.colorMode === 'depth' }),
                    color('paletteNear', 'Near', '#ffe9b0', { when: (p) => p.colorMode === 'depth' && p.palette === 'custom' }),
                    color('paletteMid', 'Middle', '#d04a8a', { when: (p) => p.colorMode === 'depth' && p.palette === 'custom' }),
                    color('paletteFar', 'Far', '#0a0a2a', { when: (p) => p.colorMode === 'depth' && p.palette === 'custom' }),
                    num('size', 'Size', 0.1, 8, 0.1, 1.6),
                    num('density', 'Density', 0.01, 1, 0.01, 0.5),
                    OPACITY,
                    bool('attenuate', 'Perspective size', true),
                    ...LAYER,
                ],
            },
            {
                title: 'Depth',
                hint: 'Depth amount moves every point along its own line of sight, so from the take\u2019s camera nothing shifts: 0 flattens the scene onto a card at its typical distance, above 1 deepens it. Edge smears are points caught between a near thing and what\u2019s behind it; tolerance is how big a jump (as a fraction of the distance) counts. Cuts are in metres, 0 for none.',
                params: [
                    num('depthAmount', 'Depth amount', 0, 3, 0.01, 1),
                    bool('edgeCutOn', 'Drop edge smears', false),
                    num('edgeTolerance', 'Tolerance', 0.005, 0.5, 0.005, 0.06, { when: (p) => p.edgeCutOn }),
                    num('nearCut', 'Drop nearer than (m)', 0, 50, 0.01, 0),
                    num('farCut', 'Drop farther than (m)', 0, 1000, 0.1, 0),
                ],
            },
            { title: 'Grade', panel: 'grade', hint: 'The video\u2019s grade, on what the points draw as they are seen (from the footage, the colour map or a solid colour).', params: PICTURE_GRADE },
            ...PULSE_GROUPS,
            { ...OVERLAY_GROUP, hint: 'Against the footage: swell grows the points about the camera, the offsets slide them.' },
            EMIT_GROUP,
            ...SIM_GROUPS,
            ...WISP_GROUPS,
        ],
    },

    depthMap: {
        label: 'Depth map',
        category: 'scene',
        unique: true,
        defaults: {
            visible: false, opacity: 1, blend: 'normal', palette: 'turbo',
            paletteNear: '#ffe9b0', paletteMid: '#d04a8a', paletteFar: '#0a0a2a', detail: 0,
            rangeAuto: true, near: 1, far: 50, scale: 'inverse', curve: 1, invert: false, clearFar: false,
            repeat: 1, offset: 0, cycle: 0, mirror: false, steps: 0,
            bandOn: false, bandKind: 'glow', bandPos: 0, bandSpeed: 0.25, bandWidth: 0.04, bandGain: 1.5, bandCount: 1, bandColor: '#ffffff',
            edgeGlow: 0, edgeColor: '#ffffff',
        },
        groups: [
            {
                title: 'Depth map',
                hint: 'The depth through a colour map, laid over the footage (under the 3D in front of it). Any of it can follow a controller.',
                params: [
                    VISIBLE,
                    OPACITY,
                    select('blend', 'Blend', [['normal', 'Normal'], ['add', 'Add'], ['screen', 'Screen'], ['multiply', 'Multiply'], ['difference', 'Difference']], 'normal'),
                    select('palette', 'Colour map', PALETTE_MENU, 'turbo'),
                    color('paletteNear', 'Near', '#ffe9b0', { when: (p) => p.palette === 'custom' }),
                    color('paletteMid', 'Middle', '#d04a8a', { when: (p) => p.palette === 'custom' }),
                    color('paletteFar', 'Far', '#0a0a2a', { when: (p) => p.palette === 'custom' }),
                    num('detail', 'Footage detail', 0, 1, 0.01, 0),
                ],
            },
            {
                title: 'Range',
                custom: 'depthRange',
                hint: 'Where the colour map starts and ends, in metres. Inverse spaces it as disparity does: most of the colours up close, the far distance squeezed.',
                params: [
                    bool('rangeAuto', 'Auto (the take\u2019s own)', true),
                    num('near', 'Near (m)', 0.01, 100, 0.01, 1, { when: (p) => p.rangeAuto === false }),
                    num('far', 'Far (m)', 0.1, 2000, 0.1, 50, { when: (p) => p.rangeAuto === false }),
                    select('scale', 'Scale', [['inverse', 'Inverse (as disparity)'], ['linear', 'Linear'], ['log', 'Log']], 'inverse'),
                    num('curve', 'Curve', 0.1, 5, 0.01, 1),
                    bool('invert', 'Invert', false),
                    bool('clearFar', 'Clear beyond far', false),
                ],
            },
            {
                title: 'Bands',
                hint: 'Repeat runs the colour map through the depth again and again, as contours; cycle moves them along on their own (repeats a second). Steps posterises.',
                params: [
                    num('repeat', 'Repeat', 1, 40, 0.01, 1),
                    num('offset', 'Offset', -1, 1, 0.001, 0),
                    num('cycle', 'Cycle (/s)', -4, 4, 0.01, 0),
                    bool('mirror', 'Mirror repeats', false),
                    num('steps', 'Steps', 0, 64, 1, 0),
                ],
            },
            {
                title: 'Pulse',
                hint: 'A band through the depth, at a position from 0 (near) to 1 (far). With a speed it travels out on its own, looping; at speed 0 it sits at its position, so link Position to a controller (a kick, an LFO) to drive it.',
                params: [
                    bool('bandOn', 'On', false),
                    select('bandKind', 'Kind', [['glow', 'Light it'], ['reveal', 'Show only it'], ['shadow', 'Darken it']], 'glow', { when: (p) => p.bandOn }),
                    num('bandPos', 'Position', 0, 1, 0.001, 0, { when: (p) => p.bandOn }),
                    num('bandSpeed', 'Speed (/s)', -4, 4, 0.01, 0.25, { when: (p) => p.bandOn }),
                    num('bandWidth', 'Width', 0.002, 0.5, 0.001, 0.04, { when: (p) => p.bandOn }),
                    num('bandGain', 'Strength', 0, 8, 0.01, 1.5, { when: (p) => p.bandOn }),
                    num('bandCount', 'Waves at once', 1, 12, 1, 1, { when: (p) => p.bandOn }),
                    color('bandColor', 'Colour', '#ffffff', { when: (p) => p.bandOn && p.bandKind === 'glow' }),
                ],
            },
            {
                title: 'Edges',
                collapsed: true,
                params: [
                    num('edgeGlow', 'Edge light', 0, 4, 0.01, 0),
                    color('edgeColor', 'Colour', '#ffffff', { when: (p) => p.edgeGlow > 0 }),
                ],
            },
        ],
    },

    sun: {
        label: 'Sun',
        category: 'scene',
        unique: true,
        // One a scene at most, but it can go (and come back from Add): no sun, no light from it.
        removable: true,
        gizmo: 'sun',
        defaults: {
            azimuth: 45, elevation: 47, intensity: 1.1, color: '#ffffff', ambient: 0.55,
            shadows: true, shadowOpacity: 0.4, shadowSoftness: 0.5, shadowSoftUnits: 'cm',
        },
        groups: [{
            title: 'Sun',
            hint: 'Shadows land on the scan. Hidden, the sun gives no light or shadows but its Sky fill stays; deleted (it can be added back), the scene has neither and only a dim fill (Lights and emitting objects still light it).',
            params: [
                num('azimuth', 'Azimuth', -180, 180, 1, 45),
                num('elevation', 'Elevation', 2, 90, 0.5, 47),
                num('intensity', 'Intensity', 0, 4, 0.01, 1.1),
                color('color', 'Colour', '#ffffff'),
                num('ambient', 'Sky fill', 0, 2, 0.01, 0.55),
                bool('shadows', 'Shadows on the scan', true),
                num('shadowOpacity', 'Darkness', 0, 1, 0.01, 0.4, { when: (p) => p.shadows }),
                num('shadowSoftness', 'Softness (cm)', 0, 20, 0.05, 0.5, { when: (p) => p.shadows }),
            ],
        }],
    },

    // A point light (engine/lightObject.js): as many as wanted in a scene,
    // each lighting what is lit around it and, if asked, casting shadows from
    // where it is (onto lit surfaces, and onto the footage where the scan,
    // a depth take's surface or a stand-in catches them).
    light: {
        label: 'Light',
        category: 'placed',
        gizmo: 'transform',
        defaults: { visible: true },
        groups: [
            {
                title: 'Light',
                hint: 'A point of light, shining every way from where it is, on objects and on the footage (stand-ins, the scan, the depth). Range is how far its light reaches, in the scene’s units, fading on the way by Falloff (higher fades sooner; 0 keeps it even to the end); at Range 0 it has no end and does not fade at all. The bulb is drawn when it has a size (in the render too), glowing in the light’s colour. In fog its light scatters, as a lamp’s does on a misty night.',
                params: [
                    VISIBLE,
                    color('color', 'Colour', '#ffe2b8'),
                    num('intensity', 'Intensity', 0, 50, 0.01, 2, { swing: 2 }),
                    num('range', 'Range', 0, 200, 0.01, 10, { swing: 4 }),
                    num('decay', 'Falloff', 0, 3, 0.01, 2),
                    num('bulbSize', 'Bulb size', 0, 2, 0.001, 0),
                    num('bulbGlow', 'Bulb brightness', 0, 20, 0.01, 3, { when: (p) => p.bulbSize > 0 }),
                    num('fogGlow', 'Glow in fog', 0, 4, 0.01, 1),
                ],
            },
            {
                title: 'Shadows',
                hint: 'What casts in the sun casts from this light too, glass included. Darkness is how dark its shadows land on the footage (on lit surfaces they are as dark as its light is strong there). Softness blurs their edges.',
                params: [
                    bool('shadows', 'Cast shadows', false),
                    num('shadowOpacity', 'Darkness', 0, 1, 0.01, 0.6, { when: (p) => p.shadows }),
                    num('shadowSoftness', 'Softness', 0, 10, 0.01, 1.5, { when: (p) => p.shadows }),
                    select('shadowSize', 'Detail', [[512, 'Low'], [1024, 'Medium'], [2048, 'High']], 1024, { when: (p) => p.shadows }),
                    num('shadowBias', 'Bias', -0.01, 0.01, 0.0001, -0.0005, { when: (p) => p.shadows }),
                ],
            },
            {
                title: 'Transform',
                params: [
                    num('posX', 'X', -100, 100, 0.001, 0),
                    num('posY', 'Y', -100, 100, 0.001, 0),
                    num('posZ', 'Z', -100, 100, 0.001, 0),
                ],
            },
        ],
    },

    // Fog (engine/fog.js): the scene's air thickened, everywhere or inside a
    // box, laid over the 3D by how much of it each pixel's view passes through.
    fog: {
        label: 'Fog',
        category: 'placed',
        gizmo: 'transform',
        defaults: { visible: true },
        groups: [
            {
                title: 'Fog',
                hint: 'Everywhere: the whole scene’s air, thinning with height above the fog’s own level (its Y). In a box: only inside it (moved, turned and sized like a shape), its edges softened. Density is how much it thickens per unit of the scene it is looked through; Most it hides how much of what is behind it it can ever hide. The backdrop (where nothing is drawn: a sky, a colour) is fogged as if it were Backdrop distance away (0: left clear). Footage is fogged at its depth (the scan’s, or a depth take’s) where that is known, else as the backdrop.',
                params: [
                    VISIBLE,
                    select('fogShape', 'Where', [['all', 'Everywhere'], ['box', 'In a box']], 'all'),
                    color('fogColor', 'Colour', '#c9d4e6'),
                    num('density', 'Density', 0, 4, 0.001, 0.08, { swing: 0.1 }),
                    num('fogMax', 'Most it hides', 0, 1, 0.005, 0.85),
                    num('fogStart', 'Starts at', 0, 100, 0.01, 0),
                    num('heightFalloff', 'Thins with height', 0, 10, 0.01, 0.4),
                    num('backDistance', 'Backdrop distance', 0, 500, 0.1, 40),
                    num('lightGlow', 'Light glow', 0, 8, 0.01, 1),
                    bool('fogFootage', 'Fog the footage', true),
                ],
            },
            {
                title: 'Box',
                when: (p) => p.fogShape === 'box',
                params: [
                    num('width', 'Width', 0.01, 200, 0.001, 4),
                    num('height', 'Height', 0.01, 200, 0.001, 2),
                    num('depth', 'Depth', 0.01, 200, 0.001, 4),
                    num('edge', 'Soft edges', 0, 1, 0.005, 0.3),
                    bool('showGuide', 'Show its outline (editing)', true),
                ],
            },
            {
                title: 'Drift',
                hint: 'Fog in wisps rather than even: Wisps is how patchy it is, Wisp size how big its patches are (in the scene’s units), Drift how fast they move (units a second) and which way.',
                params: [
                    num('noise', 'Wisps', 0, 1, 0.005, 0.5),
                    num('noiseScale', 'Wisp size', 0.05, 50, 0.01, 2, { when: (p) => p.noise > 0 }),
                    num('driftSpeed', 'Drift', 0, 5, 0.001, 0.15, { when: (p) => p.noise > 0 }),
                    num('driftX', 'Drift X', -1, 1, 0.01, 1, { when: (p) => p.noise > 0 }),
                    num('driftY', 'Drift Y', -1, 1, 0.01, 0.15, { when: (p) => p.noise > 0 }),
                    num('driftZ', 'Drift Z', -1, 1, 0.01, 0.3, { when: (p) => p.noise > 0 }),
                    num('swirl', 'Swirl', 0, 2, 0.01, 0.3, { when: (p) => p.noise > 0 }),
                ],
            },
            {
                title: 'Transform',
                params: [
                    num('posX', 'X', -100, 100, 0.001, 0),
                    num('posY', 'Y', -100, 100, 0.001, 0),
                    num('posZ', 'Z', -100, 100, 0.001, 0),
                    num('rotX', 'Rotate X', -180, 180, 0.1, 0, { when: (p) => p.fogShape === 'box' }),
                    num('rotY', 'Rotate Y', -180, 180, 0.1, 0, { when: (p) => p.fogShape === 'box' }),
                    num('rotZ', 'Rotate Z', -180, 180, 0.1, 0, { when: (p) => p.fogShape === 'box' }),
                    num('scale', 'Scale', 0.001, 100, 0.001, 1, { when: (p) => p.fogShape === 'box' }),
                ],
            },
        ],
    },

    camera: {
        label: 'Camera',
        category: 'camera',
        gizmo: 'transform',
        defaults: {
            source: 'own', posX: 0, posY: 0, posZ: 3, rotX: 0, rotY: 0, rotZ: 0, fov: 50, usePath: true,
            projection: 'perspective', orthoHeight: 4,
        },
        groups: [
            {
                title: 'Camera',
                hint: 'Pose from the take\u2019s solve: where the real camera was, frame by frame, through its lens (a zoom take\u2019s changing with it), as the take\u2019s own view films; so it can be blended with, switched to and seen like any camera. View height: how much fits top to bottom.',
                params: [
                    select('source', 'Pose from', [['own', 'Its own placement or path'], ['solve', 'The take\u2019s solve']], 'own'),
                    select('projection', 'Projection', [['perspective', 'Perspective'], ['orthographic', 'Orthographic']], 'perspective', { when: (p) => p.source !== 'solve' }),
                    num('fov', 'Field of view', 5, 140, 0.5, 50, { when: (p) => p.source !== 'solve' && p.projection !== 'orthographic' }),
                    num('orthoHeight', 'View height', 0.01, 100, 0.01, 4, { when: (p) => p.source !== 'solve' && p.projection === 'orthographic' }),
                    bool('usePath', 'Follow recorded path', true, { when: (p) => p.source !== 'solve' }),
                ],
            },
            { title: 'Path', custom: 'cameraPath', when: (p) => p.source !== 'solve' },
            {
                title: 'Placement',
                hint: 'Used when there is no recorded path.',
                collapsed: true,
                when: (p) => p.source !== 'solve',
                params: transform(20, 0.01).params.filter((p) => !STRETCH_KEYS.has(p.key)),
            },
        ],
    },

    // ---- Placed objects -----------------------------------------------------

    cloud: {
        label: 'Point cloud',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...OBJECT_DEFAULTS, visible: true, opacity: 1, depthLayer: 'front', assetId: 'sphere', ...SIM_DEFAULTS, ...WISP_DEFAULTS },
        groups: [
            {
                title: 'Source',
                params: [
                    select('assetId', 'Asset', ASSETS.filter((a) => a.type !== 'glb').map((a) => [a.id, a.name]), 'sphere'),
                    VISIBLE,
                    OPACITY,
                    ...PLACED_LAYER,
                ],
            },
            {
                title: 'Geometry',
                params: [
                    num('samples', 'Points', 1000, 300000, 1000, undefined, { rebuilds: true, when: (p) => p.assetId === 'sphere' }),
                    num('radius', 'Radius', 0.05, 20, 0.01, undefined, { rebuilds: true, when: (p) => p.assetId === 'sphere' }),
                    num('jitter', 'Jitter', 0, 1, 0.001, undefined, { rebuilds: true, when: (p) => p.assetId === 'sphere' }),
                    num('pointSize', 'Dot size', 0.0005, 0.05, 0.0005, undefined, { rebuilds: true }),
                    select('dotShape', 'Dot shape', POINT_SHAPES, 'tetra'),
                    num('maxPoints', 'Max dots', 1000, 150000, 1000, undefined, { rebuilds: true, when: (p) => p.assetId !== 'sphere' }),
                ],
            },
            {
                title: 'Sphere colour',
                collapsed: true,
                params: [
                    color('sphereColorA', 'Colour A', '#e87d7d', { when: (p) => p.assetId === 'sphere', rebuilds: true }),
                    color('sphereColorB', 'Colour B', '#e8c27d', { when: (p) => p.assetId === 'sphere', rebuilds: true }),
                    num('sphereGradient', 'Depth → height', 0, 1, 0.01, 0, { when: (p) => p.assetId === 'sphere', rebuilds: true }),
                    num('sphereHueShift', 'Hue shift', 0, 1, 0.01, 0, { when: (p) => p.assetId === 'sphere', rebuilds: true }),
                ],
            },
            {
                title: 'Spectrum pulse',
                params: [
                    num('reactivity', 'Amount', 0, 3, 0.01, 0.5),
                    num('scatter', 'Scatter', 0, 1, 0.001, 0.002),
                    num('freqRangeMin', 'Freq low', 0, 1, 0.01, 0),
                    num('freqRangeMax', 'Freq high', 0, 1, 0.01, 1),
                    num('originX', 'Origin X', -20, 20, 0.01, 0),
                    num('originY', 'Origin Y', -20, 20, 0.01, 0),
                    num('originZ', 'Origin Z', -20, 20, 0.01, 0),
                ],
            },
            EMIT_GROUP,
            ...SIM_GROUPS,
            ...WISP_GROUPS,
            transform(),
        ],
    },

    curve: {
        label: 'Curve',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...CURVE_DEFAULTS, visible: true, opacity: 1, depthLayer: 'front', funcId: CURVES[0].id },
        groups: [
            {
                title: 'Curve',
                custom: 'curveConvert',
                params: [
                    select('funcId', 'Shape', CURVES.map((c) => [c.id, c.name]), CURVES[0].id),
                    VISIBLE,
                    OPACITY,
                    ...PLACED_LAYER,
                    num('curveScale', 'Size', 0.05, 24, 0.01, 8),
                    num('dotCount', 'Dots', 10, 3000, 10, 240, { rebuilds: true }),
                    num('dotSize', 'Dot size', 0.002, 0.2, 0.001, 0.045, { rebuilds: true }),
                    num('jitter', 'Jitter', 0, 1, 0.005, 0.05),
                    num('flowSpeed', 'Flow', 0, 2, 0.01, 0.15),
                    color('startColor', 'Start colour', '#ff3b3b'),
                    color('endColor', 'End colour', '#3bb0ff'),
                    num('reactivity', 'Bass pulse', 0, 3, 0.01, 0.6),
                ],
            },
            transform(),
        ],
    },

    protagonist: {
        label: 'Protagonist',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...MODEL_DEFAULTS, ...MODEL_EXTRA_DEFAULTS, visible: true, depthLayer: 'front' },
        groups: [
            { ...transform(10, 0.005), params: [...transform(10, 0.005).params, VISIBLE] },
            VIEWS(150000, 0.05),
            ...MODEL_FLOW,
            { title: 'Pose', custom: 'pose' },
            {
                title: 'Body',
                collapsed: true,
                params: [
                    num('hipHeight', 'Hip height', 0.2, 1.3, 0.005, 0.59),
                    num('hipForward', 'Hips fwd', -0.4, 0.4, 0.005, 0),
                    bool('plantFeet', 'Plant feet', true),
                    num('footForward', 'Feet fwd', -0.3, 0.9, 0.005, 0.38, { when: (p) => p.plantFeet }),
                    num('footSpread', 'Feet apart', -0.1, 0.35, 0.005, 0.07, { when: (p) => p.plantFeet }),
                    num('breathe', 'Breathing', 0, 2, 0.01, 0.6),
                    ...fromFields(BODY_FIELDS, { rebuilds: true }),
                ],
            },
            NOD,
            {
                title: 'Ears',
                collapsed: true,
                params: [
                    bool('twitchOn', 'Twitch', true),
                    num('twitchEvery', 'Every (s)', 0.5, 15, 0.1, 3.5),
                    num('twitchStrength', 'Strength', 0, 3, 0.01, 1),
                    num('earBounce', 'Bounce', 0, 3, 0.01, 1),
                ],
            },
            {
                title: 'Colours & parts',
                collapsed: true,
                params: COLOUR_FIELDS.map(([key, label]) => color(key, label, MODEL_DEFAULTS[key], { rebuilds: true })),
                custom: 'parts',
            },
            {
                title: 'Finish',
                collapsed: true,
                params: [
                    ...fromFields(FINISH_FIELDS),
                    select('reflectSource', 'Reflects', [['scan', 'The scan'], ['sky', 'Sky']], 'scan'),
                    ...fromFields(TEXTURE_FIELDS, { rebuilds: true }),
                    bool('texDither', 'Dither', MODEL_DEFAULTS.texDither, { rebuilds: true }),
                ],
            },
        ],
    },

    sackboy: {
        label: 'Sackboy',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...SACKBOY_DEFAULTS, ...MODEL_EXTRA_DEFAULTS, visible: true },
        groups: [
            {
                ...transform(10, 0.005),
                params: [...transform(10, 0.005).params, num('height', 'Height (m)', 0.1, 2.5, 0.01, 0.45), VISIBLE],
            },
            {
                ...VIEWS(150000, 0.02),
                params: [
                    ...VIEWS(150000, 0.02).params,
                    select('wireMode', 'Wire edges', [['all', 'All'], ['feature', 'Creases']], 'all', { when: (p) => p.viewWire }),
                    num('wireAngle', 'Crease angle', 1, 90, 1, 25, { when: (p) => p.viewWire && p.wireMode === 'feature', rebuilds: true }),
                ],
            },
            ...MODEL_FLOW,
            { title: 'Pose', custom: 'pose' },
            {
                title: 'Body',
                collapsed: true,
                params: [
                    num('hipHeight', 'Hip height', -0.1, 0.6, 0.002, 0.29),
                    num('hipForward', 'Hips fwd', -0.2, 0.2, 0.002, 0),
                    bool('plantFeet', 'Plant feet', true),
                    num('footForward', 'Feet fwd', -0.2, 0.4, 0.002, 0.01, { when: (p) => p.plantFeet }),
                    num('footSpread', 'Feet apart', -0.06, 0.2, 0.002, 0, { when: (p) => p.plantFeet }),
                    num('breathe', 'Breathing', 0, 2, 0.01, 0.6),
                ],
            },
            NOD,
            {
                title: 'Mouth',
                collapsed: true,
                hint: 'Link Opens to a band controller to lip-sync.',
                params: [num('mouthDepth', 'Opens (°)', 0, 45, 0.5, 18)],
            },
        ],
    },

    // The headphone cat (lib/scanAssets/headphoneCat): rigged like Sackboy,
    // with a face of shape keys. Everything is linkable; his shape rebuilds
    // him, so a linked shape value moves in steps and rebuilds as it crosses one.
    cat: {
        label: 'Headphone cat',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...CAT_DEFAULTS, ...MODEL_EXTRA_DEFAULTS, ...ZZZ_DEFAULTS, visible: true },
        groups: [
            {
                ...transform(10, 0.005),
                params: [...transform(10, 0.005).params, num('height', 'Height (m)', 0.05, 2.5, 0.005, 0.35), VISIBLE],
            },
            {
                ...VIEWS(150000, 0.02),
                params: [
                    ...VIEWS(150000, 0.02).params,
                    select('wireMode', 'Wire edges', [['all', 'All'], ['feature', 'Creases']], CAT_DEFAULTS.wireMode, { when: (p) => p.viewWire }),
                    num('wireAngle', 'Crease angle', 1, 90, 1, CAT_DEFAULTS.wireAngle, { when: (p) => p.viewWire && p.wireMode === 'feature', rebuilds: true }),
                ],
            },
            ...MODEL_FLOW,
            {
                title: 'Face',
                hint: 'Presets set the base; each shape key below adds to it, and can be linked to a controller. Layers stand just off his head (Shape: face layers sets how far); painted, the face is texels in his fur, with nothing standing off it.',
                params: [
                    select('eyes', 'Eyes', Object.entries(CAT_EYES).map(([id, e]) => [id, e.name]), 'neutral'),
                    select('mouth', 'Mouth', Object.entries(CAT_MOUTHS).map(([id, e]) => [id, e.name]), 'cat'),
                    num('blush', 'Blush', 0, 1, 0.01, 1),
                    bool('blinkOn', 'Blink', CAT_DEFAULTS.blinkOn),
                    num('blinkEvery', 'Every (s)', 0.5, 15, 0.1, CAT_DEFAULTS.blinkEvery, { when: (p) => p.blinkOn }),
                    num('faceEase', 'Ease (s)', 0, 1, 0.01, CAT_DEFAULTS.faceEase),
                    select('faceMode', 'Drawn as', [['layers', 'Layers on his head'], ['paint', 'Painted on']], CAT_DEFAULTS.faceMode),
                    select('facePixels', 'Paint pixels', [['1024', '1024'], ['2048', '2048'], ['4096', '4096']], '2048', { when: (p) => p.faceMode === 'paint' }),
                ],
            },
            {
                title: 'Shape keys',
                collapsed: true,
                params: CAT_MORPHS.filter((n) => n !== 'blush').map((n) => num(`sk_${n}`, n.replace('_', ' '), 0, 1, 0.01, 0)),
            },
            { title: 'Pose', custom: 'pose' },
            {
                title: 'Pose blend',
                hint: 'From one pose to another: Mix 0 is the first, 1 the second. Link Mix to a controller to move between them. Sulk and Type set his top half only. Sleep lies him down: turn on Rest on the floor (Motion) with it.',
                params: [
                    bool('poseBlend', 'Blend poses', false),
                    select('poseFrom', 'From', CAT_BLEND_MENU, 'own', { when: (p) => p.poseBlend }),
                    select('poseTo', 'To', CAT_BLEND_MENU, 'work', { when: (p) => p.poseBlend }),
                    num('poseMix', 'Mix', 0, 1, 0.01, 0, { when: (p) => p.poseBlend }),
                    num('typeRate', 'Taps / s', 0, 12, 0.1, 4, { when: (p) => p.poseBlend && (p.poseFrom === 'work' || p.poseTo === 'work') }),
                    num('typeDepth', 'Tap height (°)', 0, 60, 0.5, 25, { when: (p) => p.poseBlend && (p.poseFrom === 'work' || p.poseTo === 'work') }),
                ],
            },
            {
                title: 'Motion',
                hint: 'Hop jumps on the timeline: so many jumps a beat (at the project\u2019s tempo unless BPM is set), landing on the beat, or one every so many seconds. Each jump takes as long as the clip at its Speed, resting on the ground in between, or is squeezed to fit when they come faster. Jump offset moves them later, as a share of the time from one jump to the next.',
                params: [
                    select('anim', 'Clip', CAT_ANIMS, 'Idle'),
                    num('animSpeed', 'Speed', 0, 4, 0.01, 1),
                    // Hop: when he jumps (each jump the clip at Speed, or squeezed into a shorter gap).
                    select('hopTiming', 'Jumps', [['beat', 'On the beat'], ['free', 'Every so many seconds']], 'beat', { when: (p) => p.anim === 'Hop' }),
                    num('hopsPerBeat', 'Jumps a beat', 0.125, 8, 0.125, 1, { when: (p) => p.anim === 'Hop' && p.hopTiming !== 'free' }),
                    // Unset, it is the project's tempo (model/tempo.js).
                    num('hopBpm', 'BPM', 30, 240, 0.001, null, { tempo: true, when: (p) => p.anim === 'Hop' && p.hopTiming !== 'free' }),
                    num('hopEvery', 'Seconds between', 0.1, 10, 0.01, 1, { when: (p) => p.anim === 'Hop' && p.hopTiming === 'free' }),
                    num('hopPhase', 'Jump offset', 0, 1, 0.01, 0, { when: (p) => p.anim === 'Hop' }),
                    num('animFade', 'Fade (s)', 0, 2, 0.01, 0.3, { rebuilds: true }),
                    num('hipDrop', 'Sink hips', 0, 1, 0.01, 0),
                    bool('ground', 'Rest on the floor', false),
                    num('breathe', 'Breathing', 0, 2, 0.01, 0),
                ],
            },
            {
                title: 'Float & flail',
                hint: 'Floating off the ground and flailing to find his footing: arms windmilling, legs pedalling, feet feeling for the floor, his body tumbling about, on top of any pose. Amount 0 is off; link it to a controller to ease him in and out. Height is a share of his height, above where he would stand (above the floor with Rest on the floor). It follows the timeline, so it plays the same every time.',
                params: [
                    num('flail', 'Amount', 0, 1.5, 0.01, 0),
                    num('flailHeight', 'Height', 0, 2, 0.005, CAT_DEFAULTS.flailHeight, { when: (p) => p.flail > 0 }),
                    num('flailSpeed', 'Speed', 0, 3, 0.01, CAT_DEFAULTS.flailSpeed, { when: (p) => p.flail > 0 }),
                    num('flailWobble', 'Tumble (\u00b0)', 0, 45, 0.5, CAT_DEFAULTS.flailWobble, { when: (p) => p.flail > 0 }),
                ],
            },
            {
                title: 'Sleep Z\u2019s',
                hint: 'Letters floating up off his head in an S, each shrinking away to nothing as it climbs. Size, rise, S width, drift and where they start are shares of his height. Drift leans them off to one side (negative: the other). Pairs with the Sleep pose, but any pose can have them.',
                params: [
                    bool('zzzOn', 'Show Z\u2019s', ZZZ_DEFAULTS.zzzOn),
                    string('zzzText', 'Letter', ZZZ_DEFAULTS.zzzText, { when: (p) => p.zzzOn }),
                    select('zzzFont', 'Font', FONTS.map(([id, label]) => [id, label]), ZZZ_DEFAULTS.zzzFont, { when: (p) => p.zzzOn }),
                    string('zzzFontCustom', 'Font name', '', { when: (p) => p.zzzOn && p.zzzFont === 'custom' }),
                    bool('zzzBold', 'Bold', ZZZ_DEFAULTS.zzzBold, { when: (p) => p.zzzOn }),
                    color('zzzColor', 'Colour', ZZZ_DEFAULTS.zzzColor, { when: (p) => p.zzzOn }),
                    num('zzzSize', 'Size', 0.02, 1, 0.005, ZZZ_DEFAULTS.zzzSize, { when: (p) => p.zzzOn }),
                    num('zzzEvery', 'One every (s)', 0.1, 5, 0.05, ZZZ_DEFAULTS.zzzEvery, { when: (p) => p.zzzOn }),
                    num('zzzLife', 'Each lasts (s)', 0.3, 8, 0.05, ZZZ_DEFAULTS.zzzLife, { when: (p) => p.zzzOn }),
                    num('zzzRise', 'Rise', 0, 3, 0.01, ZZZ_DEFAULTS.zzzRise, { when: (p) => p.zzzOn }),
                    num('zzzSway', 'S width', 0, 1, 0.005, ZZZ_DEFAULTS.zzzSway, { when: (p) => p.zzzOn }),
                    num('zzzDrift', 'Drift', -1.5, 1.5, 0.01, ZZZ_DEFAULTS.zzzDrift, { when: (p) => p.zzzOn }),
                    num('zzzTilt', 'Lean (\u00b0)', 0, 45, 0.5, ZZZ_DEFAULTS.zzzTilt, { when: (p) => p.zzzOn }),
                    num('zzzX', 'Start across', -1, 1, 0.005, ZZZ_DEFAULTS.zzzX, { when: (p) => p.zzzOn }),
                    num('zzzY', 'Start up', -0.5, 1.5, 0.005, ZZZ_DEFAULTS.zzzY, { when: (p) => p.zzzOn }),
                ],
            },
            {
                title: 'Look',
                collapsed: true,
                hint: 'On top of the pose and clip, like the nod. Link Pitch to an LFO for a nod of your own. Ear spacing slides his ears apart or together over his head; ear height stretches them taller (or sinks them, below 0). Neither rebuilds him or changes his size.',
                params: [
                    num('headPitch', 'Pitch (°)', -60, 60, 0.5, 0),
                    num('headYaw', 'Turn (°)', -90, 90, 0.5, 0),
                    num('headRoll', 'Tilt (°)', -60, 60, 0.5, 0),
                    num('earL', 'Left ear (°)', -60, 60, 0.5, CAT_DEFAULTS.earL),
                    num('earR', 'Right ear (°)', -60, 60, 0.5, 0),
                    num('earSpacing', 'Ear spacing', -0.3, 0.4, 0.005, 0),
                    num('earHeight', 'Ear height', -0.8, 1.5, 0.01, 0),
                    num('tailWag', 'Tail wag (°)', 0, 60, 0.5, 0),
                    num('tailRate', 'Wag rate (Hz)', 0.1, 8, 0.01, 1.5, { when: (p) => p.tailWag > 0 }),
                ],
            },
            NOD,
            {
                title: 'Colours & parts',
                collapsed: true,
                params: [
                    bool('headphones', 'Headphones', true),
                    bool('glasses', 'Glasses', true),
                    ...[['furColor', 'Fur'], ['inkColor', 'Eyes & mouth'], ['blushColor', 'Blush'], ['tongueColor', 'Tongue'],
                        ['shellColor', 'Headphones'], ['padColor', 'Cushions'], ['frameColor', 'Glasses']]
                        .map(([key, label]) => color(key, label, CAT_DEFAULTS[key], { rebuilds: true })),
                ],
            },
            {
                title: 'Noise texture',
                collapsed: true,
                params: [
                    bool('texOn', 'Noise', CAT_DEFAULTS.texOn),
                    select('texParts', 'On', [['fur', 'Fur'], ['all', 'Fur, headphones & glasses']], 'fur', { when: (p) => p.texOn }),
                    // Strength and tile size are uniforms; the rest remake the texture.
                    ...CAT_TEXTURE_FIELDS.map(([key, label, min, max, step]) => num(key, label, min, max, step, CAT_DEFAULTS[key], {
                        when: (p) => p.texOn, ...(key === 'texRepeat' ? {} : { rebuilds: true }),
                    })),
                    bool('texDither', 'Dither', CAT_DEFAULTS.texDither, { rebuilds: true, when: (p) => p.texOn }),
                ],
            },
            ...CAT_SHAPE_GROUPS.map(([title, fields]) => ({
                title: `Shape: ${title.toLowerCase()}`,
                collapsed: true,
                params: [
                    ...(title === 'Head' ? [num('detail', 'Poly detail', 1, 5, 1, CAT_DEFAULTS.detail, { rebuilds: true }), bool('flat', 'Faceted', false, { rebuilds: true })] : []),
                    ...fields.map(([key, label, a, b, step]) => {
                        if (a === 'bool') return bool(key, label, CAT_DEFAULTS[key], { rebuilds: true });
                        if (Array.isArray(a)) return select(key, label, a[1], CAT_DEFAULTS[key]);
                        return num(key, label, a, b, step, CAT_DEFAULTS[key], { rebuilds: true });
                    }),
                ],
            })),
        ],
    },

    prop: {
        label: 'Prop',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...PROP_DEFAULTS, visible: true, assetId: '' },
        groups: [
            { title: 'Asset', custom: 'library' },
            {
                ...transform(10, 0.005),
                params: [...transform(10, 0.005).params, VISIBLE, OPACITY, bool('castShadow', 'Casts a shadow', true), ...PLACED_LAYER],
            },
            {
                title: 'Screen',
                screenOnly: true,
                custom: 'screenSource',
                params: [
                    bool('screenOn', 'Screen on', true),
                    num('videoOffset', 'Start (s)', 0, 120, 0.01, 0),
                    num('videoRate', 'Rate', 0, 4, 0.01, 1),
                    num('brightness', 'Brightness', 0, 4, 0.01, 1.4),
                    select('fit', 'Fit', [[null, 'Default'], ['cover', 'Cover'], ['contain', 'Contain'], ['stretch', 'Stretch']], null),
                    select('rotate', 'Rotate', [[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']], 0),
                    bool('flipX', 'Mirror', false, { rebuilds: true }),
                ],
            },
            SCREEN_GRADE_GROUP(() => true, { screenOnly: true }),
        ],
    },

    // A simple solid (engine/shapeObject.js): a real object, or an invisible
    // stand-in that hides what is behind it as the scan does, for where the
    // scan's mesh is wrong or missing. Its sizes are linkable like anything
    // else: the geometry is rebuilt when they change, which is cheap for these.
    shape: {
        label: 'Shape',
        category: 'placed',
        gizmo: 'transform',
        defaults: { visible: true },
        groups: [
            {
                title: 'Shape',
                params: [
                    select('shape', 'Shape', SHAPE_KINDS, 'box'),
                    select('role', 'Acts as', SHAPE_ROLES, 'solid'),
                    VISIBLE,
                ],
            },
            {
                title: 'Size',
                hint: 'In the scene’s units, before Scale. Link any of these to a controller to animate the shape.',
                params: [
                    num('width', 'Width', 0, 10, 0.001, 0.5, { when: shapeIs('box', 'plane') }),
                    num('height', 'Height', 0, 10, 0.001, 0.5, { when: shapeIs('box', 'plane', 'cylinder', 'cone', 'capsule') }),
                    num('depth', 'Depth', 0, 10, 0.001, 0.5, { when: shapeIs('box') }),
                    num('radius', 'Radius', 0, 5, 0.001, 0.25, { when: shapeIs('sphere', 'cone', 'capsule', 'torus', ...POLYHEDRA) }),
                    num('radiusTop', 'Top radius', 0, 5, 0.001, 0.25, { when: shapeIs('cylinder') }),
                    num('radiusBottom', 'Bottom radius', 0, 5, 0.001, 0.25, { when: shapeIs('cylinder') }),
                    num('tube', 'Tube radius', 0, 2, 0.001, 0.08, { when: shapeIs('torus') }),
                    num('arc', 'Sweep (°)', 0, 360, 0.5, 360, { when: shapeIs('sphere', 'cylinder', 'cone', 'torus') }),
                    num('arcV', 'Down to (°)', 0, 180, 0.5, 180, { when: shapeIs('sphere') }),
                    bool('openEnded', 'Open ends', false, { when: shapeIs('cylinder', 'cone') }),
                    num('segments', 'Segments', 3, 128, 1, 32, { when: shapeIs('sphere', 'cylinder', 'cone', 'capsule', 'torus') }),
                    num('rings', 'Rings', 1, 64, 1, 16, { when: shapeIs('sphere', 'capsule', 'torus') }),
                    num('divisions', 'Divisions', 1, 64, 1, 1, { when: shapeIs('box', 'plane') }),
                    num('detail', 'Subdivide', 0, 5, 1, 0, { when: shapeIs(...POLYHEDRA) }),
                ],
            },
            {
                ...transform(10, 0.005),
                hint: 'Stretch scales along the shape’s own axes (the gizmo’s axis handles set it); Scale scales it all.',
            },
            {
                title: 'Look',
                when: shapeSolid,
                hint: SURFACE_HINT,
                params: [
                    select('shading', 'Shading', [['lit', 'Lit'], ['flat', 'Flat colour'], ['normal', 'Normals'], ['glass', 'Glass']], 'lit'),
                    color('color', 'Colour', '#d8d8d8', { when: (p) => p.shading !== 'normal' && p.shading !== 'glass' }),
                    ...surfaceParams(null, litShading, { roughness: 0.6 }),
                    bool('wireframe', 'Wireframe', false),
                    OPACITY,
                    bool('castShadow', 'Casts a shadow', true, { when: (p) => p.shading !== 'glass' }),
                    bool('receiveShadow', 'Takes shadows', true, { when: (p) => p.shading === 'lit' }),
                    ...PLACED_LAYER,
                ],
            },
            {
                title: 'Glass',
                when: (p) => shapeSolid(p) && p.shading === 'glass',
                hint: GLASS_HINT,
                params: glassParams(undefined, false),
            },
            {
                title: 'Stand-in',
                when: (p) => !shapeSolid(p),
                hint: 'Draws nothing, but nothing behind it shows through, just as with the scan. Put it where the scan’s mesh is wrong or missing. Windows and text that hide behind the scan hide behind it too. On a depth take, Follow the surface keeps a plane on what it was laid over: its outline says where to look, and each frame it is moved onto the surface there in the footage\u2019s depth (smoothed over the take), so in Orbit it isn\u2019t quite where its gizmo is.',
                params: [
                    bool('followDepth', 'Follow the surface (depth takes)', false, { when: (p) => p.shape === 'plane' }),
                    bool('catchShadows', 'Catches shadows', false),
                    bool('windowCut', 'Cut by windows that cut the scan', true),
                    bool('showGuide', 'Outline while editing', true, { rebuilds: true }),
                ],
            },
            {
                title: 'Surface',
                when: (p) => !shapeSolid(p),
                hint: 'What the real surface is, so what the scene’s light does to it. Picking one sets the rest. Takes light brightens the footage; Added glow lays the light’s own colour on it, however dark; Reflects mirrors it (Head-on: how much is left looking straight at it). Only where it shows uses the take’s depth to keep light off what stands before it, or past its edge; raise Tolerance if it leaves holes.',
                params: [
                    bool('catchGlow', 'Takes the light', true),
                    ...SURFACE_PARAMS,
                    bool('frontOn', 'Only where it shows (depth takes)', true, { when: catching }),
                    num('frontTol', 'Tolerance', 0.02, 1, 0.01, SURFACE_DEFAULTS.frontTol, { when: (p) => catching(p) && p.frontOn !== false }),
                ],
            },
            { ...EMIT_GROUP, when: shapeSolid, hint: `Its surface lights what is near it, in its colour. ${EMIT_HINT}` },
        ],
    },

    // A real surface in a depth take's footage that takes the scene's light
    // (engine/litArea.js): clicked in the picture, found and followed from
    // the depth. No plane, nothing to line up.
    area: {
        label: 'Lit area',
        category: 'placed',
        defaults: { visible: true, areaU: 0.5, areaV: 0.5, areaF: 0 },
        groups: [
            {
                title: 'Area',
                custom: 'litArea',
                hint: 'A surface in the footage, found from where you clicked and followed through the take. Reaches is how far from one smooth surface it may stray: lower if it spills onto something else, higher if it stops short. Stop at ends it a distance from the camera: water, at its far bank. Edges lets it out or draws it in. Leave out brighter (or darker) than keeps light off parts of the picture by how bright they are, for an edge as sharp as the footage.',
                params: [
                    VISIBLE,
                    num('areaBand', 'Reaches', 0.01, 0.5, 0.005, 0.14, { rebuilds: true }),
                    num('areaFar', 'Stop at (m away, 0 off)', 0, 200, 0.5, 0, { rebuilds: true }),
                    num('areaGrow', 'Edges', -5, 5, 0.1, 0),
                    num('areaSoft', 'Edge softness', 0.02, 1, 0.01, 0.35),
                    num('areaBright', 'Leave out brighter than', 0, 1, 0.01, 1),
                    num('areaDark', 'Leave out darker than', 0, 1, 0.01, 0),
                    bool('showGuide', 'Outline while selected', true),
                ],
            },
            {
                title: 'Surface',
                hint: 'What the real surface is, so what the scene\u2019s light does to it. Picking one sets the rest. Takes light brightens the footage; Added glow lays the light\u2019s own colour on it, however dark; Reflects mirrors it (Head-on: how much is left looking straight at it).',
                params: [bool('catchGlow', 'Takes the light', true), ...SURFACE_PARAMS],
            },
        ],
    },

    // ---- Glyphs (engine/glyphObject.js) --------------------------------------------

    glyph: {
        label: 'Glyph',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            ...GLYPH_COMMON_DEFAULTS, source: 'glyph', glyph: { ...DEFAULT_GLYPH, rows: [...DEFAULT_GLYPH.rows] }, glyphSet: null, text: 'HELLO',
        },
        groups: [
            {
                title: 'Glyph',
                custom: 'glyphSource',
                hint: 'A glyph from the library (Library… to draw and keep your own), text in any font made into cells (Height is its cells a line, Threshold how much of a cell must be ink), or text typed in a bitmap font: a set of glyphs made from a font (or drawn) in the library, one a character. The object keeps its own copy: change the library’s and pick it again to bring it here.',
                params: [
                    select('source', 'From', [['glyph', 'A glyph (library)'], ['text', 'Text in a font'], ['set', 'Text in a bitmap font (glyph set)']], 'glyph'),
                    text('text', 'Text', 'HELLO', { when: glyphText }),
                    ...glyphFontParams(fontText),
                    num('textSpacing', 'Letter spacing (cells)', -2, 8, 0.05, 0, { when: fontText }),
                    num('setSpacing', 'Letter spacing (cells)', 0, 8, 1, 1, { when: (p) => p.source === 'set' }),
                    bool('mono', 'Fixed width', false, { when: (p) => p.source === 'set' }),
                    num('lineGap', 'Line gap (cells)', 0, 16, 1, 1, { when: glyphText }),
                    select('align', 'Align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], 'center', { when: glyphText }),
                    num('pitch', 'Voxel size', 0.0005, 2, 0.0005, 0.05),
                    bool('faceCamera', 'Face the camera', false),
                    VISIBLE,
                ],
            },
            glyphVoxelGroup(false),
            ...glyphLookGroups(false),
            {
                title: 'Reveal & motion',
                hint: 'Shown brings the voxels in (or takes them out) in its Order, each popping in over Softness of the way; link it to a controller to build the glyph on the beat. Ripple swells and shrinks them in waves across it. Scatter throws them apart from the middle, turning as they go (it is a share of the glyph’s size). Shuffle picks another random order.',
                params: [
                    num('reveal', 'Shown', 0, 1, 0.001, 1),
                    select('revealOrder', 'Order', REVEAL_ORDERS, 'random'),
                    num('revealSoft', 'Softness', 0, 1, 0.01, 0.15),
                    num('rippleAmt', 'Ripple', 0, 1, 0.01, 0),
                    select('rippleDir', 'Ripple runs', [['across', 'Across'], ['up', 'Up'], ['out', 'Out from the middle'], ['depth', 'Through its depth']], 'across', { when: (p) => p.rippleAmt > 0 }),
                    num('rippleLen', 'Ripple length (voxels)', 0.5, 64, 0.1, 8, { when: (p) => p.rippleAmt > 0 }),
                    num('rippleSpeed', 'Ripple speed (/s)', -10, 10, 0.01, 1, { when: (p) => p.rippleAmt > 0 }),
                    num('scatter', 'Scatter', 0, 4, 0.005, 0),
                    num('seed', 'Shuffle', 0, 999, 1, 0),
                ],
            },
            glyphSpinGroup(false),
            glyphFlowGroup(false),
            GLYPH_EMIT_GROUP,
            { title: 'Move', hint: 'On top of its Transform, so a controller can move it: moved along the scene’s axes, turned about its own axes (turn about its up, tilt about its width, spin about its face), and scaled.', params: MOVE_PARAMS },
            transform(),
        ],
    },

    glyphSwarm: {
        label: 'Glyph swarm',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            ...GLYPH_COMMON_DEFAULTS, glyphs: [{ ...DEFAULT_GLYPH, rows: [...DEFAULT_GLYPH.rows] }], chars: 'ABC123',
            densityCurve: GLYPH_CURVE_DEFAULT, sizeCurve: GLYPH_CURVE_DEFAULT,
        },
        groups: [
            {
                title: 'Glyphs',
                custom: 'glyphList',
                hint: 'What each of the swarm is: one of these glyphs (add from the library, a whole set at once), or a character of those typed, in a font. Picked at random or in turn; Change swaps each for the next that many times a second, each at its own moment.',
                params: [
                    select('glyphFrom', 'Glyphs', [['list', 'From the library'], ['font', 'Characters in a font']], 'list'),
                    string('chars', 'Characters', 'ABC123', { when: swarmFont }),
                    ...glyphFontParams(swarmFont),
                    select('glyphOrder', 'Picked', [['random', 'At random'], ['order', 'In turn']], 'random'),
                    num('glyphRate', 'Change (/s)', 0, 30, 0.01, 0),
                    VISIBLE,
                ],
            },
            {
                title: 'Placement',
                hint: 'Where the glyphs are: through a box or a sphere (scene units, about the object’s middle), or on a depth take’s real scene: its points from all along the take, where they are in the world, as many at each depth as Across depth says. Glyphs is how many (more keeps the ones there). Shuffle places them again.',
                params: [
                    select('source', 'Placed through', [['box', 'A box'], ['sphere', 'A sphere'], ['depth', 'The depth take’s real scene']], 'box'),
                    num('count', 'Glyphs', 1, 50000, 1, 300),
                    num('boxW', 'Width', 0, 100, 0.01, 2, { when: (p) => (p.source || 'box') === 'box' }),
                    num('boxH', 'Height', 0, 100, 0.01, 1, { when: (p) => (p.source || 'box') === 'box' }),
                    num('boxD', 'Depth', 0, 100, 0.01, 2, { when: (p) => (p.source || 'box') === 'box' }),
                    num('sphereR', 'Radius', 0, 100, 0.01, 1, { when: (p) => p.source === 'sphere' }),
                    bool('shell', 'On its surface only', false, { when: (p) => p.source === 'sphere' }),
                    num('seed', 'Shuffle', 0, 999, 1, 0),
                    // (engine/glyphObject.js clearOf: along the camera's ray, so in the picture nothing moves.)
                    bool('keepFront', 'Keep in front of surfaces', true),
                ],
            },
            {
                title: 'Across depth',
                custom: 'glyphDepth',
                when: (p) => p.source === 'depth',
                hint: 'How many glyphs at each depth (Density, near to far) and how big (Size): drag the points, double-click to add one or take one away. Depth is the distance from the camera that saw each point, from Near to Far (the take’s typical nearest and farthest, unless you set your own), on a log scale: the curve’s middle is the distance halfway between them as a ratio, not in metres. Density × thins them all (link it to bring the swarm in). Spread lifts each glyph off the surface, a random way, up to that far (metres).',
                params: [
                    bool('rangeAuto', 'The take’s own range', true),
                    num('near', 'Near (m)', 0, 1000, 0.01, 1, { when: (p) => p.rangeAuto === false }),
                    num('far', 'Far (m)', 0, 5000, 0.1, 20, { when: (p) => p.rangeAuto === false }),
                    num('density', 'Density ×', 0, 1, 0.005, 1),
                    num('spread', 'Spread (m)', 0, 10, 0.001, 0),
                ],
            },
            {
                title: 'Each glyph',
                hint: 'Size is the tallest glyph’s height (scene units); Size varies makes some smaller. Facing: the camera (all square on to it), the camera but upright (turning only about their up), every way at random, or all as the object is turned. How each spins is under Spin.',
                params: [
                    num('glyphSize', 'Size', 0.001, 10, 0.001, 0.2),
                    num('sizeVar', 'Size varies', 0, 1, 0.01, 0.3),
                    select('orient', 'Facing', [['camera', 'The camera'], ['upright', 'The camera, upright'], ['random', 'Every way'], ['world', 'All as it is turned']], 'camera'),
                ],
            },
            glyphSpinGroup(true),
            glyphVoxelGroup(true),
            ...glyphLookGroups(true),
            {
                title: 'Reveal',
                hint: 'Shown brings the glyphs in (or takes them out): at random, nearest first or farthest first, each popping in over Softness of the way. Link it to a controller to fill the scene with them.',
                params: [
                    num('reveal', 'Shown', 0, 1, 0.001, 1),
                    select('revealOrder', 'Order', [['random', 'At random'], ['near', 'Nearest first'], ['far', 'Farthest first']], 'random'),
                    num('revealSoft', 'Softness', 0, 1, 0.01, 0.15),
                ],
            },
            glyphFlowGroup(true),
            GLYPH_EMIT_GROUP,
            { title: 'Move', when: (p) => p.source !== 'depth', hint: 'On top of its Transform, so a controller can move it: moved along the scene’s axes, turned about its own axes, and scaled.', params: MOVE_PARAMS },
            { ...transform(), when: (p) => p.source !== 'depth' },
        ],
    },

    // A 3D model of your own (engine/modelObject.js): a GLB, glTF, FBX, OBJ,
    // STL, PLY, USDZ, Collada, 3MF or 3DS file, uploaded and kept in this browser.
    model: {
        label: 'Model',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            visible: true, src: null, files: {}, fitSize: true, size: 1, origin: 'base',
            look: 'own', color: '#d8d8d8', roughness: 0.6, metalness: 0, wireframe: false, doubleSided: false, pointSize: 0.01,
            opacity: 1, castShadow: true, receiveShadow: true, depthLayer: 'front',
            animOn: true, anim: '', animRate: 1, animOffset: 0, animLoop: true,
            ...GLASS_DEFAULTS,
        },
        groups: [
            {
                title: 'Model',
                custom: 'modelFile',
                params: [
                    VISIBLE,
                    bool('fitSize', 'Fit to a size', true),
                    num('size', 'Largest side', 0.01, 20, 0.005, 1, { when: (p) => p.fitSize !== false, swing: 0.5 }),
                    select('origin', 'Origin', [['base', 'Its base (stands on it)'], ['centre', 'Its middle'], ['own', 'As it was made']], 'base'),
                ],
            },
            transform(10, 0.005),
            {
                title: 'Look',
                params: [
                    select('look', 'Materials', MODEL_LOOKS, 'own'),
                    color('color', 'Colour', '#d8d8d8', { when: (p) => ['lit', 'flat'].includes(p.look) }),
                    ...surfaceParams(null, (p) => p.look === 'lit', { roughness: 0.6 }).filter((d) => d.key !== 'glow'),
                    num('glow', 'Glow', 0, 10, 0.01, 0, { when: (p) => ['lit', 'flat', 'glass'].includes(p.look) }),
                    bool('doubleSided', 'Both sides of every face', false, { when: (p) => (p.look || 'own') === 'own' }),
                    num('pointSize', 'Point size', 0.0005, 0.2, 0.0005, 0.01),
                    bool('wireframe', 'Wireframe', false),
                    OPACITY,
                    bool('castShadow', 'Casts a shadow', true, { when: (p) => p.look !== 'glass' }),
                    bool('receiveShadow', 'Takes shadows', true, { when: (p) => (p.look || 'own') === 'own' || p.look === 'lit' }),
                    ...PLACED_LAYER,
                ],
            },
            {
                title: 'Glass',
                when: (p) => p.look === 'glass',
                hint: GLASS_HINT,
                params: glassParams(undefined, false),
            },
            { ...EMIT_GROUP, hint: `Its surface lights what is near it, in its colour (white, in its own materials). ${EMIT_HINT}` },
            {
                title: 'Animation',
                custom: 'modelAnim',
                hint: 'Its own animation (a GLB\u2019s, an FBX\u2019s or a Collada file\u2019s), on the timeline\u2019s clock: a frame exports as it previews.',
                params: [
                    bool('animOn', 'Play', true),
                    num('animRate', 'Speed', -4, 4, 0.01, 1, { when: (p) => p.animOn !== false }),
                    num('animOffset', 'Start at (s)', -60, 60, 0.01, 0, { when: (p) => p.animOn !== false }),
                    bool('animLoop', 'Loop', true, { when: (p) => p.animOn !== false }),
                ],
            },
        ],
    },

    window: {
        label: 'Window',
        category: 'placed',
        gizmo: 'corners',
        defaults: {
            ...WINDOW_DEFAULTS,
            visible: true,
            hueMod: { ...WINDOW_DEFAULTS.hueMod, source: 'off' },
            sortMod: { ...WINDOW_DEFAULTS.sortMod, source: 'off' },
            screenOn: false, video: null, videoOffset: 0, videoRate: 1, brightness: 1.4, videoSaturation: 1, fit: 'cover', rotate: 0, flipX: false,
            ...PICTURE_GRADE_DEFAULTS,
            hideBehindScan: false,
            ...QT_DEFAULTS,
            qt_on: false,
            qt_space: 'plane',
            qt_planeRes: 768,
            qt_preview: true,
            // The Blob Tracker on the window's own picture (its settings prefixed blob_).
            ...prefixed(BLOB_DEFAULTS, 'blob_'),
            blob_on: false,
            blob_space: 'plane',
            blob_planeRes: 768,
            blob_preview: true,
        },
        groups: [
            { title: 'Corners', custom: 'windowCorners' },
            {
                title: 'Transform',
                hint: 'From the window as its corners are drawn. It grows from, and turns about, its anchor; link any of these to a controller to animate it.',
                params: [
                    select('sizeAnchor', 'Grows from', [
                        ['centre', 'Centre'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'],
                        ['topLeft', 'Top left'], ['topRight', 'Top right'], ['bottomLeft', 'Bottom left'], ['bottomRight', 'Bottom right'],
                    ], 'centre'),
                    num('winScale', 'Scale', 0, 3, 0.01, 1),
                    num('winW', 'Width', 0, 3, 0.01, 1),
                    num('winH', 'Height', 0, 3, 0.01, 1),
                    num('winX', 'Slide across', -2, 2, 0.01, 0),
                    num('winY', 'Slide up', -2, 2, 0.01, 0),
                    num('winRoll', 'Rotate (°)', -180, 180, 0.5, 0),
                    num('winTilt', 'Tilt (°)', -90, 90, 0.5, 0),
                    num('winTurn', 'Turn (°)', -90, 90, 0.5, 0),
                ],
            },
            SCREEN_GROUP('Plays a video across the window, the way a prop screen does.'),
            SCREEN_GRADE_GROUP((p) => p.screenOn),
            {
                title: 'Window',
                params: [
                    VISIBLE,
                    bool('outline', 'Show outline', true),
                    bool('cut', 'Cut out the footage', true),
                    num('cutOpacity', 'Cut opacity', 0, 1, 0.01, 1, { when: (p) => p.cut }),
                    bool('cutScanMesh', 'Cut through the scan mesh', false),
                    bool('punchPoints', 'Punch out scan points', false),
                    num('punchFront', 'Punch in front', 0, 5, 0.001, 0.05, { when: (p) => p.punchPoints }),
                    num('punchBack', 'Punch behind', 0, 5, 0.001, 0.05, { when: (p) => p.punchPoints }),
                    num('feather', 'Feather', 0, 0.5, 0.005, 0.02),
                    bool('hideBehindScan', 'Hide behind the scan', false),
                    select('fxStage', 'Applies to', [['footage', 'The footage'], ['all', 'Everything (3D too)']], 'footage'),
                ],
            },
            { title: 'Hold to a matte', custom: 'windowMatte', collapsed: true },
            {
                title: 'Hue shift',
                collapsed: true,
                params: [
                    bool('hueOn', 'On', false),
                    num('hueBase', 'Hue (°)', -180, 180, 1, 0, { when: (p) => p.hueOn }),
                    num('hueSat', 'Saturation', 0, 3, 0.01, 1, { when: (p) => p.hueOn }),
                ],
            },
            {
                title: 'Pixel sort',
                collapsed: true,
                params: [
                    bool('sortOn', 'On', false),
                    select('sortBy', 'Sort by', ['brightness', 'hue', 'saturation', 'lightness', 'red', 'green', 'blue'].map((v) => [v, v]), 'brightness', { when: (p) => p.sortOn }),
                    select('thresholdMode', 'Threshold', ['brightness', 'saturation', 'hue', 'none'].map((v) => [v, v]), 'brightness', { when: (p) => p.sortOn }),
                    num('low', 'Low %', 0, 100, 1, 30, { when: (p) => p.sortOn && p.thresholdMode !== 'none' }),
                    num('high', 'High %', 0, 100, 1, 100, { when: (p) => p.sortOn && p.thresholdMode !== 'none' }),
                    select('direction', 'Direction', [['vertical', 'Vertical'], ['horizontal', 'Horizontal']], 'vertical', { when: (p) => p.sortOn }),
                    num('segmentMaxLength', 'Seg max px', 0, 2000, 10, 0, { when: (p) => p.sortOn }),
                    bool('reverse', 'Reverse', false, { when: (p) => p.sortOn }),
                    num('rgbShift', 'RGB shift', 0, 64, 1, 0, { when: (p) => p.sortOn }),
                    num('sortScale', 'Resolution', 0.1, 1, 0.05, 0.5, { when: (p) => p.sortOn, rebuilds: true }),
                    num('sortMix', 'Mix', 0, 1, 0.01, 1, { when: (p) => p.sortOn }),
                ],
            },
            // A quad tree over the window: the Quad Trees tool's look, drawn
            // on what is under the window and held to its shape.
            {
                title: 'Quad tree',
                collapsed: true,
                custom: 'quadTree',
                hint: 'Plane size is in quad-tree pixels. Exports always include it.',
                params: [
                    bool('qt_on', 'On', false),
                    num('qt_mix', 'Mix', 0, 1, 0.01, 1, { when: (p) => p.qt_on }),
                    select('qt_space', 'Lay out on', [['plane', 'Window plane'], ['screen', 'Screen']], 'screen', { when: (p) => p.qt_on }),
                    num('qt_planeRes', 'Plane size (px)', 128, 2048, 32, 768, { rebuilds: true, when: (p) => p.qt_on && p.qt_space === 'plane' }),
                    bool('qt_preview', 'Show in preview', true, { when: (p) => p.qt_on, rebuilds: true }),
                ],
            },
            ...QT_GROUPS.map((g) => ({
                ...g,
                title: `Quad tree · ${g.title}`,
                collapsed: true,
                when: (p) => !!p.qt_on && (!g.when || g.when(p)),
            })),
            // The Blob Tracker on what is under the window: found and drawn on
            // its picture alone, on the window's plane or its box on screen,
            // and held to its shape. After its quad tree, when it has one.
            {
                title: 'Blob tracker',
                collapsed: true,
                hint: 'Tracks what shows in the window. With a quad tree on too, it tracks the quad tree, laid out as that is. Plane size is in tracker pixels; on the plane, label sizes count against the window\'s own width (a big window has big labels). The preview can trail; exports track every frame.',
                params: [
                    bool('blob_on', 'On', false),
                    select('blob_space', 'Lay out on', [['plane', 'Window plane'], ['screen', 'Screen']], 'plane', { when: (p) => p.blob_on && !p.qt_on }),
                    num('blob_planeRes', 'Plane size (px)', 128, 2048, 32, 768, { rebuilds: true, when: (p) => p.blob_on && !p.qt_on && p.blob_space !== 'screen' }),
                    bool('blob_preview', 'Show in preview', true, { when: (p) => p.blob_on, rebuilds: true }),
                ],
            },
            ...blobGroups('blob_', 'Blob tracker · ', (p) => !!p.blob_on),
        ],
    },

    text: {
        label: 'Text',
        category: 'placed',
        gizmo: 'corners',
        defaults: {
            visible: true,
            corners: [[-0.5, 0.25, 0], [0.5, 0.25, 0], [0.5, -0.25, 0], [-0.5, -0.25, 0]],
            space: 'scene',
            faceCamera: false,
            frameX: 0.5,
            frameY: 0.85,
            frameW: 0.5,
            frameH: 0.12,
            frameRot: 0,
            // Its order among the 2D before there were Layers (model/stack.js reads it for those projects).
            frameZ: 0,
            ...PATCH_MOVE,
            textMode: 'plain',
            text: 'Text',
            fontFamily: 'grotesk',
            fontCustom: '',
            fontSize: 0.5,
            weight: 600,
            italic: false,
            color: '#ffffff',
            outline: 0,
            outlineColor: '#000000',
            opacity: 1,
            align: 'center',
            valign: 'middle',
            letterSpacing: 0,
            lineHeight: 1.1,
            bgColor: '#000000',
            bgOpacity: 0,
            // The box's fill: the whole box, or only round the words (each line, or all of them).
            bgFit: 'box',
            bgMargin: 0.15,
            bgRadius: 0,
            padding: 0.05,
            lit: false,
            castShadow: false,
            hideBehindScan: false,
            depthLayer: 'front',
            resolution: 512,
            blend: 'normal',
            softness: 0,
            grain: 0,
            grainMove: true,
            mottle: 0,
            wear: 0,
            noiseDetail: 24,
            ...ON_SCAN_DEFAULTS,
            ...EMIT_DEFAULTS,
        },
        groups: [
            {
                title: 'Placement',
                hint: 'In the frame: X and Y place its centre (0 to 1); width and height are fractions of the frame (its box: the text is laid out in it). Stretch pulls what it draws, letters and all, across or up (in the scene, about its middle, along its own width and height; its corners stay as they are); on the frame, its box\u2019s Warp mode moves each corner on its own. In the frame it is one of the Layers, with the effects: where it is among them (drag it there, or ] and [) says what is over it and what works on it. Mattes: the take\u2019s roto\u2019d real objects can still cover it (as its holdouts, or every matte); On top ignores them, so only the Layers order counts. Behind the 3D lays it under the scene instead: over its Background (and the video tracks under a Transparent one), with the scene\u2019s 3D drawn over it; it then leaves the Layers order, and every effect on the program works on it.',
                params: [
                    select('space', 'Placed in', [['scene', 'The scene (3D)'], ['frame', 'The frame (2D)']], 'scene'),
                    num('frameX', 'X', -0.5, 1.5, 0.001, 0.5, { when: (p) => p.space === 'frame' }),
                    num('frameY', 'Y', -0.5, 1.5, 0.001, 0.85, { when: (p) => p.space === 'frame' }),
                    num('frameW', 'Width', 0.01, 2, 0.001, 0.5, { when: (p) => p.space === 'frame' }),
                    num('frameH', 'Height', 0.01, 2, 0.001, 0.12, { when: (p) => p.space === 'frame' }),
                    num('frameRot', 'Rotate', -180, 180, 0.5, 0, { when: (p) => p.space === 'frame' }),
                    num('frameStretchX', 'Stretch across', 0.05, 8, 0.001, 1, { swing: 0.5 }),
                    num('frameStretchY', 'Stretch up', 0.05, 8, 0.001, 1, { swing: 0.5 }),
                    FRAME_MATTE_HOLD,
                    // Laid behind the 3D: over the Background (and the video tracks
                    // under a Transparent one), under everything the scene draws.
                    bool('frameBehind', 'Behind the 3D', false, { when: inFrame }),
                    bool('faceCamera', 'Face the camera', false, { rebuilds: true, when: (p) => p.space !== 'frame' }),
                ],
            },
            { title: 'Corners', custom: 'windowCorners', when: (p) => p.space !== 'frame' },
            {
                title: 'Move',
                when: (p) => p.space !== 'frame',
                hint: 'On top of where its corners put it, so a controller can move it: moved along the scene\u2019s axes (metres), turned about its own middle (turn about its up, tilt about its width, spin about its face), and scaled. Its corners stay as they are.',
                params: MOVE_PARAMS,
            },
            {
                title: 'Text',
                custom: 'textDynamic',
                params: [
                    select('textMode', 'Kind', [['plain', 'Plain text'], ['latex', 'LaTeX (maths)']], 'plain'),
                    text('text', 'Text', 'Text'),
                    select('fontFamily', 'Font', FONTS.map(([id, label]) => [id, label]), 'grotesk', { when: (p) => p.textMode !== 'latex' }),
                    string('fontCustom', 'Font name', '', { when: (p) => p.textMode !== 'latex' && p.fontFamily === 'custom' }),
                    num('fontSize', 'Size', 0.02, 1.5, 0.005, 0.5),
                    select('weight', 'Weight', [100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [w, String(w)]), 600, { when: (p) => p.textMode !== 'latex' }),
                    bool('italic', 'Italic', false, { rebuilds: true, when: (p) => p.textMode !== 'latex' }),
                    color('color', 'Colour', '#ffffff'),
                    num('outline', 'Outline', 0, 0.3, 0.005, 0, { rebuilds: true }),
                    color('outlineColor', 'Outline colour', '#000000', { rebuilds: true, when: (p) => p.outline > 0 }),
                    OPACITY,
                    select('blend', 'Blend', TEXT_BLENDS, 'normal'),
                    select('align', 'Align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], 'center'),
                    select('valign', 'Vertical', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], 'middle'),
                    num('letterSpacing', 'Letter spacing', -0.2, 1, 0.005, 0, { when: (p) => p.textMode !== 'latex' }),
                    num('lineHeight', 'Line height', 0.6, 3, 0.01, 1.1),
                    VISIBLE,
                ],
            },
            { title: 'Variables', custom: 'usedVariables', collapsed: true },
            {
                title: 'Surface',
                params: [
                    num('softness', 'Softness', 0, 5, 0.05, 0),
                    num('grain', 'Grain', 0, 1, 0.01, 0),
                    bool('grainMove', 'Grain moves', true, { when: (p) => p.grain > 0 }),
                    num('mottle', 'Mottle', 0, 1, 0.01, 0),
                    num('wear', 'Wear', 0, 1, 0.01, 0),
                    num('noiseDetail', 'Noise detail', 1, 200, 0.5, 24, { when: (p) => p.mottle > 0 || p.wear > 0 }),
                ],
            },
            {
                title: 'Box',
                collapsed: true,
                params: [
                    color('bgColor', 'Fill', '#000000'),
                    num('bgOpacity', 'Fill opacity', 0, 1, 0.01, 0),
                    select('bgFit', 'Fill covers', [['box', 'The whole box'], ['lines', 'Each line'], ['text', 'All the text']], 'box', { when: (p) => p.bgOpacity > 0 }),
                    num('bgMargin', 'Margin', 0, 1.5, 0.01, 0.15, { when: (p) => p.bgOpacity > 0 && p.bgFit && p.bgFit !== 'box' }),
                    num('bgRadius', 'Corner radius', 0, 1, 0.01, 0, { when: (p) => p.bgOpacity > 0 && p.bgFit && p.bgFit !== 'box' }),
                    num('padding', 'Padding', 0, 0.4, 0.005, 0.05),
                    num('resolution', 'Min sharpness (px)', 128, 2048, 32, 512, { rebuilds: true }),
                ],
            },
            {
                title: 'Light & shadow',
                params: [
                    bool('lit', 'Lit', false, { when: (p) => p.space !== 'frame' }),
                    ...surfaceParams((p) => p.space !== 'frame' && !!p.lit && !p.glassOn, () => true, { roughness: 0.7, reflect: 0 }).filter((d) => d.key !== 'glow'),
                    bool('castShadow', 'Casts a shadow', false, { when: (p) => p.space !== 'frame' }),
                    bool('hideBehindScan', 'Hide behind the scan', false, { when: (p) => p.space !== 'frame' }),
                    ...PATCH_LAYER,
                ],
            },
            EXTRUDE_GROUP,
            PATCH_GLASS_GROUP,
            TEXT_EMIT_GROUP,
            ON_SCAN_GROUP,
        ],
    },

    equation: {
        label: 'Equation',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            ...CURVE_LOOK_DEFAULTS,
            ...SPIN_DEFAULTS,
            fx: 'cos(t)',
            fy: 'sin(t)',
            fz: '0',
            rangeFrom: 0,
            rangeTo: 6.2832,
        },
        groups: [
            {
                title: 'Equation',
                custom: 'equation',
                hint: 'Can use variables (θ, ω_1), k for the copy and time in seconds.',
                params: [
                    num('rangeFrom', 't from', -50, 50, 0.001, 0),
                    num('rangeTo', 't to', -50, 50, 0.001, 6.2832),
                ],
            },
            { title: 'Variables', custom: 'usedVariables' },
            ...curveLookGroups('t'),
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    spline: {
        label: 'Spline',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            ...CURVE_LOOK_DEFAULTS,
            ...SPIN_DEFAULTS,
            symbol: 'P',
            points: [['-1', '0', '0'], ['-0.33', '0.6', '0'], ['0.33', '-0.6', '0'], ['1', '0', '0']],
            degree: 3,
            ends: 'natural',
            spacing: 'uniform',
            clamp: { start: {}, end: {} },
            rangeFrom: 0,
            rangeTo: 1,
            showKnots: true,
            knotSize: 0.035,
            knotColor: '#ffffff',
            knotShape: 'octa',
            knotStyle: 'solid',
            knotWire: 1.5,
            labels: false,
            labelShow: 'point',
            labelDigits: 2,
            labelFrame: 'local',
            labelSize: 0.1,
            labelColor: '#ffffff',
            labelOutline: 0,
            labelOutlineColor: '#000000',
            knotSpin: 0,
            knotSpinAxis: 'random',
            knotSpinTogether: false,
            pointsByU: false,
            pointsAppear: 0,
        },
        groups: [
            {
                title: 'Spline',
                custom: 'splinePoints',
                hint: 'The symbol is global: P_0 is a point, P(u) the curve, .x .y .z a coordinate.',
                params: [
                    select('degree', 'Degree', SPLINE_DEGREES, 3),
                    select('ends', 'Ends', SPLINE_ENDS, 'natural'),
                    select('spacing', 'Spacing', SPLINE_SPACING, 'uniform'),
                    num('rangeFrom', 'u from', 0, 1, 0.001, 0),
                    num('rangeTo', 'u to', 0, 1, 0.001, 1),
                ],
            },
            {
                title: 'Defining points',
                collapsed: true,
                custom: 'splinePointList',
                hint: 'Select a point to edit its label or look.',
                params: [
                    bool('showKnots', 'Show markers', true),
                    select('knotShape', 'Shape', POINT_SHAPES, 'octa', { when: (p) => p.showKnots }),
                    select('knotStyle', 'Drawn', POINT_STYLES, 'solid', { when: (p) => p.showKnots }),
                    num('knotWire', 'Edge width (px)', 0.25, 12, 0.05, 1.5, { when: (p) => p.showKnots && p.knotStyle === 'wire' }),
                    num('knotSize', 'Size', 0.001, 0.5, 0.001, 0.035, { when: (p) => p.showKnots }),
                    color('knotColor', 'Colour', '#ffffff', { when: (p) => p.showKnots }),
                    num('knotSpin', 'Spin (\u00b0/s)', -720, 720, 1, 0, { when: (p) => p.showKnots }),
                    select('knotSpinAxis', 'Spin about', [['random', 'An axis of each one\u2019s own'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], 'random', { when: (p) => p.showKnots && !!p.knotSpin }),
                    bool('knotSpinTogether', 'In step', false, { when: (p) => p.showKnots && !!p.knotSpin }),
                    bool('pointsByU', 'Only visible once u reaches them', false),
                    num('pointsAppear', 'Grow in over (u)', 0, 0.5, 0.001, 0, { when: (p) => p.pointsByU }),
                    select('labelShow', 'Labels say', [
                        ['point', 'Name and point, as written: P\u2080 = (2\u03b8, 0, 1)'],
                        ['value', 'Name and its value now: P\u2080 = (1.57, 0.00, 1.00)'],
                        ['name', 'Name: P\u2080'],
                    ], 'point', { when: (p) => p.labels }),
                    num('labelDigits', 'Decimals', 0, 10, 1, 2, { rebuilds: true, when: (p) => p.labels && p.labelShow === 'value' }),
                    select('labelFrame', 'Values in', [
                        ['local', 'The spline\u2019s own frame (as its points are written)'],
                        ['world', 'The scene\u2019s frame (placed, turned, scaled and spun)'],
                    ], 'local', { when: (p) => p.labels && p.labelShow === 'value' }),
                    num('labelSize', 'New label size', 0.005, 2, 0.001, 0.1, { when: (p) => p.labels }),
                    color('labelColor', 'New label colour', '#ffffff', { when: (p) => p.labels }),
                    num('labelOutline', 'Label outline', 0, 0.3, 0.005, 0, { rebuilds: true, when: (p) => p.labels }),
                    color('labelOutlineColor', 'Outline colour', '#000000', { rebuilds: true, when: (p) => p.labels && p.labelOutline > 0 }),
                ],
            },
            { title: 'Variables', custom: 'usedVariables' },
            ...curveLookGroups('u'),
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    // A spline through a sound's keypoints (model/acoustics.js). Was called
    // 'manifold' until the Manifold below took the name (project v2 migrates).
    soundSpline: {
        label: 'Sound spline',
        category: 'placed',
        gizmo: 'transform',
        defaults: {
            ...CURVE_LOOK_DEFAULTS,
            ...MANIFOLD_AXIS_DEFAULTS,
            ...SPIN_DEFAULTS,
            samples: 1600,
            thickness: 0.012,
            colorStart: '#6fd3ff',
            colorEnd: '#ff5ad1',
            symbol: 'M',
            points: [],
            source: 'music',
            gen: null,
            autoGen: true,
            keypoints: 96,
            timeFrom: 0,
            timeTo: 0,
            window: 1,
            timing: 'music',
            timeOffset: 0,
            trail: 0,
            headOn: true,
            headShape: 'sphere',
            headSize: 0.05,
            headColor: '#ffffff',
            degree: 3,
            ends: 'natural',
            spacing: 'uniform',
            clamp: { start: {}, end: {} },
            rangeFrom: 0,
            rangeTo: 1,
            showKnots: true,
            knotSize: 0.018,
            knotColor: '#ffffff',
            knotShape: 'octa',
            knotStyle: 'solid',
            knotWire: 1.5,
            knotSpin: 0,
            knotSpinAxis: 'random',
            knotSpinTogether: false,
            pointsByU: false,
            pointsAppear: 0,
        },
        groups: [
            {
                title: 'Sound',
                custom: 'soundSpline',
                hint: 'Keypoints are kept with the project; generate again after changing the sound. M(u) is the curve.',
                params: [
                    select('timing', 'Shown', [['music', 'Comes in with the music'], ['static', 'A static graph']], 'music'),
                    num('timeOffset', 'Sound starts at (s)', -600, 600, 0.01, 0, { rebuilds: true, when: (p) => p.timing !== 'static' }),
                    num('trail', 'Trail (s)', 0, 600, 0.1, 0, { when: (p) => p.timing !== 'static' }),
                    bool('headOn', 'Marker at now', true, { when: (p) => p.timing !== 'static' }),
                    select('headShape', 'Its shape', POINT_SHAPES, 'sphere', { when: (p) => p.timing !== 'static' && p.headOn }),
                    num('headSize', 'Its size', 0.001, 0.5, 0.001, 0.05, { when: (p) => p.timing !== 'static' && p.headOn }),
                    color('headColor', 'Its colour', '#ffffff', { when: (p) => p.timing !== 'static' && p.headOn }),
                ],
            },
            {
                title: 'Keypoints',
                hint: 'To at 0 means the end. Window smooths the path.',
                params: [
                    num('keypoints', 'Keypoints', 2, MAX_KEYPOINTS, 1, 96, { rebuilds: true }),
                    num('timeFrom', 'From (s)', 0, 3600, 0.01, 0, { rebuilds: true }),
                    num('timeTo', 'To (s)', 0, 3600, 0.01, 0, { rebuilds: true }),
                    num('window', 'Window (× spacing)', 0.1, 8, 0.05, 1, { rebuilds: true }),
                    bool('autoGen', 'Generate again as settings change', true, { rebuilds: true }),
                ],
            },
            {
                title: 'Axes',
                hint: 'Each axis fits ± its size (negative flips). Delay reads the feature that much earlier.',
                params: ['X', 'Y', 'Z'].flatMap((A) => [
                    select(`axis${A}`, A, MANIFOLD_FEATURES, MANIFOLD_AXIS_DEFAULTS[`axis${A}`]),
                    num(`axis${A}Low`, `${A} band from (Hz)`, 20, 20000, 1, 2000, { rebuilds: true, when: (p) => p[`axis${A}`] === 'band' }),
                    num(`axis${A}High`, `${A} band to (Hz)`, 20, 20000, 1, 5000, { rebuilds: true, when: (p) => p[`axis${A}`] === 'band' }),
                    num(`axis${A}Lag`, `${A} delay (s)`, 0, 30, 0.01, 0, { rebuilds: true, when: (p) => p[`axis${A}`] !== 'time' }),
                    num(`axis${A}Size`, `${A} size`, -10, 10, 0.01, 1, { rebuilds: true }),
                ]),
            },
            {
                title: 'Spline',
                hint: 'Uniform spacing keeps u in step with time.',
                params: [
                    select('degree', 'Degree', SPLINE_DEGREES, 3),
                    select('ends', 'Ends', SPLINE_ENDS.filter(([k]) => k !== 'clamped'), 'natural'),
                    select('spacing', 'Spacing', SPLINE_SPACING, 'uniform'),
                    num('rangeFrom', 'u from', 0, 1, 0.001, 0),
                    num('rangeTo', 'u to', 0, 1, 0.001, 1),
                ],
            },
            {
                title: 'Keypoint markers',
                collapsed: true,
                params: [
                    bool('showKnots', 'Show markers', true),
                    select('knotShape', 'Shape', POINT_SHAPES, 'octa', { when: (p) => p.showKnots }),
                    select('knotStyle', 'Drawn', POINT_STYLES, 'solid', { when: (p) => p.showKnots }),
                    num('knotWire', 'Edge width (px)', 0.25, 12, 0.05, 1.5, { when: (p) => p.showKnots && p.knotStyle === 'wire' }),
                    num('knotSize', 'Size', 0.001, 0.5, 0.001, 0.018, { when: (p) => p.showKnots }),
                    color('knotColor', 'Colour', '#ffffff', { when: (p) => p.showKnots }),
                    num('knotSpin', 'Spin (°/s)', -720, 720, 1, 0, { when: (p) => p.showKnots }),
                    select('knotSpinAxis', 'Spin about', [['random', 'An axis of each one’s own'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], 'random', { when: (p) => p.showKnots && !!p.knotSpin }),
                    bool('knotSpinTogether', 'In step', false, { when: (p) => p.showKnots && !!p.knotSpin }),
                    bool('pointsByU', 'Only visible once u reaches them', false, { when: (p) => p.showKnots }),
                    num('pointsAppear', 'Grow in over (u)', 0, 0.5, 0.001, 0, { when: (p) => p.showKnots && (p.pointsByU || p.timing !== 'static') }),
                ],
            },
            ...curveLookGroups('u'),
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    // ---- Effects (program level, applied in order) ----------------------------

    glow: {
        label: 'Glow',
        category: 'effect',
        defaults: { target: 'program', visible: true, source: 'all', strength: 0.6, radius: 0.6, blurScale: 1, threshold: 0.8, bleed: 0, reach: 0.5 },
        groups: [{
            title: 'Glow', custom: 'effectTarget',
            hint: '3D objects only leaves out footage, video layers and 2D text. Blur size: how wide its blurs are against the frame. At 1 they are as the output draws them; at 2 twice as wide, as a preview half the output\u2019s width used to show them (the old preview\u2019s look: about the output\u2019s width over the preview\u2019s drawn width). The preview and the export agree at any size.',
            params: [
                VISIBLE,
                // On a track, its picture is the source.
                select('source', 'Source', [['all', 'Whole frame'], ['scene', '3D objects only'], ['points', 'Points only']], 'all', { when: onProgram }),
                num('strength', 'Strength', 0, 3, 0.01, 0.6),
                num('radius', 'Spread', 0, 2, 0.01, 0.6),
                num('blurScale', 'Blur size', 0.25, 4, 0.01, 1),
                num('threshold', 'Floor', 0, 1, 0.01, 0.8, { when: (p) => p.source !== 'points' || !onProgram(p) }),
                num('bleed', 'Bleed', 0, 4, 0.01, 0, { when: (p) => onProgram(p) && (p.source === 'points' || p.source === 'scene') }),
                num('reach', 'Bleed reach', 0, 1, 0.01, 0.5, { when: (p) => onProgram(p) && (p.source === 'points' || p.source === 'scene') }),
            ],
        }],
    },

    haze: {
        label: 'Haze',
        category: 'effect',
        defaults: { target: 'program', visible: true, amount: 0.7 },
        groups: [{ title: 'Haze', custom: 'effectTarget', params: [VISIBLE, num('amount', 'Amount', 0, 2, 0.01, 0.7)] }],
    },

    // The Manifolds tool's object (components/manifolds): strands swept along
    // splines from many defining points, in chrome, glass or flat colour,
    // reflecting its own sky or the scene, with lines of its own. Its points
    // (generated, moved, or drawn by hand) are data beside its parameters:
    // edits, hand, strandLook (see manifolds/params.js).
    manifold: {
        label: 'Manifold',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...MANIFOLD_DEFAULTS },
        groups: [
            {
                title: 'Manifold',
                custom: 'manifoldPanel',
                params: [VISIBLE, ...PLACED_LAYER],
            },
            ...MANIFOLD_GROUPS,
            ...MANIFOLD_LINE_GROUPS,
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    // The Bulbs tool's object (components/bulbs): a fractal blob ray-marched
    // in its proxy box (noise, metaballs, Mandelbulb, Julia, Mandelbox,
    // folded IFS, gyroid), in a lit surface, liquid glass or light. Every one
    // of its parameters, the noise's w and the bulb's power among them, can
    // follow a controller.
    bulb: {
        label: 'Bulb',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...STUDIO_EMIT_DEFAULTS, ...BULB_DEFAULTS },
        groups: [
            {
                title: 'Bulb',
                custom: 'studioPreset',
                params: [VISIBLE, ...PLACED_LAYER],
            },
            ...BULB_GROUPS,
            STUDIO_EMIT_GROUP,
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    // The Fractalizer's object (components/fractalizer): a tree grown from
    // its origin, as tubes, wireframe, lines, glass or voxels, with platonic
    // solids, numbers and tracked boxes at its sites. Max depth (grow) is any
    // fraction of a level: link it to a controller and the tree evolves.
    fractalTree: {
        label: 'Fractal tree',
        category: 'placed',
        gizmo: 'transform',
        defaults: { ...STUDIO_EMIT_DEFAULTS, ...TREE_DEFAULTS },
        groups: [
            {
                title: 'Fractal tree',
                custom: 'studioPreset',
                params: [VISIBLE, ...PLACED_LAYER, bool('castShadow', 'Casts a shadow', true)],
            },
            ...TREE_GROUPS,
            STUDIO_EMIT_GROUP,
            SPIN_GROUP,
            transform(),
            CURVE_MOVE,
        ],
    },

    // Lines & fill (the Manifolds tool's edge detection) over the whole
    // picture or one track's; a Manifold can have its own instead.
    lines: {
        label: 'Lines',
        category: 'effect',
        defaults: {
            visible: true, target: 'program', preview: true, ...EFFECT_LINE_DEFAULTS,
        },
        groups: [
            {
                title: 'Effect',
                custom: 'effectTarget',
                params: [VISIBLE, bool('preview', 'Show in preview', true)],
            },
            ...EFFECT_LINE_GROUPS,
        ],
    },

    quadtree: {
        label: 'Quad Tree',
        category: 'effect',
        defaults: { visible: true, qt_target: 'program', qt_preview: true, ...QT_DEFAULTS },
        groups: [
            {
                title: 'Quad tree',
                custom: 'quadTree',
                hint: 'The picture is the seed.',
                params: [VISIBLE, num('qt_mix', 'Mix', 0, 1, 0.01, 1), bool('qt_preview', 'Show in preview', true, { rebuilds: true })],
            },
            ...QT_GROUPS,
        ],
    },

    pixelsort: {
        label: 'Pixel Sort',
        category: 'effect',
        defaults: {
            visible: true,
            target: 'program',
            preview: true,
            sortBy: 'brightness',
            thresholdMode: 'brightness',
            low: 30,
            high: 100,
            direction: 'vertical',
            segmentMaxLength: 0,
            reverse: false,
            rgbShift: 0,
            sortScale: 0.5,
            sortMix: 1,
        },
        groups: [
            {
                title: 'Pixel sort',
                custom: 'effectTarget',
                hint: 'The preview can trail; exports sort every frame.',
                params: [
                    VISIBLE,
                    num('sortMix', 'Mix', 0, 1, 0.01, 1),
                    select('sortBy', 'Sort by', ['brightness', 'hue', 'saturation', 'lightness', 'red', 'green', 'blue'].map((v) => [v, v]), 'brightness'),
                    select('thresholdMode', 'Threshold', ['brightness', 'saturation', 'hue', 'none'].map((v) => [v, v]), 'brightness'),
                    num('low', 'Low %', 0, 100, 1, 30, { when: (p) => p.thresholdMode !== 'none' }),
                    num('high', 'High %', 0, 100, 1, 100, { when: (p) => p.thresholdMode !== 'none' }),
                    select('direction', 'Direction', [['vertical', 'Vertical'], ['horizontal', 'Horizontal']], 'vertical'),
                    num('segmentMaxLength', 'Seg max px', 0, 2000, 10, 0),
                    bool('reverse', 'Reverse', false),
                    num('rgbShift', 'RGB shift', 0, 64, 1, 0),
                    num('sortScale', 'Resolution', 0.1, 1, 0.05, 0.5, { rebuilds: true }),
                    bool('preview', 'Show in preview', true, { rebuilds: true }),
                ],
            },
        ],
    },

    grade: {
        label: 'Grade',
        category: 'effect',
        defaults: { target: 'program', visible: true, vignette: 0, ...GRADE_DEFAULTS },
        groups: [{
            title: 'Grade', custom: 'effectTarget',
            panel: 'grade',
            params: [VISIBLE, VIGNETTE_FIELD, ...GRADE_FIELDS],
        }],
    },

    // Lens and film effects (engine/lensFx.js). Every parameter is plain, so
    // each can be linked to a controller: grain pumping on a kick, a flare
    // following an LFO, a zoom blur punching in on the beat.

    grain: {
        label: 'Grain',
        category: 'effect',
        defaults: { target: 'program', visible: true, amount: 0.25, grainSize: 1.5, chroma: 0.2, response: 0.5, grainRate: 24 },
        groups: [{
            title: 'Grain', custom: 'effectTarget',
            hint: 'Size is pixels at 1280 wide. Rate is how many times a second the grain changes; 0 holds it still.',
            params: [
                VISIBLE,
                num('amount', 'Amount', 0, 1, 0.01, 0.25),
                num('grainSize', 'Size', 0.5, 8, 0.05, 1.5),
                num('chroma', 'Colour', 0, 1, 0.01, 0.2),
                num('response', 'Midtones only', 0, 1, 0.01, 0.5),
                num('grainRate', 'Rate (/s)', 0, 60, 1, 24),
            ],
        }],
    },

    flare: {
        label: 'Lens Flare',
        category: 'effect',
        defaults: {
            target: 'program',
            visible: true,
            flareSource: 'bright',
            intensity: 1,
            threshold: 0.8,
            flareX: 0.7,
            flareY: 0.75,
            flareSize: 0.03,
            flareColor: '#fff1d6',
            glow: 0.3,
            rays: 0.6,
            rayCount: 6,
            rayAngle: 15,
            ghosts: 5,
            spacing: 0.35,
            chroma: 0.4,
            halo: 0.4,
            haloRadius: 0.45,
            streak: 0,
            streakLength: 0.6,
            streakColor: '#9cc2ff',
            tint: '#ffffff',
            blurScale: 1,
        },
        groups: [
            {
                title: 'Lens flare', custom: 'effectTarget',
                hint: 'From what is bright in the picture, or a light of its own at a point (across and up, 0 to 1 of the frame). Blur size: how wide its blurs are against the frame. At 1 they are as the output draws them; at 2 twice as wide, as a preview half the output\u2019s width used to show them (the old preview\u2019s look: about the output\u2019s width over the preview\u2019s drawn width). The preview and the export agree at any size.',
                params: [
                    VISIBLE,
                    select('flareSource', 'Source', [['bright', 'Bright parts of the picture'], ['point', 'A light at a point']], 'bright'),
                    num('intensity', 'Intensity', 0, 4, 0.01, 1),
                    num('threshold', 'Floor', 0, 1, 0.01, 0.8, { when: (p) => p.flareSource !== 'point' }),
                    num('flareX', 'Across', -0.5, 1.5, 0.001, 0.7, { when: (p) => p.flareSource === 'point' }),
                    num('flareY', 'Up', -0.5, 1.5, 0.001, 0.75, { when: (p) => p.flareSource === 'point' }),
                    num('flareSize', 'Light size', 0.002, 0.3, 0.001, 0.03, { when: (p) => p.flareSource === 'point' }),
                    color('flareColor', 'Light colour', '#fff1d6', { when: (p) => p.flareSource === 'point' }),
                    num('glow', 'Glow', 0, 3, 0.01, 0.3),
                    num('blurScale', 'Blur size', 0.25, 4, 0.01, 1),
                    color('tint', 'Tint', '#ffffff'),
                ],
            },
            {
                title: 'Rays',
                when: (p) => p.flareSource === 'point',
                params: [
                    num('rays', 'Rays', 0, 3, 0.01, 0.6),
                    num('rayCount', 'Count', 2, 24, 1, 6),
                    num('rayAngle', 'Turn (°)', -180, 180, 0.5, 15),
                ],
            },
            {
                title: 'Ghosts & halo',
                params: [
                    num('ghosts', 'Ghosts', 0, 12, 1, 5),
                    num('spacing', 'Spacing', 0, 1, 0.01, 0.35, { when: (p) => p.ghosts > 0 }),
                    num('chroma', 'Colour fringe', 0, 1, 0.01, 0.4),
                    num('halo', 'Halo', 0, 2, 0.01, 0.4),
                    num('haloRadius', 'Halo radius', 0, 1, 0.01, 0.45, { when: (p) => p.halo > 0 }),
                ],
            },
            {
                title: 'Streak',
                params: [
                    num('streak', 'Streak', 0, 2, 0.01, 0),
                    num('streakLength', 'Length', 0, 2, 0.01, 0.6, { when: (p) => p.streak > 0 }),
                    color('streakColor', 'Colour', '#9cc2ff', { when: (p) => p.streak > 0 }),
                ],
            },
        ],
    },

    distort: {
        label: 'Lens Distortion',
        category: 'effect',
        defaults: {
            target: 'program',
            visible: true, distortion: 0.25, cubic: 0, zoom: 1, fill: true, fringe: 0, edge: 'black', centreX: 0.5, centreY: 0.5,
        },
        groups: [{
            title: 'Lens distortion', custom: 'effectTarget',
            hint: 'Positive bends lines out (barrel), negative in (pincushion). Fill scales a barrel in until its corners meet the frame’s.',
            params: [
                VISIBLE,
                num('distortion', 'Distortion', -1, 1, 0.005, 0.25),
                num('cubic', 'Cubic', -1, 1, 0.005, 0),
                num('zoom', 'Zoom', 0.25, 4, 0.01, 1),
                bool('fill', 'Fill the frame', true),
                num('fringe', 'Fringe', 0, 1, 0.01, 0),
                select('edge', 'Past the edge', [['black', 'Black'], ['stretch', 'Edge stretched'], ['mirror', 'Mirrored']], 'black'),
                num('centreX', 'Centre across', 0, 1, 0.001, 0.5),
                num('centreY', 'Centre up', 0, 1, 0.001, 0.5),
            ],
        }],
    },

    chromatic: {
        label: 'Chromatic Aberration',
        category: 'effect',
        defaults: {
            target: 'program',
            visible: true, caMode: 'radial', spread: 6, falloff: 1.5, angle: 0, samples: 8, centreX: 0.5, centreY: 0.5,
        },
        groups: [{
            title: 'Chromatic aberration', custom: 'effectTarget',
            hint: 'Spread is pixels at 1280 wide between red and blue (at the corners, when radial). Three samples is a plain RGB split; more spread a spectrum.',
            params: [
                VISIBLE,
                select('caMode', 'Shape', [['radial', 'Radial (out from the centre)'], ['linear', 'Linear (one way)']], 'radial'),
                num('spread', 'Spread', -80, 80, 0.1, 6),
                num('falloff', 'Falloff', 0.25, 4, 0.01, 1.5, { when: (p) => p.caMode !== 'linear' }),
                num('angle', 'Angle (°)', -180, 180, 0.5, 0, { when: (p) => p.caMode === 'linear' }),
                num('samples', 'Samples', 3, 32, 1, 8),
                num('centreX', 'Centre across', 0, 1, 0.001, 0.5, { when: (p) => p.caMode !== 'linear' }),
                num('centreY', 'Centre up', 0, 1, 0.001, 0.5, { when: (p) => p.caMode !== 'linear' }),
            ],
        }],
    },

    motionblur: {
        label: 'Motion Blur',
        category: 'effect',
        defaults: {
            target: 'program',
            visible: true, mbMode: 'frames', amount: 1, trail: 0.08, length: 40, angle: 0, zoom: 0.1, spin: 5, samples: 16, centreX: 0.5, centreY: 0.5,
        },
        groups: [{
            title: 'Motion blur', custom: 'effectTarget',
            hint: 'Frames blends each frame into the last ones, so whatever moves smears behind it: while playing and in exports, not on a paused frame. Length is pixels at 1280 wide.',
            params: [
                VISIBLE,
                select('mbMode', 'Kind', [
                    ['frames', 'Frames (trails)'], ['directional', 'Directional'], ['zoom', 'Zoom'], ['spin', 'Spin'],
                ], 'frames'),
                num('amount', 'Mix', 0, 1, 0.01, 1),
                num('trail', 'Trail (s)', 0.005, 1, 0.005, 0.08, { when: (p) => p.mbMode === 'frames' }),
                num('length', 'Length', 0, 400, 0.5, 40, { when: (p) => p.mbMode === 'directional' }),
                num('angle', 'Angle (°)', -180, 180, 0.5, 0, { when: (p) => p.mbMode === 'directional' }),
                num('zoom', 'Zoom', -1, 1, 0.005, 0.1, { when: (p) => p.mbMode === 'zoom' }),
                num('spin', 'Spin (°)', -90, 90, 0.1, 5, { when: (p) => p.mbMode === 'spin' }),
                num('samples', 'Samples', 2, 64, 1, 16, { when: (p) => p.mbMode !== 'frames' }),
                num('centreX', 'Centre across', 0, 1, 0.001, 0.5, { when: (p) => p.mbMode === 'zoom' || p.mbMode === 'spin' }),
                num('centreY', 'Centre up', 0, 1, 0.001, 0.5, { when: (p) => p.mbMode === 'zoom' || p.mbMode === 'spin' }),
            ],
        }],
    },
};

// ---- The Blob Tracker effect ----------------------------------------------------
//
// The Blob Tracker tool's engine (lib/blobTracker) over a picture, with a
// window in every box. Its window settings are the Window type's own, taken
// from it here (all but where the corners are and how big it is, which the
// boxes decide), so a window feature added there shows here too.

const BLOB_WINDOW_SKIP_GROUPS = new Set(['Corners', 'Transform']);
// Set by the boxes, or only for windows placed by hand.
// (A Blob Tracker's windows always work on what is behind the effect: the
// picture the effects before it left, 3D and all, so not `fxStage`.)
const BLOB_WINDOW_SKIP_KEYS = new Set(['visible', 'outline', 'qt_space', 'qt_planeRes', 'fxStage', 'punchPoints', 'punchFront', 'punchBack']);
// Nor a Blob Tracker of its own in each box.
const ownBlobs = (key) => key.startsWith('blob_');
const spawning = (p) => !!p.spawnWindows;
const blobWindowGroups = () => OBJECT_TYPES.window.groups
    // A screen is a video decoder per window: not for one in every box.
    .filter((g) => !BLOB_WINDOW_SKIP_GROUPS.has(g.title) && g.custom !== 'screenSource' && !g.title.startsWith('Blob tracker'))
    .map((g) => ({
        ...g,
        title: `Windows · ${g.title}`,
        collapsed: true,
        when: (p) => spawning(p) && (!g.when || g.when(p)),
        params: (g.params || []).filter((d) => !BLOB_WINDOW_SKIP_KEYS.has(d.key)),
    }))
    .filter((g) => g.params.length || g.custom);

const { corners, ...windowDefaults } = OBJECT_TYPES.window.defaults; // eslint-disable-line no-unused-vars
const BLOB_WINDOW_DEFAULTS = Object.fromEntries(Object.entries(windowDefaults).filter(([key]) => !ownBlobs(key)));


OBJECT_TYPES.blobs = {
    label: 'Blob Tracker',
    category: 'effect',
    defaults: {
        ...BLOB_WINDOW_DEFAULTS,
        // A window in a box starts out doing nothing to the picture: pick
        // what it does (a cut, a hue shift, a sort, a quad tree).
        cut: false,
        ...BLOB_DEFAULTS,
        visible: true,
        target: 'program',
        preview: true,
        spawnWindows: false,
        winPad: 0,
    },
    groups: [
        {
            title: 'Blob tracker',
            custom: 'effectTarget',
            hint: 'Sees only the effects above it. The preview can trail; exports track every frame.',
            params: [VISIBLE, bool('preview', 'Show in preview', true, { rebuilds: true })],
        },
        ...blobGroups(),
        {
            title: 'Windows',
            hint: 'Padding is in output pixels.',
            params: [
                bool('spawnWindows', 'Window in each box', false),
                num('winPad', 'Padding', -200, 400, 1, 0, { when: spawning }),
            ],
        },
        ...blobWindowGroups(),
    ],
};

// An Image: a picture (PNG, JPEG, WebP, or an animated GIF) on a patch that
// is placed, lit and blended as text is (the same patch, drawn by the same
// engine; see ImageAdapter). Animated GIFs play on the timeline's clock.
{
    const T = OBJECT_TYPES.text;
    const TEXT_ONLY = new Set(['textMode', 'text', 'fontFamily', 'fontCustom', 'fontSize', 'weight', 'italic', 'color',
        'outline', 'outlineColor', 'align', 'valign', 'letterSpacing', 'lineHeight']);
    const TEXT_BOX = new Set(['bgFit', 'bgMargin', 'bgRadius']);
    const defaults = Object.fromEntries(Object.entries(T.defaults).filter(([k]) => !TEXT_ONLY.has(k) && !TEXT_BOX.has(k)));
    OBJECT_TYPES.image = {
        label: 'Image',
        category: 'placed',
        gizmo: 'corners',
        defaults: {
            ...defaults,
            corners: [[-0.5, 0.5, 0], [0.5, 0.5, 0], [0.5, -0.5, 0], [-0.5, -0.5, 0]],
            frameH: 0.3,
            frameW: 0.3,
            padding: 0,
            image: null,
            fit: 'contain',
            smoothing: 'smooth',
            imgSpeed: 1,
            imgOffset: 0,
            imgLoop: true,
        },
        groups: [
            ...T.groups.filter((g) => ['Placement', 'Corners', 'Move'].includes(g.title)),
            {
                title: 'Image',
                custom: 'imageSource',
                hint: 'PNG, JPEG, WebP or GIF. An animated GIF plays on the timeline: speed and start set which frame shows when.',
                params: [
                    select('fit', 'Fit', [['contain', 'Contain'], ['cover', 'Cover'], ['stretch', 'Stretch']], 'contain'),
                    select('smoothing', 'Pixels', [['smooth', 'Smooth'], ['crisp', 'Crisp (pixel art)']], 'smooth', { rebuilds: true }),
                    num('imgSpeed', 'Speed', 0, 4, 0.01, 1),
                    num('imgOffset', 'Start (s)', 0, 60, 0.01, 0),
                    bool('imgLoop', 'Loop', true),
                    OPACITY,
                    select('blend', 'Blend', TEXT_BLENDS, 'normal'),
                    VISIBLE,
                ],
            },
            ...T.groups.filter((g) => ['Surface', 'Box', 'Light & shadow', 'Depth', 'Glass', 'On the scan'].includes(g.title))
                // A picture's fill is its whole box (there are no lines of words to fit it to).
                .map((g) => (g.title === 'Box' ? { ...g, params: g.params.filter((d) => !TEXT_BOX.has(d.key)) } : g)),
        ],
    };
}

// A Visualizer: the music drawn flat, minimal meters (a spectrum, a
// spectrogram, a waveform, an oscilloscope, levels, a loudness history, a
// stereo field) on text's patch, so it is placed in the scene or over the
// frame, moved, lit, blended and roughened as text is (engine/meters.js).
{
    const T = OBJECT_TYPES.text;
    const TEXT_ONLY = new Set(['textMode', 'text', 'fontSize', 'color', 'outline', 'outlineColor', 'align', 'valign', 'letterSpacing', 'lineHeight']);
    const defaults = Object.fromEntries(Object.entries(T.defaults).filter(([k]) => !TEXT_ONLY.has(k)));
    const is = (...kinds) => (p) => kinds.includes(p.kind || 'spectrum');
    const scrolls = is('waveform', 'loudness', 'spectrogram');
    const lined = (p) => (is('scope', 'loudness')(p) || (is('spectrum')(p) && p.specStyle !== 'bars') || (is('stereo')(p) && p.stereoStyle === 'lines'));
    const COLOR_MODES = [['solid', 'One colour'], ['across', 'Across, first to second'], ['up', 'Up, first to second']];
    OBJECT_TYPES.meter = {
        label: 'Visualizer',
        category: 'placed',
        gizmo: 'corners',
        defaults: {
            ...defaults,
            ...METER_DEFAULTS,
            corners: [[-0.8, 0.3, 0], [0.8, 0.3, 0], [0.8, -0.3, 0], [-0.8, -0.3, 0]],
            frameX: 0.5,
            frameY: 0.82,
            frameW: 0.36,
            frameH: 0.18,
            fontFamily: 'mono',
            weight: 500,
            resolution: 512,
            extrude: 0,
            extrudeGrow: 'back',
            extrudeShade: 0.55,
            extrudeFade: 0,
        },
        groups: [
            ...T.groups.filter((g) => ['Placement', 'Corners', 'Move'].includes(g.title)),
            {
                title: 'Visualizer',
                hint: 'Drawn from the music (the audio tracks) at the playhead, so an export draws exactly what the preview does.',
                params: [
                    select('kind', 'Shows', METER_KINDS, 'spectrum'),
                    OPACITY,
                    select('blend', 'Blend', TEXT_BLENDS, 'normal'),
                    VISIBLE,
                ],
            },
            {
                title: 'Sample breakdown',
                when: is('breakdown'),
                custom: 'breakdownRows',
                hint: 'A row per original: its whole waveform, the parts sampled lit, a playhead where each is playing. Its clip on the timeline moves the playhead, or set the time here (a controller can drive it).',
                params: [
                    select('bdClock', 'Time from', [['clip', 'Its clip on the timeline'], ['manual', 'Time, set here']], 'clip'),
                    num('bdTime', 'Time (s)', 0, 600, 0.001, 0, { when: (p) => p.bdClock === 'manual' }),
                    num('bdOffset', 'Offset (s)', -60, 60, 0.001, 0),
                    select('bdRows', 'Rows', [['shown', 'Those shown'], ['used', 'Those it samples'], ['playing', 'The one playing now']], 'shown'),
                ],
            },
            {
                title: 'Waveforms',
                when: is('breakdown'),
                hint: 'Shows: the whole original, only the part it samples (its first sampled moment to its last, with a margin either side), or from and to set here (To 0 is the end). Span 0 shows all of that; more, that many seconds of it about where it plays. Widths are pixels of the box drawn 1024 tall.',
                params: [
                    select('bdRange', 'Shows', [['whole', 'The whole original'], ['used', 'Only the part it samples'], ['set', 'From and to, set here']], 'whole'),
                    num('bdPad', 'Margin (s)', 0, 10, 0.01, 0.1, { when: (p) => p.bdRange === 'used' }),
                    num('bdFrom', 'From (s)', 0, 600, 0.001, 0, { when: (p) => p.bdRange === 'set' }),
                    num('bdTo', 'To (s)', 0, 600, 0.001, 0, { when: (p) => p.bdRange === 'set' }),
                    select('bdWave', 'Drawn as', [['mirror', 'A filled outline'], ['bars', 'Bars']], 'mirror'),
                    select('bdShape', 'Follows', [['peak', 'Peaks'], ['rms', 'Loudness (RMS)']], 'peak'),
                    num('bdColumn', 'Detail (px)', 0.5, 40, 0.1, 2),
                    num('bdBarGap', 'Bar gap', 0, 0.95, 0.01, 0.3, { when: (p) => p.bdWave === 'bars' }),
                    num('bdHeight', 'Height', 0.05, 1, 0.01, 0.9),
                    num('bdGain', 'Gain', 0, 8, 0.01, 1),
                    num('bdRowGap', 'Row gap', 0, 4, 0.01, 0.6),
                    num('bdSpan', 'Span (s)', 0, 600, 0.1, 0),
                    num('bdJoin', 'Join parts within (s)', 0, 2, 0.01, 0.05),
                ],
            },
            {
                title: 'Lit',
                when: is('breakdown'),
                params: [
                    select('bdColorBy', 'Colour by', [['region', 'Each part'], ['match', 'Each match'], ['source', 'Original'], ['one', 'One colour']], 'region'),
                    color('bdColor', 'Colour', '#e2c23e', { when: (p) => p.bdColorBy === 'one' }),
                    color('bdBase', 'Unsampled', '#4a4a4a'),
                    num('bdBaseOpacity', 'Unsampled opacity', 0, 1, 0.01, 1),
                    select('bdLit', 'Lit', [['all', 'Every part, always'], ['heard', 'As it is heard'], ['playing', 'The part playing']], 'all'),
                    num('bdDim', 'Unlit parts', 0, 1, 0.01, 0.35, { when: (p) => p.bdLit && p.bdLit !== 'all' }),
                    num('bdGlow', 'Playing part glows', 0, 1, 0.01, 0.25),
                    bool('bdPlayhead', 'Playhead', true),
                    color('bdHeadColor', 'Playhead colour', '#ffffff', { when: (p) => p.bdPlayhead !== false }),
                    num('bdHeadWidth', 'Playhead width', 0.5, 40, 0.1, 5, { when: (p) => p.bdPlayhead !== false }),
                    num('bdHeadHeight', 'Playhead height', 0.05, 1, 0.01, 0.7, { when: (p) => p.bdPlayhead !== false }),
                    bool('bdLabels', 'Names', false),
                    num('bdLabelSize', 'Name size', 0.005, 0.2, 0.001, 0.035, { when: (p) => p.bdLabels }),
                    color('bdLabelColor', 'Name colour', '#ffffff', { when: (p) => p.bdLabels }),
                    num('bdLabelOpacity', 'Name opacity', 0, 1, 0.01, 0.7, { when: (p) => p.bdLabels }),
                    select('fontFamily', 'Font', FONTS.map(([id, label]) => [id, label]), 'mono', { when: (p) => p.bdLabels }),
                ],
            },
            {
                title: 'Frequency',
                when: is('spectrum', 'spectrogram'),
                hint: 'Tilt lifts the highs by so many dB an octave about 1 kHz, so music reads flat (4.5 is pink noise level).',
                params: [
                    select('fftSize', 'Detail (FFT)', [1024, 2048, 4096, 8192, 16384].map((n) => [n, String(n)]), 4096, { when: is('spectrum') }),
                    select('sgSize', 'Detail (FFT)', [512, 1024, 2048, 4096, 8192].map((n) => [n, String(n)]), 2048, { when: is('spectrogram') }),
                    num('fMin', 'Lowest (Hz)', 10, 2000, 1, 20),
                    num('fMax', 'Highest (Hz)', 500, 24000, 10, 20000),
                    num('slope', 'Tilt (dB/oct)', -6, 12, 0.1, 4.5),
                ],
            },
            {
                title: 'Level',
                when: is('spectrum', 'spectrogram', 'levels', 'loudness'),
                params: [
                    num('dbMin', 'Floor (dB)', -150, -6, 1, -84),
                    num('dbMax', 'Ceiling (dB)', -60, 24, 1, 0),
                    num('fall', 'Release (dB/s)', 0, 600, 1, 60, { when: is('spectrum', 'levels') }),
                    num('levelWindow', 'RMS over (s)', 0.005, 3, 0.005, 0.3, { when: is('levels', 'loudness') }),
                    num('peakHold', 'Peak hold (s)', 0, 10, 0.05, 1.5, { when: is('levels') }),
                ],
            },
            {
                title: 'Time',
                when: is('waveform', 'loudness', 'spectrogram', 'scope', 'stereo'),
                params: [
                    num('span', 'Shows (s)', 0.05, 60, 0.05, 4, { when: scrolls }),
                    select('scroll', 'Playhead', [['right', 'At the right (scrolls in)'], ['centre', 'In the middle (shows what’s coming)']], 'right', { when: scrolls }),
                    num('scopeMs', 'Shows (ms)', 0.5, 500, 0.5, 20, { when: is('scope') }),
                    bool('trigger', 'Trigger (holds a tone still)', true, { when: is('scope') }),
                    select('channels', 'Channels', [['mono', 'Mono (both mixed)'], ['stereo', 'Left and right (second colour)']], 'mono', { when: is('scope') }),
                    num('stereoMs', 'Shows (ms)', 1, 500, 1, 40, { when: is('stereo') }),
                    num('gain', 'Gain', 0, 20, 0.01, 1, { when: is('waveform', 'scope', 'stereo') }),
                ],
            },
            {
                title: 'Look',
                hint: 'Widths and sizes are pixels of the box drawn 1024 tall.',
                params: [
                    select('specStyle', 'Drawn as', [['line', 'A line'], ['bars', 'Bars']], 'line', { when: is('spectrum') }),
                    num('barCount', 'Bars', 2, 256, 1, 48, { when: (p) => is('spectrum')(p) && p.specStyle === 'bars' }),
                    num('barGap', 'Gap', 0, 0.95, 0.01, 0.25, { when: (p) => is('spectrum')(p) && p.specStyle === 'bars' }),
                    select('waveShape', 'Shape', [['signed', 'As it swings'], ['mirror', 'Mirrored']], 'signed', { when: is('waveform') }),
                    select('histMode', 'Follows', [['loudness', 'Loudness'], ['bands', 'Lows, mids and highs']], 'loudness', { when: is('loudness') }),
                    select('orient', 'Bars', [['vertical', 'Upright'], ['horizontal', 'Across']], 'vertical', { when: is('levels') }),
                    num('levelGap', 'Gap', 0, 2, 0.01, 0.2, { when: is('levels') }),
                    select('stereoStyle', 'Drawn as', [['dots', 'Dots'], ['lines', 'A line']], 'dots', { when: is('stereo') }),
                    num('dotSize', 'Dot size', 0.5, 20, 0.1, 2, { when: (p) => is('stereo')(p) && p.stereoStyle !== 'lines' }),
                    bool('correlation', 'Correlation bar', true, { when: is('stereo') }),
                    num('lineWidth', 'Line width', 0, 40, 0.1, 3, { when: (p) => lined(p) || is('levels')(p) }),
                    num('fillOpacity', 'Fill under', 0, 1, 0.01, 0.18, { when: (p) => (is('spectrum')(p) && p.specStyle !== 'bars') || is('loudness')(p) }),
                    num('outline', 'Outline', 0, 20, 0.1, 0, { when: (p) => lined(p) || (is('spectrum')(p) && p.specStyle === 'bars') }),
                    color('outlineColor', 'Outline colour', '#000000', { when: (p) => p.outline > 0 }),
                ],
            },
            {
                title: 'Colour',
                when: (p) => !is('breakdown')(p),
                params: [
                    select('palette', 'Colours', METER_PALETTES, 'duo', { when: is('spectrogram') }),
                    select('colorMode', 'Colour', [...COLOR_MODES, ['bands', 'By lows, mids and highs']], 'solid', { when: is('waveform') }),
                    select('colorMode', 'Colour', COLOR_MODES, 'solid', { when: (p) => !is('waveform', 'spectrogram')(p) && !(is('loudness')(p) && p.histMode === 'bands') }),
                    color('color', 'Colour', '#ffffff', { when: (p) => !(is('spectrogram')(p) && p.palette !== 'duo') && !(is('waveform')(p) && p.colorMode === 'bands') && !(is('loudness')(p) && p.histMode === 'bands') }),
                    color('color2', 'Second colour', '#7cc4ff', {
                        when: (p) => (is('spectrogram')(p) ? p.palette === 'duo'
                            : p.colorMode === 'across' || p.colorMode === 'up' || is('levels', 'stereo')(p) || (is('scope')(p) && p.channels === 'stereo')),
                    }),
                    color('lowColor', 'Lows', '#ff5a4d', { when: (p) => (is('waveform')(p) && p.colorMode === 'bands') || (is('loudness')(p) && p.histMode === 'bands') }),
                    color('midColor', 'Mids', '#5dff8a', { when: (p) => (is('waveform')(p) && p.colorMode === 'bands') || (is('loudness')(p) && p.histMode === 'bands') }),
                    color('highColor', 'Highs', '#4db2ff', { when: (p) => (is('waveform')(p) && p.colorMode === 'bands') || (is('loudness')(p) && p.histMode === 'bands') }),
                ],
            },
            {
                title: 'Scale',
                collapsed: true,
                when: (p) => !is('breakdown')(p),
                params: [
                    bool('gridOn', 'Grid', true),
                    color('gridColor', 'Grid colour', '#ffffff', { when: (p) => p.gridOn }),
                    num('gridOpacity', 'Grid opacity', 0, 1, 0.01, 0.12, { when: (p) => p.gridOn }),
                    bool('labelsOn', 'Labels', false, { when: is('spectrum', 'spectrogram', 'levels', 'loudness', 'stereo') }),
                    num('labelSize', 'Label size', 0.01, 0.3, 0.005, 0.06, { when: (p) => p.labelsOn }),
                    color('labelColor', 'Label colour', '#ffffff', { when: (p) => p.labelsOn }),
                    num('labelOpacity', 'Label opacity', 0, 1, 0.01, 0.55, { when: (p) => p.labelsOn }),
                    select('fontFamily', 'Font', FONTS.map(([id, label]) => [id, label]), 'mono', { when: (p) => p.labelsOn }),
                    string('fontCustom', 'Font name', '', { when: (p) => p.labelsOn && p.fontFamily === 'custom' }),
                    select('weight', 'Weight', [100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [w, String(w)]), 500, { when: (p) => p.labelsOn }),
                    bool('italic', 'Italic', false, { when: (p) => p.labelsOn }),
                ],
            },
            {
                title: 'Background',
                hint: 'Radius and padding are fractions of the box’s height; the border is pixels of it drawn 1024 tall.',
                params: [
                    color('bgColor', 'Fill', '#0b0b10'),
                    num('bgOpacity', 'Fill opacity', 0, 1, 0.01, 0),
                    num('bgRadius', 'Corner radius', 0, 0.5, 0.005, 0.04, { when: (p) => p.bgOpacity > 0 || p.borderWidth > 0 }),
                    num('borderWidth', 'Border', 0, 40, 0.1, 0),
                    color('borderColor', 'Border colour', '#ffffff', { when: (p) => p.borderWidth > 0 }),
                    num('borderOpacity', 'Border opacity', 0, 1, 0.01, 0.18, { when: (p) => p.borderWidth > 0 }),
                    num('padding', 'Padding', 0, 0.4, 0.005, 0.06),
                    num('resolution', 'Min sharpness (px)', 128, 1440, 32, 512, { rebuilds: true }),
                ],
            },
            EXTRUDE_GROUP,
            ...T.groups.filter((g) => ['Surface', 'Light & shadow', 'Glass'].includes(g.title)),
            { ...TEXT_EMIT_GROUP, hint: 'What it draws lights meshes, props, models and shapes near it, in its own colours, as if it glowed.' },
            ON_SCAN_GROUP,
        ],
    };
}

/** Objects drawn on a patch by their corners (or in the frame): text, images and visualizers. */
export const isPatchType = (type) => type === 'text' || type === 'image' || type === 'meter';

// A spline's defining point, as the spline's child (made and removed with
// its points, see model/splineLabels.js): a marker where the point is and a
// label beside it, both placed from the point. The label is a Text's.
{
    const T = OBJECT_TYPES.text;
    OBJECT_TYPES.splinePoint = {
        label: 'Point',
        category: 'placed',
        gizmo: 'corners',
        child: true,
        defaults: {
            ...T.defaults,
            textMode: 'latex',
            faceCamera: true,
            fontSize: 0.7,
            padding: 0,
            align: 'left',
            valign: 'middle',
            showMarker: true,
            showLabel: true,
            markerOwn: false,
            markerShape: 'octa',
            markerStyle: 'solid',
            markerWire: 1.5,
            markerSize: 0.035,
            markerColor: '#ffffff',
        },
        groups: [
            {
                title: 'Point',
                custom: 'pointOf',
                params: [
                    bool('showMarker', 'Marker', true),
                    bool('showLabel', 'Label', true),
                ],
            },
            {
                title: 'Marker',
                collapsed: true,
                params: [
                    bool('markerOwn', 'A look of its own', false, { rebuilds: true }),
                    select('markerShape', 'Shape', POINT_SHAPES, 'octa', { when: (p) => p.markerOwn }),
                    select('markerStyle', 'Drawn', POINT_STYLES, 'solid', { when: (p) => p.markerOwn }),
                    num('markerWire', 'Edge width (px)', 0.25, 12, 0.05, 1.5, { when: (p) => p.markerOwn && p.markerStyle === 'wire' }),
                    num('markerSize', 'Size', 0.001, 0.5, 0.001, 0.035, { when: (p) => p.markerOwn }),
                    color('markerColor', 'Colour', '#ffffff', { when: (p) => p.markerOwn }),
                ],
            },
            {
                title: 'Label',
                hint: 'Corners are measured from the point.',
                params: [bool('faceCamera', 'Face the camera', true, { rebuilds: true })],
            },
            ...T.groups.filter((g) => g.title !== 'Placement').map((g) => (g.title === 'Corners' ? { ...g, title: 'Label corners' } : g)),
        ],
    };
}

/** What the Add menu offers, by section. */
export const ADDABLE = {
    placed: ['cloud', 'curve', 'equation', 'spline', 'soundSpline', 'manifold', 'bulb', 'fractalTree', 'glyph', 'glyphSwarm', 'protagonist', 'sackboy', 'cat', 'prop', 'model', 'shape', 'window', 'text', 'image', 'meter', 'light', 'fog', 'area'],
    camera: ['camera'],
    effect: ['glow', 'haze', 'grade', 'grain', 'flare', 'distort', 'chromatic', 'motionblur', 'quadtree', 'pixelsort', 'blobs', 'lines'],
};

// Parameters of the timeline's tracks, linkable like any object's: cutting
// between parallel videos is each track's visibility linked to a Switch.
// A video track's Crop, Frame and Blend & key (engine/videoFrame.js): a
// take or stage on it is cropped (a reframe, the 3D with the footage); a
// plain video over it is also placed, keyed and blended.
const keyed = (p) => (p.keyMode || 'off') !== 'off';
export const TRACK_PARAMS = [
    bool('visible', 'Visible', true),
    num('opacity', 'Opacity', 0, 1, 0.01, 1),
    // Its clips' own sound (those with Its own sound on), as an audio track's Gain.
    num('gain', 'Gain', 0, 2, 0.01, 1, { rebuilds: true }),
    // Its clips' sound still heard while Visible is off.
    bool('soundHidden', 'Sound when hidden', false),
    num('cropL', 'Left', 0, 0.99, 0.001, 0, { group: 'Crop', swing: 0.25 }),
    num('cropR', 'Right', 0, 0.99, 0.001, 0, { group: 'Crop', swing: 0.25 }),
    num('cropT', 'Top', 0, 0.99, 0.001, 0, { group: 'Crop', swing: 0.25 }),
    num('cropB', 'Bottom', 0, 0.99, 0.001, 0, { group: 'Crop', swing: 0.25 }),
    select('cropFill', 'What is left', [['fill', 'Fills its box (as Fit says)'], ['keep', 'Stays in place, edges cut']], 'fill', { group: 'Crop' }),
    num('cropFeather', 'Soft edge', 0, 0.5, 0.001, 0, { group: 'Crop', swing: 0.1 }),
    select('basePicture', 'Picture', BASE_PICTURES, 'output', { group: 'Frame' }),
    num('picW', 'Width (px)', 16, 8192, 1, 1920, { group: 'Frame', when: (p) => p.basePicture === 'set', rebuilds: true }),
    num('picH', 'Height (px)', 16, 8192, 1, 1080, { group: 'Frame', when: (p) => p.basePicture === 'set', rebuilds: true }),
    color('canvasColor', 'Background', '#000000', { group: 'Frame' }),
    select('fit', 'Fit', TRACK_FITS, 'cover', { group: 'Frame' }),
    num('frameScale', 'Scale', 0, 4, 0.001, 1, { group: 'Frame', swing: 0.5 }),
    num('frameX', 'X', -0.5, 1.5, 0.001, 0.5, { group: 'Frame' }),
    num('frameY', 'Y', -0.5, 1.5, 0.001, 0.5, { group: 'Frame' }),
    num('frameRot', 'Rotate', -180, 180, 0.5, 0, { group: 'Frame' }),
    bool('mirror', 'Mirror', false, { group: 'Frame' }),
    select('blend', 'Blend', TRACK_BLENDS, 'normal', { group: 'Blend' }),
    select('keyMode', 'Key', TRACK_KEYS, 'off', { group: 'Blend' }),
    color('keyColor', 'Key colour', '#00ff00', { group: 'Blend', when: (p) => p.keyMode === 'chroma' }),
    num('keyTol', 'Tolerance', 0, 1, 0.001, 0.25, { group: 'Blend', when: keyed, swing: 0.2 }),
    num('keySoft', 'Softness', 0, 1, 0.001, 0.1, { group: 'Blend', when: keyed, swing: 0.2 }),
    num('keySpill', 'Spill', 0, 1, 0.01, 0.5, { group: 'Blend', when: (p) => p.keyMode === 'chroma' }),
    ...PICTURE_GRADE.map((d) => ({ ...d, group: 'Grade' })),
];
/** The track inspector's groups of TRACK_PARAMS (the rest, Visible, Opacity, Gain and Sound when hidden, above them). */
export const TRACK_GROUPS = [
    {
        id: 'Crop',
        title: 'Crop',
        hint: 'Fractions of the picture cut off each side. Under everything, a take\u2019s or stage\u2019s picture is the frame as its camera shows it: the 3D, footage, mattes and depth map are cropped together (drawn as sharp as ever), and 2D over the frame stays put. What is left fills its box (as Fit says), or stays where it was with the edges cut off; Soft edge fades its edges. Where the picture no longer covers the frame, the take\u2019s or stage\u2019s backdrop shows.',
    },
    {
        id: 'Frame',
        title: 'Frame',
        hint: 'Picture (a take or stage under everything): the output\u2019s shape, or a picture of its own, the take\u2019s resolution (all of its footage) or one set here, that its camera films at and that is placed on the output like a video, Background showing around it. Fit sizes it to the frame (Fill crops to cover it, Fit inside shows it all, Its own size puts its pixels on the output\u2019s); then Scale, its middle at X / Y (0..1 across and down) and Rotate. A video over the take is placed the same way.',
    },
    {
        id: 'Blend',
        title: 'Blend & key',
        hint: 'How a plain video over the take is laid on what is below it (in linear light), and what of it is see-through: luma keys clear the dark (or bright) parts, a chroma key one colour (pick a screen\u2019s green or blue), Spill taking that colour out of the edges and reflections left.',
    },
];
export const AUDIO_TRACK_PARAMS = [
    bool('visible', 'Audible', true),
    num('gain', 'Gain', 0, 2, 0.01, 1, { rebuilds: true }),
    // What the controllers (kick, bands) and visualizers hear of it: its own level, apart from Gain.
    num('vizGain', 'Visualizer gain', 0, 4, 0.01, 1, { rebuilds: true }),
];

/** Every parameter definition of a type, flattened, by key. */
const defsCache = new Map();
export function paramDefs(type) {
    let m = defsCache.get(type);
    if (m) return m;
    m = new Map();
    const t = OBJECT_TYPES[type];
    (t?.groups || []).forEach((g) => (g.params || []).forEach((p) => { if (!m.has(p.key)) m.set(p.key, p); }));
    defsCache.set(type, m);
    return m;
}

/**
 * What else changes when `key` of a `type` is set to `v` by hand (its other
 * parameters `p` as they are, `links` what drives them): what kind of surface
 * a stand-in is sets how it answers light, and turning Emits light on lights
 * by its Glow, so one that isn't glowing starts to. A patch, or null.
 */
export function paramEffects(type, key, v, p = {}, links = {}) {
    if (key === 'surfKind' && SURFACES[v]) return { ...SURFACES[v] };
    if (key === 'emitOn' && v && p.emitFrom !== 'own' && glowing(p) && !(p.glow > 0) && !links.glow) return { glow: 1 };
    return null;
}

/**
 * What would show setting `d` (in group `g`) of an object of `type`, off as
 * its parameters `p` are: the first other setting to change and what to, the
 * same group's looked at first, as { label, to }, or null when it takes more
 * than one.
 */
export function shownBy(type, g, d, p) {
    const on = (q) => (!g.when || g.when(q)) && (!d.when || d.when(q));
    const all = [...paramDefs(type).values()];
    const mine = new Set((g.params || []).map((x) => x.key));
    const tries = (x) => {
        if (x.type === 'bool') return [[!p[x.key], !p[x.key] ? 'on' : 'off']];
        if (x.type === 'select') return x.options.filter(([v]) => v !== p[x.key]);
        if (x.type === 'number') return [[x.max, 'more'], [x.min, 'less']];
        return [];
    };
    for (const x of [...all.filter((q) => mine.has(q.key)), ...all.filter((q) => !mine.has(q.key))]) {
        if (x.key === d.key) continue;
        for (const [v, name] of tries(x)) {
            if (on({ ...p, [x.key]: v, ...paramEffects(type, x.key, v, p) })) return { label: x.label, to: name };
        }
    }
    return null;
}

export const trackDefs = (kind) => new Map((kind === 'audio' ? AUDIO_TRACK_PARAMS : TRACK_PARAMS).map((p) => [p.key, p]));

export function defaultParams(type) {
    const t = OBJECT_TYPES[type];
    const out = { visible: true, ...(t?.defaults || {}) };
    paramDefs(type).forEach((p, k) => { if (out[k] === undefined && p.def !== undefined) out[k] = p.def; });
    return out;
}
