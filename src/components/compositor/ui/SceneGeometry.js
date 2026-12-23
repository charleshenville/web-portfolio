// A depth take's Scene geometry panel (on its Take): fit invisible stand-ins
// to the real scene, for light and shadow to land on. Find the ground fits
// its ground from across the take; Pick a plane / Pick a box turns on picking
// in the view (engine/sceneFitTool.js): a click grows a plane over the
// surface clicked, a drag fits the biggest flat thing in the box. Each fit is
// an ordinary Shape, an invisible stand-in that catches shadows and glow,
// selected as it is made to be adjusted (its gizmo, its Size).

import React, { useEffect, useState } from 'react';
import {
    Footprints, MousePointerClick, Square, Box, SunMedium,
} from 'lucide-react';
import { useComp } from './context';
import styles from '../compositor.module.css';

export default function SceneGeometry({ obj }) {
    const comp = useComp();
    const rig = comp.rig(obj.sceneId);
    const [busy, setBusy] = useState(false);
    const fit = comp.sceneFit;
    const here = fit?.sceneId === obj.sceneId;
    const ready = !!rig?.isDepth && rig.status === 'ready';
    const sun = comp.project.objects.find((o) => o.sceneId === obj.sceneId && o.type === 'sun');
    const noShadows = !sun || sun.params?.shadows === false;
    const fitted = comp.project.objects.filter((o) => o.sceneId === obj.sceneId && o.type === 'shape' && o.params.role === 'occluder').length;

    const ground = async () => {
        setBusy(true);
        try {
            await comp.fitGround(obj.sceneId);
        } finally {
            setBusy(false);
        }
    };
    const toggle = (kind) => (here && fit.kind === kind ? comp.stopSceneFit() : comp.startSceneFit(obj.sceneId, kind));

    return (
        <>
            <div className={styles.wideRow}>
                <button
                    type="button"
                    className={`${styles.btn} ${here && fit.kind === 'area' ? styles.btnOn : ''}`}
                    disabled={!ready}
                    aria-pressed={here && fit.kind === 'area'}
                    title="Click a surface in the picture (a wall, the water, the underside of a bridge) and the scene's light lands on it, followed through the take. Nothing to line up"
                    onClick={() => toggle('area')}
                >
                    <SunMedium size={13} />
                    Light a surface
                </button>
            </div>
            <div className={styles.wideRow}>
                <button
                    type="button"
                    className={styles.btn}
                    disabled={!ready || busy}
                    title="Fit a plane to the take's ground, from points across the whole take: it covers all of the ground the camera saw"
                    onClick={ground}
                >
                    <Footprints size={13} />
                    {busy ? 'Finding the ground…' : 'Find the ground'}
                </button>
                <button
                    type="button"
                    className={`${styles.btn} ${here && fit.kind === 'ground' ? styles.btnOn : ''}`}
                    disabled={!ready || busy}
                    aria-pressed={here && fit.kind === 'ground'}
                    title="Click the ground in the view: the plane there is followed through the whole take. Surer than Find the ground when the camera looked up or down all along, or the ground is a small part of the picture"
                    onClick={() => toggle('ground')}
                >
                    <MousePointerClick size={13} />
                    Click the ground
                </button>
            </div>
            <div className={styles.wideRow}>
                <button
                    type="button"
                    className={`${styles.btn} ${here && fit.kind === 'plane' ? styles.btnOn : ''}`}
                    disabled={!ready}
                    aria-pressed={here && fit.kind === 'plane'}
                    title="Pick planes in the view: click a surface (a wall, a sign, a table, the floor) and a plane grows over it; or drag a box round one"
                    onClick={() => toggle('plane')}
                >
                    <Square size={13} />
                    Pick a plane
                </button>
                <button
                    type="button"
                    className={`${styles.btn} ${here && fit.kind === 'box' ? styles.btnOn : ''}`}
                    disabled={!ready}
                    aria-pressed={here && fit.kind === 'box'}
                    title="Pick boxes in the view: the face you click or drag round, with a block behind it (set its Depth after)"
                    onClick={() => toggle('box')}
                >
                    <Box size={13} />
                    Pick a box
                </button>
            </div>
            {here && fit.kind === 'area' && (
                <p className={styles.hint}>Click a surface in the view. Shift keeps picking; Esc stops.</p>
            )}
            {here && fit.kind === 'ground' && (
                <p className={styles.hint}>Click the ground in the view. Alt-drag orbits; Esc stops.</p>
            )}
            {here && fit.kind !== 'ground' && fit.kind !== 'area' && (
                <p className={styles.hint}>
                    Click a surface in the view, or drag a box round one. It is selected as it&apos;s made, ready to adjust; hold Shift to pick another. Alt-drag orbits; Esc stops.
                </p>
            )}
            {!ready && <p className={styles.hint}>{rig?.status && rig.status !== 'loading' ? `Depth: ${rig.status}` : 'Loading the depth…'}</p>}
            {ready && fitted > 0 && noShadows && (
                <p className={styles.hint}>Shadows land on them when a Sun casts them (Add › Sun, Shadows on the scan); glow, when something emits.</p>
            )}
        </>
    );
}

/** A Lit area's own: how far it has been followed, and picking it again. */
export function LitAreaPanel({ obj }) {
    const comp = useComp();
    const [st, setSt] = useState(null);
    useEffect(() => {
        const look = () => setSt((was) => { const s = comp.adapterStatus?.(obj.id) || null; return JSON.stringify(s) === JSON.stringify(was) ? was : s; });
        look();
        const id = setInterval(look, 400);
        return () => clearInterval(id);
    }, [comp, obj.id]);
    const on = comp.sceneFit?.into === obj.id;
    const say = !st || st.state === 'none' ? 'Loading the depth\u2026'
        : st.state === 'lost' ? 'No surface there: pick it again, on part of it away from its edges.'
            : st.state === 'finding' ? `Following it through the take: ${Math.round(st.done * 100)}%`
                : st.here ? null : 'It isn\u2019t in this frame (out of view, or lost).';
    return (
        <>
            <div className={styles.wideRow}>
                <button type="button" className={`${styles.btn} ${on ? styles.btnOn : ''}`} onClick={() => (on ? comp.stopSceneFit() : comp.startSceneFit(obj.sceneId, 'area', obj.id))}>
                    <SunMedium size={13} />
                    Pick it again
                </button>
            </div>
            {say && <p className={styles.hint}>{say}</p>}
        </>
    );
}
