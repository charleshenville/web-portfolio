// Whose a key press is. The editor's shortcuts, the fly keys and Roto's are
// all read off the window, so each asks here first:
//
//   ownsKey(e)      it belongs to the control with the focus: anything typed
//                   in a text field, but only the keys that work it for the
//                   rest (a slider's arrows, a list's letters). So having just
//                   dragged a slider doesn't stop Space, ⌘Z or Delete.
//   overEditor()    a dialog or menu is open over the editor: 'dialog' | 'menu'.
//   holdEscape()    Escape is taken for now (a colour being picked): returns
//                   what lets it go. escapeHeld() asks.
//
// Escape, everywhere: closes the menu or dialog that is open, else ends the
// mode that is on (Compositor.js), and nothing more.

import styles from '../compositor.module.css';

// (A made class name can have what a selector can't.)
const sel = (name) => `.${CSS.escape(String(name).split(' ')[0])}`;
const MODAL = sel(styles.modal);
const MENU = `${sel(styles.menu)}, [data-color-picker]`;

const NOT_TEXT = new Set(['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file', 'image']);

/** Is `el` something text is typed in? */
export const isTextField = (el) => !!el && (el.tagName === 'TEXTAREA' || !!el.isContentEditable
    || (el.tagName === 'INPUT' && !NOT_TEXT.has(el.type)));

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

export function ownsKey(e) {
    const el = e.target;
    if (isTextField(el)) return true;
    if (e.metaKey || e.ctrlKey) return false;
    if (el?.tagName === 'SELECT') return ARROWS.has(e.key) || e.key === ' ' || e.key === 'Enter' || /^[a-z0-9]$/i.test(e.key);
    if (el?.tagName !== 'INPUT') return false;
    if (el.type === 'range') return ARROWS.has(e.key);
    if (el.type === 'radio') return ARROWS.has(e.key) || e.key === ' ';
    return e.key === ' ' || e.key === 'Enter';
}

/** The dialog in front, or null. */
export const dialogOver = () => Array.from(document.querySelectorAll(MODAL)).pop() || null;

export const overEditor = () => (dialogOver() ? 'dialog' : document.querySelector(MENU) ? 'menu' : null);

/** Close the dialog in front as a click beside it would (one that is busy, an export, stays). */
export function closeDialog() {
    const d = dialogOver();
    if (!d) return;
    d.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    if (d.isConnected) d.click();
}

let held = 0;
export function holdEscape() {
    held++;
    let mine = true;
    return () => { if (mine) { mine = false; held--; } };
}
export const escapeHeld = () => held > 0;

/**
 * A list, checkbox or radio changed with the mouse gives the focus back, so
 * the next key is the editor's again. (Reached by keyboard, it keeps it.)
 * Returns what stops it.
 */
export function releaseAfterMouse() {
    let mouse = false;
    const down = () => { mouse = true; };
    const key = () => { mouse = false; };
    const change = (e) => {
        const el = e.target;
        if (!mouse || !(el?.tagName === 'SELECT' || (el?.tagName === 'INPUT' && ['checkbox', 'radio', 'color'].includes(el.type)))) return;
        setTimeout(() => { if (document.activeElement === el) el.blur(); }, 0);
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('change', change, true);
    return () => {
        window.removeEventListener('pointerdown', down, true);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('change', change, true);
    };
}
