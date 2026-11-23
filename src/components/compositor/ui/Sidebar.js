// The sidebar: an outliner of everything in the project (media, each
// scene's objects, the effects, the controllers) over an inspector for the
// selection. It sits beside the viewport and pushes it, never over it.

import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    Eye, EyeOff, Move3d, Box, Camera, Sun, Sparkles, Activity, Plus, Trash2, Copy,
    ChevronDown, ChevronRight, Spline, PersonStanding, Square, Monitor, AlertTriangle, Clapperboard,
    Circle, Layers, ArrowUp, ArrowDown, Shapes, Frame, Type, LayoutGrid, ArrowDownWideNarrow, ScanSearch,
    SquareFunction, Waypoints, Variable, CircleDot, Orbit, Cuboid, Ghost, Cat,
    SprayCan, Sunrise, Aperture, Rainbow, Wind, Mountain, Tornado, PenLine,
    Image as ImageIcon,
    AudioLines,
} from 'lucide-react';
import { Film, Music } from './icons';
import {
    OBJECT_TYPES, ADDABLE, SHAPE_KINDS, SHAPE_MENU, paramDefs,
} from '../model/schema';
import { CONTROLLER_TYPES } from '../model/controllers';
import { METER_KINDS } from '../engine/meters';
import { useComp, useTick } from './context';
import {
    globalsOf, scopeOf, variableKey, variableLabel, VARIABLE_KINDS,
} from '../model/globals';
import { formatValue } from '../model/expr';
import { unusedScenes } from '../model/project';
import { projectTempo } from '../model/tempo';
import Inspector from './Inspector';
import styles from '../compositor.module.css';

const ICONS = {
    take: Layers,
    footage: Film,
    scanPoints: Circle,
    depthPoints: Circle,
    depthMap: Mountain,
    scanMesh: Box,
    scanWire: Frame,
    sun: Sun,
    camera: Camera,
    cloud: Circle,
    curve: Spline,
    equation: SquareFunction,
    spline: Waypoints,
    soundSpline: Orbit,
    manifold: Tornado,
    lines: PenLine,
    splinePoint: CircleDot,
    stage: Box,
    variable: Variable,
    protagonist: PersonStanding,
    sackboy: PersonStanding,
    cat: Cat,
    prop: Shapes,
    shape: Cuboid,
    window: Square,
    text: Type,
    meter: AudioLines,
    image: ImageIcon,
    glow: Sparkles,
    haze: Sparkles,
    grade: Sparkles,
    grain: SprayCan,
    flare: Sunrise,
    distort: Aperture,
    chromatic: Rainbow,
    motionblur: Wind,
    quadtree: LayoutGrid,
    pixelsort: ArrowDownWideNarrow,
    blobs: ScanSearch,
};

const MEDIA_ICONS = { take: Clapperboard, video: Film, audio: Music, stage: Box };

/**
 * The outliner's folds, open or closed as they were left: kept with the
 * project (see Compositor's outlineOpen), so they survive the sidebar
 * closing, and a save and reopen. `def` is how one shows until toggled.
 */
function useFolds() {
    const comp = useComp();
    const [, redraw] = useState(0);
    const isOpen = (key, def = true) => comp.outlineOpen(key, def);
    const toggle = (key, def = true) => {
        comp.setOutlineOpen(key, !isOpen(key, def));
        redraw((n) => n + 1);
    };
    return { isOpen, toggle };
}

function Section({
    id, title, children, actions, folds, open: def = true,
}) {
    const key = `section:${id}`;
    const open = folds.isOpen(key, def);
    return (
        <>
            <div className={styles.olHead}>
                <button type="button" className={styles.olToggle} onClick={() => folds.toggle(key, def)} aria-label={open ? 'Collapse' : 'Expand'}>
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
                <span className={styles.olName}>{title}</span>
                {actions}
            </div>
            {open && children}
        </>
    );
}

/** A small pop-up list of choices, anchored to the button that opened it. */
/**
 * A + button and its menu. An item with `children` opens them in a menu of
 * their own beside this one (on hover, or a click), so a long family of
 * things (every take) sits under one entry.
 */
function AddButton({ label, items, onPick }) {
    const [at, setAt] = useState(null);
    const [sub, setSub] = useState(null); // { id, top, left | right }
    const close = () => { setAt(null); setSub(null); };
    const openSub = (it, el) => {
        if (!it.children?.length) { setSub(null); return; }
        const r = el.getBoundingClientRect();
        // To the side with room: the menu opens leftwards from the sidebar's button.
        const side = r.left > 240 ? { right: window.innerWidth - r.left + 2 } : { left: r.right + 2 };
        // Its first item level with this one (under its title).
        setSub({ id: it.id, top: Math.max(8, r.top - 29), ...side });
    };
    const open = sub && items.find((it) => it.id === sub.id);
    return (
        <span>
            <button
                type="button"
                className={styles.btn}
                title={label}
                aria-label={label}
                onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setSub(null);
                    setAt(at ? null : { right: window.innerWidth - r.right, top: r.bottom + 2 });
                }}
            >
                <Plus size={13} />
            </button>
            {at && createPortal(
                <>
                    <span style={{ position: 'fixed', inset: 0, zIndex: 199 }} onClick={close} aria-hidden="true" />
                    <div className={styles.menu} style={{ right: at.right, top: at.top, maxHeight: `calc(100vh - ${at.top + 12}px)`, overflowY: 'auto' }}>
                        <div className={styles.menuTitle}>{label}</div>
                        {items.map((it) => (it.children ? (
                            <button
                                key={it.id}
                                type="button"
                                className={`${styles.menuItem} ${sub?.id === it.id ? styles.menuItemOpen : ''}`}
                                disabled={it.disabled || !it.children.length}
                                title={it.children.length ? undefined : it.empty}
                                aria-haspopup="menu"
                                aria-expanded={sub?.id === it.id}
                                onMouseEnter={(e) => openSub(it, e.currentTarget)}
                                onClick={(e) => (sub?.id === it.id ? setSub(null) : openSub(it, e.currentTarget))}
                            >
                                <span>{it.label}</span>
                                <span className={styles.menuArrow}>{it.children.length ? <ChevronRight size={12} /> : it.empty}</span>
                            </button>
                        ) : (
                            <button key={it.id} type="button" className={styles.menuItem} disabled={it.disabled} onMouseEnter={() => setSub(null)} onClick={() => { close(); onPick(it.id); }}>
                                {it.label}
                            </button>
                        )))}
                    </div>
                    {open && (
                        <div
                            className={styles.menu}
                            role="menu"
                            style={{
                                top: sub.top, left: sub.left, right: sub.right, maxHeight: `calc(100vh - ${sub.top + 12}px)`, overflowY: 'auto',
                            }}
                        >
                            <div className={styles.menuTitle}>{open.label}</div>
                            {open.children.map((c) => (
                                <button key={c.id} type="button" className={styles.menuItem} disabled={c.disabled} title={c.title} onClick={() => { close(); onPick(c.id); }}>
                                    <span>{c.label}</span>
                                    {c.tag && <span className={styles.menuArrow}>{c.tag}</span>}
                                </button>
                            ))}
                        </div>
                    )}
                </>,
                document.body,
            )}
        </span>
    );
}

function ObjectRow({ obj, depth = 1, kids = 0, folded = false, onFold = null }) {
    const comp = useComp();
    // An invisible stand-in shape shows as one.
    const Icon = obj.type === 'shape' && obj.params.role === 'occluder' ? Ghost : (ICONS[obj.type] || Box);
    const on = comp.selection?.kind === 'object' && comp.selection.id === obj.id;
    const visible = obj.params.visible !== false;
    const visLinked = !!obj.links?.visible;
    const hasGizmo = !!OBJECT_TYPES[obj.type]?.gizmo && obj.type !== 'scanPoints' && obj.type !== 'depthPoints' && obj.type !== 'sun' && obj.type !== 'window';
    const hasVisible = paramDefs(obj.type).has('visible');
    return (
        <div
            className={`${styles.olRow} ${on ? styles.olRowOn : ''}`}
            style={{ '--depth': depth }}
            onClick={() => comp.select({ kind: 'object', id: obj.id })}
        >
            {kids > 0 && (
                <button
                    type="button"
                    className={styles.olToggle}
                    title={folded ? `Show its ${kids} part${kids === 1 ? '' : 's'}` : 'Fold its parts away'}
                    onClick={(e) => { e.stopPropagation(); onFold?.(); }}
                >
                    {folded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                </button>
            )}
            <span className={styles.olIcon}><Icon size={12} /></span>
            <span className={styles.olName}>{obj.name}</span>
            {kids > 0 && folded && <span className={styles.olTag}>{`+${kids}`}</span>}
            {Object.keys(obj.links || {}).length > 0 && <span className={styles.olTag} title="Has controller links">⌁</span>}
            {hasGizmo && (
                <button
                    type="button"
                    title={obj.gizmo !== false ? 'Gizmo on' : 'Gizmo off'}
                    className={`${styles.olToggle} ${obj.gizmo !== false ? styles.olToggleOn : ''}`}
                    onClick={(e) => { e.stopPropagation(); comp.updateObject(obj.id, (o) => ({ ...o, gizmo: o.gizmo === false })); }}
                >
                    <Move3d size={12} />
                </button>
            )}
            {hasVisible && (
                <button
                    type="button"
                    title={visLinked ? 'Visibility follows a controller' : (visible ? 'Hide' : 'Show')}
                    className={`${styles.olToggle} ${visible ? styles.olToggleOn : ''} ${visLinked ? styles.olLinked : ''}`}
                    onClick={(e) => { e.stopPropagation(); comp.setParam(obj.id, 'visible', !visible, true); }}
                >
                    {visible ? <Eye size={12} /> : <EyeOff size={12} />}
                </button>
            )}
        </div>
    );
}

/** A variable in the outliner, with its value as it is now. */
function VariableRow({ v }) {
    const comp = useComp();
    const ref = useRef(null);
    const on = comp.selection?.kind === 'variable' && comp.selection.id === v.id;
    const key = variableKey(v);
    const dupe = scopeOf(comp.project).dupes.has(v.id);
    useTick((t, frame) => {
        const g = frame && globalsOf(frame);
        if (!ref.current || !g) return;
        if (dupe) ref.current.textContent = 'taken';
        else if (v.set === 'text') {
            const words = String(g.text(key) ?? '');
            ref.current.textContent = words.length > 14 ? `${words.slice(0, 13)}…` : words;
        } else ref.current.textContent = formatValue(g.value(key), v.set === 'int' ? 0 : 3);
    });
    const link = v.set === 'text' ? v.links?.text : v.links?.value;
    const ctrl = link && comp.project.controllers.find((c) => c.id === link.controller);
    return (
        <div className={`${styles.olRow} ${on ? styles.olRowOn : ''}`} style={{ '--depth': 1 }} onClick={() => comp.select({ kind: 'variable', id: v.id })}>
            <span className={styles.olIcon}><Variable size={12} /></span>
            <span className={styles.olName}>{variableLabel(v)}</span>
            {ctrl && <span className={styles.swatch} style={{ background: ctrl.color }} title={`Follows ${ctrl.name}`} />}
            <span ref={ref} className={`${styles.olTag} ${dupe ? styles.warn : ''}`} />
            <span className={styles.olTag}>{v.set === 'text' ? 'T' : v.set === 'int' ? 'ℤ' : 'ℝ'}</span>
        </div>
    );
}

function Outliner() {
    const comp = useComp();
    const { project } = comp;
    const folds = useFolds();
    const effects = project.objects.filter((o) => !o.sceneId);
    const missing = comp.missingMedia;
    // Scenes no clip plays, which can be deleted.
    const unused = unusedScenes(project);
    const unusedIds = new Set(unused.map((sc) => sc.id));

    // Takes by kind, each kind a submenu: scans, and depth takes (footage with depth, no scan).
    const mediaItems = useMemo(() => {
        const inProject = new Set(project.media.filter((m) => m.kind === 'take').map((m) => m.src?.take));
        const takesOf = (kind) => comp.takes.filter((t) => t.kind === kind).map((t) => ({
            id: `take:${t.id}`,
            label: t.label,
            tag: inProject.has(t.id) ? 'added' : null,
            title: inProject.has(t.id) ? 'Already in the project: places another clip of it' : undefined,
        }));
        return [
            { id: 'file', label: 'Import video or audio…' },
            { id: 'stage', label: 'Empty 3D stage' },
            { id: 'takes', label: 'Take', children: takesOf('scan'), empty: 'none' },
            { id: 'depthTakes', label: 'Depth take', children: takesOf('depth'), empty: 'none' },
            { id: 'bundled', label: 'Bundled music…' },
            { id: 'bundledVideo', label: 'Bundled video…' },
        ];
    }, [comp.takes, project.media]);

    const addItems = useMemo(() => [
        // Shapes by kind: each item adds a Shape that starts as that one.
        ...ADDABLE.placed.flatMap((t) => {
            if (t === 'shape') return SHAPE_MENU.map((k) => ({ id: `shape:${k}`, label: `Shape: ${SHAPE_KINDS.find(([v]) => v === k)[1]}` }));
            // Visualizers by kind, a submenu.
            if (t === 'meter') return [{ id: 'meters', label: 'Visualizer', children: METER_KINDS.map(([k, label]) => ({ id: `meter:${k}`, label })) }];
            return [{ id: t, label: OBJECT_TYPES[t].label }];
        }),
        { id: 'camera', label: 'Camera' },
    ], []);

    return (
        <div className={styles.outliner}>
            <div
                className={`${styles.olRow} ${comp.selection?.kind === 'output' ? styles.olRowOn : ''}`}
                style={{ '--depth': 0 }}
                onClick={() => comp.select({ kind: 'output' })}
            >
                <span className={styles.olIcon}><Monitor size={12} /></span>
                <span className={styles.olName}>Output</span>
                <span className={styles.olTag}>{`${project.output.width}×${project.output.height} · ${project.output.fps}fps · ${+projectTempo(project).toFixed(3)} bpm`}</span>
            </div>
            <Section
                id="media"
                folds={folds}
                title="Media"
                actions={(
                    <AddButton
                        label="Add media"
                        items={mediaItems}
                        onPick={comp.addMedia}
                    />
                )}
            >
                {project.media.length === 0 && <div className={styles.empty}>Nothing imported yet.</div>}
                {project.media.map((m) => {
                    const Icon = m.src?.kind === 'depth' ? Mountain : MEDIA_ICONS[m.kind] || Film;
                    const on = comp.selection?.kind === 'media' && comp.selection.id === m.id;
                    return (
                        <div
                            key={m.id}
                            className={`${styles.olRow} ${on ? styles.olRowOn : ''}`}
                            style={{ '--depth': 1 }}
                            draggable
                            onDragStart={(e) => { e.dataTransfer.setData('application/x-compositor-media', m.id); e.dataTransfer.effectAllowed = 'copy'; }}
                            onClick={() => comp.select({ kind: 'media', id: m.id })}
                            onDoubleClick={() => comp.placeMedia(m.id)}
                            title="Drag onto the timeline, or double-click to drop it at the playhead"
                        >
                            <span className={styles.olIcon}><Icon size={12} /></span>
                            <span className={styles.olName}>{m.name}</span>
                            {missing.has(m.id) && <span className={styles.warn} title="File not found. Relocate it."><AlertTriangle size={12} /></span>}
                            <span className={styles.olTag}>{m.kind === 'stage' ? '3D' : Number.isFinite(m.duration) ? `${m.duration.toFixed(1)}s` : ''}</span>
                        </div>
                    );
                })}
            </Section>

            {unused.length > 1 && (
                <div className={styles.olRow} style={{ '--depth': 0 }}>
                    <span className={styles.olName} style={{ color: 'var(--faint)' }}>{`${unused.length} scenes aren't on the timeline`}</span>
                    <button
                        type="button"
                        className={styles.olToggle}
                        title={`Delete them all: ${unused.map((sc) => sc.name).join(', ')}`}
                        onClick={() => comp.removeScenes(unused.map((sc) => sc.id))}
                    >
                        <Trash2 size={12} />
                    </button>
                </div>
            )}
            {project.scenes.map((sc) => {
                const objs = project.objects.filter((o) => o.sceneId === sc.id);
                const isClosed = !folds.isOpen(sc.id);
                const isUnused = unusedIds.has(sc.id);
                return (
                    <React.Fragment key={sc.id}>
                        <div className={styles.olHead}>
                            <button type="button" className={styles.olToggle} onClick={() => folds.toggle(sc.id)} aria-label={isClosed ? 'Expand' : 'Collapse'}>
                                {isClosed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                            </button>
                            <span className={styles.olName}>{sc.name}</span>
                            <span className={styles.olTag}>{`${sc.kind === 'depth' ? 'depth take' : sc.take ? 'take' : 'stage'}${isUnused ? ' · unused' : ''}`}</span>
                            {isUnused && (
                                <button
                                    type="button"
                                    className={styles.olToggle}
                                    title={`Delete ${sc.name}: no clip plays it. Its ${sc.take ? 'take' : 'stage'} leaves the media too, with everything in the scene (undo brings it back).`}
                                    onClick={() => comp.removeScenes([sc.id])}
                                >
                                    <Trash2 size={12} />
                                </button>
                            )}
                            <AddButton label={`Add to ${sc.name}`} items={addItems} onPick={(type) => comp.addObject(type, sc.id)} />
                        </div>
                        {!isClosed && (() => {
                            // Children (a spline's labels) under their parent.
                            const ids = new Set(objs.map((o) => o.id));
                            const kidsOf = (id) => objs.filter((o) => o.parentId === id);
                            return objs.filter((o) => !o.parentId || !ids.has(o.parentId)).flatMap((o) => {
                                const kids = kidsOf(o.id);
                                const folded = !folds.isOpen(o.id);
                                return [
                                    <ObjectRow key={o.id} obj={o} kids={kids.length} folded={folded} onFold={() => folds.toggle(o.id)} />,
                                    ...(folded ? [] : kids.map((k) => <ObjectRow key={k.id} obj={k} depth={2} />)),
                                ];
                            });
                        })()}
                    </React.Fragment>
                );
            })}

            <Section
                id="effects"
                folds={folds}
                title="Effects"
                open={effects.length > 0}
                actions={(
                    <AddButton
                        label="Add effect"
                        items={ADDABLE.effect.map((t) => ({ id: t, label: OBJECT_TYPES[t].label }))}
                        onPick={(type) => comp.addObject(type, null)}
                    />
                )}
            >
                {effects.length === 0 && <div className={styles.empty}>Glow, haze, grade, lens effects, grain and quad trees go here, applied in order.</div>}
                {effects.map((o) => <ObjectRow key={o.id} obj={o} />)}
            </Section>

            <Section
                id="variables"
                folds={folds}
                title="Variables"
                actions={(
                    <AddButton
                        label="Add variable"
                        items={[{ id: 'real', label: 'Real number (ℝ)' }, { id: 'int', label: 'Integer (ℤ)' }, { id: 'text', label: 'Text (shown in text, cut like a Switch)' }]}
                        onPick={(set) => comp.addVariable(null, '', true, VARIABLE_KINDS[set] || {})}
                    />
                )}
            >
                {!(project.variables || []).length && <div className={styles.empty}>Greek letters equations, splines and text can read (θ, ω_1), each a value a controller can drive; or text a Text controller cuts between, shown in any text.</div>}
                {(project.variables || []).map((v) => <VariableRow key={v.id} v={v} />)}
            </Section>

            <Section
                id="controllers"
                folds={folds}
                title="Controllers"
                actions={(
                    <AddButton
                        label="Add controller"
                        items={Object.entries(CONTROLLER_TYPES).map(([id, t]) => ({ id, label: t.label }))}
                        onPick={(type) => { const c = comp.addController(type); comp.select({ kind: 'controller', id: c.id }); }}
                    />
                )}
            >
                {project.controllers.map((c) => {
                    const on = comp.selection?.kind === 'controller' && comp.selection.id === c.id;
                    return (
                        <div key={c.id} className={`${styles.olRow} ${on ? styles.olRowOn : ''}`} style={{ '--depth': 1 }} onClick={() => comp.select({ kind: 'controller', id: c.id })}>
                            <span className={styles.swatch} style={{ background: c.color }} />
                            <span className={styles.olName}>{c.name}</span>
                            <span className={styles.olTag}>{CONTROLLER_TYPES[c.type]?.label}</span>
                            <span className={styles.olIcon}><Activity size={11} /></span>
                        </div>
                    );
                })}
            </Section>
        </div>
    );
}

export default function Sidebar({ open }) {
    return (
        <aside className={`${styles.side} ${open ? '' : styles.sideClosed}`}>
            {open && (
                <>
                    <Outliner />
                    <div className={styles.inspector}>
                        <Inspector />
                    </div>
                </>
            )}
        </aside>
    );
}

export { ICONS, Monitor, Copy, Trash2, ArrowUp, ArrowDown };
