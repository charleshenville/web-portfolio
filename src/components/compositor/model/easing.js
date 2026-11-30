// Transitions between keyframes: how a value travels from one key to the
// next. Pure; the timeline lane, the controller's value and an export all
// read the same curve.
//
// A Keyframes controller has a default (its "Between keys" setting) and each
// key may set its own, for the stretch from it to the next key (`key.ease`,
// and `key.bezier` [x1, y1, x2, y2] for a cubic bezier of its own).

/** [id, label]. 'smooth' is the old Smooth (ease in-out), kept by that id. */
export const EASES = [
    ['linear', 'Linear'],
    ['easeIn', 'Ease in'],
    ['easeOut', 'Ease out'],
    ['smooth', 'Ease in-out'],
    ['easeInCubic', 'Ease in (strong)'],
    ['easeOutCubic', 'Ease out (strong)'],
    ['easeInOutCubic', 'Ease in-out (strong)'],
    ['bezier', 'Cubic bezier'],
    ['hold', 'Hold'],
];

/** CSS's named timing functions, as cubic beziers (x1, y1, x2, y2). */
export const BEZIER_PRESETS = [
    ['ease', 'ease', [0.25, 0.1, 0.25, 1]],
    ['ease-in', 'ease-in', [0.42, 0, 1, 1]],
    ['ease-out', 'ease-out', [0, 0, 0.58, 1]],
    ['ease-in-out', 'ease-in-out', [0.42, 0, 0.58, 1]],
    ['back', 'overshoot', [0.34, 1.56, 0.64, 1]],
];

export const DEFAULT_BEZIER = [0.42, 0, 0.58, 1];

const bezierCache = new Map();

/**
 * A CSS-style cubic-bezier timing function: P0 = (0, 0), P1 = (x1, y1),
 * P2 = (x2, y2), P3 = (1, 1). x is time, so x1 and x2 are held to 0..1 (x
 * then rises, and every time has one value); y may leave 0..1 to overshoot.
 */
export function cubicBezier(x1, y1, x2, y2) {
    const ax1 = Math.max(0, Math.min(1, Number.isFinite(x1) ? x1 : 0.42));
    const ax2 = Math.max(0, Math.min(1, Number.isFinite(x2) ? x2 : 0.58));
    const ay1 = Number.isFinite(y1) ? y1 : 0;
    const ay2 = Number.isFinite(y2) ? y2 : 1;
    const key = `${ax1},${ay1},${ax2},${ay2}`;
    const hit = bezierCache.get(key);
    if (hit) return hit;
    const cx = 3 * ax1;
    const bx = 3 * (ax2 - ax1) - cx;
    const axx = 1 - cx - bx;
    const cy = 3 * ay1;
    const by = 3 * (ay2 - ay1) - cy;
    const ayy = 1 - cy - by;
    const X = (s) => ((axx * s + bx) * s + cx) * s;
    const dX = (s) => (3 * axx * s + 2 * bx) * s + cx;
    const Y = (s) => ((ayy * s + by) * s + cy) * s;
    const fn = (f) => {
        if (f <= 0) return 0;
        if (f >= 1) return 1;
        // Newton from f, falling back to bisection where the slope is flat.
        let s = f;
        for (let i = 0; i < 8; i++) {
            const e = X(s) - f;
            if (Math.abs(e) < 1e-7) return Y(s);
            const d = dX(s);
            if (Math.abs(d) < 1e-6) break;
            s -= e / d;
        }
        let lo = 0;
        let hi = 1;
        s = f;
        for (let i = 0; i < 40; i++) {
            if (X(s) < f) lo = s; else hi = s;
            s = (lo + hi) / 2;
        }
        return Y(s);
    };
    if (bezierCache.size > 256) bezierCache.clear();
    bezierCache.set(key, fn);
    return fn;
}

/** A controller's own bezier (its bx1, by1, bx2, by2), or the default. */
export const paramsBezier = (p) => ['bx1', 'by1', 'bx2', 'by2']
    .map((k, i) => (p && Number.isFinite(p[k]) ? p[k] : DEFAULT_BEZIER[i]));

/**
 * `f` (0..1, how far through the stretch in time) eased by `kind`: how far
 * in value. 'hold' stays at 0 until the next key; a bezier can go past 0..1.
 */
export function ease(kind, f, bez = DEFAULT_BEZIER) {
    switch (kind) {
        case 'hold': return 0;
        case 'easeIn': return f * f;
        case 'easeOut': return 1 - (1 - f) * (1 - f);
        case 'smooth': return f * f * (3 - 2 * f);
        case 'easeInCubic': return f * f * f;
        case 'easeOutCubic': return 1 - (1 - f) ** 3;
        case 'easeInOutCubic': return f < 0.5 ? 4 * f * f * f : 1 - ((-2 * f + 2) ** 3) / 2;
        case 'bezier': return cubicBezier(...bez)(f);
        default: return f;
    }
}

/**
 * The transition out of key `a`: its own if it sets one, else the
 * controller's default (`interp`, and its bezier from `params`).
 */
export function segmentEase(a, interp, params) {
    const kind = a?.ease || interp || 'linear';
    const bez = a?.ease === 'bezier' && Array.isArray(a.bezier) ? a.bezier : paramsBezier(params);
    return { kind, bez };
}
