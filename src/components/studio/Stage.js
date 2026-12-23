// The studio tools' renderer: one tool object in a backdrop, lit, and the
// passes that make a frame.
//
//   1. scene    backdrop, environment sphere and the object's opaque parts
//               into a multisampled half-float target (linear; alpha is
//               coverage when nothing is behind)
//   2. glass    when the object has glass: the frame so far copied (with
//               mips, for frost) and the glass drawn over it, reading that
//               copy through itself (layer GLASS_LAYER)
//   3. bloom    bloom.js
//   4. display  bloom added, lens fringe, exposure, tone map, vignette, sRGB,
//               grain, and the tool's 2D overlay (labels) on top, to the canvas
//   5. gizmo    the move / turn / scale handles (never exported)
//
// A tool object is adapter-shaped, as the compositor's are:
//   object                 placed under the stage's root (the Transform and Spin)
//   sync(p, t, ctx)        update for time t; returns stats for the transport
//   setEnv(texture)        the environment it reflects (cube-uv)
//   glowLights(p, t)       [{ pos: [x, y, z] in object space, color (linear), intensity }]:
//                          the light its glow throws on the room
//   hasGlass(p)            whether pass 2 is needed
//   drawOverlay(ctx, info) 2D drawn over the frame (and exported); returns whether it drew
//   dispose()
//
// The environment 'room' is the backdrop captured from where the object is
// (it hidden, the world shifted so it is at the origin), redone when
// anything it would show changes.

import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls';
import Backdrop from './backdrop';
import StudioEnvironments, { skySphere, setSky } from './environment';
import Bloom from './bloom';
import { QUAD_VERT } from './glsl';

export const GLASS_LAYER = 3;
export const GLOW_LIGHTS = 6;
const D2R = Math.PI / 180;

const COPY_FRAG = /* glsl */`
uniform sampler2D tSrc;
varying vec2 vUv;
void main() { gl_FragColor = texture2D(tSrc, vUv); }`;

const DISPLAY_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tColor;
uniform sampler2D tBloom;
uniform sampler2D tOverlay;
uniform float uHasOverlay;
uniform float uBloom;
uniform float uExposure;
uniform int uTone;
uniform float uFringe;
uniform float uVignette;
uniform float uGrain;
uniform float uSeed;
uniform float uAlpha;     // 1: the background is transparent
uniform vec2 uRes;
varying vec2 vUv;

vec3 RRTAndODTFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}
vec3 aces(vec3 c) {
    const mat3 I = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
    const mat3 O = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
    c = I * (c / 0.6);
    c = RRTAndODTFit(c);
    return clamp(O * c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed) * 43758.5453); }

vec4 grab(vec2 uv) {
    vec4 c = texture2D(tColor, uv);
    c.rgb += texture2D(tBloom, uv).rgb * uBloom;
    return c;
}

void main() {
    vec2 d = vUv - 0.5;
    vec4 c;
    if (uFringe > 0.0) {
        vec2 o = d * dot(d, d) * uFringe * 0.09;
        vec4 g = grab(vUv);
        c = vec4(grab(vUv - o).r, g.g, grab(vUv + o).b, g.a);
    } else {
        c = grab(vUv);
    }
    vec3 bl = texture2D(tBloom, vUv).rgb * uBloom;
    float a = uAlpha > 0.5 ? clamp(max(c.a, max(bl.r, max(bl.g, bl.b))), 0.0, 1.0) : 1.0;
    // Colour is premultiplied by coverage where nothing is behind.
    vec3 rgb = uAlpha > 0.5 ? c.rgb / max(a, 1e-4) : c.rgb;
    rgb *= exp2(uExposure);
    rgb = uTone == 0 ? aces(rgb) : clamp(rgb, 0.0, 1.0);
    rgb *= mix(1.0, 1.0 - smoothstep(0.15, 0.95, length(d * vec2(uRes.x / uRes.y, 1.0)) * 0.9), uVignette);
    rgb = toSRGB(rgb);
    if (uGrain > 0.0) rgb += (hash(vUv * uRes) - 0.5) * uGrain * 0.12;
    if (uHasOverlay > 0.5) {
        vec4 ov = texture2D(tOverlay, vUv);
        rgb = mix(rgb, ov.rgb, ov.a);
        a = max(a, ov.a);
    }
    gl_FragColor = uAlpha > 0.5 ? vec4(rgb * a, a) : vec4(rgb, 1.0);
}`;

const lin = (hex) => new THREE.Color(hex);

export default class Stage {
    constructor(canvas, tool) {
        const renderer = new THREE.WebGLRenderer({
            canvas, antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false,
        });
        if (!renderer.capabilities.isWebGL2) throw new Error('This tool needs WebGL 2.');
        renderer.setPixelRatio(1);
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        renderer.shadowMap.autoUpdate = false;
        this.renderer = renderer;
        this.canvas = canvas;

        this.scene = new THREE.Scene();
        this.world = new THREE.Group();
        this.scene.add(this.world);
        this.backdrop = new Backdrop();
        this.backdrop.onLoad = () => { this.captureKey = ''; this.onDirty?.(); };
        this.world.add(this.backdrop.group);
        this.sky = skySphere();
        this.scene.add(this.sky);
        this.root = new THREE.Group();
        this.root.name = 'object';
        this.world.add(this.root);

        // Light: the key (casting the shadows), the fill, and the glow's own.
        this.key = new THREE.DirectionalLight(0xffffff, 2);
        this.key.shadow.mapSize.set(2048, 2048);
        const sc = this.key.shadow.camera;
        sc.left = -11; sc.right = 11; sc.top = 11; sc.bottom = -11; sc.near = 1; sc.far = 80;
        this.key.shadow.bias = -0.0004;
        this.key.shadow.normalBias = 0.025;
        this.world.add(this.key, this.key.target);
        this.fill = new THREE.HemisphereLight(0xffffff, 0x444444, 0.4);
        this.world.add(this.fill);
        this.glows = [];
        for (let i = 0; i < GLOW_LIGHTS; i++) {
            const l = new THREE.PointLight(0xffffff, 0, 0, 2);
            this.glows.push(l);
            this.world.add(l);
        }

        // What glass reads, and the light it and hand-written shaders are lit by: shared uniforms.
        this.shared = {
            tBg: { value: null },
            uBgRes: { value: new THREE.Vector2(1, 1) },
            uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
            uKeyCol: { value: new THREE.Color(1, 1, 1) },
            uFillCol: { value: new THREE.Color(0.3, 0.3, 0.3) },
            uEnvInt: { value: 1 },
        };

        this.camera = new THREE.PerspectiveCamera(38, 1, 0.02, 400);
        this.camera.position.set(0, 0.35, 6.2);
        this.target = new THREE.Vector3();
        this.view = new THREE.PerspectiveCamera(38, 1, 0.02, 400);
        this.camera.lookAt(this.target);

        const samples = Math.min(4, renderer.capabilities.maxSamples || 0);
        this.hdrRT = new THREE.WebGLRenderTarget(2, 2, {
            type: THREE.HalfFloatType, samples, depthBuffer: true, stencilBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        });
        this.bgRT = new THREE.WebGLRenderTarget(2, 2, {
            type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        });

        this.copy = new THREE.ShaderMaterial({
            vertexShader: QUAD_VERT, fragmentShader: COPY_FRAG, depthTest: false, depthWrite: false, uniforms: { tSrc: { value: null } },
        });
        this.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
        this.black.needsUpdate = true;
        this.display = new THREE.ShaderMaterial({
            vertexShader: QUAD_VERT,
            fragmentShader: DISPLAY_FRAG,
            depthTest: false,
            depthWrite: false,
            uniforms: {
                tColor: { value: this.hdrRT.texture },
                tBloom: { value: this.black },
                tOverlay: { value: this.black },
                uHasOverlay: { value: 0 },
                uBloom: { value: 0 },
                uExposure: { value: 0 },
                uTone: { value: 0 },
                uFringe: { value: 0 },
                uVignette: { value: 0 },
                uGrain: { value: 0 },
                uSeed: { value: 0 },
                uAlpha: { value: 0 },
                uRes: { value: new THREE.Vector2(1, 1) },
            },
        });
        this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.display);
        this.quad.frustumCulled = false;
        this.quadScene = new THREE.Scene();
        this.quadScene.add(this.quad);
        this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.bloom = new Bloom(renderer);
        this.envs = new StudioEnvironments(renderer);
        this.envTexture = null;
        this.captureKey = '';
        this.lastCapture = 0;

        // The 2D overlay, drawn by the tool.
        this.ov = null;
        this.ovTex = null;

        // The gizmo moves a stand-in; the shell turns its moves into parameters.
        this.gizmoScene = new THREE.Scene();
        this.handle = new THREE.Object3D();
        this.gizmoScene.add(this.handle);
        this.gizmo = new TransformControls(this.view, canvas);
        this.gizmo.attach(this.handle);
        this.gizmo.enabled = false;
        this.gizmo.visible = false;
        this.gizmo.setSize(0.85);
        this.gizmoScene.add(this.gizmo);
        this.gizmoTarget = 'object';

        // `tool` is a tool object, or a function of the stage that makes one.
        this.tool = typeof tool === 'function' ? tool(this) : tool;
        this.root.add(this.tool.object);

        this.width = 2;
        this.height = 2;
        this.lost = false;
        this.onDirty = null;
        canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
        canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.captureKey = ''; });
    }

    setSize(w, h) {
        w = Math.max(2, Math.round(w));
        h = Math.max(2, Math.round(h));
        if (w === this.width && h === this.height) return;
        this.width = w;
        this.height = h;
        this.renderer.setSize(w, h, false);
        this.hdrRT.setSize(w, h);
        this.bgRT.setSize(w, h);
    }

    /** Show the gizmo on 'object' or 'backdrop', or hide it. */
    setGizmo(on, target = this.gizmoTarget, mode = this.gizmo.mode) {
        this.gizmoTarget = target;
        this.gizmo.enabled = on;
        this.gizmo.visible = on;
        this.gizmo.setMode(mode);
        // The backdrop only turns about its up.
        const yOnly = target === 'backdrop' && mode === 'rotate';
        this.gizmo.showX = !yOnly;
        this.gizmo.showZ = !yOnly;
        this.handle.rotation.order = target === 'backdrop' ? 'YXZ' : 'XYZ';
    }

    /** The stand-in where the gizmo's target rests (not while it is being dragged). */
    placeHandle(p) {
        if (this.gizmo.dragging) return;
        const h = this.handle;
        if (this.gizmoTarget === 'backdrop') {
            h.position.set(p.bdPosX, p.bdPosY, p.bdPosZ);
            h.rotation.set(0, p.bdRotY * D2R, 0, 'YXZ');
            h.scale.setScalar(p.bdScale);
        } else {
            h.position.set(p.posX, p.posY, p.posZ);
            h.rotation.set(p.rotX * D2R, p.rotY * D2R, p.rotZ * D2R, 'XYZ');
            h.scale.setScalar(p.scale);
        }
        h.updateMatrixWorld(true);
    }

    /** The stand-in's transform as a parameter patch (scale stays uniform: the axis moved most wins). */
    handlePatch(p) {
        const h = this.handle;
        const r = (v) => Math.round(v * 1000) / 1000;
        const deg = (v) => Math.round((v / D2R) * 100) / 100;
        const back = this.gizmoTarget === 'backdrop';
        const prev = back ? p.bdScale : p.scale;
        const ds = [h.scale.x, h.scale.y, h.scale.z].reduce((a, s) => (Math.abs(s - prev) > Math.abs(a - prev) ? s : a), prev);
        const s = Math.max(0.01, r(ds));
        if (back) {
            return {
                bdPosX: r(h.position.x), bdPosY: r(h.position.y), bdPosZ: r(h.position.z), bdRotY: deg(h.rotation.y), bdScale: s,
            };
        }
        return {
            posX: r(h.position.x), posY: r(h.position.y), posZ: r(h.position.z),
            rotX: deg(h.rotation.x), rotY: deg(h.rotation.y), rotZ: deg(h.rotation.z), scale: s,
        };
    }

    /** The camera drawn with at time t: the user's, turned by the orbit about the target. */
    viewAt(p, t) {
        const v = this.view;
        v.position.copy(this.camera.position);
        v.quaternion.copy(this.camera.quaternion);
        v.fov = p.fov;
        v.aspect = this.width / this.height;
        if (p.orbit) {
            const off = v.position.clone().sub(this.target);
            off.applyAxisAngle(new THREE.Vector3(0, 1, 0), p.orbit * t * D2R);
            v.position.copy(this.target).add(off);
            v.lookAt(this.target);
        }
        v.updateProjectionMatrix();
        v.updateMatrixWorld();
        return v;
    }

    place(p, t) {
        const r = this.root;
        r.position.set(p.posX, p.posY, p.posZ);
        r.rotation.set((p.rotX + p.spinX * t) * D2R, (p.rotY + p.spinY * t) * D2R, (p.rotZ + p.spinZ * t) * D2R, 'XYZ');
        r.scale.setScalar(Math.max(1e-4, p.scale));
        this.world.updateMatrixWorld(true);
    }

    light(p) {
        const k = this.key;
        const dir = new THREE.Vector3(
            Math.cos(p.keyPitch * D2R) * Math.sin(p.keyYaw * D2R),
            Math.sin(p.keyPitch * D2R),
            Math.cos(p.keyPitch * D2R) * Math.cos(p.keyYaw * D2R),
        );
        k.position.copy(dir).multiplyScalar(30);
        k.target.position.set(0, 0, 0);
        k.color.set(p.keyColor);
        k.intensity = p.keyLight;
        if (k.castShadow !== !!p.shadows) k.castShadow = !!p.shadows;
        k.shadow.radius = Math.max(1, p.keySoft * 2);
        this.fill.color.set(p.fillColor);
        this.fill.groundColor.copy(this.fill.color).multiplyScalar(0.3);
        this.fill.intensity = p.fill;
        this.shared.uKeyDir.value.copy(dir);
        this.shared.uKeyCol.value.set(p.keyColor).multiplyScalar(p.keyLight);
        this.shared.uFillCol.value.set(p.fillColor).multiplyScalar(p.fill);
        this.shared.uEnvInt.value = p.envIntensity;
    }

    glow(p, t) {
        const list = (this.tool.glowLights?.(p, t) || []).slice(0, GLOW_LIGHTS);
        const v = new THREE.Vector3();
        let sig = '';
        this.glows.forEach((l, i) => {
            const g = list[i];
            if (!g || g.intensity <= 0 || p.glowSpill <= 0) { l.intensity = 0; return; }
            v.fromArray(g.pos);
            this.root.localToWorld(v);
            l.position.copy(v);
            l.color.copy(g.color);
            l.intensity = g.intensity * p.glowSpill;
            sig += `${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)},${l.intensity.toFixed(1)},${l.color.getHexString()};`;
        });
        return sig;
    }

    /** The environment for this frame (the backdrop's capture is redone when what it shows changed). */
    environment(p, glowSig, exact) {
        if (p.env !== 'room') return this.envs.get(p);
        const o = new THREE.Vector3();
        this.root.getWorldPosition(o);
        const key = [
            p.backdrop, p.roomColor, p.roomRough, p.roomSize, p.monkey, p.modelLook, p.bdPosX, p.bdPosY, p.bdPosZ, p.bdRotY, p.bdScale,
            this.backdrop.version, o.x.toFixed(2), o.y.toFixed(2), o.z.toFixed(2), p.keyLight, p.keyColor, p.keyYaw, p.keyPitch,
            p.shadows, p.fill, p.fillColor, p.background, p.bgColor, glowSig,
        ].join('|');
        const now = performance.now();
        if (this.envs.live && (key === this.captureKey || (!exact && now - this.lastCapture < 120))) return this.envs.live.texture;
        this.captureKey = key;
        this.lastCapture = now;
        // From where the object is, without it.
        const r = this.renderer;
        const vis = this.root.visible;
        this.root.visible = false;
        this.world.position.copy(o).negate();
        this.world.updateMatrixWorld(true);
        this.sky.visible = p.background === 'env';
        r.setClearColor(p.background === 'color' ? lin(p.bgColor) : new THREE.Color(0, 0, 0), 1);
        r.shadowMap.needsUpdate = true;
        const tex = this.envs.capture(this.scene);
        this.world.position.set(0, 0, 0);
        this.world.updateMatrixWorld(true);
        this.root.visible = vis;
        return tex;
    }

    ensureOverlay() {
        if (!this.ov) {
            this.ov = document.createElement('canvas');
            this.ovTex = new THREE.CanvasTexture(this.ov);
            this.ovTex.minFilter = THREE.LinearFilter;
            this.ovTex.generateMipmaps = false;
        }
        if (this.ov.width !== this.width || this.ov.height !== this.height) {
            this.ov.width = this.width;
            this.ov.height = this.height;
            // three keeps a texture's storage at the size it was first uploaded: let it go, or the bigger canvas
            // won't fit (the upload fails and the labels stay as they were, adrift of their boxes).
            this.ovTex.dispose();
        }
        return this.ov.getContext('2d');
    }

    /**
     * Draw a frame. `outW` the frame's width in output pixels (line widths
     * and label sizes are in those); `overlay` draws the gizmo; `exact`
     * (exports) never skips a capture.
     */
    render(p, t, { outW, overlay = true, exact = false } = {}) {
        if (this.lost) return null;
        const r = this.renderer;
        const tool = this.tool;

        this.place(p, t);
        this.backdrop.sync(p, p.env === 'room' ? null : this.envTexture);
        const cam = this.viewAt(p, t);
        this.light(p);
        const ctx = {
            camera: cam, width: this.width, height: this.height, outW: outW || this.width, shared: this.shared, root: this.root, exact,
        };
        const stats = tool.sync(p, t, ctx) || {};
        const glowSig = this.glow(p, t);
        this.envTexture = this.environment(p, glowSig, exact);
        tool.setEnv?.(this.envTexture);
        this.backdrop.sync(p, p.env === 'room' ? null : this.envTexture);
        setSky(this.sky, this.envs, p, this.envTexture);
        this.sky.visible = p.background === 'env';

        // 1. The scene
        const transparent = p.background === 'transparent';
        r.autoClear = true;
        r.setClearColor(p.background === 'color' ? lin(p.bgColor) : new THREE.Color(0, 0, 0), transparent ? 0 : 1);
        r.shadowMap.needsUpdate = true;
        cam.layers.set(0);
        r.setRenderTarget(this.hdrRT);
        r.clear(true, true, true);
        r.render(this.scene, cam);

        // 2. Glass, over a copy of the frame so far
        if (tool.hasGlass?.(p)) {
            this.copy.uniforms.tSrc.value = this.hdrRT.texture;
            this.quad.material = this.copy;
            r.setRenderTarget(this.bgRT);
            r.render(this.quadScene, this.quadCam);
            this.quad.material = this.display;
            this.shared.tBg.value = this.bgRT.texture;
            this.shared.uBgRes.value.set(this.width, this.height);
            r.autoClear = false;
            cam.layers.set(GLASS_LAYER);
            r.setRenderTarget(this.hdrRT);
            r.render(this.scene, cam);
            cam.layers.set(0);
            r.autoClear = true;
        }

        // 3. Bloom
        const d = this.display.uniforms;
        d.tBloom.value = p.bloom > 0 ? this.bloom.render(this.hdrRT.texture, this.width, this.height, p) : this.black;

        // 4. Display, with the tool's overlay
        let drew = false;
        if (tool.drawOverlay) {
            const g = this.ensureOverlay();
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.clearRect(0, 0, this.width, this.height);
            drew = !!tool.drawOverlay(g, {
                camera: cam, width: this.width, height: this.height, outW: outW || this.width, root: this.root, p, t,
            });
            if (drew) this.ovTex.needsUpdate = true;
        }
        d.tOverlay.value = drew ? this.ovTex : this.black;
        d.uHasOverlay.value = drew ? 1 : 0;
        d.uBloom.value = p.bloom;
        d.uExposure.value = p.exposure;
        d.uTone.value = p.toneMap === 'clip' ? 1 : 0;
        d.uFringe.value = p.fringe;
        d.uVignette.value = p.vignette;
        d.uGrain.value = p.grain;
        d.uSeed.value = (Math.floor(t * 30) % 977) * 0.731;
        d.uAlpha.value = transparent ? 1 : 0;
        d.uRes.value.set(this.width, this.height);
        r.setRenderTarget(null);
        r.render(this.quadScene, this.quadCam);

        // 5. Gizmo
        if (overlay && this.gizmo.visible) {
            this.placeHandle(p);
            r.autoClear = false;
            r.clearDepth();
            r.render(this.gizmoScene, cam);
            r.autoClear = true;
        }
        return stats;
    }

    dispose() {
        this.gizmo.detach();
        this.gizmo.dispose();
        this.tool.dispose();
        this.backdrop.dispose();
        this.envs.dispose();
        this.bloom.dispose();
        this.sky.geometry.dispose();
        this.sky.material.dispose();
        this.copy.dispose();
        this.display.dispose();
        this.quad.geometry.dispose();
        this.hdrRT.dispose();
        this.bgRT.dispose();
        this.black.dispose();
        this.ovTex?.dispose();
        this.renderer.dispose();
    }
}
