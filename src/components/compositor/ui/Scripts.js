// Scripts in the sidebar: their rows in the outliner, the inspector that
// edits one (a code editor with Python's colours and completion), and the
// script id field every object, track and controller has (copied to paste
// into a script; renamed, with the scripts that use it changed to match).

import React, {
    useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
    Braces, Copy, Check, Trash2, ArrowUp, ArrowDown,
} from 'lucide-react';
import {
    lex, KEYWORDS, BUILTINS, BUILTIN_DOCS, MATH_NAMES, STR_METHOD_NAMES, repr, lineCol,
} from '../model/script';
import {
    namesOf, scriptName, nameProblem, scriptsNaming, checkScript, membersOf, fstringExprs,
    SCRIPT_GLOBALS, scriptWrote, latinName,
} from '../model/scripts';
import { scriptRun } from '../model/resolve';
import { CONTROLLER_TYPES } from '../model/controllers';
import { OBJECT_TYPES } from '../model/schema';
import { useComp, useTick } from './context';
import styles from '../compositor.module.css';

// ---- Colours ------------------------------------------------------------------------------

/** The token kinds the editor colours, as classes. */
const CLS = {
    kw: styles.cKw,
    const: styles.cConst,
    num: styles.cNum,
    str: styles.cStr,
    comment: styles.cComment,
    op: styles.cOp,
    ref: styles.cRef,
    var: styles.cVar,
    attr: styles.cAttr,
    builtin: styles.cBuiltin,
    global: styles.cBuiltin,
    bad: styles.cBad,
    plain: '',
};

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * `src` cut into coloured pieces: `[{ start, end, cls, color }]` covering
 * all of it. `names` is the project's (namesOf).
 */
function colourise(src, names) {
    const out = [];
    const scan = (text, base) => {
        const toks = lex(text);
        const sig = toks.filter((t) => t.type !== 'ws' && t.type !== 'nl' && t.type !== 'comment' && t.type !== 'cont');
        const nextOf = new Map(sig.map((t, i) => [t, sig[i + 1]]));
        const prevOf = new Map(sig.map((t, i) => [t, sig[i - 1]]));
        toks.forEach((t) => {
            const a = base + t.start;
            const b = base + t.end;
            const push = (cls, color) => out.push({
                start: a, end: b, cls, color,
            });
            switch (t.type) {
                case 'kw': push(t.text === 'True' || t.text === 'False' || t.text === 'None' ? 'const' : 'kw'); break;
                case 'num': push('num'); break;
                case 'comment': push('comment'); break;
                case 'op': push('op'); break;
                case 'err': push('bad'); break;
                case 'str': {
                    // An f-string's expressions in their own colours.
                    const parts = fstringExprs(t.text);
                    let at = 0;
                    parts.forEach(([x, y]) => {
                        if (x > at) out.push({ start: a + at, end: a + x, cls: 'str' });
                        scan(t.text.slice(x, y), a + x);
                        at = y;
                    });
                    if (at < t.text.length) out.push({ start: a + at, end: b, cls: 'str' });
                    break;
                }
                case 'name': {
                    const prev = prevOf.get(t);
                    if (prev && prev.type === 'op' && prev.text === '.') { push('attr'); break; }
                    const hit = names.get(t.text);
                    if (hit) {
                        if (hit.kind === 'variable') push('var');
                        else push('ref', hit.kind === 'controller' ? hit.entity.color : null);
                        break;
                    }
                    if (has(SCRIPT_GLOBALS, t.text)) { push('global'); break; }
                    const next = nextOf.get(t);
                    if (has(BUILTINS, t.text) && (t.text === 'math' || (next && next.text === '('))) { push('builtin'); break; }
                    push('plain');
                    break;
                }
                default: push('plain');
            }
        });
    };
    scan(src, 0);
    return out;
}

/**
 * The editor's lines as React nodes: each line's coloured pieces, wavy
 * underlines where `marks` say ({ at, end, level }), and `hint(line)`
 * (words shown faintly after it).
 */
function renderLines(src, pieces, marks, hint) {
    // Cut points: every piece edge and mark edge.
    const cuts = new Set([0, src.length]);
    pieces.forEach((p) => { cuts.add(p.start); cuts.add(p.end); });
    marks.forEach((m) => { cuts.add(Math.min(m.at, src.length)); cuts.add(Math.min(m.end, src.length)); });
    const pts = Array.from(cuts).sort((x, y) => x - y);
    const pieceAt = (i) => {
        // Pieces are in order; a binary search finds the one holding i.
        let lo = 0;
        let hi = pieces.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (pieces[mid].end <= i) lo = mid + 1;
            else if (pieces[mid].start > i) hi = mid - 1;
            else return pieces[mid];
        }
        return null;
    };
    const lines = [[]];
    for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        if (b <= a) continue;
        const p = pieceAt(a);
        const m = marks.find((x) => x.at <= a && x.end > a);
        const cls = [p ? CLS[p.cls] : '', m ? (m.level === 'error' ? styles.cErr : styles.cWarn) : ''].filter(Boolean).join(' ');
        const style = p?.color ? { color: p.color } : undefined;
        src.slice(a, b).split(/\r?\n/).forEach((text, i) => {
            if (i > 0) lines.push([]);
            if (text) lines[lines.length - 1].push(<span key={`${a}:${i}`} className={cls || undefined} style={style}>{text}</span>);
        });
    }
    return lines.map((l, i) => {
        const h = hint(i);
        return (
            // eslint-disable-next-line react/no-array-index-key
            <div key={i} className={styles.codeLine}>
                {l.length ? l : '​'}
                {h && <span className={styles.codeHint}>{`  ${h}`}</span>}
            </div>
        );
    });
}

// ---- Completion ---------------------------------------------------------------------------

const KW_LIST = Array.from(KEYWORDS);
const FUNCS = new Set(Object.keys(BUILTINS).filter((k) => k !== 'math'));
const MATH_CONSTS = new Set(['pi', 'e', 'tau', 'inf', 'nan']);
const ID_TAIL = /[\p{L}\p{N}_]*$/u;
const RECEIVER = /([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*)\.$/u;

const short = (v) => {
    if (v === undefined) return '';
    const s = typeof v === 'string' ? repr(v) : Array.isArray(v) ? `[${v.length}]` : typeof v === 'object' && v !== null ? '' : repr(v);
    return s.length > 22 ? `${s.slice(0, 21)}…` : s;
};

/** What `kind` of thing a name is, as the completion list says it. */
function entityDetail(hit) {
    const e = hit.entity;
    if (hit.kind === 'object') return OBJECT_TYPES[e.type]?.label || e.type;
    if (hit.kind === 'track') return `${e.kind} track`;
    if (hit.kind === 'controller') return CONTROLLER_TYPES[e.type]?.label || 'controller';
    return e.set === 'text' ? 'text variable' : 'variable';
}

/**
 * What can be typed at `caret` in `src`: `{ from, items }` (the typed part
 * runs from `from` to the caret), or null. `force` lists everything even
 * with nothing typed yet.
 */
function completionsAt(src, caret, project, force) {
    // Not in a comment, nor in a string (an f-string's {…} aside).
    const tok = lex(src).find((t) => t.start < caret && caret <= t.end);
    if (tok && tok.type === 'comment') return null;
    if (tok && (tok.type === 'str' || tok.type === 'err')) {
        const inside = fstringExprs(tok.text).some(([a, b]) => tok.start + a <= caret && caret <= tok.start + b);
        if (!inside) return null;
    }
    const lineStart = src.lastIndexOf('\n', caret - 1) + 1;
    const before = src.slice(lineStart, caret);
    const prefix = ID_TAIL.exec(before)[0];
    const from = caret - prefix.length;
    const head = before.slice(0, before.length - prefix.length);
    const names = namesOf(project);
    let items = [];
    if (head.endsWith('.')) {
        const m = RECEIVER.exec(head);
        const strBefore = /['"]\.$/.test(head);
        const methods = () => STR_METHOD_NAMES.map((k) => ({
            text: k, label: k, detail: 'str method', kind: 'method', call: true,
        }));
        if (strBefore) items = methods();
        else if (m) {
            const parts = m[1].split('.');
            const hit = names.get(parts[0]);
            if (parts[0] === 'math' && parts.length === 1) {
                items = MATH_NAMES.map((k) => ({
                    text: k, label: k, detail: MATH_CONSTS.has(k) ? 'math constant' : 'math function', kind: 'builtin', call: !MATH_CONSTS.has(k),
                }));
            } else if (hit && hit.kind !== 'variable' && parts.length === 1) {
                const [attrs, defs] = membersOf(hit.kind, hit.entity);
                items = [
                    ...Array.from(defs.values()).map((d) => ({
                        text: d.key,
                        label: d.key,
                        detail: `${d.label}${hit.entity.params && d.key in hit.entity.params ? ` · ${short(hit.entity.params[d.key])}` : ''}`,
                        kind: 'param',
                    })),
                    ...Object.entries(attrs).map(([k, doc]) => ({
                        text: k, label: k, detail: doc, kind: 'attr',
                    })),
                ];
            } else if (hit && hit.kind !== 'variable' && parts.length === 2) {
                const d = membersOf(hit.kind, hit.entity)[1].get(parts[1]);
                if ((d && (d.type === 'text' || d.type === 'string' || d.type === 'color')) || ['name', 'id', 'type', 'kind', 'state'].includes(parts[1])) items = methods();
            }
        }
        if (!items.length) return null;
    } else {
        if (!prefix && !force) return null;
        if (/^\d/.test(prefix)) return null;
        // The script's own names: whatever it assigns.
        const locals = new Set();
        const toks = lex(src).filter((t) => t.type !== 'ws' && t.type !== 'comment' && t.type !== 'nl');
        toks.forEach((t, i) => {
            const nx = toks[i + 1];
            if (t.type === 'name' && t.start !== from && nx && nx.type === 'op' && /^(=|[-+*/%]=|\/\/=|\*\*=|,)$/.test(nx.text) && !names.has(t.text)) locals.add(t.text);
        });
        items = [
            ...Array.from(locals).map((k) => ({
                text: k, label: k, detail: 'yours', kind: 'local',
            })),
            // A variable once, by its symbol, found by its spelling too (gam… finds γ_0).
            ...Array.from(names.entries()).filter(([, hit]) => !hit.spelled).map(([k, hit]) => ({
                text: k,
                label: k === hit.entity.id && hit.kind !== 'variable' ? hit.label : k,
                sub: k === hit.entity.id && hit.kind !== 'variable' ? k : (hit.kind === 'variable' && latinName(hit.entity) ? latinName(hit.entity) : ''),
                alias: hit.kind === 'variable' ? latinName(hit.entity) || k : hit.label,
                detail: entityDetail(hit),
                kind: hit.kind === 'variable' ? 'var' : 'ref',
                color: hit.kind === 'controller' ? hit.entity.color : null,
            })),
            ...Object.entries(SCRIPT_GLOBALS).map(([k, doc]) => ({
                text: k, label: k, detail: doc, kind: 'global',
            })),
            ...Object.keys(BUILTINS).map((k) => ({
                text: k, label: k, detail: BUILTIN_DOCS[k] || '', kind: 'builtin', call: FUNCS.has(k),
            })),
            ...KW_LIST.map((k) => ({
                text: k, label: k, detail: 'keyword', kind: 'kw',
            })),
        ];
    }
    const p = prefix.toLowerCase();
    const rank = (it) => {
        const t = it.text.toLowerCase();
        const l = (it.alias || it.label).toLowerCase();
        if (t.startsWith(p)) return 0;
        if (l.startsWith(p)) return 1;
        if (t.includes(p)) return 2;
        if (l.includes(p)) return 3;
        return -1;
    };
    const ranked = items.map((it) => [rank(it), it]).filter(([r]) => r >= 0);
    // Only what's typed already: nothing to offer.
    if (ranked.length === 1 && ranked[0][1].text === prefix) return null;
    // The script's own names and the project's variables first, then the moment, things, built-ins.
    const ORDER = {
        local: 0, var: 1, global: 2, ref: 3, param: 3, attr: 4, builtin: 5, method: 5, kw: 6,
    };
    ranked.sort((x, y) => x[0] - y[0] || (ORDER[x[1].kind] ?? 9) - (ORDER[y[1].kind] ?? 9) || x[1].label.localeCompare(y[1].label));
    if (!ranked.length) return null;
    return { from, items: ranked.slice(0, 200).map(([, it]) => it) };
}

// ---- The editor ---------------------------------------------------------------------------

const LINE_H = 17;
const PAD_Y = 7;
const PAD_X = 8;
const INDENT = '    ';

/** Put `text` in place of a..b, through the browser's editing so ⌘Z undoes it. */
function replaceRange(ta, a, b, text, selA = null, selB = null) {
    ta.focus();
    ta.setSelectionRange(a, b);
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
        ta.setRangeText(text, a, b, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (selA !== null) ta.setSelectionRange(selA, selB ?? selA);
}

/** The lines a selection touches: [start of the first, end of the last]. */
function lineSpan(v, a, b) {
    const s = v.lastIndexOf('\n', a - 1) + 1;
    let e = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b);
    if (e < 0) e = v.length;
    return [s, e];
}

/**
 * A code editor for one script: a textarea over its coloured copy.
 * `marks` underline ({ at, end, level, message }); `hint(line)` is shown
 * faintly after a line.
 */
function CodeEditor({
    value, onChange, onBlur, marks, hint, project, placeholder,
}) {
    const taRef = useRef(null);
    const hlRef = useRef(null);
    const gutRef = useRef(null);
    const [menu, setMenu] = useState(null); // { from, items, sel, x, y }
    const charW = useRef(7);

    const names = namesOf(project);
    const pieces = useMemo(() => colourise(value, names), [value, names]);
    const lines = useMemo(() => renderLines(value, pieces, marks, hint), [value, pieces, marks, hint]);
    const count = value.split('\n').length;
    const badLines = useMemo(() => new Set(marks.map((m) => lineCol(value, m.at).line)), [marks, value]);
    const height = Math.min(520, Math.max(10, count + 1) * LINE_H + PAD_Y * 2 + 8);

    useLayoutEffect(() => {
        const ta = taRef.current;
        if (!ta) return;
        const g = document.createElement('canvas').getContext('2d');
        g.font = getComputedStyle(ta).font;
        charW.current = g.measureText('M'.repeat(50)).width / 50 || 7;
    }, []);

    const sync = () => {
        const ta = taRef.current;
        if (!ta) return;
        if (hlRef.current) hlRef.current.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
        if (gutRef.current) gutRef.current.style.transform = `translateY(${-ta.scrollTop}px)`;
    };
    useLayoutEffect(sync);

    /** Where the caret is on screen, for the completion list. */
    const caretXY = () => {
        const ta = taRef.current;
        const r = ta.getBoundingClientRect();
        const { line, col } = lineCol(ta.value, ta.selectionStart);
        return {
            x: r.left + PAD_X + (col - 1) * charW.current - ta.scrollLeft,
            y: r.top + PAD_Y + line * LINE_H - ta.scrollTop + 2,
        };
    };

    const openMenu = (force) => {
        const ta = taRef.current;
        if (!ta || ta.selectionStart !== ta.selectionEnd) { setMenu(null); return; }
        const c = completionsAt(ta.value, ta.selectionStart, project, force);
        if (!c) { setMenu(null); return; }
        setMenu((m) => ({ ...c, sel: m && m.from === c.from ? Math.min(m.sel, c.items.length - 1) : 0, ...caretXY() }));
    };

    const accept = (it) => {
        const ta = taRef.current;
        if (!ta || !menu) return;
        const caret = ta.selectionStart;
        // A function comes with its brackets, the caret between them.
        const after = ta.value[caret];
        const call = it.call && after !== '(';
        const text = it.text + (call ? '()' : '');
        replaceRange(ta, menu.from, caret, text, menu.from + it.text.length + (call ? 1 : 0));
        setMenu(null);
    };

    const onKeyDown = (e) => {
        const ta = taRef.current;
        const v = ta.value;
        const a = ta.selectionStart;
        const b = ta.selectionEnd;
        const mod = e.metaKey || e.ctrlKey;
        if (menu) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const d = e.key === 'ArrowDown' ? 1 : -1;
                setMenu((m) => ({ ...m, sel: (m.sel + d + m.items.length) % m.items.length }));
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                accept(menu.items[menu.sel]);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setMenu(null);
                return;
            }
        }
        if (e.ctrlKey && (e.key === ' ' || e.code === 'Space')) {
            e.preventDefault();
            openMenu(true);
            return;
        }
        if (mod && e.key === '/') {
            // Comment the lines out, or back in if they all are.
            e.preventDefault();
            const [s, en] = lineSpan(v, a, b);
            const ls = v.slice(s, en).split('\n');
            const all = ls.every((l) => !l.trim() || /^\s*#/.test(l));
            const ind = Math.min(...ls.filter((l) => l.trim()).map((l) => /^ */.exec(l)[0].length), 1e9);
            const out = ls.map((l) => {
                if (!l.trim()) return l;
                if (all) return l.replace(/^(\s*)# ?/, '$1');
                return `${l.slice(0, ind)}# ${l.slice(ind)}`;
            }).join('\n');
            replaceRange(ta, s, en, out, s, s + out.length);
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            const multi = v.slice(a, b).includes('\n');
            if (!e.shiftKey && !multi) {
                const col = a - (v.lastIndexOf('\n', a - 1) + 1);
                replaceRange(ta, a, b, ' '.repeat(4 - (col % 4)));
                return;
            }
            const [s, en] = lineSpan(v, a, b);
            const ls = v.slice(s, en).split('\n');
            const out = ls.map((l) => (e.shiftKey ? l.replace(/^ {1,4}/, '') : (l.trim() ? INDENT + l : l))).join('\n');
            const firstShift = e.shiftKey ? -(/^ {0,4}/.exec(ls[0])[0].length) : (ls[0].trim() ? 4 : 0);
            replaceRange(ta, s, en, out, multi ? s : Math.max(s, a + firstShift), multi ? s + out.length : Math.max(s, a + firstShift));
            return;
        }
        if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
            // The same indent, and one more after a colon.
            e.preventDefault();
            const s = v.lastIndexOf('\n', a - 1) + 1;
            const line = v.slice(s, a);
            let ind = /^ */.exec(line)[0];
            const code = line.replace(/#.*$/, '').trimEnd();
            if (code.endsWith(':')) ind += INDENT;
            else if (/^\s*pass$/.test(code) && ind.length >= 4) ind = ind.slice(4);
            replaceRange(ta, a, b, `\n${ind}`);
            return;
        }
        if (e.key === 'Backspace' && a === b && !mod && !e.altKey) {
            // In an indent, back a whole step.
            const s = v.lastIndexOf('\n', a - 1) + 1;
            const before = v.slice(s, a);
            if (before.length && /^ +$/.test(before)) {
                e.preventDefault();
                const n = before.length % 4 || 4;
                replaceRange(ta, a - n, a, '');
                return;
            }
        }
        if (e.key === 'Escape') ta.blur();
    };

    const onInput = (e) => {
        onChange(e.target.value);
        const ne = e.nativeEvent;
        const data = ne && ne.data;
        if (ne && ne.inputType === 'insertText' && data && /^[\p{L}\p{N}_.]$/u.test(data)) {
            // After the change has landed (the caret is where it'll be).
            requestAnimationFrame(() => openMenu(data === '.'));
        } else if (ne && ne.inputType && ne.inputType.startsWith('delete') && menu) {
            requestAnimationFrame(() => openMenu(false));
        } else setMenu(null);
    };

    // The highlighted item kept in view.
    const listRef = useRef(null);
    useEffect(() => {
        const el = listRef.current?.children[menu?.sel ?? 0];
        if (el) el.scrollIntoView({ block: 'nearest' });
    }, [menu]);

    return (
        <div className={styles.code} style={{ height }}>
            <div className={styles.codeGutter}>
                <div ref={gutRef}>
                    {Array.from({ length: count }, (_, i) => (
                        <div key={i} className={`${styles.codeNum} ${badLines.has(i + 1) ? styles.codeNumBad : ''}`}>{i + 1}</div>
                    ))}
                </div>
            </div>
            <div className={styles.codeBody}>
                <div ref={hlRef} className={styles.codeHl} aria-hidden="true">{lines}</div>
                <textarea
                    ref={taRef}
                    className={styles.codeInput}
                    value={value}
                    placeholder={placeholder}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    wrap="off"
                    onChange={onInput}
                    onKeyDown={onKeyDown}
                    onScroll={() => { sync(); setMenu(null); }}
                    onBlur={() => { setMenu(null); onBlur?.(); }}
                    onMouseDown={() => setMenu(null)}
                />
            </div>
            {menu && createPortal(
                <div
                    className={`${styles.menu} ${styles.complete}`}
                    style={{ left: Math.min(menu.x, window.innerWidth - 290), top: menu.y + 200 > window.innerHeight ? menu.y - LINE_H - 204 : menu.y }}
                    ref={listRef}
                >
                    {menu.items.map((it, i) => (
                        <button
                            key={`${it.kind}:${it.text}`}
                            type="button"
                            className={`${styles.completeItem} ${i === menu.sel ? styles.completeOn : ''}`}
                            onMouseDown={(e) => { e.preventDefault(); accept(it); }}
                            onMouseEnter={() => setMenu((m) => ({ ...m, sel: i }))}
                        >
                            <span className={`${styles.completeKind} ${CLS[{
                                ref: 'ref', var: 'var', param: 'attr', attr: 'attr', method: 'builtin', builtin: 'builtin', global: 'global', kw: 'kw', local: 'plain',
                            }[it.kind]] || ''}`}
                                style={it.color ? { color: it.color } : undefined}
                            >
                                {{
                                    ref: '◆', var: 'θ', param: '•', attr: '·', method: 'ƒ', builtin: 'ƒ', global: '◷', kw: 'k', local: 'x',
                                }[it.kind] || '·'}
                            </span>
                            <span className={styles.completeLabel}>
                                {it.label}
                                {it.sub && <span className={styles.completeSub}>{` ${it.sub}`}</span>}
                            </span>
                            <span className={styles.completeDetail}>{it.detail}</span>
                        </button>
                    ))}
                </div>,
                document.body,
            )}
        </div>
    );
}

// ---- A script in the inspector ---------------------------------------------------------------

/** A run's writes as `name.key = value` lines, the last write to each. */
function writeLines(writes) {
    const last = new Map();
    writes.forEach((w) => last.set(`${w.name}.${w.key}`, w.value));
    return Array.from(last, ([k, v]) => `${k} = ${repr(v)}`);
}

const fmtTime = (t) => {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};

export function ScriptInspector({ script }) {
    const comp = useComp();
    const P = comp.project;
    const scripts = P.scripts || [];
    const index = scripts.findIndex((s) => s.id === script.id);
    const names = namesOf(P);
    const checks = useMemo(() => checkScript(script.src, P), [script.src, P]);
    const syntaxError = checks.find((c) => c.level === 'error');
    // What it does now, and the last error it met while running (kept, with
    // when, until the script changes), from the frames the preview draws.
    const [now, setNow] = useState({ key: '', writes: [] });
    const [runErr, setRunErr] = useState(null);
    useEffect(() => { setRunErr(null); }, [script.src]);
    useTick((t, frame) => {
        if (!frame || frame.project?.scripts?.find((s) => s.id === script.id)?.src !== script.src) return;
        const r = scriptRun(frame).report.get(script.id);
        const lines = r && !r.error ? writeLines(r.writes) : [];
        const err = r?.error && r.error.kind !== 'SyntaxError' && r.error.kind !== 'IndentationError' ? r.error : null;
        const key = `${err ? `${String(err)}@${err.at}` : ''}|${lines.join('\n')}`;
        if (key !== now.key) setNow({ key, writes: lines, err });
        if (err && (!runErr || runErr.msg !== String(err) || runErr.at !== err.at)) {
            setRunErr({
                msg: String(err), at: err.at, end: err.end, t: frame.t,
            });
        }
    });

    const marks = useMemo(() => {
        const m = checks.map((c) => ({ ...c }));
        if (runErr) {
            m.push({
                at: runErr.at, end: runErr.end, level: 'error', message: runErr.msg,
            });
        }
        // A mark on nothing to see (a line's end, the end) underlines the word before it.
        const src = script.src;
        return m.map((x) => {
            let at = Math.min(x.at, src.length);
            let end = Math.min(Math.max(x.end, at + 1), src.length);
            if (at >= src.length || !src.slice(at, end).trim()) {
                let k = at - 1;
                while (k >= 0 && /\s/.test(src[k])) k--;
                if (k < 0) return { ...x, at: 0, end: 0 };
                end = k + 1;
                at = k;
                while (at > 0 && /[\p{L}\p{N}_]/u.test(src[at - 1]) && /[\p{L}\p{N}_]/u.test(src[k])) at--;
            }
            return { ...x, at, end };
        });
    }, [checks, runErr, script.src]);

    // After a line, the names of what it calls by an own id (text_mx…: “mainers”).
    const hint = useMemo(() => {
        const per = script.src.split('\n').map((line) => {
            const seen = [];
            lex(line).forEach((t) => {
                if (t.type !== 'name') return;
                const hit = names.get(t.text);
                if (hit && hit.kind !== 'variable' && t.text === hit.entity.id && !seen.includes(hit.label)) seen.push(hit.label);
            });
            return seen.length ? `‹${seen.join('› ‹')}›` : '';
        });
        return (i) => per[i] || '';
    }, [script.src, names]);

    const setSrc = (src) => comp.updateScript(script.id, (s) => ({ ...s, src }), false, `src:${script.id}`);
    const errorLine = (at) => lineCol(script.src, at).line;

    return (
        <>
            <div className={styles.insHead}>
                <span className={styles.olIcon}><Braces size={13} /></span>
                <input className={styles.insName} value={script.name} onChange={(e) => comp.updateScript(script.id, (s) => ({ ...s, name: e.target.value }), false, `sname:${script.id}`)} onBlur={comp.commit} />
                <span className={styles.insKind}>Script</span>
                <button type="button" aria-pressed={script.on !== false} title={script.on !== false ? 'On: runs every frame (click to turn off)' : 'Off (click to turn on)'} className={`${styles.check} ${script.on !== false ? styles.checkOn : ''}`} onClick={() => comp.updateScript(script.id, (s) => ({ ...s, on: s.on === false }), true)} />
                <button type="button" className={styles.olToggle} title="Run earlier (later scripts win)" disabled={index <= 0} onClick={() => comp.moveScript(script.id, -1)}><ArrowUp size={12} /></button>
                <button type="button" className={styles.olToggle} title="Run later (wins over earlier ones)" disabled={index >= scripts.length - 1} onClick={() => comp.moveScript(script.id, 1)}><ArrowDown size={12} /></button>
                <button type="button" className={styles.olToggle} title="Delete" onClick={() => comp.removeScript(script.id)}><Trash2 size={12} /></button>
            </div>
            <div className={styles.groupBody} style={{ paddingTop: 8 }}>
                <p className={styles.hint}>
                    Python, run every frame after controller links: what it sets wins. Name things by their script id (copy one from the top of its inspector).
                    {' '}
                    <span className={styles.kbd}>⌃Space</span>
                    {' completes, '}
                    <span className={styles.kbd}>⌘/</span>
                    {' comments a line.'}
                </p>
                <CodeEditor
                    value={script.src}
                    onChange={setSrc}
                    onBlur={comp.commit}
                    marks={marks}
                    hint={hint}
                    project={P}
                    placeholder={"if mainers.text == 'and ix3' and time < 3:\n    mainers.text = 'an-'"}
                />
                <div className={styles.codeStatus}>
                    {syntaxError && <div className={styles.codeErr}>{`${syntaxError.message} (line ${errorLine(syntaxError.at)}). It won't run until this is fixed.`}</div>}
                    {!syntaxError && now.err && <div className={styles.codeErr}>{`${String(now.err)} (line ${errorLine(now.err.at)}). Nothing it sets applies on this frame.`}</div>}
                    {!syntaxError && !now.err && runErr && (
                        <div className={styles.codeErrOld}>{`At ${fmtTime(runErr.t)}: ${runErr.msg} (line ${errorLine(runErr.at)})`}</div>
                    )}
                    {checks.filter((c) => c.level === 'warn').slice(0, 4).map((c) => (
                        <div key={`${c.at}:${c.message}`} className={styles.codeWarn}>{`${c.message} (line ${errorLine(c.at)})`}</div>
                    ))}
                    {!syntaxError && script.on === false && <div className={styles.codeDim}>Off: it doesn&apos;t run.</div>}
                    {!syntaxError && script.on !== false && !now.err && (
                        now.writes.length
                            ? (
                                <>
                                    <div className={styles.codeDim}>Sets now:</div>
                                    {now.writes.map((l) => <div key={l} className={styles.codeWrite}>{l}</div>)}
                                </>
                            )
                            : <div className={styles.codeDim}>Sets nothing at this moment.</div>
                    )}
                </div>
                <p className={styles.hint} style={{ marginTop: 10 }}>
                    {'Reads: '}
                    <code>time</code>
                    {', '}
                    <code>frame</code>
                    {', '}
                    <code>fps</code>
                    {', '}
                    <code>beat</code>
                    {', '}
                    <code>bar</code>
                    {', '}
                    <code>bpm</code>
                    {'; any parameter, as it is this frame ('}
                    <code>.text</code>
                    {' with its {{…}} filled in); a track\'s '}
                    <code>.time</code>
                    {' (where its clip is in its media); a controller\'s '}
                    <code>.value</code>
                    {' and '}
                    <code>.state</code>
                    {'; variables by symbol or spelled out ('}
                    <code>γ_0</code>
                    {' or '}
                    <code>gamma_0</code>
                    {', read only). Sets: any parameter of an object or track. Runs top to bottom with the other scripts; if it fails, nothing it set that frame applies.'}
                </p>
            </div>
        </>
    );
}

// ---- A script in the outliner ----------------------------------------------------------------

export function ScriptRow({ s }) {
    const comp = useComp();
    const tagRef = useRef(null);
    const on = comp.selection?.kind === 'script' && comp.selection.id === s.id;
    const broken = useMemo(() => checkScript(s.src, comp.project).some((c) => c.level === 'error'), [s.src, comp.project]);
    useTick((t, frame) => {
        const el = tagRef.current;
        if (!el || !frame) return;
        const r = s.on !== false ? scriptRun(frame).report.get(s.id) : null;
        const text = broken ? 'error' : r?.error ? 'error' : r && r.writes.length ? `sets ${new Set(r.writes.map((w) => `${w.owner}.${w.key}`)).size}` : '';
        if (el.textContent !== text) el.textContent = text;
        el.className = `${styles.olTag} ${text === 'error' ? styles.warn : ''}`;
    });
    return (
        <div className={`${styles.olRow} ${on ? styles.olRowOn : ''}`} style={{ '--depth': 1, opacity: s.on === false ? 0.5 : 1 }} onClick={() => comp.select({ kind: 'script', id: s.id })}>
            <span className={styles.olIcon}><Braces size={12} /></span>
            <span className={styles.olName}>{s.name}</span>
            <span ref={tagRef} className={styles.olTag} />
            <button
                type="button"
                className={`${styles.olToggle} ${s.on !== false ? styles.olToggleOn : ''}`}
                title={s.on !== false ? 'On (click to turn off)' : 'Off (click to turn on)'}
                onClick={(e) => { e.stopPropagation(); comp.updateScript(s.id, (x) => ({ ...x, on: x.on === false }), true); }}
            >
                <span className={styles.olDot} style={{ background: s.on !== false ? 'currentColor' : 'transparent' }} />
            </button>
        </div>
    );
}

// ---- Script ids ---------------------------------------------------------------------------

/**
 * The name scripts call an object, track or controller by (`kind`
 * 'objects' | 'tracks' | 'controllers'): copied with a click, renamed by
 * typing. Renaming one scripts use asks whether to change them too.
 */
export function ScriptIdRow({ kind, entity }) {
    const comp = useComp();
    const name = scriptName(entity);
    const [draft, setDraft] = useState(name);
    const [copied, setCopied] = useState(false);
    const [ask, setAsk] = useState(null); // { from, to, uses }
    useEffect(() => { setDraft(name); }, [name]);
    const target = draft.trim() || entity.id;
    const problem = target !== name ? nameProblem(comp.project, target, entity.id) : null;

    const commitName = () => {
        if (target === name) { setDraft(name); return; }
        if (problem) return;
        const uses = scriptsNaming(comp.project, name);
        if (uses.length) setAsk({ from: name, to: target, uses });
        else comp.setScriptId(kind, entity.id, target);
    };
    const copy = () => {
        const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1200); };
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(name).then(done, () => {});
        else done();
    };
    const finish = (rewrite) => {
        comp.setScriptId(kind, entity.id, ask.to, rewrite ? { from: ask.from, to: ask.to } : null);
        setAsk(null);
    };
    const total = ask ? ask.uses.reduce((n, u) => n + u.count, 0) : 0;

    return (
        <>
            <div className={styles.sidRow}>
                <span className={styles.sidLabel} title="What scripts call this. Unique; clear it to go back to its own id.">Script id</span>
                <input
                    className={`${styles.sidInput} ${problem ? styles.sidBad : ''}`}
                    value={draft}
                    spellCheck={false}
                    onChange={(e) => setDraft(e.target.value.replace(/\s/g, '_'))}
                    onBlur={() => { if (problem) setDraft(name); else commitName(); }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitName(); }
                        if (e.key === 'Escape') { setDraft(name); e.currentTarget.blur(); }
                    }}
                />
                <button type="button" className={styles.olToggle} title={copied ? 'Copied' : `Copy ${name}, to use in a script`} onClick={copy}>
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                </button>
            </div>
            {problem && <p className={`${styles.hint} ${styles.warn}`} style={{ padding: '0 10px', margin: '2px 0 0' }}>{problem}</p>}
            {ask && createPortal(
                <div className={styles.modal} onClick={() => { setAsk(null); setDraft(name); }}>
                    <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
                        <h2 className={styles.dialogTitle}>Change the scripts that use it?</h2>
                        <p className={styles.hint} style={{ color: 'var(--fg)' }}>
                            <code>{ask.from}</code>
                            {` is named ${total === 1 ? 'once' : `${total} times`} in ${ask.uses.map((u) => `“${u.script.name}”`).join(', ')}. Change ${total === 1 ? 'it' : 'them'} to `}
                            <code>{ask.to}</code>
                            {' too?'}
                        </p>
                        <p className={styles.hint}>Left as they are, those scripts won&apos;t find it any more.</p>
                        <div className={styles.wideRow}>
                            <button type="button" className={`${styles.btn} ${styles.btnOn}`} onClick={() => finish(true)}>Rename and change scripts</button>
                            <button type="button" className={styles.btn} onClick={() => finish(false)}>Only rename</button>
                            <button type="button" className={styles.btn} onClick={() => { setAsk(null); setDraft(name); }}>Cancel</button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </>
    );
}

/** A small mark on a parameter a script is setting now (read off the frame the preview drew). */
export function ScriptMark({ owner, param }) {
    const ref = useRef(null);
    useTick((t, frame) => {
        const el = ref.current;
        if (!el) return;
        const on = !!owner && !!frame && scriptWrote(frame, owner, param);
        const d = on ? '' : 'none';
        if (el.style.display !== d) el.style.display = d;
    });
    return <span ref={ref} className={styles.scriptMark} style={{ display: 'none' }} title="A script sets this now: what it sets wins">py</span>;
}
