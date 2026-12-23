// The inspector's search: a box over a panel that, as it is typed in, leaves
// only the settings that match (model/find.js).
//
// It looks at what is on screen rather than at a list of settings, so every
// panel can be searched, the hand-made ones too, with nothing to register: a
// setting is a row (styles.row) with a label (styles.rowLabel). A row matches
// by its label, its group's title, the choices of its menu, and its
// parameter's own name (data-key). A group whose title matches shows whole; a
// button that isn't in a row matches by its words. While searching, groups
// are all open (useFinding) and what doesn't match is hidden (data-hide).

import React, {
    createContext, useCallback, useContext, useLayoutEffect, useEffect, useRef, useState,
} from 'react';
import { Search, X } from 'lucide-react';
import { wordsOf, matches } from '../model/find';
import { ownsKey, overEditor } from './keys';
import styles from '../compositor.module.css';

const FindContext = createContext(null);

/** While a search of the whole panel is on: { leave } (which ends it). Else null. */
export const useFinding = () => useContext(FindContext);

const is = (el, name) => el.classList?.contains(styles[name]);

/** Hide what in `body` doesn't match `words`; returns how much does. */
function mark(body, words, loose) {
    let hits = 0;
    const show = (el, on) => { if (on) el.removeAttribute('data-hide'); else el.setAttribute('data-hide', ''); };
    const showAll = (el) => { show(el, true); el.querySelectorAll('[data-hide]').forEach((x) => show(x, true)); };
    const visit = (el, title) => {
        let on = false;
        if (is(el, 'insHead')) return true;
        if (is(el, 'group')) {
            const own = el.querySelector(`.${styles.groupHead}`)?.textContent || '';
            if (matches(words, own, loose)) { showAll(el); hits++; return true; }
            Array.from(el.children).forEach((c) => { if (!is(c, 'groupHead')) on = visit(c, own) || on; });
        } else if (is(el, 'row')) {
            const label = el.querySelector(`.${styles.rowLabel}`)?.textContent || '';
            const choices = Array.from(el.querySelectorAll('option'), (o) => o.textContent).join(' ');
            on = matches(words, `${title} ${label} ${choices} ${el.dataset.key || ''}`, loose);
            if (on) hits++;
        } else if (el.tagName === 'BUTTON') {
            on = matches(words, `${title} ${el.textContent} ${el.title}`, loose);
            if (on) hits++;
        } else Array.from(el.children).forEach((c) => { on = visit(c, title) || on; });
        show(el, on);
        return on;
    };
    Array.from(body.children).forEach((c) => visit(c, ''));
    return hits;
}

/**
 * `children` under a search box. `whole`: the whole panel's (its groups open
 * while it is on, `/` goes to it), rather than one group's own. `hidden`: the
 * settings that aren't showing just now, { key, label, title, text, by() },
 * which it names when they match, with what would show them (`by`), so a setting that something else has turned off
 * isn't simply missing. `off`: no box and no search, `children` as they are
 * (kept mounted: an editor in there goes on as it was).
 */
export default function Finder({
    children, whole = false, off = false, hidden = [], placeholder = 'Search settings',
}) {
    const [query, setQuery] = useState('');
    const [found, setFound] = useState({ hits: 0, unused: [] });
    const input = useRef(null);
    const body = useRef(null);
    const words = wordsOf(query);
    const on = words.length > 0 && !off;
    const key = words.join(' ');
    const hiddenRef = useRef(hidden);
    hiddenRef.current = hidden;

    useLayoutEffect(() => {
        const el = body.current;
        if (!on || !el) return undefined;
        const list = key.split(' ');
        const run = () => {
            const offOf = (loose) => hiddenRef.current.filter((h) => matches(list, h.text, loose));
            let hits = mark(el, list, false);
            let unused = offOf(false);
            // Only when nothing is spelt that way: what nearly is.
            if (!hits && !unused.length) { hits = mark(el, list, true); unused = offOf(true); }
            setFound((f) => (f.hits === hits && f.unused.map((h) => h.key).join() === unused.map((h) => h.key).join() ? f : { hits, unused }));
        };
        run();
        // What comes or goes while it is on (a setting that shows others, a list that loads).
        const seen = new MutationObserver(run);
        seen.observe(el, { childList: true, subtree: true });
        return () => {
            seen.disconnect();
            el.querySelectorAll('[data-hide]').forEach((x) => x.removeAttribute('data-hide'));
        };
    }, [key, on]);

    useEffect(() => {
        if (!whole) return undefined;
        const press = (e) => {
            if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || ownsKey(e) || overEditor()) return;
            e.preventDefault();
            input.current?.focus();
            input.current?.select();
        };
        window.addEventListener('keydown', press);
        return () => window.removeEventListener('keydown', press);
    }, [whole]);

    const leave = useCallback(() => setQuery(''), []);
    const outer = useFinding();
    const [ctx] = useState(() => ({ leave }));

    return (
        <>
            {!off && (
                <div className={`${styles.finder} ${whole ? styles.finderWhole : ''}`}>
                    <Search size={11} aria-hidden="true" />
                    <input
                        ref={input}
                        value={query}
                        placeholder={placeholder}
                        aria-label={placeholder}
                        title={whole ? 'Part of a setting’s name, its group’s, or a choice in it ( / )' : undefined}
                        spellCheck={false}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key !== 'Escape') return;
                            e.stopPropagation();
                            if (query) setQuery(''); else e.currentTarget.blur();
                        }}
                    />
                    {query && <button type="button" title="Clear (Esc)" aria-label="Clear the search" onClick={() => { setQuery(''); input.current?.focus(); }}><X size={11} /></button>}
                </div>
            )}
            {on && !found.hits && !found.unused.length && <p className={styles.finderNote}>Nothing here matches.</p>}
            <FindContext.Provider value={whole ? (on ? ctx : null) : outer}>
                <div ref={body} className={whole ? styles.finderBody : undefined}>{children}</div>
            </FindContext.Provider>
            {on && found.unused.length > 0 && (
                <div className={styles.finderNote}>
                    <div>Not showing now:</div>
                    {found.unused.slice(0, 8).map((h) => {
                        const by = h.by?.();
                        return (
                            <div key={h.key} className={styles.finderOff}>
                                <span>{h.label}</span>
                                <span className={styles.olTag}>{by ? `${h.title} · needs ${by.label}: ${by.to}` : h.title}</span>
                            </div>
                        );
                    })}
                    {found.unused.length > 8 && <div className={styles.olTag}>{`and ${found.unused.length - 8} more`}</div>}
                </div>
            )}
        </>
    );
}
