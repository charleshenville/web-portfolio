// The Bulbs and Fractalizer tools' presets, as the compositor reads and
// writes them: the presets the dev server keeps for each (bulbs-presets/,
// fractalizer-presets/), and any preset file, a Bulb's or a Fractal tree's
// look. Opened as a file from the compositor's Open, a preset adds its
// object to the scene; an object's look saves or downloads as one.

import { makePresets } from '../../studio/presets';
import { cleanParams as cleanBulb, presetToObjectParams as bulbToObject, objectToPresetParams as bulbToPreset } from '../../bulbs/params';
import { cleanParams as cleanTree, presetToObjectParams as treeToObject, objectToPresetParams as treeToPreset } from '../../fractalizer/params';

/** Per object type: its tool's label, its presets (studio/presets.js), a preset's params as the object's and back. */
export const STUDIO_TOOLS = {
    bulb: {
        label: 'Bulbs',
        format: 'bulbs-preset',
        presets: makePresets({
            route: '/__bulbs/presets', format: 'bulbs-preset', label: 'Bulbs', clean: cleanBulb, ext: 'bulbs',
        }),
        toObject: bulbToObject,
        toPreset: bulbToPreset,
    },
    fractalTree: {
        label: 'Fractalizer',
        format: 'fractalizer-preset',
        presets: makePresets({
            route: '/__fractalizer/presets', format: 'fractalizer-preset', label: 'Fractalizer', clean: cleanTree, ext: 'fractalizer',
        }),
        toObject: treeToObject,
        toPreset: treeToPreset,
    },
};

/**
 * A file's text as a tool preset: `{ type, name, params }` (params as the
 * object's), or null when it is not one (a project, say).
 */
export function studioPresetOf(text, fileName = '') {
    let data;
    try { data = JSON.parse(text); } catch (e) { return null; }
    const type = Object.keys(STUDIO_TOOLS).find((k) => STUDIO_TOOLS[k].format === data?.format);
    if (!type || !data.params) return null;
    const tool = STUDIO_TOOLS[type];
    const pr = tool.presets.parse(text);
    // Named for the preset, or (a downloaded "preset") for its file.
    const fromFile = fileName.replace(/\.json$/i, '').replace(/\.(bulbs|fractalizer)/i, '').trim();
    const name = pr.name && pr.name !== 'preset' ? pr.name : (fromFile || pr.name);
    return { type, name, params: tool.toObject(pr.params) };
}
