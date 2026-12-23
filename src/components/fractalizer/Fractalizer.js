import React from 'react';
import StudioTool from '../studio/StudioTool';
import { makePresets } from '../studio/presets';
import { DEFAULTS, OBJECT_GROUPS, cleanParams } from './params';
import { LOOKS } from './looks';
import TreeObject from './engine/TreeObject';

// Fractalizer: trees grown from a start node (tubes, wireframe, lines, glass
// or emissive voxels), evolving as their depth grows, with platonic solids,
// numbers and tracked boxes at their sites. The engine is ./engine and
// ./model; the shell is studio/StudioTool.

const presets = makePresets({
    route: '/__fractalizer/presets', format: 'fractalizer-preset', label: 'Fractalizer', clean: cleanParams, ext: 'fractalizer',
});
const makeObject = (stage) => new TreeObject(stage);
const statLine = (st) => st.line || '';
const fileStem = (p) => `fractal-${p.form}-${p.seed}`;

export default function Fractalizer() {
    return (
        <StudioTool
            title="Fractalizer"
            slug="fractalizer"
            defaults={DEFAULTS}
            groups={OBJECT_GROUPS}
            looks={LOOKS}
            startLook="growing-tree"
            makeObject={makeObject}
            presets={presets}
            presetDir="fractalizer-presets"
            statLine={statLine}
            fileStem={fileStem}
        />
    );
}
