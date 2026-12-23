// Lines & fill in the compositor: the Manifolds tool's edge detection
// (components/manifolds/engine/EdgeFx) on the program's frames.
//
//   SceneGBuffer   the 3D in front of the footage as normals, depth and
//                  coverage (what EdgeFx reads to find outlines, overlaps and
//                  folds). Every mesh is drawn with a plain G-buffer
//                  material (instancing, skinning and morphs as they are);
//                  manifolds with their own (their holes cut). Points, lines
//                  and what is laid over the frame are left out; invisible
//                  stand-ins only hide what is behind them; text, pictures
//                  and visualizers in the scene only where they draw
//                  something (cutout.js). With `only` one
//                  manifold has coverage and the rest only hide it, for
//                  lines on that object alone. Objects drawn at the
//                  footage's depth (Layer: At depth) go last, behind the
//                  real scene's depth (`realScene`), so they have no surface
//                  where the footage is in front of them.
//   LinesRunner    EdgeFx on a render target (linear, as the frames are),
//                  into a target of its own, kept between frames.

import * as THREE from 'three';
import EdgeFx from '../../manifolds/engine/EdgeFx';
import { LAYER } from '../../../lib/scanAssets/windows';
import {
    withCut, CUT_VERT_HEAD, CUT_VERT, CUT_FRAG_HEAD, CUT_FRAG,
} from './cutout';

const GBUFFER_VERT = /* glsl */`
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
${CUT_VERT_HEAD}
varying vec3 vNormalV;
varying float vDepth;
void main() {
    ${CUT_VERT}
    #include <beginnormal_vertex>
    #include <morphnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <defaultnormal_vertex>
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinning_vertex>
    #include <project_vertex>
    vNormalV = normalize(transformedNormal);
    vDepth = -mvPosition.z;
}`;

const GBUFFER_FRAG = /* glsl */`
${CUT_FRAG_HEAD}
varying vec3 vNormalV;
varying float vDepth;
void main() {
    ${CUT_FRAG}
    vec3 n = normalize(vNormalV) * (gl_FrontFacing ? 1.0 : -1.0);
    gl_FragColor = vec4(n.xy, vDepth, 1.0);
}`;

const firstMaterial = (o) => (Array.isArray(o.material) ? o.material[0] : o.material);

export class SceneGBuffer {
    constructor(renderer) {
        this.renderer = renderer;
        this.rt = new THREE.WebGLRenderTarget(2, 2, {
            type: THREE.HalfFloatType, samples: 4, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        });
        this.material = new THREE.ShaderMaterial({
            vertexShader: GBUFFER_VERT, fragmentShader: GBUFFER_FRAG, side: THREE.DoubleSide,
        });
        // Hides what is behind it, draws nothing of its own.
        this.occluder = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
        this.key = null;
    }

    /**
     * Draw `scene` as `cam` sees it (the layer in front of the footage) at the
     * drawing buffer's size; returns the texture. `only` a ManifoldObject:
     * just it has coverage. `key` skips the draw when it was the last one's.
     */
    render(scene, cam, { only = null, key = null, realScene = null } = {}) {
        const r = this.renderer;
        const size = r.getDrawingBufferSize(new THREE.Vector2());
        if (this.rt.width !== size.x || this.rt.height !== size.y) { this.rt.setSize(size.x, size.y); this.key = null; }
        if (key && key === this.key) return this.rt.texture;
        this.key = key;

        const swapped = [];
        const hidden = [];
        const deep = []; // at depth: drawn after the real scene's depth
        // (Not the gizmo: it reads its handles' own colours as it is placed, so theirs can't be swapped.)
        const gizmos = scene.children.filter((o) => o.isTransformControls && o.visible);
        gizmos.forEach((o) => { o.visible = false; });
        scene.traverseVisible((o) => {
            if (o.userData.frame2D || o.isPoints || o.isLine || o.isSprite) { hidden.push(o); return; }
            if (!o.isMesh) return;
            const m = firstMaterial(o);
            if (!m || m.isShadowMaterial || m.visible === false || (m.transparent && m.opacity < 0.02)) { hidden.push(o); return; }
            let use;
            if (m.colorWrite === false) use = m.depthWrite === false ? null : this.occluder;
            // Objects drawn by shaders of their own (a Bulb's ray march, a Fractal tree's growth) bring their own G-buffer and depth.
            else if (o.userData.passMaterials) use = only ? o.userData.passMaterials.depth : o.userData.passMaterials.gbuffer;
            else if (o.userData.manifold) use = !only || o.userData.manifold === only ? o.userData.manifold.gbuffer : this.occluder;
            else use = only ? this.occluder : this.material;
            if (!use) { hidden.push(o); return; }
            swapped.push([o, o.material]);
            // Text, pictures and visualizers in the scene: only where they draw something (cutout.js).
            o.material = o.userData.passMaterials ? use : withCut(use, o);
            if (realScene && o.layers.isEnabled(LAYER.AT_DEPTH)) deep.push(o);
        });
        hidden.forEach((o) => { o.visible = false; });

        const prevTarget = r.getRenderTarget();
        const prevAuto = r.autoClear;
        const prevClear = r.getClearColor(new THREE.Color());
        const prevAlpha = r.getClearAlpha();
        const prevMask = cam.layers.mask;
        const prevBg = scene.background;
        scene.background = null;
        r.setRenderTarget(this.rt);
        r.setClearColor(0x000000, 0);
        r.autoClear = false;
        r.clear(true, true, true);
        if (deep.length) {
            // Everything else first; then the real scene's depth, and what is at depth against it.
            deep.forEach((o) => o.layers.disable(LAYER.FRONT));
            cam.layers.set(LAYER.FRONT);
            r.render(scene, cam);
            deep.forEach((o) => o.layers.enable(LAYER.FRONT));
            const was = { visible: realScene.visible, mask: realScene.layers.mask, material: realScene.material };
            realScene.visible = true;
            realScene.layers.enable(LAYER.AT_DEPTH);
            realScene.material = this.occluder;
            cam.layers.set(LAYER.AT_DEPTH);
            r.render(scene, cam);
            realScene.visible = was.visible;
            realScene.layers.mask = was.mask;
            realScene.material = was.material;
        } else {
            cam.layers.set(LAYER.FRONT);
            r.render(scene, cam);
        }
        cam.layers.mask = prevMask;
        scene.background = prevBg;
        r.setClearColor(prevClear, prevAlpha);
        r.autoClear = prevAuto;
        r.setRenderTarget(prevTarget);

        swapped.forEach(([o, mat]) => { o.material = mat; });
        hidden.forEach((o) => { o.visible = true; });
        gizmos.forEach((o) => { o.visible = true; });
        return this.rt.texture;
    }

    dispose() {
        this.rt.dispose();
        this.material.dispose();
        this.occluder.dispose();
    }
}

export class LinesRunner {
    constructor(renderer) {
        this.renderer = renderer;
        this.fx = new EdgeFx(renderer);
        this.out = null;
    }

    /**
     * EdgeFx on `src` (a render target, linear). `gbuffer` a SceneGBuffer
     * texture or null (edges of the picture alone); `outW` the output's width;
     * `hold` the held-out mask. Returns the target drawn into.
     */
    run({
        src, gbuffer = null, params, outW, time, hold = null, over = null, lumaOnSurface = false,
    }) {
        const w = src.width;
        const h = src.height;
        if (!this.out) {
            this.out = new THREE.WebGLRenderTarget(w, h, {
                type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
            });
        } else if (this.out.width !== w || this.out.height !== h) {
            this.out.setSize(w, h);
        }
        this.fx.run({
            src: src.texture, gbuffer, params, width: w, height: h, outW, time, target: this.out, linearIO: true, hold, over, lumaOnSurface,
        });
        return this.out;
    }

    dispose() {
        this.fx.dispose();
        this.out?.dispose();
    }
}
