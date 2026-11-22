// Colour maps for depth: a depth take's Depth map layer and its points'
// depth colour. Each is a list of sRGB stops, evenly spaced from 0 to 1,
// close samples of the published maps (Turbo: Google, 2019; inferno to
// cividis: matplotlib's perceptually uniform maps; Ice and Grey are this
// tool's own). Built into a 256-entry lookup texture, sRGB, which the GPU
// decodes to linear as it samples.

import * as THREE from 'three';

export const PALETTES = {
    turbo: ['#30123b', '#4145ab', '#4675ed', '#39a2fc', '#1bcfd4', '#24eca6', '#61fc6c', '#a4fc3b', '#d1e834', '#f3c63a', '#fe9b2d', '#f36315', '#d93806', '#b11901', '#7a0402'],
    inferno: ['#000004', '#160b39', '#420a68', '#6a176e', '#932667', '#bc3754', '#dd513a', '#f37819', '#fca50a', '#f6d746', '#fcffa4'],
    magma: ['#000004', '#140e36', '#3b0f70', '#641a80', '#8c2981', '#b73779', '#de4968', '#f7705c', '#fe9f6d', '#fecf92', '#fcfdbf'],
    plasma: ['#0d0887', '#41049d', '#6a00a8', '#8f0da4', '#b12a90', '#cc4778', '#e16462', '#f2844b', '#fca636', '#fcce25', '#f0f921'],
    viridis: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
    cividis: ['#00224e', '#123570', '#3b496c', '#575d6d', '#707173', '#8a8779', '#a69d75', '#c4b56c', '#e4cf5b', '#fee838'],
    ice: ['#04060f', '#0b1e3a', '#123a6b', '#1d5a96', '#3a7fb8', '#6aa5d1', '#a3cbe5', '#e8f6ff'],
    grey: ['#000000', '#ffffff'],
};

export const PALETTE_MENU = [
    ['turbo', 'Turbo'], ['inferno', 'Inferno'], ['magma', 'Magma'], ['plasma', 'Plasma'],
    ['viridis', 'Viridis'], ['cividis', 'Cividis'], ['ice', 'Ice'], ['grey', 'Grey'], ['custom', 'Custom (three colours)'],
];

const hexRgb = (h) => {
    const s = String(h || '#000000').replace('#', '');
    const v = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s.padEnd(6, '0').slice(0, 6), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

/** A palette's stops: a named one, or `custom` from three colours (far, middle, near). */
export function paletteStops(name, custom = null) {
    if (name === 'custom') return custom && custom.length >= 2 ? custom : ['#0a0a2a', '#d04a8a', '#ffe9b0'];
    return PALETTES[name] || PALETTES.turbo;
}

/** 256 RGBA bytes along the stops (interpolated in sRGB, as the maps are published). */
export function paletteBytes(stops, size = 256) {
    const rgb = stops.map(hexRgb);
    const out = new Uint8Array(size * 4);
    for (let i = 0; i < size; i++) {
        const x = (i / (size - 1)) * (rgb.length - 1);
        const k = Math.min(rgb.length - 2, Math.floor(x));
        const f = x - k;
        for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f);
        out[i * 4 + 3] = 255;
    }
    return out;
}

/**
 * A palette lookup texture, remade only when the palette changes. `holder`
 * keeps it ({ tex, key }) between frames.
 */
export function paletteTexture(holder, name, custom) {
    const stops = paletteStops(name, custom);
    const key = stops.join(',');
    if (holder.tex && holder.key === key) return holder.tex;
    const bytes = paletteBytes(stops);
    if (!holder.tex) {
        holder.tex = new THREE.DataTexture(bytes, 256, 1, THREE.RGBAFormat);
        holder.tex.colorSpace = THREE.SRGBColorSpace;
        holder.tex.magFilter = THREE.LinearFilter;
        holder.tex.minFilter = THREE.LinearFilter;
        holder.tex.wrapS = THREE.ClampToEdgeWrapping;
    } else {
        holder.tex.image.data.set(bytes);
    }
    holder.tex.needsUpdate = true;
    holder.key = key;
    return holder.tex;
}

/**
 * GLSL shared by the depth map and the points: where a depth (metres) falls
 * between near and far, 0 at near and 1 at far, on an inverse (as disparity
 * spaces it, the default: detail where things are close), linear or log
 * scale. Beyond far is past 1, nearer than near below 0.
 */
export const DEPTH_SCALE_GLSL = /* glsl */ `
float depthAlong(float z, float near, float far, float scale) {
    z = max(z, 1e-4);
    if (scale < 0.5) return (1.0 / z - 1.0 / near) / (1.0 / far - 1.0 / near);
    if (scale < 1.5) return (z - near) / (far - near);
    return log(z / near) / log(far / near);
}
`;

export const DEPTH_SCALES = { inverse: 0, linear: 1, log: 2 };
