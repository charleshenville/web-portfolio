// A point light (schema 'light'): where it is, and what it shines.
//
// The adapter is only the light's place and what shows it: a marker on the
// overlay (picked, moved by the gizmo; never in a render) and, if it has a
// Bulb size, the bulb itself, glowing in the light's colour, in the render.
// The light is one of the engine's pool (Engine.placeLights), so lit
// materials are compiled for a fixed number of lights, not again each time a
// light is added, hidden or another scene's lights come on.

import * as THREE from 'three';

const MARK_COLOR = '#ffd34d';

export default class LightAdapter {
    constructor(obj, parent) {
        this.group = new THREE.Group();
        this.object = this.group;
        this.group.userData.objectId = obj.id;
        parent.add(this.group);
        this.isLight = true;
        // Lights cast nothing themselves (Engine.placeSun reads this).
        this.model = { op: { castShadow: false } };
        this.op = {};

        // Its marker: a small sun-like star on the overlay, the same size on screen wherever it is.
        const mark = new THREE.Group();
        mark.userData.handle = true;
        const ball = new THREE.Mesh(
            new THREE.SphereGeometry(1, 16, 12),
            new THREE.MeshBasicMaterial({ color: MARK_COLOR, depthTest: false, depthWrite: false, transparent: true }),
        );
        ball.userData.handle = true;
        ball.renderOrder = 999;
        const rays = [];
        for (let i = 0; i < 8; i++) {
            const a = (i / 8) * Math.PI * 2;
            rays.push(Math.cos(a) * 1.6, Math.sin(a) * 1.6, 0, Math.cos(a) * 2.6, Math.sin(a) * 2.6, 0);
        }
        const rayGeo = new THREE.BufferGeometry();
        rayGeo.setAttribute('position', new THREE.Float32BufferAttribute(rays, 3));
        const ray = new THREE.LineSegments(rayGeo, new THREE.LineBasicMaterial({
            color: MARK_COLOR, depthTest: false, depthWrite: false, transparent: true,
        }));
        ray.userData.handle = true;
        ray.renderOrder = 999;
        ray.raycast = () => {}; // picked by its ball
        mark.add(ball, ray);
        this.mark = mark;
        this.ball = ball;
        this.rays = ray;
        this.group.add(mark);

        // The bulb, in the render: its colour, past white (the glow blooms it).
        this.bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
        this.bulb = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), this.bulbMat);
        this.bulb.visible = false;
        this.bulb.castShadow = false;
        this.bulb.receiveShadow = false;
        this.group.add(this.bulb);
        this.lin = new THREE.Color();
    }

    sync(obj, p) {
        this.op = p;
        this.group.userData.objectId = obj.id;
        if (!this.group.userData.dragging) this.group.position.set(p.posX || 0, p.posY || 0, p.posZ || 0);
        // Turned and scaled by nothing: its rotation and scale (the gizmo's) mean nothing to a point.
        this.group.rotation.set(0, 0, 0);
        this.group.scale.set(1, 1, 1);
        this.group.visible = p.visible !== false;
        const size = Math.max(0, p.bulbSize || 0);
        this.bulb.visible = size > 0;
        if (size > 0) {
            this.bulb.scale.setScalar(size);
            const k = Math.max(0, p.bulbGlow ?? 3);
            this.bulbMat.color.set(p.color || '#ffffff').multiplyScalar(k);
        }
    }

    update(dt, f) {
        // The marker: hidden in a render, the same size on screen.
        const show = !f.exporting && this.group.visible;
        this.mark.visible = show;
        if (!show || !f.camera) return;
        const cam = f.camera;
        const at = this.group.getWorldPosition(new THREE.Vector3());
        let px;
        if (cam.isOrthographicCamera) px = (cam.top - cam.bottom) / Math.max(1, f.drawSize?.y || 800);
        else {
            const d = Math.max(1e-3, at.distanceTo(cam.getWorldPosition(new THREE.Vector3())));
            px = (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov || 50) / 2)) / Math.max(1, f.drawSize?.y || 800);
        }
        // Scaled against the scene's own scale, so it reads the same at any.
        const ws = this.group.parent ? this.group.parent.getWorldScale(new THREE.Vector3()).x : 1;
        this.mark.scale.setScalar((px * 5) / Math.max(1e-6, ws));
        this.mark.quaternion.copy(cam.quaternion);
        if (this.group.parent) this.mark.quaternion.premultiply(this.group.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
        const op = this.selected ? 1 : 0.7;
        this.ball.material.opacity = op;
        this.rays.material.opacity = op;
        this.ball.material.color.set(this.op.color || MARK_COLOR);
    }

    /** What the engine's pool light takes from it this frame (scene units; `unit` is the scene's scale). */
    lightNow(unit) {
        const p = this.op;
        if (!this.group.visible) return null;
        const at = this.group.getWorldPosition(new THREE.Vector3());
        return {
            at,
            color: this.lin.set(p.color || '#ffffff'),
            intensity: Math.max(0, p.intensity ?? 2),
            distance: Math.max(0, p.range || 0) * unit,
            decay: Math.max(0, p.decay ?? 2),
            shadows: !!p.shadows,
            shadowOpacity: Math.max(0, Math.min(1, p.shadowOpacity ?? 0.6)),
            softness: Math.max(0, p.shadowSoftness ?? 1.5),
            size: Number(p.shadowSize) || 1024,
            bias: Number.isFinite(p.shadowBias) ? p.shadowBias : -0.0005,
            fogGlow: Math.max(0, p.fogGlow ?? 1),
            unit,
        };
    }

    dispose() {
        this.ball.geometry.dispose();
        this.ball.material.dispose();
        this.rays.geometry.dispose();
        this.rays.material.dispose();
        this.bulb.geometry.dispose();
        this.bulbMat.dispose();
        this.group.removeFromParent();
    }
}
