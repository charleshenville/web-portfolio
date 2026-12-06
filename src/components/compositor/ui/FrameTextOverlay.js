// Text, a picture or a visualizer laid over the frame (2D), edited where it
// shows: its outline over the engine's stage (the element the canvas fills,
// so it is the output frame exactly), in its frame coordinates. Three modes
// (the little bar at the frame's top left):
//
//   Box       its box: drag a handle to size it from the opposite side (alt:
//             about its middle, shift: keeping its shape); the text is laid
//             out in it
//   Stretch   what it draws, letters and all, pulled across or up by the
//             same handles (Stretch across / up)
//   Warp      each corner dragged on its own (its drawing bends across it)
//
//   drag inside it        move it (Snap: its middle lands on the frame's
//                         middle and its sides on the frame's sides, two at
//                         once a corner, when brought near, guides showing;
//                         a handle dragged near them lands its side or corner
//                         there too, while the box is square to the frame)
//   drag the knob above   turn it (shift: in 15° steps)

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useComp, useTick } from './context';
import { snapMove, snapPoint, SnapGuides } from './TrackFrameOverlay';
import styles from '../compositor.module.css';

const D2R = Math.PI / 180;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const COLOR = '#7fe3ff';

// Handles: [x side, y side] of the box, -1 left / top, 1 right / bottom, 0 the middle.
const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
// Its corners as the engine makes them (engine/adapters.js TextAdapter): top left, top right, bottom right, bottom left.
const CORNER_SIDES = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const MODES = [['box', 'Box', 'Size its box (the text is laid out in it)'], ['stretch', 'Stretch', 'Stretch what it draws, letters and all'], ['warp', 'Warp', 'Drag each corner on its own']];
// The mode, kept while the page is open (from one selection to the next).
let lastMode = 'box';

export default function FrameTextOverlay({
    obj, mount, engine, snap = false,
}) {
    const comp = useComp();
    const [size, setSize] = useState({ w: 0, h: 0 });
    const [mode, setModeState] = useState(lastMode);
    const setMode = (m) => { lastMode = m; setModeState(m); };
    const [guides, setGuides] = useState(null);
    const drag = useRef(null);
    // Not over the frame while it's hidden (its Visible off now, a controller's
    // included): nothing to click on there, as the engine won't pick it.
    const hiddenNow = () => !!engine?.hiddenIds?.has(obj.id);
    const [hidden, setHidden] = useState(hiddenNow);
    // Lens distortion moves where the text shows (in Preview and Orbit):
    // the outline goes with it, redrawn as the distortion changes.
    // (Only the distortions under it in the Layers: one above it doesn't bend it.)
    const lensNow = () => engine?.lensKey?.(obj.id) || '';
    const [lens, setLens] = useState(lensNow);
    useTick(() => {
        const h = hiddenNow();
        setHidden((was) => (was === h ? was : h));
        const k = lensNow();
        setLens((was) => (was === k ? was : k));
    });

    useEffect(() => {
        if (!mount) return undefined;
        const read = () => setSize({ w: mount.clientWidth, h: mount.clientHeight });
        read();
        const ro = new ResizeObserver(read);
        ro.observe(mount);
        return () => ro.disconnect();
    }, [mount]);

    if (!mount || !size.w || !size.h || hidden) return null;
    const p = obj.params;
    const { w: W, h: H } = size;
    const box = {
        cx: (p.frameX ?? 0.5) * W,
        cy: (p.frameY ?? 0.85) * H,
        bw: (p.frameW ?? 0.5) * W,
        bh: (p.frameH ?? 0.12) * H,
        rot: p.frameRot || 0,
    };
    const kx = Number.isFinite(p.frameStretchX) ? p.frameStretchX : 1;
    const ky = Number.isFinite(p.frameStretchY) ? p.frameStretchY : 1;
    const warp = Array.isArray(p.frameWarp) && p.frameWarp.length === 4 ? p.frameWarp.map((w) => [+w?.[0] || 0, +w?.[1] || 0]) : [[0, 0], [0, 0], [0, 0], [0, 0]];
    const warped = warp.some((w) => w[0] || w[1]);
    // What it draws: its box stretched.
    const dbw = box.bw * kx;
    const dbh = box.bh * ky;
    const cos = Math.cos(box.rot * D2R);
    const sin = Math.sin(box.rot * D2R);
    // A point in its own (turned) frame, pixels from its middle, onto the frame.
    const onFrame = (lx, ly) => [box.cx + lx * cos - ly * sin, box.cy + lx * sin + ly * cos];
    // A point of the frame where it shows on screen (through the lens).
    const onScreen = ([x, y]) => {
        if (!lens || !engine) return [x, y];
        const q = engine.lensToScreen(x / W, 1 - y / H, obj.id);
        return [q.x * W, (1 - q.y) * H];
    };
    const at = (lx, ly) => onScreen(onFrame(lx, ly));
    // Its corners as drawn: stretched, then warped (in box heights, up the box).
    const cornerLocal = (i) => {
        const [sx, sy] = CORNER_SIDES[i];
        return [sx * (dbw / 2) + warp[i][0] * box.bh, sy * (dbh / 2) - warp[i][1] * box.bh];
    };
    const corners = [0, 1, 2, 3].map((i) => at(...cornerLocal(i)));
    const mid = at(0, 0);
    // How far a screen pixel goes on the frame here (the lens stretches it).
    const e = 2;
    const sx = lens ? Math.max(0.05, Math.hypot(...[0, 1].map((k) => at(e, 0)[k] - at(-e, 0)[k])) / (2 * e)) : 1;
    const sy = lens ? Math.max(0.05, Math.hypot(...[0, 1].map((k) => at(0, e)[k] - at(0, -e)[k])) / (2 * e)) : 1;
    // Bent right out of the picture: nothing of it shows, so nothing to catch clicks.
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    if (Math.max(...xs) < 0 || Math.max(...ys) < 0 || Math.min(...xs) > W || Math.min(...ys) > H) return null;

    const write = (patch) => comp.updateObject(obj.id, (o) => ({ ...o, params: { ...o.params, ...patch } }), false, `frameText:${obj.id}`);

    const start = (kind, ev0, extra = null) => {
        if (ev0.button !== 0) return;
        ev0.preventDefault();
        ev0.stopPropagation();
        // Out of any field, so ⌘C / ⌘V after this copy the text object.
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
        const rect = mount.getBoundingClientRect();
        drag.current = {
            kind, extra, from: { ...box }, kx, ky, warp: warp.map((w) => [...w]), x: ev0.clientX, y: ev0.clientY, rect, sx, sy, mid, corners,
        };
        const move = (ev) => {
            const d = drag.current;
            if (!d) return;
            const f = d.from;
            if (d.kind === 'move') {
                const m = snapMove(d.mid, ev.clientX - d.x, ev.clientY - d.y, W, H, snap, d.corners);
                setGuides(m.g);
                write({ frameX: r5((f.cx + m.dx / d.sx) / W), frameY: r5((f.cy + m.dy / d.sy) / H) });
                return;
            }
            if (d.kind === 'turn') {
                const ax = ev.clientX - (d.rect.left + d.mid[0]);
                const ay = ev.clientY - (d.rect.top + d.mid[1]);
                let rot = Math.atan2(ay, ax) / D2R + 90;
                if (ev.shiftKey) rot = Math.round(rot / 15) * 15;
                rot = ((rot + 540) % 360) - 180;
                write({ frameRot: Math.round(rot * 100) / 100 });
                return;
            }
            // The pointer's move on the frame (through the lens), then in its own (turned) frame.
            const dx = (ev.clientX - d.x) / d.sx;
            const dy = (ev.clientY - d.y) / d.sy;
            const c = Math.cos(f.rot * D2R);
            const s = Math.sin(f.rot * D2R);
            const lx = dx * c + dy * s;
            const ly = -dx * s + dy * c;
            if (d.kind === 'warp') {
                const i = d.extra;
                const next = d.warp.map((w) => [...w]);
                next[i] = [r5(d.warp[i][0] + lx / f.bh), r5(d.warp[i][1] - ly / f.bh)];
                write({ frameWarp: next });
                return;
            }
            // Sizing what is drawn (box or stretch): from the opposite side (alt: about its middle).
            const [hx, hy] = d.extra;
            const both = ev.altKey ? 2 : 1;
            const w0 = f.bw * d.kx;
            const h0 = f.bh * d.ky;
            let bw = hx ? Math.max(4, w0 + hx * lx * both) : w0;
            let bh = hy ? Math.max(4, h0 + hy * ly * both) : h0;
            if (ev.shiftKey && hx && hy) {
                // Its shape kept: the larger stretch wins.
                const k = Math.max(bw / w0, bh / h0);
                bw = w0 * k;
                bh = h0 * k;
            } else if (snap && !lens && Math.abs(((f.rot % 360) + 360) % 360) < 0.01) {
                // Snapped (square to the frame): the side or corner dragged onto the frame's sides and middle lines.
                const k = ev.altKey ? 2 : 1;
                const ex = f.cx + (hx * w0) / 2;
                const ey = f.cy + (hy * h0) / 2;
                const q = snapPoint(ex + (hx * (bw - w0)) / k, ey + (hy * (bh - h0)) / k, W, H, true);
                if (hx && q.g.x != null) bw = Math.max(4, w0 + hx * (q.x - ex) * k);
                if (hy && q.g.y != null) bh = Math.max(4, h0 + hy * (q.y - ey) * k);
                setGuides({ x: hx ? q.g.x : null, y: hy ? q.g.y : null });
            }
            let { cx, cy } = f;
            if (!ev.altKey) {
                // The opposite side stays put.
                const ox = (hx * (bw - w0)) / 2;
                const oy = (hy * (bh - h0)) / 2;
                cx += ox * c - oy * s;
                cy += ox * s + oy * c;
            }
            const place = { frameX: r5(cx / W), frameY: r5(cy / H) };
            if (d.kind === 'stretch') {
                write({ ...place, frameStretchX: r5(Math.max(0.05, d.kx * (bw / w0))), frameStretchY: r5(Math.max(0.05, d.ky * (bh / h0))) });
            } else {
                write({ ...place, frameW: r5(Math.max(4, bw / d.kx) / W), frameH: r5(Math.max(4, bh / d.ky) / H) });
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

    // Which way a handle's arrows point, turned with the box.
    const cursorFor = ([hx, hy]) => {
        const ang = ((((Math.atan2(hy, hx) / D2R) + box.rot) % 180) + 180) % 180;
        return CURSORS[Math.round(ang / 45) % 4];
    };
    const top = at(0, -dbh / 2);
    const knob = at(0, -dbh / 2 - 22);
    const reset = () => {
        write({ frameStretchX: 1, frameStretchY: 1, frameWarp: [[0, 0], [0, 0], [0, 0], [0, 0]] });
        comp.commit();
    };

    return createPortal(
        <div className={styles.ftLayer}>
            <svg width={W} height={H} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
                <polygon
                    points={corners.map((q) => q.join(',')).join(' ')}
                    fill="rgba(0,0,0,0.001)"
                    stroke={COLOR}
                    strokeWidth={1}
                    strokeDasharray="4 3"
                    style={{ pointerEvents: 'all', cursor: 'move' }}
                    onPointerDown={(ev) => {
                        // Only its letters (or its fill) take hold of it: a click in
                        // the empty rest of its box goes through to what is there.
                        if (engine?.shownAt && !engine.shownAt(obj.id, ev.clientX, ev.clientY)) { engine.pick(ev.nativeEvent); return; }
                        start('move', ev);
                    }}
                >
                    <title>{`${obj.name}: drag to move`}</title>
                </polygon>
                {mode !== 'warp' && (
                    <>
                        <line x1={top[0]} y1={top[1]} x2={knob[0]} y2={knob[1]} stroke={COLOR} strokeWidth={1} />
                        <circle cx={knob[0]} cy={knob[1]} r={5} fill={COLOR} stroke="rgba(0,0,0,0.6)" style={{ pointerEvents: 'all', cursor: 'grab' }} onPointerDown={(ev) => start('turn', ev)}>
                            <title>Turn (shift: 15° steps)</title>
                        </circle>
                        {HANDLES.map((side) => {
                            const [x, y] = at((side[0] * dbw) / 2, (side[1] * dbh) / 2);
                            return (
                                <rect
                                    key={side.join()}
                                    x={x - 4}
                                    y={y - 4}
                                    width={8}
                                    height={8}
                                    rx={mode === 'stretch' ? 4 : 1}
                                    fill={mode === 'stretch' ? '#ffb347' : COLOR}
                                    stroke="rgba(0,0,0,0.6)"
                                    style={{ pointerEvents: 'all', cursor: cursorFor(side) }}
                                    onPointerDown={(ev) => start(mode === 'stretch' ? 'stretch' : 'size', ev, side)}
                                />
                            );
                        })}
                    </>
                )}
                {mode === 'warp' && corners.map(([x, y], i) => (
                    <circle
                        // eslint-disable-next-line react/no-array-index-key
                        key={i}
                        cx={x}
                        cy={y}
                        r={6}
                        fill="#ff5fd2"
                        stroke="rgba(0,0,0,0.6)"
                        style={{ pointerEvents: 'all', cursor: 'crosshair' }}
                        onPointerDown={(ev) => start('warp', ev, i)}
                    >
                        <title>Drag this corner</title>
                    </circle>
                ))}
                <SnapGuides guides={guides} W={W} H={H} />
            </svg>
            <div className={styles.seg} style={{ position: 'absolute', left: 8, top: 8, pointerEvents: 'auto' }} role="group" aria-label="Edit">
                {MODES.map(([id, label, tip]) => (
                    <button key={id} type="button" title={tip} className={`${styles.btn} ${mode === id ? styles.btnOn : ''}`} onClick={() => setMode(id)}>
                        {label}
                    </button>
                ))}
                {(warped || kx !== 1 || ky !== 1) && (
                    <button type="button" className={styles.btn} title="Back to its box: no stretch, no warp" onClick={reset}>Reset</button>
                )}
            </div>
        </div>,
        mount,
    );
}
