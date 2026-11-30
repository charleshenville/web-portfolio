// The colour grade's parameters (lib/pictureGrade.js draws it): what it
// reads from an object's or a track's params, by section, and its curves.
// Pure: no three.js, so the schema can take it.

// ---- Parameters ------------------------------------------------------------------
//
// What the grade reads from an object's (or a track's) params, by section.
// `type` is 'number' unless said; the schema turns these into its rows.

const n = (key, label, min, max, step, def, section, extra = {}) => ({
    key, label, type: 'number', min, max, step, def, section, ...extra,
});
const b = (key, label, def, section, extra = {}) => ({ key, label, type: 'bool', def, section, ...extra });

export const GRADE_FIELDS = [
    b('invert', 'Invert colours', false, 'basic'),
    n('exposure', 'Exposure', -3, 3, 0.01, 0, 'basic'),
    n('contrast', 'Contrast', 0, 2, 0.01, 1, 'basic'),
    n('highlights', 'Highlights', -1, 1, 0.01, 0, 'basic'),
    n('shadows', 'Shadows', -1, 1, 0.01, 0, 'basic'),
    n('gamma', 'Gamma', 0.2, 3, 0.01, 1, 'basic'),
    n('lift', 'Lift', -0.5, 0.5, 0.005, 0, 'basic'),
    n('saturation', 'Saturation', 0, 3, 0.01, 1, 'basic'),
    n('vibrance', 'Vibrance', -1, 1, 0.01, 0, 'basic'),
    n('temperature', 'Temperature', -1, 1, 0.01, 0, 'basic'),
    n('tint', 'Tint', -1, 1, 0.01, 0, 'basic'),
    n('hue', 'Hue', -180, 180, 1, 0, 'basic'),

    // The wheels: lift (shadows), gamma (midtones), gain (highlights).
    n('shHue', 'Lift hue', 0, 360, 1, 0, 'wheels'),
    n('shAmt', 'Lift colour', 0, 1, 0.01, 0, 'wheels'),
    n('shLum', 'Lift level', -1, 1, 0.01, 0, 'wheels'),
    n('mdHue', 'Gamma hue', 0, 360, 1, 0, 'wheels'),
    n('mdAmt', 'Gamma colour', 0, 1, 0.01, 0, 'wheels'),
    n('mdLum', 'Gamma level', -1, 1, 0.01, 0, 'wheels'),
    n('hlHue', 'Gain hue', 0, 360, 1, 0, 'wheels'),
    n('hlAmt', 'Gain colour', 0, 1, 0.01, 0, 'wheels'),
    n('hlLum', 'Gain level', -1, 1, 0.01, 0, 'wheels'),

    // Curves: { m, r, g, b }, each [[x, y], ...] from 0 to 1 (null: straight).
    { key: 'curves', label: 'Curves', type: 'curves', def: null, section: 'curves' },

    // Colour isolation.
    b('isoOn', 'Isolate a colour', false, 'isolate'),
    n('isoHue', 'Hue', 0, 360, 1, 0, 'isolate', { on: true }),
    n('isoRange', 'Range (°)', 0, 180, 1, 40, 'isolate', { on: true }),
    n('isoSoft', 'Softness (°)', 0, 90, 1, 20, 'isolate', { on: true }),
    n('isoSatMin', 'Least saturation', 0, 1, 0.01, 0.15, 'isolate', { on: true }),
    n('isoLumLo', 'Darkest', 0, 1, 0.01, 0, 'isolate', { on: true }),
    n('isoLumHi', 'Brightest', 0, 1, 0.01, 1, 'isolate', { on: true }),
    b('isoInvert', 'Everything but it', false, 'isolate', { on: true }),
    b('isoShow', 'Show the selection', false, 'isolate', { on: true }),
    n('isoInHue', 'Its hue', -180, 180, 1, 0, 'isolate', { on: true, part: 'inside' }),
    n('isoInSat', 'Its saturation', 0, 3, 0.01, 1, 'isolate', { on: true, part: 'inside' }),
    n('isoInExposure', 'Its exposure', -3, 3, 0.01, 0, 'isolate', { on: true, part: 'inside' }),
    n('isoOutSat', 'Rest: saturation', 0, 3, 0.01, 0, 'isolate', { on: true, part: 'outside' }),
    n('isoOutExposure', 'Rest: exposure', -3, 3, 0.01, 0, 'isolate', { on: true, part: 'outside' }),
];

/** The Grade effect's own: of the frame, not of a picture. */
export const VIGNETTE_FIELD = n('vignette', 'Vignette', 0, 1, 0.01, 0, 'basic');

export const GRADE_DEFAULTS = Object.fromEntries(GRADE_FIELDS.map((f) => [f.key, f.def]));

export const GRADE_SECTIONS = [
    ['basic', 'Basic'],
    ['wheels', 'Wheels'],
    ['curves', 'Curves'],
    ['isolate', 'Isolate'],
];

/** Whether a section of grade params p is changed from its defaults. */
export function sectionChanged(p, section) {
    if (section === 'curves') return !curvesStraight(p?.curves);
    if (section === 'isolate') return !!p?.isoOn;
    return GRADE_FIELDS.some((f) => f.section === section && f.type !== 'curves' && p?.[f.key] !== undefined && p[f.key] !== f.def);
}

// ---- Curves ----------------------------------------------------------------------

export const CURVE_CHANNELS = ['m', 'r', 'g', 'b'];
const STRAIGHT = [[0, 0], [1, 1]];

const isStraight = (pts) => !Array.isArray(pts) || pts.length < 2
    || (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1);

/** Whether curves (a grade's `curves`) change nothing. */
export function curvesStraight(curves) {
    return !curves || CURVE_CHANNELS.every((c) => isStraight(curves[c]));
}

/** A channel's points, sorted and in range (straight when it has none). */
export function curvePoints(curves, ch) {
    const pts = curves?.[ch];
    if (!Array.isArray(pts) || pts.length < 2) return STRAIGHT.map((p) => [...p]);
    return pts
        .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([x, y]) => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))])
        .sort((a, c) => a[0] - c[0]);
}

/**
 * A curve through `pts` (sorted by x) as a function of x: a monotone cubic
 * (Fritsch–Carlson), so it never overshoots between its points; flat
 * beyond its ends.
 */
export function curveFn(pts) {
    const k = pts.length;
    if (k < 2) return (x) => x;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const d = [];
    for (let i = 0; i < k - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
    const m = new Array(k);
    m[0] = d[0];
    m[k - 1] = d[k - 2];
    for (let i = 1; i < k - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < k - 1; i++) {
        if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
        const a = m[i] / d[i];
        const c = m[i + 1] / d[i];
        const s = a * a + c * c;
        if (s > 9) {
            const t = 3 / Math.sqrt(s);
            m[i] = t * a * d[i];
            m[i + 1] = t * c * d[i];
        }
    }
    return (x) => {
        if (x <= xs[0]) return ys[0];
        if (x >= xs[k - 1]) return ys[k - 1];
        let i = 0;
        while (i < k - 2 && x > xs[i + 1]) i++;
        const h = Math.max(1e-6, xs[i + 1] - xs[i]);
        const t = (x - xs[i]) / h;
        const t2 = t * t;
        const t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
            + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    };
}

