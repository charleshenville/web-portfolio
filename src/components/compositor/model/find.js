// Finding things by typing part of their name: the inspector's settings, a
// menu's items. Every word typed has to be somewhere in the text, in any
// order, anywhere in a word ("rough", "soft shad"). When nothing at all does,
// a looser look (`loose`) forgives a slip: a letter wrong, missing, extra or
// swapped, or letters left out ("rougness", "rghns").

/** `text` ready to look in: lower case, its accents off, camelCase apart. */
export const plain = (text) => String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’']/g, '')
    .toLowerCase();

/** What was typed, as its words. */
export const wordsOf = (query) => plain(query).split(/\s+/).filter(Boolean);

/** How many slips apart `a` and `b` are (a swap of neighbours is one), or more than `most`. */
function slips(a, b, most) {
    if (Math.abs(a.length - b.length) > most) return most + 1;
    let two = null;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            const same = a[i - 1] === b[j - 1] ? 0 : 1;
            let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + same);
            if (two && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, two[j - 2] + 1);
            row.push(v);
        }
        two = prev;
        prev = row;
    }
    return prev[b.length];
}

/** Whether typed word `w` could be `word`, or the start of it, with a slip or some letters left out. */
function near(w, word) {
    if (w.length < 3) return false;
    const most = w.length >= 7 ? 2 : 1;
    if (slips(w, word, most) <= most) return true;
    for (let n = w.length - 1; n <= w.length + 1; n++) {
        if (n >= 3 && n < word.length && slips(w, word.slice(0, n), most) <= most) return true;
    }
    // Letters left out: the first kept, the rest in order, and at least half of them there.
    if (w[0] !== word[0] || w.length * 2 < word.length) return false;
    let i = 0;
    for (let j = 0; j < word.length && i < w.length; j++) if (word[j] === w[i]) i++;
    return i === w.length;
}

/** Whether every one of `words` (wordsOf) is in `text`. No words are in anything. */
export function matches(words, text, loose = false) {
    const t = plain(text);
    if (words.every((w) => t.includes(w))) return true;
    if (!loose) return false;
    const parts = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return words.every((w) => t.includes(w) || parts.some((p) => near(w, p)));
}

/** The `items` whose `textOf(item)` matches what was typed; if none does, those that nearly do. */
export function find(items, query, textOf) {
    const words = wordsOf(query);
    if (!words.length) return items;
    const hits = items.filter((it) => matches(words, textOf(it)));
    return hits.length ? hits : items.filter((it) => matches(words, textOf(it), true));
}
