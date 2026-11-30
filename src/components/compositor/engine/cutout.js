// Surfaces that are cut out by their picture's alpha (text, images and
// visualizers on their patch: a quad whose empty parts are discarded by
// alphaTest) hide what is behind them only where they draw something.
//
// Passes that draw the scene with one material in place of each object's own
// (depth only, a G-buffer) would otherwise draw such a patch's whole quad: a
// Manifold at depth behind a word was hidden by the word's entire box. Each
// of those passes asks here for a variant of its material that keeps the
// object's cut: the same picture, discarded where it is (nearly) empty.

import * as THREE from 'three';

// Below this alpha a cut-out surface hides nothing behind it (as its shadow, see textObject's depth material).
export const CUT_ALPHA = 0.5;

/** The material `o` draws with, or the first of its materials. */
const firstMaterial = (o) => (Array.isArray(o.material) ? o.material[0] : o.material);

/** The picture an object is cut out by (its material's map, with an alpha test), or null. */
export function cutoutMap(o) {
    const m = firstMaterial(o);
    return m && m.map && m.alphaTest > 0 ? m.map : null;
}

/**
 * `base` (a MeshBasicMaterial, or a ShaderMaterial written to take a cut:
 * see cutoutShader) as it should draw `o`: itself when `o` is not cut out,
 * otherwise a copy of it (kept per base, per picture) that discards where the
 * picture's alpha is under CUT_ALPHA.
 */
export function withCut(base, o) {
    const map = cutoutMap(o);
    if (!map) return base;
    if (!base.userData.cuts) base.userData.cuts = new WeakMap();
    let m = base.userData.cuts.get(map);
    if (!m) {
        m = base.clone();
        if (m.isShaderMaterial) {
            m.defines = { ...(m.defines || {}), USE_CUT: '' };
            m.uniforms = { ...THREE.UniformsUtils.clone(base.uniforms), cutMap: { value: map }, cutAlpha: { value: CUT_ALPHA } };
        } else {
            m.map = map;
            m.alphaTest = CUT_ALPHA;
        }
        base.userData.cuts.set(map, m);
    }
    return m;
}

/**
 * The GLSL a ShaderMaterial adds to take a cut (withCut): in its vertex
 * shader `CUT_VERT_HEAD` before main and `CUT_VERT` in it; in its fragment
 * shader `CUT_FRAG_HEAD` before main and `CUT_FRAG` first thing in it.
 */
export const CUT_VERT_HEAD = '#ifdef USE_CUT\nvarying vec2 vCutUv;\n#endif';
export const CUT_VERT = '#ifdef USE_CUT\nvCutUv = uv;\n#endif';
export const CUT_FRAG_HEAD = '#ifdef USE_CUT\nuniform sampler2D cutMap;\nuniform float cutAlpha;\nvarying vec2 vCutUv;\n#endif';
export const CUT_FRAG = '#ifdef USE_CUT\nif (texture2D(cutMap, vCutUv).a < cutAlpha) discard;\n#endif';
