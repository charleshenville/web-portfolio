// A video track's picture, framed where it shows (its Crop and Frame,
// engine/videoFrame.js): over the engine's stage (the output frame exactly),
// while the track is selected and the program shows it.
//
//   the dashed outline    the whole picture, uncropped
//   drag inside the box   move it (X / Y); with Snap on, its middle lands on
//                         the frame's middle and its sides on the frame's sides
//                         (two at once: a corner) when brought near (guides show)
//   drag a corner         scale it, the opposite corner staying put (alt:
//                         about its middle; Snap: the corner onto the frame's
//                         sides and middle lines)
//   drag an edge          crop that side: the rest stays where it is on
//                         screen (its scale and place follow, when what is
//                         left fills its box)
//   drag the knob above   turn it (shift: in 15° steps)

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { useComp, useTick } from './context';
import { TRACK_PARAMS } from '../model/schema';
import { frameMatrices } from '../engine/videoFrame';

const D2R = Math.PI / 180;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const DEFAULTS = Object.fromEntries(TRACK_PARAMS.map((d) => [d.key, d.def]));
const COLOR = '#7fe3ff';
const CROP_KEYS = ['cropL', 'cropR', 'cropT', 'cropB'];
// How near (screen pixels) a dragged middle, edge or corner snaps onto the frame's.
export const SNAP_PX = 10;

/** The bounds of points `pts` ([[x, y]…]) on screen. */
const boundsOf = (pts) => ({
    x0: Math.min(...pts.map((q) => q[0])), x1: Math.max(...pts.map((q) => q[0])),
    y0: Math.min(...pts.map((q) => q[1])), y1: Math.max(...pts.map((q) => q[1])),
});

/** The nearest of `pairs` ([from, to]…) within SNAP_PX: the move onto it, and where it lands; or null. */
function nearest(pairs) {
    let best = null;
    pairs.forEach(([from, to]) => {
        const d = to - from;
        if (Math.abs(d) < SNAP_PX && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: to };
    });
    return best;
}

/**
 * A move (dx, dy) of a box (its middle `mid` and its corners `corners` on
 * screen as the drag began), snapped when brought near the frame (W × H):
 * its middle onto the frame's middle, its sides onto the frame's sides,
 * across and up apart (so two sides at once land it in a corner). The move,
 * and where it held (the guide lines' x and y, or null).
 */
export function snapMove(mid, dx, dy, W, H, on, corners = null) {
    const g = { x: null, y: null };
    if (!on) return { dx, dy, g };
    const b = boundsOf(corners || [mid]);
    const sx = nearest([[mid[0] + dx, W / 2], ...(corners ? [[b.x0 + dx, 0], [b.x1 + dx, W]] : [])]);
    const sy = nearest([[mid[1] + dy, H / 2], ...(corners ? [[b.y0 + dy, 0], [b.y1 + dy, H]] : [])]);
    let ox = dx;
    let oy = dy;
    if (sx) { ox = dx + sx.d; g.x = sx.at; }
    if (sy) { oy = dy + sy.d; g.y = sy.at; }
    return { dx: ox, dy: oy, g };
}

/** A point (an edge or a corner being dragged) at `x`, `y` on screen, snapped onto the frame's sides and middle lines: its snapped x and y and the guides. */
export function snapPoint(x, y, W, H, on) {
    const g = { x: null, y: null };
    if (!on) return { x, y, g };
    const sx = nearest([[x, 0], [x, W / 2], [x, W]]);
    const sy = nearest([[y, 0], [y, H / 2], [y, H]]);
    if (sx) g.x = sx.at;
    if (sy) g.y = sy.at;
    return { x: sx ? sx.at : x, y: sy ? sy.at : y, g };
}

/** The frame's lines (its middle, or a side) where a drag has snapped to them. */
export function SnapGuides({ guides, W, H }) {
    if (!guides || (guides.x == null && guides.y == null)) return null;
    // A side's line drawn just inside the frame, so it shows.
    const inX = (v) => Math.max(1, Math.min(W - 1, v));
    const inY = (v) => Math.max(1, Math.min(H - 1, v));
    return (
        <g style={{ pointerEvents: 'none' }}>
            {guides.x != null && <line x1={inX(guides.x)} y1={0} x2={inX(guides.x)} y2={H} stroke="#ff5fd2" strokeWidth={1.5} strokeDasharray="6 4" />}
            {guides.y != null && <line x1={0} y1={inY(guides.y)} x2={W} y2={inY(guides.y)} stroke="#ff5fd2" strokeWidth={1.5} strokeDasharray="6 4" />}
        </g>
    );
}

// Edge handles: where on the box (its own -1..1), and which side of the picture they crop (mirrored: across flipped).
const EDGES = [
    { at: [-1, 0], side: 'L' }, { at: [1, 0], side: 'R' }, { at: [0, 1], side: 'T' }, { at: [0, -1], side: 'B' },
];
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

export default function TrackFrameOverlay({
    track, mount, engine, snap = false,
}) {
    const comp = useComp();
    const [size, setSize] = useState({ w: 0, h: 0 });
    const [guides, setGuides] = useState(null);
    const drag = useRef(null);
    // The picture as the engine drew it this frame (its shape; null when the track shows nothing now).
    const infoNow = () => (engine?.programView && !engine?.roto?.on ? engine.trackPics?.get(track.id) || null : null);
    const [info, setInfo] = useState(infoNow);
    useTick(() => {
        const i = infoNow();
        setInfo((was) => (was?.picAspect === i?.picAspect && was?.aspect === i?.aspect && String(was?.own) === String(i?.own) && !!was === !!i ? was : i));
    });

    useEffect(() => {
        if (!mount) return undefined;
        const read = () => setSize({ w: mount.clientWidth, h: mount.clientHeight });
        read();
        const ro = new ResizeObserver(read);
        ro.observe(mount);
        return () => ro.disconnect();
    }, [mount]);

    if (!mount || !size.w || !size.h || !info) return null;
    const { w: W, h: H } = size;
    const p = { ...DEFAULTS, ...track.params };
    const mats = (q) => frameMatrices(info.picAspect, info.aspect, q, info.own);
    const { box, content } = mats(p);
    const toPx = (m, x, y) => {
        const v = new THREE.Vector3(x, y, 0).applyMatrix4(m);
        return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
    };
    const poly = (m) => CORNERS.map(([x, y]) => toPx(m, x, y).join(',')).join(' ');
    const mid = toPx(box, 0, 0);
    const top = toPx(box, 0, 1);
    // The knob: a little past the box's top edge, away from its middle.
    const up = [top[0] - mid[0], top[1] - mid[1]];
    const upLen = Math.hypot(up[0], up[1]) || 1;
    const knob = [top[0] + (up[0] / upLen) * 22, top[1] + (up[1] / upLen) * 22];

    const write = (patch) => comp.updateTrack(track.id, (t) => ({ ...t, params: { ...t.params, ...patch } }), false, `trackFrame:${track.id}`);

    const start = (kind, e, extra = null) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
        const rect = mount.getBoundingClientRect();
        drag.current = {
            kind, extra, p0: { ...p }, x: e.clientX, y: e.clientY, rect, mid, content0: content.clone(),
            corners: CORNERS.map(([x, y]) => toPx(box, x, y)),
        };
        const move = (ev) => {
            const d = drag.current;
            if (!d) return;
            const f = d.p0;
            const dx = ev.clientX - d.x;
            const dy = ev.clientY - d.y;
            if (d.kind === 'move') {
                const m = snapMove(d.mid, dx, dy, W, H, snap, d.corners);
                setGuides(m.g);
                write({ frameX: r5(f.frameX + m.dx / W), frameY: r5(f.frameY + m.dy / H) });
            } else if (d.kind === 'scale') {
                // About the opposite corner, which stays where it is (alt: about the middle).
                const at = d.extra;
                const pivot = ev.altKey ? d.mid : d.corners[(CORNERS.findIndex((c) => c[0] === at[0] && c[1] === at[1]) + 2) % 4];
                const grab = d.corners[CORNERS.findIndex((c) => c[0] === at[0] && c[1] === at[1])];
                const v = [grab[0] - pivot[0], grab[1] - pivot[1]];
                const vv = Math.max(1e-6, v[0] * v[0] + v[1] * v[1]);
                // How far along the pivot-to-corner line the pointer has come.
                const px = ev.clientX - d.rect.left - pivot[0];
                const py = ev.clientY - d.rect.top - pivot[1];
                let k = (px * v[0] + py * v[1]) / vv;
                // Snapped: the dragged corner onto the frame's sides or middle lines.
                if (snap) {
                    let best = null;
                    [[0, W], [1, H]].forEach(([ax, size]) => {
                        if (Math.abs(v[ax]) < 1) return;
                        const now = pivot[ax] + v[ax] * k;
                        [0, size / 2, size].forEach((t) => {
                            const kt = (t - pivot[ax]) / v[ax];
                            if (kt > 0 && Math.abs(now - t) < SNAP_PX && (!best || Math.abs(now - t) < best.dist)) best = { k: kt, dist: Math.abs(now - t), ax, t };
                        });
                    });
                    if (best) k = best.k;
                    setGuides(best ? { x: best.ax === 0 ? best.t : null, y: best.ax === 1 ? best.t : null } : null);
                }
                const q = { ...f, frameScale: Math.max(0.01, Math.min(4, f.frameScale * k)) };
                // Scaling is about the middle: move the middle so the pivot is back where it was.
                const s = q.frameScale / Math.max(1e-6, f.frameScale);
                q.frameX = f.frameX + ((pivot[0] - d.mid[0]) * (1 - s)) / W;
                q.frameY = f.frameY + ((pivot[1] - d.mid[1]) * (1 - s)) / H;
                write({ frameScale: r5(q.frameScale), frameX: r5(q.frameX), frameY: r5(q.frameY) });
            } else if (d.kind === 'turn') {
                const ax = ev.clientX - (d.rect.left + d.mid[0]);
                const ay = ev.clientY - (d.rect.top + d.mid[1]);
                let rot = Math.atan2(ay, ax) / D2R + 90;
                if (ev.shiftKey) rot = Math.round(rot / 15) * 15;
                rot = ((rot + 540) % 360) - 180;
                write({ frameRot: Math.round(rot * 100) / 100 });
            } else if (d.kind === 'crop') {
                // The picture's own across and up, on screen (pixels for its whole width and height).
                const e0 = d.content0.elements;
                const vx = [e0[0] * W, -e0[1] * H];
                const vy = [e0[4] * W, -e0[5] * H];
                const along = (v) => (dx * v[0] + dy * v[1]) / Math.max(1e-6, v[0] * v[0] + v[1] * v[1]);
                const c = { cropL: f.cropL || 0, cropR: f.cropR || 0, cropT: f.cropT || 0, cropB: f.cropB || 0 };
                const side = d.extra;
                if (side === 'L') c.cropL += along(vx);
                if (side === 'R') c.cropR -= along(vx);
                if (side === 'T') c.cropT -= along(vy);
                if (side === 'B') c.cropB += along(vy);
                CROP_KEYS.forEach((k) => { c[k] = Math.max(0, Math.min(0.98, c[k])); });
                if (c.cropL + c.cropR > 0.98) { if (side === 'L') c.cropL = 0.98 - c.cropR; else c.cropR = 0.98 - c.cropL; }
                if (c.cropT + c.cropB > 0.98) { if (side === 'T') c.cropT = 0.98 - c.cropB; else c.cropB = 0.98 - c.cropT; }
                // The picture stays where it is on screen: when what is left fills its
                // box (re-fitted), its scale and place make up for the new fit.
                const q = { ...f, ...c };
                const m1 = mats(q).content.elements;
                const det = (m) => Math.abs(m[0] * m[5] - m[1] * m[4]);
                const k = Math.sqrt(det(e0) / Math.max(1e-12, det(m1)));
                q.frameScale = Math.max(0.001, f.frameScale * k);
                const m2 = mats(q).content.elements;
                q.frameX = f.frameX + (e0[12] - m2[12]) / 2;
                q.frameY = f.frameY - (e0[13] - m2[13]) / 2;
                write({
                    cropL: r5(c.cropL), cropR: r5(c.cropR), cropT: r5(c.cropT), cropB: r5(c.cropB),
                    frameScale: r5(q.frameScale), frameX: r5(q.frameX), frameY: r5(q.frameY),
                });
            }
        };
        const up = () => {
            drag.current = null;
            setGuides(null);
            comp.commit();
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const handle = (key, at, kind, extra, cursor, shape) => {
        const [x, y] = toPx(box, at[0], at[1]);
        const s = shape === 'edge' ? 9 : 10;
        return (
            <rect
                key={key}
                x={x - s / 2}
                y={y - s / 2}
                width={s}
                height={s}
                rx={shape === 'edge' ? 1 : 2}
                fill={shape === 'edge' ? COLOR : '#0b1014'}
                stroke={COLOR}
                strokeWidth={1.5}
                style={{ pointerEvents: 'all', cursor }}
                onPointerDown={(e) => start(kind, e, extra)}
            >
                <title>{kind === 'crop' ? `Crop ${{ L: 'left', R: 'right', T: 'top', B: 'bottom' }[extra]}` : 'Scale'}</title>
            </rect>
        );
    };
    // Mirrored, the box's left edge crops the picture's right side.
    const sideAt = (s) => (p.mirror ? ({ L: 'R', R: 'L' }[s] || s) : s);
    const edgeCursor = (at) => {
        const a = toPx(box, at[0], at[1]);
        const ang = (((Math.atan2(a[1] - mid[1], a[0] - mid[0]) / D2R) % 180) + 180) % 180;
        return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(ang / 45) % 4];
    };

    return createPortal(
        <svg width={W} height={H} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible', zIndex: 5 }}>
            <polygon points={poly(content)} fill="none" stroke={COLOR} strokeOpacity={0.45} strokeDasharray="5 4" strokeWidth={1} />
            <polygon
                points={poly(box)}
                fill="rgba(127, 227, 255, 0.04)"
                stroke={COLOR}
                strokeWidth={1.5}
                style={{ pointerEvents: 'all', cursor: 'move' }}
                onPointerDown={(e) => start('move', e)}
            >
                <title>{`${track.name}: drag to move`}</title>
            </polygon>
            <line x1={top[0]} y1={top[1]} x2={knob[0]} y2={knob[1]} stroke={COLOR} strokeWidth={1} />
            <circle cx={knob[0]} cy={knob[1]} r={6} fill="#0b1014" stroke={COLOR} strokeWidth={1.5} style={{ pointerEvents: 'all', cursor: 'grab' }} onPointerDown={(e) => start('turn', e)}>
                <title>Turn (shift: 15° steps)</title>
            </circle>
            {CORNERS.map((at) => handle(`c${at.join()}`, at, 'scale', at, edgeCursor(at), 'corner'))}
            {EDGES.map(({ at, side }) => handle(`e${side}`, at, 'crop', sideAt(side), edgeCursor(at), 'edge'))}
            <SnapGuides guides={guides} W={W} H={H} />
        </svg>,
        mount,
    );
}
