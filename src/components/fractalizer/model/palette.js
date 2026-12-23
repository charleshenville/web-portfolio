// The colour scheme: up to four colours laid along a coordinate s in [0, 1]
// (depth, distance, height or random; see treeShader.js, whose treeS and
// treePal this mirrors exactly, for what is coloured in JS: leaves, text,
// boxes and the glow's lights). Colours are linear.
//
// Plain functions: no three, no React.

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** '#rrggbb' to linear [r, g, b]. */
export function hexToLinear(hex) {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return [lin(((n >> 16) & 255) / 255), lin(((n >> 8) & 255) / 255), lin((n & 255) / 255)];
}

export const COLOR_BY = {
    depth: 0, distance: 1, height: 2, random: 3, solid: 4,
};

/** The scheme for these parameters at time t. */
export function schemeOf(p, t, tree) {
    const n = p.colorBy === 'solid' ? 1 : Math.max(2, Math.min(4, Math.round(p.colorStops)));
    const stops = [p.colorA, p.colorB, p.colorC, p.colorD].map(hexToLinear);
    const loop = Math.max(0.05, p.loop);
    return {
        stops,
        n,
        by: COLOR_BY[p.colorBy] ?? 0,
        bias: p.colorBias,
        jitter: p.colorJitter,
        flow: p.colorCycles !== 0,
        shift: Math.round(p.colorCycles) * (t / loop) * 2,
        yMin: tree ? tree.minY : 0,
        yMax: tree ? tree.maxY : 1,
    };
}

/** s for a point: depthN (depth / levels), distN (distance / the furthest), y, rnd. */
export function schemeS(sc, depthN, distN, y, rnd) {
    let s;
    if (sc.by === 0) s = depthN;
    else if (sc.by === 1) s = distN;
    else if (sc.by === 2) s = (y - sc.yMin) / Math.max(1e-4, sc.yMax - sc.yMin);
    else if (sc.by === 3) s = rnd;
    else s = 0;
    s = Math.min(1, Math.max(0, s)) ** sc.bias;
    s += (rnd - 0.5) * sc.jitter;
    if (sc.flow) {
        s += sc.shift;
        s = 1 - Math.abs(1 - (((s % 2) + 2) % 2));
    } else {
        s = Math.min(1, Math.max(0, s));
    }
    return s;
}

/** The scheme's colour at s, into `out`. */
export function schemeColor(sc, s, out = [0, 0, 0]) {
    if (sc.n < 2) {
        out[0] = sc.stops[0][0]; out[1] = sc.stops[0][1]; out[2] = sc.stops[0][2];
        return out;
    }
    const x = s * (sc.n - 1);
    const i = Math.max(0, Math.min(sc.n - 2, Math.floor(x)));
    const f = Math.min(1, Math.max(0, x - i));
    const a = sc.stops[i];
    const b = sc.stops[i + 1];
    out[0] = a[0] + (b[0] - a[0]) * f;
    out[1] = a[1] + (b[1] - a[1]) * f;
    out[2] = a[2] + (b[2] - a[2]) * f;
    return out;
}
