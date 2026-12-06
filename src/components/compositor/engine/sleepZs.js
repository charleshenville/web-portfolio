// Sleep Z's: letters that float up off a sleeper's head in an S, shrinking
// as they climb until they are gone, a new one every so often. Camera-facing
// sprites under the model's object (so its layers, visibility and fade are
// theirs), placed from the timeline's time, so scrubbing and exports see
// the same Z's at the same moment.
//
// Sizes and distances are shares of the sleeper's height (`unit`, metres),
// so a bigger cat breathes bigger Z's. They rise up its parent's up, and
// sway and drift along its parent's x.
//
// They are drawn after everything else see-through (renderOrder): three.js
// orders see-through meshes by their middles, not pixel by pixel, so a
// model's see-through leaves (which write no depth) whose middle is nearer
// would otherwise be laid over Z's that are in front of them. What is solid
// still hides them, by depth.

import * as THREE from 'three';
import { fontStack } from './textObject';
import { registerCmuFonts } from '../../../lib/cmuFonts';

export const ZZZ_DEFAULTS = {
    zzzOn: false,
    zzzText: 'Z',
    zzzFont: 'grotesk',
    zzzFontCustom: '',
    zzzBold: true,
    zzzColor: '#ffffff',
    zzzSize: 0.3, // the first Z, as a share of his height
    zzzEvery: 0.9, // seconds between Z's
    zzzLife: 2.6, // seconds each one floats
    zzzRise: 1.1, // how high they climb, as a share of his height
    zzzSway: 0.2, // the S's half-width
    zzzDrift: 0.12, // how far across they lean over the climb (negative: the other way)
    zzzTilt: 14, // degrees each leans, every other one the other way
    zzzX: 0.1, // where they start, from the middle of his head (clear of it)
    zzzY: 0.42,
};

const MAX = 24;
const Z_ORDER = 50; // after the rest of the see-through 3D (the guides and handles are 998 and up)
const PX = 256;
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

export class SleepZs {
    constructor(parent) {
        registerCmuFonts();
        this.group = new THREE.Group();
        this.group.name = 'sleepZs';
        parent.add(this.group);
        this.canvas = document.createElement('canvas');
        this.canvas.width = PX;
        this.canvas.height = PX;
        this.tex = new THREE.CanvasTexture(this.canvas);
        this.tex.colorSpace = THREE.SRGBColorSpace;
        this.tex.anisotropy = 4;
        this.sprites = [];
        this.drawKey = null;
        this.fontsWaited = new Set();
        this.v = new THREE.Vector3();
        this.up = new THREE.Vector3();
        this.side = new THREE.Vector3();
        this.scale = new THREE.Vector3();
    }

    /** The letters, white (the sprites carry the colour), redrawn when their text or font changes. */
    draw(op) {
        const stack = fontStack({ fontFamily: op.zzzFont, fontCustom: op.zzzFontCustom });
        const text = String(op.zzzText ?? 'Z').slice(0, 8) || 'Z';
        const weight = op.zzzBold ? 700 : 400;
        const key = `${text}|${weight}|${stack}|${this.fontTick || 0}`;
        if (key === this.drawKey) return;
        this.drawKey = key;
        const g = this.canvas.getContext('2d');
        g.clearRect(0, 0, PX, PX);
        // Shrunk to fit when the text is wider than the square.
        let px = PX * 0.8;
        const font = () => `${weight} ${px}px ${stack}`;
        g.font = font();
        const w = g.measureText(text).width;
        if (w > PX * 0.92) { px *= (PX * 0.92) / w; g.font = font(); }
        g.fillStyle = '#ffffff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(text, PX / 2, PX / 2 + px * 0.04);
        this.tex.needsUpdate = true;
        // A web font still loading draws in a fallback: redraw once it lands.
        const f = font();
        if (!this.fontsWaited.has(f) && document.fonts?.load) {
            this.fontsWaited.add(f);
            document.fonts.load(f, text).then(() => { this.fontTick = (this.fontTick || 0) + 1; }).catch(() => {});
        }
    }

    sprite(i) {
        while (this.sprites.length <= i) {
            const m = new THREE.SpriteMaterial({ map: this.tex, transparent: true, depthWrite: false, toneMapped: false });
            const s = new THREE.Sprite(m);
            s.frustumCulled = false;
            s.renderOrder = Z_ORDER;
            this.group.add(s);
            this.sprites.push(s);
        }
        return this.sprites[i];
    }

    /**
     * Place them for time `t` (seconds), floating off `head` (world space),
     * `unit` metres to his height, faded by `alpha`. The group's parent
     * (his object) must have a current world matrix.
     */
    update(op, t, head, unit, alpha) {
        const on = !!op.zzzOn && alpha > 0.002 && unit > 0;
        this.group.visible = on;
        if (!on) return;
        this.draw(op);
        const obj = this.group.parent;
        const frame = obj.parent || obj;
        this.up.set(0, 1, 0).transformDirection(frame.matrixWorld);
        this.side.set(1, 0, 0).transformDirection(frame.matrixWorld);
        obj.getWorldScale(this.scale);
        const objScale = Math.max(1e-6, this.scale.x);
        const every = Math.max(0.05, op.zzzEvery ?? ZZZ_DEFAULTS.zzzEvery);
        const life = Math.max(0.1, op.zzzLife ?? ZZZ_DEFAULTS.zzzLife);
        const rise = (op.zzzRise ?? 0) * unit;
        const sway = (op.zzzSway ?? 0) * unit;
        const drift = (op.zzzDrift ?? 0) * unit;
        const size = Math.max(0, op.zzzSize ?? 0) * unit;
        const tilt = ((op.zzzTilt ?? 0) * Math.PI) / 180;
        const color = new THREE.Color(op.zzzColor || '#ffffff');
        // Every Z born in the last `life` seconds, the newest last.
        const last = Math.floor(t / every);
        const first = Math.max(last - Math.min(MAX, Math.ceil(life / every)) + 1, Math.ceil((t - life) / every));
        let used = 0;
        for (let n = first; n <= last; n++) {
            const u = (t - n * every) / life;
            if (u < 0 || u >= 1) continue;
            const s = this.sprite(used++);
            // Up, across in an S, and leaning off to the side as it climbs.
            const across = (op.zzzX ?? 0) * unit + drift * u + sway * Math.sin(2 * Math.PI * u);
            this.v.copy(head)
                .addScaledVector(this.up, (op.zzzY ?? 0) * unit + rise * u)
                .addScaledVector(this.side, across);
            s.position.copy(obj.worldToLocal(this.v));
            // Pops in, then shrinks away to nothing; fades over its last quarter.
            const k = smooth(u / 0.08) * Math.pow(1 - u, 0.7);
            s.scale.setScalar(Math.max(1e-6, (size * k) / objScale));
            s.material.rotation = (n % 2 ? 1 : -1) * tilt;
            s.material.color.copy(color);
            s.material.opacity = alpha * (1 - smooth((u - 0.75) / 0.25));
            s.visible = true;
        }
        for (let i = used; i < this.sprites.length; i++) this.sprites[i].visible = false;
    }

    dispose() {
        this.sprites.forEach((s) => s.material.dispose());
        this.tex.dispose();
        this.group.removeFromParent();
    }
}
