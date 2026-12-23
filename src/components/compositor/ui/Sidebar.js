// The sidebar: an outliner of everything in the project (media, each
// scene's objects, the effects, the controllers) over an inspector for the
// selection. It sits beside the viewport and pushes it, never over it.

import React, {
    useEffect, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
    Eye, EyeOff, Move3d, Box, Camera, Sun, Sparkles, Activity, Plus, Trash2, Copy,
    ChevronDown, ChevronRight, Spline, PersonStanding, Square, Monitor, AlertTriangle, Clapperboard,
    Circle, Layers, ArrowUp, ArrowDown, Shapes, Frame, Type, LayoutGrid, ArrowDownWideNarrow, ScanSearch,
    SquareFunction, Waypoints, Variable, CircleDot, Orbit, Cuboid, Ghost, Cat,
    SprayCan, Sunrise, Aperture, Rainbow, Wind, Mountain, Tornado, Atom, TreePine, PenLine, GripVertical, Folder, FolderOpen,
    Image as ImageIcon,
    AudioLines, Lightbulb, SunMedium, CloudFog, Grid3x3, Boxes,
} from 'lucide-react';
import { Film, Music } from './icons';
import {
    OBJECT_TYPES, ADDABLE, SHAPE_KINDS, SHAPE_MENU, paramDefs,
} from '../model/schema';
import { CONTROLLER_TYPES } from '../model/controllers';
import { controllerRows } from '../model/controllerGroups';
import { METER_KINDS } from '../engine/meters';
import { useComp, useTick } from './context';
import {
    globalsOf, scopeOf, variableKey, variableLabel, VARIABLE_KINDS,
} from '../model/globals';
import { formatValue } from '../model/expr';
import { unusedScenes } from '../model/project';
import {
    stackOf, TRACKS, is2D, effectTarget,
} from '../model/stack';
import { projectTempo } from '../model/tempo';
import Inspector from './Inspector';
import { ScriptRow } from './Scripts';
import { find } from '../model/find';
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
    light: Lightbulb,
    area: SunMedium,
    fog: CloudFog,
    camera: Camera,
    cloud: Circle,
    curve: Spline,
    equation: SquareFunction,
    spline: Waypoints,
    soundSpline: Orbit,
    manifold: Tornado,
    bulb: Atom,
    fractalTree: TreePine,
    glyph: Grid3x3,
    glyphSwarm: Boxes,
    lines: PenLine,
    splinePoint: CircleDot,
    stage: Box,
    variable: Variable,
    protagonist: PersonStanding,
    sackboy: PersonStanding,
    cat: Cat,
    prop: Shapes,
    model: Box,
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
    // A long menu can be searched, what is inside its entries too.
    const [query, setQuery] = useState('');
    const every = items.flatMap((it) => (it.children ? it.children.map((c) => ({ ...c, tag: it.label })) : [it]));
    const hits = query.trim() ? find(every, query, (it) => `${it.label} ${it.tag || ''}`) : null;
    const [sub, setSub] = useState(null); // { id, top, left | right }
    const close = () => { setAt(null); setSub(null); setQuery(''); };
    // Esc wherever the focus is (in its search box, that clears the search first).
    const isOpen = !!at;
    useEffect(() => {
        if (!isOpen) return undefined;
        const esc = (e) => { if (e.key === 'Escape') { setAt(null); setSub(null); setQuery(''); } };
        window.addEventListener('keydown', esc);
        return () => window.removeEventListener('keydown', esc);
    }, [isOpen]);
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
                    setQuery('');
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
                        {every.length > 8 && (
                            <input
                                className={styles.menuFilter}
                                placeholder="Search…"
                                aria-label={`Search: ${label}`}
                                value={query}
                                autoFocus
                                spellCheck={false}
                                onChange={(e) => { setQuery(e.target.value); setSub(null); }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') { e.stopPropagation(); if (query) setQuery(''); else close(); }
                                    const first = e.key === 'Enter' && hits?.find((it) => !it.disabled);
                                    if (first) { close(); onPick(first.id); }
                                }}
                            />
                        )}
                        {hits && hits.map((it) => (
                            <button key={it.id} type="button" className={styles.menuItem} disabled={it.disabled} title={it.title} onClick={() => { close(); onPick(it.id); }}>
                                <span>{it.label}</span>
                                {it.tag && <span className={styles.menuArrow}>{it.tag}</span>}
                            </button>
                        ))}
                        {hits && !hits.length && <div className={styles.empty}>None match.</div>}
                        {!hits && items.map((it) => (it.children ? (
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

function ObjectRow({
    obj, depth = 1, kids = 0, folded = false, onFold = null, tag = null, grip = false, drop = null, rowProps = {},
}) {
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
            className={`${styles.olRow} ${on ? styles.olRowOn : ''} ${drop === 'above' ? styles.olDropAbove : drop === 'below' ? styles.olDropBelow : ''}`}
            style={{ '--depth': depth }}
            onClick={() => comp.select({ kind: 'object', id: obj.id })}
            {...rowProps}
        >
            {grip && <span className={styles.olGrip}><GripVertical size={11} /></span>}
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
            {tag && <span className={styles.olTag}>{tag}</span>}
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

/**
 * The program's layers (model/stack.js), top first as they are seen: the 2D
 * objects (text, images and visualizers laid over the frame), the effects
 * and the video tracks, in one order, over the 3D picture. Each effect works
 * on everything below it. Dragged to reorder (or ↑ ↓ in the inspector, [ and ]).
 */
function LayersSection({ folds }) {
    const comp = useComp();
    const { project } = comp;
    const [drag, setDrag] = useState(null); // { id, over, where }
    const ids = stackOf(project);
    const byId = new Map(project.objects.map((o) => [o.id, o]));
    const sceneName = new Map(project.scenes.map((sc) => [sc.id, sc.name]));
    const manyScenes = project.scenes.length > 1;
    const tracks = project.tracks.filter((t) => t.kind === 'video');
    const rows = [...ids].reverse();
    const items = useMemo(() => [
        { id: 'frame:text', label: 'Text (2D)' },
        { id: 'frame:image', label: 'Image (2D)' },
        { id: 'frameMeters', label: 'Visualizer (2D)', children: METER_KINDS.map(([k, label]) => ({ id: `frame:meter:${k}`, label })) },
        ...ADDABLE.effect.map((t) => ({ id: t, label: OBJECT_TYPES[t].label })),
    ], []);
    const add = (what) => {
        if (!what.startsWith('frame:')) { comp.addObject(what, null); return; }
        const sc = comp.activeScene();
        if (!sc) { comp.setStatus('Add a take or a stage first: 2D objects belong to a scene'); return; }
        comp.addObject(what, sc);
    };
    // Dragging a row: where it would land, by which half of the row it is over.
    const dnd = (id) => ({
        draggable: true,
        onDragStart: (e) => {
            e.dataTransfer.setData('application/x-compositor-layer', id);
            e.dataTransfer.effectAllowed = 'move';
            setDrag({ id, over: null, where: null });
        },
        onDragOver: (e) => {
            if (!drag || drag.id === id) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const where = e.clientY < r.top + r.height / 2 ? 'above' : 'below';
            if (drag.over !== id || drag.where !== where) setDrag({ ...drag, over: id, where });
        },
        onDrop: (e) => {
            e.preventDefault();
            if (drag && drag.id !== id) comp.restack(drag.id, { ref: id, where: drag.where === 'below' ? 'below' : 'above' });
            setDrag(null);
        },
        onDragEnd: () => setDrag(null),
    });
    const dropAt = (id) => (drag && drag.over === id ? drag.where : null);
    const tagOf = (o) => {
        if (is2D(o)) return `${manyScenes ? `2D · ${sceneName.get(o.sceneId) || ''}` : '2D'}${o.params?.frameBehind ? ' · behind the 3D' : ''}`;
        const target = effectTarget(o);
        if (target !== 'program') return `on ${project.tracks.find((t) => t.id === target)?.name || 'a track'}`;
        return null;
    };
    return (
        <Section
            id="effects"
            folds={folds}
            title="Layers"
            actions={<AddButton label="Add to the layers" items={items} onPick={add} />}
        >
            {rows.map((id) => {
                if (id === TRACKS) {
                    return (
                        <div
                            key={id}
                            className={`${styles.olRow} ${dropAt(id) === 'above' ? styles.olDropAbove : dropAt(id) === 'below' ? styles.olDropBelow : ''}`}
                            style={{ '--depth': 1 }}
                            title="The plain video tracks over the 3D picture (the timeline's, top track in front)"
                            {...dnd(id)}
                        >
                            <span className={styles.olGrip}><GripVertical size={11} /></span>
                            <span className={styles.olIcon}><Film size={12} /></span>
                            <span className={styles.olName}>Video tracks</span>
                            <span className={styles.olTag}>{tracks.map((t) => t.name).join(' ')}</span>
                        </div>
                    );
                }
                const o = byId.get(id);
                if (!o) return null;
                return <ObjectRow key={id} obj={o} tag={tagOf(o)} grip drop={dropAt(id)} rowProps={dnd(id)} />;
            })}
            <div
                className={`${styles.olRow} ${styles.olBase} ${dropAt('@base') ? styles.olDropAbove : ''}`}
                style={{ '--depth': 1 }}
                title="The 3D picture: the footage, the scene and its windows. Everything above is laid over it, in order."
                onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    if (drag.over !== '@base') setDrag({ ...drag, over: '@base', where: 'above' });
                }}
                onDrop={(e) => {
                    e.preventDefault();
                    if (drag) comp.restack(drag.id, { to: 'back' });
                    setDrag(null);
                }}
            >
                <span className={styles.olIcon}><Layers size={12} /></span>
                <span className={styles.olName}>3D picture</span>
                <span className={styles.olTag}>footage, scene</span>
            </div>
            <div className={styles.empty}>Top is in front. Each effect works on everything below it; drag to reorder ([ and ] move the selection).</div>
        </Section>
    );
}

function Outliner() {
    const comp = useComp();
    const { project } = comp;
    const folds = useFolds();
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
            { id: 'file', label: 'Import video, audio or 3D model…' },
            { id: 'stage', label: 'Empty 3D stage' },
            { id: 'modelStage', label: '3D model as its own stage (GLB, FBX, OBJ…)…' },
            { id: 'takes', label: 'Take', children: takesOf('scan'), empty: 'none' },
            { id: 'depthTakes', label: 'Depth take', children: takesOf('depth'), empty: 'none' },
            { id: 'bundled', label: 'Bundled music…' },
            { id: 'pair', label: 'Sample breakdown (a resample and its original)…' },
            { id: 'bundledVideo', label: 'Bundled video…' },
        ];
    }, [comp.takes, project.media]);

    const addItems = useMemo(() => [
        // Shapes by kind: each item adds a Shape that starts as that one.
        ...ADDABLE.placed.flatMap((t) => {
            if (t === 'shape') return SHAPE_MENU.map((k) => ({ id: `shape:${k}`, label: `Shape: ${SHAPE_KINDS.find(([v]) => v === k)[1]}` }));
            // Visualizers by kind, a submenu.
            if (t === 'meter') return [{ id: 'meters', label: 'Visualizer', children: METER_KINDS.map(([k, label]) => ({ id: `meter:${k}`, label })) }];
            if (t === 'model') return [{ id: t, label: '3D model (GLB, FBX, OBJ…)…' }];
            // Clicked in the picture (on a depth take).
            if (t === 'area') return [{ id: t, label: 'Lit area: click a surface\u2026', depth: true }];
            return [{ id: t, label: OBJECT_TYPES[t].label }];
        }),
        { id: 'camera', label: 'Camera' },
        { id: 'camera:solve', label: 'Solve camera', take: true },
        // Only in a scene whose Sun was deleted.
        { id: 'sun', label: 'Sun', sunless: true },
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
                // (Its 2D objects are in the Layers, with the effects they go between.)
                const objs = project.objects.filter((o) => o.sceneId === sc.id && !is2D(o));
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
                            <AddButton label={`Add to ${sc.name}`} items={addItems.filter((it) => (sc.take || !it.take) && (sc.kind === 'depth' || !it.depth) && (!it.sunless || !objs.some((o) => o.type === 'sun')))} onPick={(type) => {
                                    if (type === 'model') comp.pickModel(sc.id);
                                    else if (type === 'area') comp.startSceneFit(sc.id, 'area');
                                    else comp.addObject(type, sc.id);
                                }}
                            />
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

            <LayersSection folds={folds} />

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
                {controllerRows(project).flatMap((row) => {
                    const ctrlRow = (c, depth) => {
                        const on = comp.selection?.kind === 'controller' && comp.selection.id === c.id;
                        return (
                            <div key={c.id} className={`${styles.olRow} ${on ? styles.olRowOn : ''}`} style={{ '--depth': depth }} onClick={() => comp.select({ kind: 'controller', id: c.id })}>
                                <span className={styles.swatch} style={{ background: c.color }} />
                                <span className={styles.olName}>{c.name}</span>
                                <span className={styles.olTag}>{CONTROLLER_TYPES[c.type]?.label}</span>
                                <span className={styles.olIcon}><Activity size={11} /></span>
                            </div>
                        );
                    };
                    if (!row.group) return [ctrlRow(row.ctrl, 1)];
                    const { group, members } = row;
                    const open = comp.controllerGroupOpen(group.id);
                    return [
                        <div key={group.id} className={styles.olRow} style={{ '--depth': 1 }} onClick={() => comp.setControllerGroupOpen(group.id, !open)}>
                            <span className={styles.olIcon}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                            <span className={styles.olName}>{group.name}</span>
                            <span className={styles.olTag}>{members.length}</span>
                            <span className={styles.olIcon}>{open ? <FolderOpen size={11} /> : <Folder size={11} />}</span>
                        </div>,
                        ...(open ? members.map((c) => ctrlRow(c, 2)) : []),
                    ];
                })}
            </Section>

            <Section
                id="scripts"
                folds={folds}
                title="Scripts"
                actions={(
                    <span><button type="button" className={styles.btn} title="Add script" aria-label="Add script" onClick={() => comp.addScript()}><Plus size={13} /></button></span>
                )}
            >
                {!(project.scripts || []).length && <div className={styles.empty}>Python run every frame to override what anything shows: if a text says one thing at some moment, make it say another.</div>}
                {(project.scripts || []).map((s) => <ScriptRow key={s.id} s={s} />)}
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
