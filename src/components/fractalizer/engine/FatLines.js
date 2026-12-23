// Lines of a set width in pixels (WebGL's own are always one): each segment
// an instanced quad, widened on screen. Two kinds share it:
//
//   tree     the branches (lines, wireframe, arrows): coloured by the tree's
//            scheme, grown (a segment is cut where the growth front is: its
//            ends carry the depth they appear at) and swayed in the shader,
//            from the shared tree uniforms
//   plain    leaves' wireframes, boxes, links: positions and colours written
//            every frame
//
// Per segment: aA, aB (ends, object space), aDA, aDB (each end's tree data:
// growT, distN, depthN, rnd), aCA, aCB (each end's colour, plain lines).

import * as THREE from 'three';
import { TREE_UNIFORMS_GLSL, TREE_FUNCS_GLSL } from './treeShader';

const VERT = /* glsl */`
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aDA;
attribute vec4 aDB;
attribute vec4 aCA;
attribute vec4 aCB;
uniform float uWidth;
uniform vec2 uRes;
uniform float uTree;
${TREE_UNIFORMS_GLSL}
${TREE_FUNCS_GLSL}
varying vec4 vCol;
void main() {
    vec3 A = aA;
    vec3 B = aB;
    vec4 dA = aDA;
    vec4 dB = aDB;
    float hidden = 0.0;
    if (uTree > 0.5) {
        if (uGrow < dA.x) hidden = 1.0;
        float f = clamp((uGrow - dA.x) / max(dB.x - dA.x, 1e-5), 0.0, 1.0);
        B = mix(A, B, f);
        dB = mix(dA, dB, f);
        A += treeSway(A, dA.y);
        B += treeSway(B, dB.y);
    }
    vec4 cA = projectionMatrix * modelViewMatrix * vec4(A, 1.0);
    vec4 cB = projectionMatrix * modelViewMatrix * vec4(B, 1.0);
    // Keep both ends in front of the camera.
    const float nearW = 1e-3;
    if (cA.w < nearW && cB.w < nearW) hidden = 1.0;
    else if (cA.w < nearW) cA = mix(cA, cB, (nearW - cA.w) / (cB.w - cA.w));
    else if (cB.w < nearW) cB = mix(cB, cA, (nearW - cB.w) / (cA.w - cB.w));
    vec2 sA = cA.xy / cA.w * uRes;
    vec2 sB = cB.xy / cB.w * uRes;
    vec2 d = sB - sA;
    float l = length(d);
    vec2 dir = l > 1e-5 ? d / l : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    bool atA = position.x < 0.5;
    vec4 clip = atA ? cA : cB;
    vec2 off = (nrm * position.y + dir * (position.x * 2.0 - 1.0)) * uWidth / uRes;
    clip.xy += off * clip.w;
    gl_Position = hidden > 0.5 ? vec4(0.0, 0.0, 2.0, 1.0) : clip;
    if (uTree > 0.5) {
        vec4 dd = atA ? dA : dB;
        vec3 c = treePal(treeS(dd, atA ? A.y : B.y));
        vCol = vec4(c * (1.0 + treeGlow(dd)), 1.0);
    } else {
        vCol = atA ? aCA : aCB;
    }
}`;

const FRAG = /* glsl */`
uniform float uOpacity;
varying vec4 vCol;
void main() {
    float a = vCol.a * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vCol.rgb, a);
    #include <encodings_fragment>
}`;

export default class FatLines {
    /** `tree`: the shared tree uniforms (grown, swayed, scheme-coloured), or null for plain lines. */
    constructor(tree = null) {
        const base = new THREE.InstancedBufferGeometry();
        base.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 0, 1, 0, 1, 1, 0], 3));
        base.setIndex([0, 1, 2, 2, 1, 3]);
        this.geometry = base;
        this.capacity = 0;
        this.count = 0;
        this.material = new THREE.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: FRAG,
            transparent: true,
            depthWrite: true,
            uniforms: {
                uWidth: { value: 1.5 },
                uRes: { value: new THREE.Vector2(1, 1) },
                uTree: { value: tree ? 1 : 0 },
                uOpacity: { value: 1 },
                ...(tree || makeDummyTree()),
            },
        });
        this.mesh = new THREE.Mesh(base, this.material);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 5;
        // Not a surface: a host's depth and G-buffer passes leave it out.
        this.mesh.userData.frame2D = true;
        // Widths are in output pixels: worked out against whatever it is drawn into, when it is drawn.
        this.widthPx = 1.5;
        this.outW = 1600;
        const size = new THREE.Vector2();
        this.mesh.onBeforeRender = (r) => {
            const t = r.getRenderTarget();
            if (t) size.set(t.width, t.height); else r.getDrawingBufferSize(size);
            const u = this.material.uniforms;
            u.uRes.value.copy(size);
            u.uWidth.value = Math.max(1, (this.widthPx * size.x) / Math.max(1, this.outW));
        };
        this.reserve(64);
    }

    reserve(n) {
        if (n <= this.capacity) return;
        const cap = Math.max(n, Math.ceil(this.capacity * 1.5));
        const g = this.geometry;
        const mk = (k) => new THREE.InstancedBufferAttribute(new Float32Array(cap * k), k).setUsage(THREE.DynamicDrawUsage);
        const keep = (name, k) => {
            const a = mk(k);
            const old = g.getAttribute(name);
            if (old) a.array.set(old.array.subarray(0, Math.min(old.array.length, a.array.length)));
            g.setAttribute(name, a);
        };
        keep('aA', 3); keep('aB', 3); keep('aDA', 4); keep('aDB', 4); keep('aCA', 4); keep('aCB', 4);
        // three works out how many instances the buffers hold once, the first time it binds them.
        g._maxInstanceCount = undefined;
        this.capacity = cap;
    }

    /** Arrays for n segments to write into: { aA, aB, aDA, aDB, aCA, aCB } (typed, at least n long). */
    begin(n) {
        this.reserve(n);
        const g = this.geometry;
        return {
            aA: g.attributes.aA.array,
            aB: g.attributes.aB.array,
            aDA: g.attributes.aDA.array,
            aDB: g.attributes.aDB.array,
            aCA: g.attributes.aCA.array,
            aCB: g.attributes.aCB.array,
        };
    }

    /** n segments written. */
    end(n) {
        this.count = n;
        this.geometry.instanceCount = n;
        ['aA', 'aB', 'aDA', 'aDB', 'aCA', 'aCB'].forEach((k) => {
            const a = this.geometry.attributes[k];
            a.needsUpdate = true;
            a.updateRange.offset = 0;
            a.updateRange.count = n * a.itemSize;
        });
        this.mesh.visible = n > 0;
    }

    /** Width in output pixels (`ctx.outW` across the frame), and opacity. */
    setView(widthPx, ctx, opacity = 1) {
        this.widthPx = widthPx;
        this.outW = ctx.outW || 1600;
        this.material.uniforms.uOpacity.value = opacity;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}

function makeDummyTree() {
    const v = (x) => ({ value: x });
    return {
        uGrow: v(0), uTip: v(0), uSway: v(0), uSwayScale: v(1), uSwayPhase: v(0),
        uPal: v([new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()]),
        uPalN: v(1), uColorBy: v(4), uPalBias: v(1), uPalJitter: v(0), uPalFlow: v(0), uPalShift: v(0), uYMin: v(0), uYMax: v(1),
        uEmit: v(0), uEmitRamp: v(0), uFlicker: v(0), uFlickerRate: v(1), uTime: v(0), uVoxel: v(1), uVoxGap: v(1), uQuant: v(0),
    };
}
