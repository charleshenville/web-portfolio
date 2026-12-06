// A video track's picture framed: cropped, fitted, moved, keyed and blended
// (the track's Crop, Frame and Blend & key, model/schema.js TRACK_PARAMS).
//
// A plain video over the base (a video layer) is drawn on a quad: its crop
// is the part of the picture shown, which either fills its box (sized by
// Fit) or stays where it was in the whole picture (Cropped: stays in place,
// the edges simply cut off); then Scale, X / Y (its middle, 0..1 across and
// down, as 2D objects') and Rotation. Its key and soft edges make it
// see-through where they say, before its grade; its blend lays it over what
// is below.
//
// The base track (the take or stage under everything) is framed the same
// way, its picture the frame as its camera shows it (so its crop is of what
// you see): crop, fit, scale, place, turn and mirror. That is a change of
// the frame's coordinates, so it goes into the camera's projection
// (frameProjection): the 3D is drawn framed, as sharp as ever, and the
// footage, its mattes and depth map with it (frameQuad, matteCropOf);
// whatever is placed by the camera (text over the frame, say) stays where
// it is on screen. Where the picture no longer covers the frame (fitted
// inside, scaled down, the crop left in place, soft edges) the backdrop
// shows (Engine.maskBase).

import * as THREE from 'three';
import { gradeMaterial } from '../../../lib/pictureGrade';

export const TRACK_BLENDS = [
    ['normal', 'Normal'], ['add', 'Add'], ['screen', 'Screen'], ['multiply', 'Multiply'], ['overlay', 'Overlay'],
    ['softLight', 'Soft light'], ['lighten', 'Lighten'], ['darken', 'Darken'], ['difference', 'Difference'],
];
export const TRACK_KEYS = [
    ['off', 'None'], ['luma', 'Luma (dark is clear)'], ['lumaInvert', 'Luma (bright is clear)'], ['chroma', 'Chroma (a colour is clear)'],
];
const KEY_MODES = { off: 0, luma: 1, lumaInvert: 2, chroma: 3 };
export const TRACK_FITS = [['cover', 'Fill the frame'], ['contain', 'Fit inside'], ['stretch', 'Stretch'], ['none', 'Its own size (pixels)']];
// What a take or stage under everything is drawn as: the output's shape, or a picture of its own placed on it.
export const BASE_PICTURES = [['output', 'The output\u2019s shape'], ['take', 'The take\u2019s own resolution'], ['set', 'A resolution set here']];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));

/** The crop of params `p` as fractions of the picture: { l, r, t, b, w, h }, at least 1% left each way. */
export function cropRect(p = {}) {
    let l = clamp(p.cropL, 0, 0.99);
    let r = clamp(p.cropR, 0, 0.99);
    let t = clamp(p.cropT, 0, 0.99);
    let b = clamp(p.cropB, 0, 0.99);
    if (l + r > 0.99) { const k = 0.99 / (l + r); l *= k; r *= k; }
    if (t + b > 0.99) { const k = 0.99 / (t + b); t *= k; b *= k; }
    return { l, r, t, b, w: 1 - l - r, h: 1 - t - b };
}

/**
 * The half size of a picture `picAspect` wide (to its height), fitted to a
 * frame `aspect` wide, in units of half the frame's height (so the frame is
 * `aspect` by 1).
 */
function fitBox(picAspect, aspect, fit, own) {
    if (fit === 'stretch') return [aspect, 1];
    // Its own pixels, against the output's (`own`: its half size in half frame heights).
    if (fit === 'none' && own) return own;
    const wider = picAspect > aspect;
    if ((fit === 'contain') === wider) return [aspect, aspect / picAspect];
    return [picAspect, 1];
}

// ---- The video layer's material --------------------------------------------------

const FRAME_DECL = /* glsl */`
uniform vec4 fCrop;     // the part of the picture shown: u0, v0, u1, v1 (v up)
uniform vec2 fFeather;  // its soft edges, across and up (fractions of the quad)
uniform vec4 fKey;      // mode (0 none, 1 luma, 2 luma inverted, 3 chroma), tolerance, softness, spill
uniform vec3 fKeyColor; // the chroma key's colour, as seen
vec2 frameUv(vec2 uv) { return vec2(mix(fCrop.x, fCrop.z, uv.x), mix(fCrop.y, fCrop.w, uv.y)); }
vec2 keyChroma(vec3 s, float y) { return vec2((s.b - y) / 1.8556, (s.r - y) / 1.5748); }
vec4 frameKey(vec4 t, vec2 uv) {
    if (fFeather.x > 0.0) t.a *= smoothstep(0.0, fFeather.x, uv.x) * smoothstep(0.0, fFeather.x, 1.0 - uv.x);
    if (fFeather.y > 0.0) t.a *= smoothstep(0.0, fFeather.y, uv.y) * smoothstep(0.0, fFeather.y, 1.0 - uv.y);
    int mode = int(fKey.x + 0.5);
    if (mode == 0) return t;
    // Keyed on the colour as it is seen, before the grade.
    vec3 s = pow(clamp(t.rgb, 0.0, 1.0), vec3(1.0 / 2.2));
    vec3 W = vec3(0.2126, 0.7152, 0.0722);
    float y = dot(s, W);
    float a;
    if (mode < 3) {
        float v = mode == 2 ? 1.0 - y : y;
        a = smoothstep(fKey.y, fKey.y + fKey.z + 1e-4, v);
    } else {
        vec2 c = keyChroma(s, y);
        vec2 k = keyChroma(fKeyColor, dot(fKeyColor, W));
        // Tolerance and softness over the chroma plane (0.5 is about as far as two colours get).
        a = smoothstep(fKey.y * 0.5, (fKey.y + fKey.z) * 0.5 + 1e-4, distance(c, k));
        // Spill: the key's colour taken out of what is left, its brightness kept.
        float kl = length(k);
        if (fKey.w > 0.0 && kl > 1e-3) {
            vec2 kd = k / kl;
            float along = dot(c, kd);
            if (along > 0.0) {
                c -= kd * along * fKey.w;
                float r = y + 1.5748 * c.y;
                float b = y + 1.8556 * c.x;
                s = vec3(r, (y - W.r * r - W.b * b) / W.g, b);
                t.rgb = pow(clamp(s, 0.0, 1.0), vec3(2.2));
            }
        }
    }
    t.a *= a;
    return t;
}`;

/**
 * A graded picture (gradeMaterial) that is also framed: cropped, keyed and
 * soft-edged as setFrame says. Premultiplied, so a video layer can be drawn
 * alone into a clear target and laid with any blend.
 */
export function frameMaterial(opts = {}) {
    const m = gradeMaterial({ premultipliedAlpha: true, ...opts });
    const u = {
        fCrop: { value: new THREE.Vector4(0, 0, 1, 1) },
        fFeather: { value: new THREE.Vector2(0, 0) },
        fKey: { value: new THREE.Vector4(0, 0, 0, 0) },
        fKeyColor: { value: new THREE.Color(0, 1, 0) },
    };
    m.userData.frame = u;
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = (shader, renderer) => {
        prev.call(m, shader, renderer);
        Object.assign(shader.uniforms, u);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${FRAME_DECL}`)
            .replace('vec4 gradeTexel = texture2D(map, vMapUv);', 'vec4 gradeTexel = frameKey(texture2D(map, frameUv(vMapUv)), vMapUv);');
    };
    const prevKey = m.customProgramCacheKey;
    m.customProgramCacheKey = () => `${prevKey.call(m)}|framed-1`;
    return m;
}

/** Undo a layer quad's framing: the whole picture over the whole frame, nothing keyed. */
export function unframe(quad) {
    quad.matrixAutoUpdate = true;
    quad.position.set(0, 0, 0);
    quad.rotation.set(0, 0, 0);
    quad.scale.set(1, 1, 1);
    const u = quad.material.userData.frame;
    if (!u) return;
    u.fCrop.value.set(0, 0, 1, 1);
    u.fFeather.value.set(0, 0);
    u.fKey.value.set(0, 0, 0, 0);
}

const M = new THREE.Matrix4();
const R = new THREE.Matrix4();

/**
 * Where track params `p` put a picture `picAspect` wide in an output
 * `aspect` wide: into `out`, the matrix taking its box (-1..1 each way: the
 * part of the picture shown) to the frame's normalised device coordinates;
 * returns the crop and the box's half size (in half frame heights). `own`
 * is the picture's half size at its own pixels (Fit: its own size).
 */
function layerBox(picAspect, aspect, p, out, own = null) {
    const c = cropRect(p);
    const fit = p.fit || 'cover';
    let hw;
    let hh;
    let dx = 0;
    let dy = 0;
    if (p.cropFill === 'keep') {
        // The whole picture fitted, then only the crop of it drawn, where it was.
        const [fw, fh] = fitBox(picAspect, aspect, fit, own);
        hw = fw * c.w;
        hh = fh * c.h;
        dx = (c.l + c.w / 2 - 0.5) * 2 * fw * (p.mirror ? -1 : 1);
        dy = -(c.t + c.h / 2 - 0.5) * 2 * fh;
    } else {
        [hw, hh] = fitBox((picAspect * c.w) / c.h, aspect, fit, own && [own[0] * c.w, own[1] * c.h]);
    }
    const s = Math.max(0, Number.isFinite(p.frameScale) ? p.frameScale : 1);
    const px = ((p.frameX ?? 0.5) * 2 - 1) * aspect;
    const py = 1 - (p.frameY ?? 0.5) * 2;
    out.makeScale(1 / aspect, 1, 1);
    out.multiply(R.makeTranslation(px, py, 0));
    out.multiply(R.makeRotationZ(-((p.frameRot || 0) * Math.PI) / 180));
    out.multiply(R.makeScale(s, s, 1));
    out.multiply(R.makeTranslation(dx, dy, 0));
    out.multiply(R.makeScale(hw, hh, 1));
    return { c, hw, hh };
}

/** Soft edges (track params `p`) for a box hw × hh: a fraction of its shorter side, across and up its -1..1. */
function featherOf(p, hw, hh) {
    const f = clamp(p.cropFeather, 0, 0.5);
    const short = Math.min(hw, hh);
    return f > 0 ? [(f * short) / Math.max(1e-6, hw), (f * short) / Math.max(1e-6, hh)] : [0, 0];
}

/**
 * Frame video layer quad `quad` (a 2×2 plane drawn by the orthographic
 * -1..1 camera, its material a frameMaterial) by track params `p`: a
 * picture `picW`×`picH` in an output `aspect` wide and `outH` pixels high.
 */
export function placeLayer(quad, picW, picH, aspect, p = {}, outH = 0) {
    const own = outH > 0 ? [picW / outH, picH / outH] : null;
    const { c, hw, hh } = layerBox(picW / Math.max(1, picH), aspect, p, M, own);
    quad.matrixAutoUpdate = false;
    quad.matrix.copy(M);
    quad.matrixWorldNeedsUpdate = true;

    const u = quad.material.userData.frame;
    if (!u) return;
    const u0 = c.l;
    const u1 = 1 - c.r;
    // Mirrored, the whole picture is (the crop with it: it is drawn on the other side).
    if (p.mirror) u.fCrop.value.set(u1, c.b, u0, 1 - c.t);
    else u.fCrop.value.set(u0, c.b, u1, 1 - c.t);
    // Soft edges, a fraction of the shorter side of what is shown.
    u.fFeather.value.set(...featherOf(p, hw, hh));
    const mode = KEY_MODES[p.keyMode] || 0;
    u.fKey.value.set(mode, clamp(p.keyTol ?? 0.25, 0, 1), clamp(p.keySoft ?? 0.1, 0, 1), mode === 3 ? clamp(p.keySpill ?? 0.5, 0, 1) : 0);
    // The key colour as it is seen (the picker's sRGB, not decoded to linear).
    if (mode === 3) u.fKeyColor.value.setStyle(p.keyColor || '#00ff00', THREE.NoColorSpace);
}

/** Whether track params `p` lay the video with anything but Normal (it is then drawn alone and blended). */
export const blendsOver = (p) => !!p && (p.blend || 'normal') !== 'normal';

// ---- The base track --------------------------------------------------------------

const C = new THREE.Matrix4();
const near = (a, b) => Math.abs(a - b) < 1e-6;

/**
 * The picture a take or stage under everything is drawn as, by its track's
 * params `p`: { w, h } in pixels, its shape the one its camera films at.
 * The output's own (`out`: { width, height }), the take's footage's
 * (`intr`, its solve's intrinsics), or one set on the track.
 */
export function basePicture(p, intr, out) {
    const ow = Math.max(1, out?.width || 1080);
    const oh = Math.max(1, out?.height || 1920);
    const mode = p?.basePicture || 'output';
    if (mode === 'take' && intr?.width && intr?.height) return { w: intr.width, h: intr.height, outH: oh, own: true };
    if (mode === 'set') {
        const w = Math.max(16, Number.isFinite(p.picW) ? p.picW : 1920);
        const h = Math.max(16, Number.isFinite(p.picH) ? p.picH : 1080);
        return { w, h, outH: oh, own: true };
    }
    return { w: ow, h: oh, outH: oh, own: false };
}

/**
 * The base track framed by its params `p` in an output `aspect` wide, its
 * picture `pic` (basePicture: the frame itself, or a picture of its own
 * placed on it), or null when that leaves it as it is:
 *   K       the frame's coordinates (normalised device) as they are now, to
 *           where they are drawn: the camera's projection is followed by it
 *   toBox   the drawn frame's coordinates to the box (-1..1 each way): what
 *           is outside it shows the backdrop
 *   feather its soft edges (across and up the box)
 *   masked  whether anything of the frame is outside the box, or softened
 */
/**
 * Where track params `p` put a picture `picAspect` wide (`own`: its half
 * size at its own pixels) in an output `aspect` wide, as matrices to the
 * frame's normalised device coordinates: `box` from its box (-1..1 each
 * way, the part of it shown), `content` from the whole picture (-1..1 each
 * way, uncropped; mirrored, flipped across). The editor's handles
 * (ui/TrackFrameOverlay.js) draw and move these.
 */
export function frameMatrices(picAspect, aspect, p = {}, own = null) {
    const box = new THREE.Matrix4();
    const { c, hw, hh } = layerBox(picAspect, aspect, p, box, own);
    // The box's -1..1 is this part of the picture.
    C.makeTranslation(c.l - c.r, c.b - c.t, 0).multiply(R.makeScale(c.w * (p.mirror ? -1 : 1), c.h, 1));
    const content = box.clone().multiply(C.clone().invert());
    return {
        box, content, c, hw, hh,
    };
}

export function baseFrame(aspect, p = {}, pic = null) {
    const picAspect = pic ? pic.w / pic.h : aspect;
    const own = pic?.outH ? [pic.w / pic.outH, pic.h / pic.outH] : null;
    const { box, content: K, hw, hh } = frameMatrices(picAspect, aspect, p, own);
    const feather = featherOf(p, hw, hh);
    const e = K.elements;
    const same = near(e[0], 1) && near(e[5], 1) && near(e[1], 0) && near(e[4], 0) && near(e[12], 0) && near(e[13], 0);
    if (same && !feather[0] && !feather[1]) return null;
    const toBox = box.clone().invert();
    // Is all of the frame inside the box?
    const v = new THREE.Vector3();
    const covered = [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([x, y]) => {
        v.set(x, y, 0).applyMatrix4(toBox);
        return Math.abs(v.x) <= 1 + 1e-5 && Math.abs(v.y) <= 1 + 1e-5;
    });
    return {
        K, toBox, feather, masked: !covered || feather[0] > 0 || feather[1] > 0,
    };
}

/** Follow camera `cam`'s projection (as set this frame) by the base track's framing `f` (baseFrame). */
export function frameProjection(cam, f) {
    if (!f) return;
    cam.projectionMatrix.premultiply(f.K);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

/**
 * A full-frame quad (the footage's, the depth map's) scaled to cover the
 * output by `sx`, `sy`, then framed by `f` as the camera is (or left so).
 */
export function frameQuad(quad, sx, sy, f) {
    if (f) {
        quad.matrixAutoUpdate = false;
        quad.matrix.copy(f.K).multiply(R.makeScale(sx, sy, 1));
        quad.matrixWorldNeedsUpdate = true;
    } else {
        quad.matrixAutoUpdate = true;
        quad.position.set(0, 0, 0);
        quad.rotation.set(0, 0, 0);
        quad.scale.set(sx, sy, 1);
    }
}

/**
 * Into Matrix3 `out`: where a point of the screen (u, v, 0..1) is on the
 * footage drawn by `quad` (its own 0..1), for mattes laid on the footage
 * wherever it is drawn.
 */
export function matteCropOf(quad, out) {
    if (quad.matrixAutoUpdate) quad.updateMatrix();
    const e = quad.matrix.elements;
    const F = new THREE.Matrix3().set(e[0], e[4], e[12], e[1], e[5], e[13], 0, 0, 1);
    const toNdc = new THREE.Matrix3().set(2, 0, -1, 0, 2, -1, 0, 0, 1);
    const toUv = new THREE.Matrix3().set(0.5, 0, 0.5, 0, 0.5, 0.5, 0, 0, 1);
    return out.copy(toUv).multiply(F.invert()).multiply(toNdc);
}
