// How a colour gradient runs along what it colours (a curve from its start
// to its end; a glyph's gradient across, up, out or through it; a swarm's
// by depth), shared by curves and glyphs:
//
//   colorRun     'ramp'    start colour to end colour, end to end
//                'mirror'  start colour at both ends and the end colour in
//                          the middle (there and back), so a closed loop
//                          has no seam where its ends meet
//   colorFrom    where along it the change begins (the start colour held
//   colorTo      before it) and where it is finished (the end colour after):
//                0..1, of the ramp or of each half of the mirror
//   colorEase    how it blends between them: linear, smooth, in, out
//   colorRepeat  how many times it runs along it
//   colorShift   slides it along (a whole 1 is once along): link it to a
//                controller and the colours travel; it wraps
//   colorStops   2 to 4 colours: the start, colorMidA, colorMidB, the end,
//                evenly along it, as a Fractal tree's colour scheme
//   colorBias    leans it toward the start (above 1) or the end (below 1):
//                t to the power of Bias, as the tree's
//
// Plain maths: no three.

const EASES = {
    linear: (x) => x,
    smooth: (x) => x * x * (3 - 2 * x),
    in: (x) => x * x,
    out: (x) => 1 - (1 - x) * (1 - x),
};

export const GRADIENT_DEFAULTS = {
    colorRun: 'ramp', colorFrom: 0, colorTo: 1, colorEase: 'linear', colorRepeat: 1, colorShift: 0,
    colorStops: 2, colorMidA: '#ffffff', colorMidB: '#ffffff', colorBias: 1,
};

const fin = (v, d) => (Number.isFinite(v) ? v : d);

/** How far from the start colour to the end colour (0..1) at u (0..1 along it). */
export function gradientT(p, u) {
    const reps = Math.max(0.01, fin(p.colorRepeat, 1));
    const shift = fin(p.colorShift, 0);
    let x = u * reps + shift;
    const mirror = p.colorRun === 'mirror';
    if (mirror) {
        // There and back once a run: 0 at its ends, 1 at its middle.
        const fr = x - Math.floor(x);
        x = 1 - Math.abs(2 * fr - 1);
    } else if (reps !== 1 || shift !== 0) {
        // Wrapped, its very end the end colour (not the next run's start).
        x = x > 0 && x === Math.floor(x) ? 1 : x - Math.floor(x);
    }
    const a = Math.max(0, Math.min(1, fin(p.colorFrom, 0)));
    const b = Math.max(0, Math.min(1, fin(p.colorTo, 1)));
    let t;
    if (b > a) t = (x - a) / (b - a);
    else t = x >= a ? 1 : 0; // a hard step where they meet
    t = Math.max(0, Math.min(1, t));
    const bias = Math.max(0.05, fin(p.colorBias, 1));
    if (bias !== 1) t **= bias;
    return (EASES[p.colorEase] || EASES.linear)(t);
}

/** How many colours the scheme has (2 to 4). */
export const stopCount = (p) => Math.max(2, Math.min(4, Math.round(fin(p.colorStops, 2))));

/**
 * The colour at t (0..1, gradientT's) of `stops` (colours with copy and
 * lerp, evenly spaced, start first), into `out`.
 */
export function schemeAt(stops, t, out) {
    const n = stops.length;
    if (n < 2) return out.copy(stops[0]);
    const x = Math.max(0, Math.min(1, t)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    return out.copy(stops[i]).lerp(stops[i + 1], x - i);
}
