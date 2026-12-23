import React from 'react';
import StudioTool from '../studio/StudioTool';
import { makePresets } from '../studio/presets';
import { DEFAULTS, OBJECT_GROUPS, cleanParams } from './params';
import { LOOKS } from './looks';
import BulbObject from './engine/BulbObject';

// Bulbs: fractal blobs, ray-marched (noise, metaballs, Mandelbulbs, Julias,
// Mandelboxes, folded IFS, gyroids) in metal, liquid glass or light, in a
// room or an HDRI. The engine is ./engine; the shell is studio/StudioTool.

const presets = makePresets({
    route: '/__bulbs/presets', format: 'bulbs-preset', label: 'Bulbs', clean: cleanParams, ext: 'bulbs',
});
const makeObject = (stage) => new BulbObject(stage.shared);
const statLine = (st) => st.line || '';
const fileStem = (p) => `bulb-${p.mode}-${p.seed}`;

export default function Bulbs() {
    return (
        <StudioTool
            title="Bulbs"
            slug="bulbs"
            defaults={DEFAULTS}
            groups={OBJECT_GROUPS}
            looks={LOOKS}
            startLook="chrome-bulb"
            makeObject={makeObject}
            presets={presets}
            presetDir="bulbs-presets"
            statLine={statLine}
            fileStem={fileStem}
        />
    );
}
