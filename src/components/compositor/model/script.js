// Scripts: a small Python, run every frame to override what's shown. Pure:
// no three.js, no React, no project. What the names mean (objects, time…)
// comes from a host (model/scripts.js), so the preview, the inspector and an
// export run the same thing.
//
// The language is Python's, cut down to what a frame needs:
//
//   statements   x = …, a.b = …, x += … (-= *= /= //= %= **=), a, b = …,
//                if / elif / else (indented, or on the same line), pass,
//                several on one line with ;
//   values       numbers, 'strings' "strings" '''long''', f'…{x:.2f}…',
//                True False None, [lists], (tuples)
//   operators    + - * / // % **, == != < <= > >= (chained), in, not in,
//                is, is not, and or not, a if c else b
//   indexing     s[0], s[-1], s[1:3], s[::-1]
//   builtins     len str int float bool round abs min max sum any all
//                clamp(x, lo, hi) lerp(a, b, u), and math (math.sin, math.pi…)
//   methods      on text: lower upper strip lstrip rstrip startswith endswith
//                replace split join find count title capitalize zfill;
//                on lists: index count append
//
// No loops, functions, classes or imports: a script runs top to bottom once
// a frame, so it can't hang one. Errors read as Python's do
// (NameError: name 'x' is not defined), with where they are in the source.

// ---- Tokens ------------------------------------------------------------------------

/** Keywords scripts understand. */
export const KEYWORDS = new Set(['if', 'elif', 'else', 'and', 'or', 'not', 'in', 'is', 'pass', 'True', 'False', 'None']);
/** Python keywords scripts don't have, refused by name rather than as a mystery. */
const UNSUPPORTED = new Set([
    'for', 'while', 'def', 'class', 'import', 'from', 'return', 'lambda', 'with', 'try', 'except',
    'finally', 'raise', 'global', 'nonlocal', 'del', 'yield', 'assert', 'break', 'continue', 'as', 'async', 'await',
]);

const OPS = [
    '**=', '//=', '>>=', '<<=', '!=', '==', '<=', '>=', '**', '//', '+=', '-=', '*=', '/=', '%=', '->', '<<', '>>',
    '+', '-', '*', '/', '%', '<', '>', '=', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '@', '&', '|', '^', '~',
];
const ID_START = /[\p{L}_]/u;
const ID_REST = /[\p{L}\p{N}_]/u;
const NUM_RE = /(?:0[xX][0-9a-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/y;

/** Whether `s` is a name a script can use (and isn't a keyword). */
export const isIdentifier = (s) => typeof s === 'string' && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s)
    && !KEYWORDS.has(s) && !UNSUPPORTED.has(s);

/**
 * `src` as tokens that cover every character of it, in order, so the editor
 * can colour it and the parser can read it. Each is
 * `{ type, text, start, end }`, type one of name kw num str op comment ws nl
 * cont (a \ ending a line) err (an unfinished string, a stray character).
 */
export function lex(src) {
    const out = [];
    let i = 0;
    const n = src.length;
    const push = (type, start, end) => out.push({
        type, text: src.slice(start, end), start, end,
    });
    while (i < n) {
        const c = src[i];
        if (c === '\n' || c === '\r') {
            const j = c === '\r' && src[i + 1] === '\n' ? i + 2 : i + 1;
            push('nl', i, j);
            i = j;
            continue;
        }
        if (c === ' ' || c === '\t' || c === '\f') {
            let j = i + 1;
            while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\f')) j++;
            push('ws', i, j);
            i = j;
            continue;
        }
        if (c === '#') {
            let j = i;
            while (j < n && src[j] !== '\n' && src[j] !== '\r') j++;
            push('comment', i, j);
            i = j;
            continue;
        }
        if (c === '\\' && (src[i + 1] === '\n' || src[i + 1] === '\r')) {
            const j = src[i + 1] === '\r' && src[i + 2] === '\n' ? i + 3 : i + 2;
            push('cont', i, j);
            i = j;
            continue;
        }
        // Strings, with an optional prefix (f, r, b, u, and pairs of them).
        const pre = /^([rRbBuUfF]{1,2})?(['"])/.exec(src.slice(i, i + 4));
        if (pre && (!pre[1] || /^(?:[rRuUbBfF]|[fF][rR]|[rR][fF]|[bB][rR]|[rR][bB])$/.test(pre[1]))) {
            const q = pre[2];
            const start = i;
            let j = i + (pre[1] ? pre[1].length : 0);
            const triple = src.startsWith(q.repeat(3), j);
            const close = triple ? q.repeat(3) : q;
            j += close.length;
            let done = false;
            while (j < n) {
                if (src[j] === '\\') { j += 2; continue; }
                if (!triple && (src[j] === '\n' || src[j] === '\r')) break;
                if (src.startsWith(close, j)) { j += close.length; done = true; break; }
                j++;
            }
            push(done ? 'str' : 'err', start, Math.min(j, n));
            i = Math.min(j, n);
            continue;
        }
        if (ID_START.test(c)) {
            let j = i + 1;
            while (j < n && ID_REST.test(src[j])) j++;
            const word = src.slice(i, j);
            push(KEYWORDS.has(word) || UNSUPPORTED.has(word) ? 'kw' : 'name', i, j);
            i = j;
            continue;
        }
        if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
            NUM_RE.lastIndex = i;
            const m = NUM_RE.exec(src);
            const j = m ? i + m[0].length : i + 1;
            push('num', i, j);
            i = j;
            continue;
        }
        let op = null;
        for (let k = 0; k < OPS.length && !op; k++) if (src.startsWith(OPS[k], i)) op = OPS[k];
        if (op) {
            push('op', i, i + op.length);
            i += op.length;
            continue;
        }
        push('err', i, i + 1);
        i++;
    }
    return out;
}

// ---- Errors ------------------------------------------------------------------------

/** An error in a script: `kind` as Python names it, `at`…`end` where in the source. */
export class ScriptError extends Error {
    constructor(kind, message, at = 0, end = at + 1) {
        super(message);
        this.kind = kind;
        this.at = at;
        this.end = Math.max(end, at + 1);
    }

    toString() { return `${this.kind}: ${this.message}`; }
}

const syntax = (msg, tok) => new ScriptError('SyntaxError', msg, tok ? tok.start : 0, tok ? tok.end : 1);

// ---- Lines -------------------------------------------------------------------------

/**
 * The logical lines of a script: its tokens (no spaces, comments or line
 * ends), grouped as Python does, with a line carried on inside brackets or
 * after a \, and each line's indent.
 */
function logicalLines(src, tokens) {
    const lines = [];
    let cur = null;
    let depth = 0;
    let lineStart = 0;
    const open = [];
    tokens.forEach((tok) => {
        if (tok.type === 'nl') {
            if (depth === 0 && cur) { lines.push(cur); cur = null; }
            lineStart = tok.end;
            return;
        }
        if (tok.type === 'ws' || tok.type === 'comment' || tok.type === 'cont') return;
        if (tok.type === 'err') {
            throw syntax(/^[rRbBuUfF]{0,2}['"]/.test(tok.text) ? 'unterminated string' : `invalid character '${tok.text}'`, tok);
        }
        if (!cur) {
            // Its indent: tabs to the next multiple of 8, as Python counts them.
            let col = 0;
            for (let k = lineStart; k < tok.start; k++) col = src[k] === '\t' ? (Math.floor(col / 8) + 1) * 8 : col + 1;
            cur = { indent: col, tokens: [], start: tok.start };
        }
        if (tok.type === 'op' && '([{'.includes(tok.text)) { depth++; open.push(tok); }
        if (tok.type === 'op' && ')]}'.includes(tok.text)) {
            if (!depth) throw syntax(`unmatched '${tok.text}'`, tok);
            depth--;
            open.pop();
        }
        cur.tokens.push(tok);
    });
    if (depth) throw syntax(`'${open[open.length - 1].text}' was never closed`, open[open.length - 1]);
    if (cur) lines.push(cur);
    return lines;
}

// ---- Expressions -------------------------------------------------------------------

/** A cursor over one statement's tokens. */
class Cursor {
    constructor(tokens, endPos) {
        this.t = tokens;
        this.i = 0;
        this.endPos = endPos;
    }

    peek(k = 0) { return this.t[this.i + k]; }

    next() { return this.t[this.i++]; }

    done() { return this.i >= this.t.length; }

    is(text, k = 0) {
        const tok = this.t[this.i + k];
        return !!tok && (tok.type === 'op' || tok.type === 'kw') && tok.text === text;
    }

    eat(text) {
        if (this.is(text)) return this.next();
        return null;
    }

    expect(text, what) {
        const tok = this.peek();
        if (this.is(text)) return this.next();
        throw syntax(what || (tok ? `expected '${text}', not '${tok.text}'` : `expected '${text}'`), tok || this.endTok());
    }

    endTok() {
        const last = this.t[this.t.length - 1];
        return last ? { start: last.end, end: last.end + 1 } : { start: this.endPos, end: this.endPos + 1 };
    }
}

const ESC = {
    n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v',
};

/** A string token's prefix, quote length and body. */
function stringParts(text) {
    const m = /^([rRbBuUfF]*)/.exec(text);
    const prefix = m[1].toLowerCase();
    const rest = text.slice(m[1].length);
    const ql = rest.startsWith(rest[0].repeat(3)) && rest.length >= 6 ? 3 : 1;
    return { prefix, body: rest.slice(ql, rest.length - ql), offset: m[1].length + ql };
}

function unescape(s, raw) {
    if (raw) return s;
    return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|\n|.)/g, (all, e) => {
        if (e[0] === 'x' || e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16));
        if (e === '\n') return '';
        return ESC[e] ?? all;
    });
}

function parseNumber(tok) {
    const s = tok.text.replace(/_/g, '');
    const v = /^0[xX]/.test(s) ? parseInt(s.slice(2), 16) : Number(s);
    if (!Number.isFinite(v)) throw syntax(`invalid number '${tok.text}'`, tok);
    return { k: 'num', v, at: tok.start, end: tok.end };
}

/** An f-string's parts: text, and expressions with their format. */
function parseFString(tok, src) {
    const { prefix, body, offset } = stringParts(tok.text);
    const raw = prefix.includes('r');
    const base = tok.start + offset;
    const parts = [];
    let text = '';
    let i = 0;
    while (i < body.length) {
        const c = body[i];
        if (c === '{' && body[i + 1] === '{') { text += '{'; i += 2; continue; }
        if (c === '}' && body[i + 1] === '}') { text += '}'; i += 2; continue; }
        if (c === '}') throw syntax("f-string: single '}' is not allowed", { start: base + i, end: base + i + 1 });
        if (c !== '{') {
            let j = i;
            while (j < body.length && body[j] !== '{' && body[j] !== '}') j++;
            text += unescape(body.slice(i, j), raw);
            i = j;
            continue;
        }
        if (text) { parts.push(text); text = ''; }
        // The expression runs to the } (or a top-level : or !) that closes it.
        let j = i + 1;
        let depth = 0;
        let quote = null;
        let split = -1;
        let conv = null;
        for (; j < body.length; j++) {
            const d = body[j];
            if (quote) { if (d === quote) quote = null; continue; }
            if (d === '"' || d === "'") { quote = d; continue; }
            if ('([{'.includes(d)) depth++;
            else if (')]'.includes(d)) depth--;
            else if (d === '}') { if (depth === 0) break; depth--; } else if (depth === 0 && split < 0 && d === '!' && body[j + 1] !== '=') {
                conv = body[j + 1];
                split = j;
                j += 1;
            } else if (depth === 0 && split < 0 && d === ':') split = j;
        }
        if (j >= body.length) throw syntax("f-string: expecting '}'", { start: base + i, end: base + i + 1 });
        const exprEnd = split >= 0 ? split : j;
        let spec = '';
        if (split >= 0) {
            const colon = body.indexOf(':', split);
            spec = colon >= 0 && colon < j ? body.slice(colon + 1, j) : '';
        }
        const exprSrc = body.slice(i + 1, exprEnd);
        if (!exprSrc.trim()) throw syntax('f-string: empty expression not allowed', { start: base + i, end: base + j + 1 });
        // Parsed where it sits, so its errors point into the string.
        const at = base + i + 1;
        const padded = ' '.repeat(at) + exprSrc;
        const toks = lex(padded).filter((t) => t.type !== 'ws' && t.type !== 'nl' && t.type !== 'comment');
        const bad = toks.find((t) => t.type === 'err');
        if (bad) throw syntax(`invalid syntax in f-string`, bad);
        const cur = new Cursor(toks, at + exprSrc.length);
        // eslint-disable-next-line no-use-before-define
        const expr = parseExpr(cur, src);
        if (!cur.done()) throw syntax('f-string: invalid syntax', cur.peek());
        parts.push({ expr, spec, conv });
        i = j + 1;
    }
    if (text) parts.push(text);
    return { k: 'fstr', parts, at: tok.start, end: tok.end };
}

function parseAtom(c, src) {
    const tok = c.peek();
    if (!tok) throw syntax('unexpected end of line', c.endTok());
    if (tok.type === 'num') { c.next(); return parseNumber(tok); }
    if (tok.type === 'str') {
        // Adjacent strings join, as in Python.
        const parts = [];
        while (c.peek()?.type === 'str') {
            const t = c.next();
            const { prefix, body } = stringParts(t.text);
            if (prefix.includes('b')) throw syntax('bytes are not supported', t);
            parts.push(prefix.includes('f') ? parseFString(t, src) : { k: 'str', v: unescape(body, prefix.includes('r')), at: t.start, end: t.end });
        }
        if (parts.length === 1) return parts[0];
        if (parts.every((p) => p.k === 'str')) return { k: 'str', v: parts.map((p) => p.v).join(''), at: parts[0].at, end: parts[parts.length - 1].end };
        return { k: 'fstr', parts: parts.flatMap((p) => (p.k === 'str' ? [p.v] : p.parts)), at: parts[0].at, end: parts[parts.length - 1].end };
    }
    if (tok.type === 'name') { c.next(); return { k: 'name', id: tok.text, at: tok.start, end: tok.end }; }
    if (tok.type === 'kw') {
        if (tok.text === 'True' || tok.text === 'False' || tok.text === 'None') {
            c.next();
            return { k: 'const', v: tok.text === 'None' ? null : tok.text === 'True', at: tok.start, end: tok.end };
        }
        if (UNSUPPORTED.has(tok.text)) throw syntax(`'${tok.text}' isn't supported in scripts`, tok);
        throw syntax(`invalid syntax: unexpected '${tok.text}'`, tok);
    }
    if (c.is('(')) {
        c.next();
        if (c.is(')')) { const e = c.next(); return { k: 'tuple', items: [], at: tok.start, end: e.end }; }
        const first = parseExpr(c, src);
        if (c.is(')')) { const e = c.next(); return { ...first, paren: true, pAt: tok.start, pEnd: e.end }; }
        const items = [first];
        while (c.eat(',')) {
            if (c.is(')')) break;
            items.push(parseExpr(c, src));
        }
        const e = c.expect(')');
        return { k: 'tuple', items, at: tok.start, end: e.end };
    }
    if (c.is('[')) {
        c.next();
        const items = [];
        while (!c.is(']')) {
            items.push(parseExpr(c, src));
            if (!c.eat(',')) break;
        }
        const e = c.expect(']');
        return { k: 'list', items, at: tok.start, end: e.end };
    }
    if (c.is('{')) throw syntax("dicts and sets aren't supported in scripts", tok);
    throw syntax(`invalid syntax: unexpected '${tok.text}'`, tok);
}

function parseSubscript(c, src) {
    // A slice (lo:hi:step, any part left out) or one index.
    const part = () => (c.is(':') || c.is(']') ? null : parseExpr(c, src));
    const at = c.peek()?.start;
    const lo = part();
    if (!c.is(':')) return lo;
    c.next();
    const hi = part();
    let step = null;
    if (c.eat(':')) step = part();
    return {
        k: 'slice', lo, hi, step, at, end: c.peek()?.start ?? at,
    };
}

function parsePrimary(c, src) {
    let x = parseAtom(c, src);
    for (;;) {
        if (c.is('.')) {
            c.next();
            const name = c.next();
            if (!name || (name.type !== 'name' && name.type !== 'kw')) throw syntax('expected a name after .', name || c.endTok());
            x = {
                k: 'attr', obj: x, name: name.text, at: x.at, end: name.end, nameAt: name.start,
            };
        } else if (c.is('[')) {
            c.next();
            const idx = parseSubscript(c, src);
            const e = c.expect(']');
            x = {
                k: 'index', obj: x, idx, at: x.at, end: e.end,
            };
        } else if (c.is('(')) {
            c.next();
            const args = [];
            while (!c.is(')')) {
                if (c.peek()?.type === 'name' && c.is('=', 1)) throw syntax("keyword arguments aren't supported in scripts", c.peek());
                if (c.is('*') || c.is('**')) throw syntax("* arguments aren't supported in scripts", c.peek());
                args.push(parseExpr(c, src));
                if (!c.eat(',')) break;
            }
            const e = c.expect(')');
            x = {
                k: 'call', fn: x, args, at: x.at, end: e.end,
            };
        } else return x;
    }
}

function parsePower(c, src) {
    const x = parsePrimary(c, src);
    if (c.is('**')) {
        c.next();
        // eslint-disable-next-line no-use-before-define
        const y = parseFactor(c, src);
        return {
            k: 'bin', op: '**', a: x, b: y, at: x.at, end: y.end,
        };
    }
    return x;
}

function parseFactor(c, src) {
    const tok = c.peek();
    if (c.is('-') || c.is('+') || c.is('~')) {
        c.next();
        if (tok.text === '~') throw syntax("'~' isn't supported in scripts", tok);
        const x = parseFactor(c, src);
        return {
            k: 'un', op: tok.text, x, at: tok.start, end: x.end,
        };
    }
    return parsePower(c, src);
}

function parseBinary(c, src, ops, sub) {
    let a = sub(c, src);
    for (;;) {
        const tok = c.peek();
        if (!tok || tok.type !== 'op' || !ops.includes(tok.text)) return a;
        c.next();
        const b = sub(c, src);
        a = {
            k: 'bin', op: tok.text, a, b, at: a.at, end: b.end, opAt: tok.start,
        };
    }
}

const parseTerm = (c, src) => parseBinary(c, src, ['*', '/', '//', '%', '@'], parseFactor);
const parseArith = (c, src) => parseBinary(c, src, ['+', '-'], parseTerm);
const BITWISE = ['|', '&', '^', '<<', '>>'];

function parseComparison(c, src) {
    const first = parseArith(c, src);
    const ops = [];
    const xs = [first];
    for (;;) {
        const tok = c.peek();
        if (!tok) break;
        let op = null;
        if (tok.type === 'op' && ['<', '>', '==', '!=', '<=', '>='].includes(tok.text)) { c.next(); op = tok.text; } else if (c.is('in')) { c.next(); op = 'in'; } else if (c.is('not') && c.is('in', 1)) { c.next(); c.next(); op = 'not in'; } else if (c.is('is')) {
            c.next();
            op = c.eat('not') ? 'is not' : 'is';
        } else if (tok.type === 'op' && BITWISE.includes(tok.text)) throw syntax(`'${tok.text}' isn't supported in scripts`, tok);
        if (!op) break;
        ops.push({ op, at: tok.start });
        xs.push(parseArith(c, src));
    }
    if (!ops.length) return first;
    return {
        k: 'cmp', ops, xs, at: first.at, end: xs[xs.length - 1].end,
    };
}

function parseNot(c, src) {
    const tok = c.peek();
    if (c.is('not')) {
        c.next();
        const x = parseNot(c, src);
        return {
            k: 'not', x, at: tok.start, end: x.end,
        };
    }
    return parseComparison(c, src);
}

function parseLogic(c, src, word, sub) {
    let a = sub(c, src);
    while (c.is(word)) {
        c.next();
        const b = sub(c, src);
        a = {
            k: 'logic', op: word, a, b, at: a.at, end: b.end,
        };
    }
    return a;
}

/** One expression (a if c else b at its loosest). */
function parseExpr(c, src) {
    const andTest = (cc, s) => parseLogic(cc, s, 'and', parseNot);
    const a = parseLogic(c, src, 'or', andTest);
    if (c.is('if')) {
        c.next();
        const cond = parseLogic(c, src, 'or', andTest);
        c.expect('else', "expected 'else' after if-expression");
        const b = parseExpr(c, src);
        return {
            k: 'ifexp', cond, a, b, at: a.at, end: b.end,
        };
    }
    return a;
}

/** Expressions separated by commas: one, or a tuple. */
function parseExprList(c, src) {
    const first = parseExpr(c, src);
    if (!c.is(',')) return first;
    const items = [first];
    while (c.eat(',')) {
        if (c.done() || c.is('=') || c.is(';')) break;
        items.push(parseExpr(c, src));
    }
    return {
        k: 'tuple', items, at: first.at, end: items[items.length - 1].end,
    };
}

// ---- Statements --------------------------------------------------------------------

const AUG = ['+=', '-=', '*=', '/=', '//=', '%=', '**='];

function checkTarget(t) {
    if (t.k === 'name' || t.k === 'attr' || t.k === 'index') return;
    if (t.k === 'tuple' || t.k === 'list') { t.items.forEach(checkTarget); return; }
    const what = { call: 'a function call', num: 'a number', str: 'a string', const: 'a constant' }[t.k] || 'an expression';
    throw new ScriptError('SyntaxError', `cannot assign to ${what}`, t.at, t.end);
}

/** A simple statement (an assignment, an expression, pass) from `c`. */
function parseSimple(c, src) {
    const tok = c.peek();
    if (c.is('pass')) { c.next(); return { k: 'pass', at: tok.start, end: tok.end }; }
    if (tok.type === 'kw' && ['if', 'elif', 'else'].includes(tok.text)) throw syntax('invalid syntax', tok);
    if (tok.type === 'kw' && UNSUPPORTED.has(tok.text)) throw syntax(`'${tok.text}' isn't supported in scripts`, tok);
    const first = parseExprList(c, src);
    const aug = c.peek();
    if (aug && aug.type === 'op' && AUG.includes(aug.text)) {
        c.next();
        if (first.k !== 'name' && first.k !== 'attr' && first.k !== 'index') checkTarget({ ...first, k: 'call' });
        const value = parseExprList(c, src);
        return {
            k: 'aug', op: aug.text.slice(0, -1), target: first, value, at: first.at, end: value.end,
        };
    }
    if (c.is('=')) {
        const targets = [first];
        let value = null;
        while (c.eat('=')) {
            if (c.done()) throw syntax('expected a value after =', c.endTok());
            value = parseExprList(c, src);
            targets.push(value);
        }
        targets.pop();
        targets.forEach(checkTarget);
        return {
            k: 'assign', targets, value, at: first.at, end: value.end,
        };
    }
    return {
        k: 'expr', x: first, at: first.at, end: first.end,
    };
}

/** Simple statements separated by ; on one line. */
function parseSimpleLine(c, src) {
    const out = [];
    for (;;) {
        out.push(parseSimple(c, src));
        if (!c.eat(';') || c.done()) break;
    }
    if (!c.done()) throw syntax(`invalid syntax: unexpected '${c.peek().text}'`, c.peek());
    return out;
}

/**
 * The statements of a script as a tree. Throws a ScriptError (a
 * SyntaxError or an IndentationError) where it can't be read.
 */
export function parseScript(src) {
    const lines = logicalLines(src, lex(src));
    let i = 0;
    const lineTok = (ln) => ({ start: ln.start, end: ln.tokens[0].end });

    // The statements whose lines are at `indent`, until one is less indented.
    function block(indent) {
        const out = [];
        while (i < lines.length) {
            const ln = lines[i];
            if (ln.indent < indent) break;
            if (ln.indent > indent) throw new ScriptError('IndentationError', 'unexpected indent', ln.start, ln.tokens[0].end);
            out.push(...statement(ln, indent)); // eslint-disable-line no-use-before-define
        }
        return out;
    }

    // What follows an if's (or elif's, or else's) colon: the rest of its line, or an indented block.
    function suite(c, ln, indent, head) {
        if (!c.done()) return parseSimpleLine(c, src);
        i++;
        const nextLn = lines[i];
        if (!nextLn || nextLn.indent <= indent) {
            const at = nextLn ? nextLn.start : head.end;
            throw new ScriptError('IndentationError', `expected an indented block after '${head.text}'`, at, nextLn ? nextLn.tokens[0].end : at + 1);
        }
        const body = block(nextLn.indent);
        i--;
        return body;
    }

    function statement(ln, indent) {
        const c = new Cursor(ln.tokens, ln.tokens[ln.tokens.length - 1].end);
        const tok = c.peek();
        if (c.is('if')) {
            c.next();
            const branches = [];
            let cond = parseExpr(c, src);
            c.expect(':', "expected ':'");
            branches.push({ cond, body: suite(c, ln, indent, tok) });
            i++;
            let orelse = null;
            while (i < lines.length && lines[i].indent === indent) {
                const nl = lines[i];
                const cc = new Cursor(nl.tokens, nl.tokens[nl.tokens.length - 1].end);
                const head = cc.peek();
                if (cc.is('elif')) {
                    cc.next();
                    cond = parseExpr(cc, src);
                    cc.expect(':', "expected ':'");
                    branches.push({ cond, body: suite(cc, nl, indent, head) });
                    i++;
                } else if (cc.is('else')) {
                    cc.next();
                    cc.expect(':', "expected ':'");
                    orelse = suite(cc, nl, indent, head);
                    i++;
                    break;
                } else break;
            }
            return [{
                k: 'if', branches, orelse, at: tok.start, end: tok.end,
            }];
        }
        if (c.is('elif') || c.is('else')) throw syntax(`'${tok.text}' without an 'if' before it`, lineTok(ln));
        const out = parseSimpleLine(c, src);
        i++;
        return out;
    }

    const body = block(lines.length ? lines[0].indent : 0);
    if (i < lines.length) {
        const ln = lines[i];
        throw new ScriptError('IndentationError', 'unindent does not match any outer indentation level', ln.start, ln.tokens[0].end);
    }
    if (lines.length && lines[0].indent > 0) throw new ScriptError('IndentationError', 'unexpected indent', lines[0].start, lines[0].tokens[0].end);
    return body;
}

/** Every node of a parsed script, depth first: `fn(node, parent)`. */
export function walk(nodes, fn, parent = null) {
    const visit = (n, p) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach((x) => visit(x, p)); return; }
        if (n.k) fn(n, p);
        switch (n.k) {
            case 'if': n.branches.forEach((b) => { visit(b.cond, n); visit(b.body, n); }); visit(n.orelse, n); break;
            case 'assign': visit(n.targets, n); visit(n.value, n); break;
            case 'aug': visit(n.target, n); visit(n.value, n); break;
            case 'expr': visit(n.x, n); break;
            case 'attr': visit(n.obj, n); break;
            case 'index': visit(n.obj, n); visit(n.idx, n); break;
            case 'slice': visit(n.lo, n); visit(n.hi, n); visit(n.step, n); break;
            case 'call': visit(n.fn, n); visit(n.args, n); break;
            case 'un': case 'not': visit(n.x, n); break;
            case 'bin': case 'logic': visit(n.a, n); visit(n.b, n); break;
            case 'cmp': visit(n.xs, n); break;
            case 'ifexp': visit(n.cond, n); visit(n.a, n); visit(n.b, n); break;
            case 'list': case 'tuple': visit(n.items, n); break;
            case 'fstr': n.parts.forEach((p) => { if (typeof p !== 'string') visit(p.expr, n); }); break;
            default:
        }
    };
    visit(nodes, parent);
}

// ---- Values ------------------------------------------------------------------------

/**
 * Something a host names (an object, a track…): attributes are read and set
 * through the host. `kind` says what it is, for messages.
 */
export class Ref {
    constructor(kind, name, data) {
        this.kind = kind;
        this.name = name;
        this.data = data;
    }
}

/** A module-like bag of names (math). */
class Module {
    constructor(name, members) {
        this.name = name;
        this.members = members;
    }
}

/** A function scripts can call: `fn(args, node)`. */
class Builtin {
    constructor(name, fn) {
        this.name = name;
        this.fn = fn;
    }
}

const typeName = (v) => {
    if (v === null || v === undefined) return 'NoneType';
    if (typeof v === 'boolean') return 'bool';
    if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
    if (typeof v === 'string') return 'str';
    if (Array.isArray(v)) return v.tuple ? 'tuple' : 'list';
    if (v instanceof Ref) return v.kind;
    if (v instanceof Module) return 'module';
    if (v instanceof Builtin) return 'builtin_function_or_method';
    return 'object';
};
export { typeName };

const err = (kind, msg, node) => new ScriptError(kind, msg, node?.at ?? 0, node?.end ?? 1);
const isNum = (v) => typeof v === 'number' || typeof v === 'boolean';
const truthy = (v) => {
    if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    return true;
};

/** A number as Python's str shows it (whole numbers without a .0). */
function numStr(v) {
    if (Number.isNaN(v)) return 'nan';
    if (v === Infinity) return 'inf';
    if (v === -Infinity) return '-inf';
    if (Object.is(v, -0)) return '0';
    const s = String(v);
    return s.replace(/e\+?/, 'e+').replace('e+-', 'e-');
}

/** `v` as repr() shows it. */
export function repr(v) {
    if (typeof v === 'string') {
        const q = v.includes("'") && !v.includes('"') ? '"' : "'";
        return q + v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(new RegExp(q, 'g'), `\\${q}`) + q;
    }
    return str(v); // eslint-disable-line no-use-before-define
}

/** `v` as str() shows it. */
export function str(v) {
    if (v === null || v === undefined) return 'None';
    if (v === true) return 'True';
    if (v === false) return 'False';
    if (typeof v === 'number') return numStr(v);
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) {
        const inner = v.map(repr).join(', ');
        return v.tuple ? `(${inner}${v.length === 1 ? ',' : ''})` : `[${inner}]`;
    }
    if (v instanceof Ref) return v.name;
    if (v instanceof Module) return `<module '${v.name}'>`;
    if (v instanceof Builtin) return `<built-in function ${v.name}>`;
    return String(v);
}

function eq(a, b) {
    if (isNum(a) && isNum(b)) return Number(a) === Number(b);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
    if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
    return a === b;
}

function compare(a, b, op, node) {
    if (isNum(a) && isNum(b)) { a = Number(a); b = Number(b); } else if (typeof a === 'string' && typeof b === 'string') { /* by code point */ } else if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.min(a.length, b.length); i++) {
            if (!eq(a[i], b[i])) return compare(a[i], b[i], op, node);
        }
        a = a.length;
        b = b.length;
    } else throw err('TypeError', `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`, node);
    switch (op) {
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        default: return a >= b;
    }
}

function contains(hay, needle, node) {
    if (typeof hay === 'string') {
        if (typeof needle !== 'string') throw err('TypeError', `'in <string>' requires string as left operand, not ${typeName(needle)}`, node);
        return hay.includes(needle);
    }
    if (Array.isArray(hay)) return hay.some((x) => eq(x, needle));
    throw err('TypeError', `argument of type '${typeName(hay)}' is not iterable`, node);
}

const floorDiv = (a, b) => Math.floor(a / b);
const pyMod = (a, b) => a - b * Math.floor(a / b);

function binop(op, a, b, node) {
    if (op === '+') {
        if (isNum(a) && isNum(b)) return Number(a) + Number(b);
        if (typeof a === 'string' && typeof b === 'string') return a + b;
        if (Array.isArray(a) && Array.isArray(b) && !!a.tuple === !!b.tuple) { const r = a.concat(b); if (a.tuple) r.tuple = true; return r; }
        if (typeof a === 'string') throw err('TypeError', `can only concatenate str (not "${typeName(b)}") to str: use str(…)`, node);
        if (typeof b === 'string') throw err('TypeError', `unsupported operand type(s) for +: '${typeName(a)}' and 'str': use str(…)`, node);
    } else if (op === '*') {
        if (isNum(a) && isNum(b)) return Number(a) * Number(b);
        const rep = (s, k) => {
            if (!Number.isInteger(Number(k))) throw err('TypeError', `can't multiply sequence by non-int of type '${typeName(k)}'`, node);
            const nk = Math.max(0, Number(k));
            if (typeof s === 'string') return s.repeat(nk);
            const r = [];
            for (let i = 0; i < nk; i++) r.push(...s);
            if (s.tuple) r.tuple = true;
            return r;
        };
        if ((typeof a === 'string' || Array.isArray(a)) && isNum(b)) return rep(a, b);
        if ((typeof b === 'string' || Array.isArray(b)) && isNum(a)) return rep(b, a);
    } else if (isNum(a) && isNum(b)) {
        const x = Number(a);
        const y = Number(b);
        if ((op === '/' || op === '//' || op === '%') && y === 0) {
            throw err('ZeroDivisionError', op === '%' ? 'modulo by zero' : 'division by zero', node);
        }
        switch (op) {
            case '-': return x - y;
            case '/': return x / y;
            case '//': return floorDiv(x, y);
            case '%': return pyMod(x, y);
            case '**':
                if (x === 0 && y < 0) throw err('ZeroDivisionError', '0.0 cannot be raised to a negative power', node);
                return x ** y;
            default:
        }
    }
    throw err('TypeError', `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`, node);
}

function index(obj, i, node) {
    if (typeof obj !== 'string' && !Array.isArray(obj)) throw err('TypeError', `'${typeName(obj)}' object is not subscriptable`, node);
    if (typeof i === 'boolean') i = Number(i);
    if (!Number.isInteger(i)) throw err('TypeError', `indices must be integers, not ${typeName(i)}`, node);
    const k = i < 0 ? obj.length + i : i;
    if (k < 0 || k >= obj.length) throw err('IndexError', `${typeof obj === 'string' ? 'string' : typeName(obj)} index out of range`, node);
    return obj[k];
}

function slice(obj, lo, hi, step, node) {
    if (typeof obj !== 'string' && !Array.isArray(obj)) throw err('TypeError', `'${typeName(obj)}' object is not subscriptable`, node);
    const intOr = (v, d) => {
        if (v === null || v === undefined) return d;
        if (!Number.isInteger(Number(v))) throw err('TypeError', 'slice indices must be integers or None', node);
        return Number(v);
    };
    const n = obj.length;
    const s = intOr(step, 1);
    if (s === 0) throw err('ValueError', 'slice step cannot be zero', node);
    const norm = (v, d, lo2, hi2) => {
        if (v === null || v === undefined) return d;
        let k = intOr(v, d);
        if (k < 0) k += n;
        return Math.max(lo2, Math.min(hi2, k));
    };
    const a = s > 0 ? norm(lo, 0, 0, n) : norm(lo, n - 1, -1, n - 1);
    const b = s > 0 ? norm(hi, n, 0, n) : norm(hi, -1, -1, n - 1);
    const out = [];
    if (s > 0) for (let k = a; k < b; k += s) out.push(obj[k]);
    else for (let k = a; k > b; k += s) out.push(obj[k]);
    if (typeof obj === 'string') return out.join('');
    if (obj.tuple) out.tuple = true;
    return out;
}

/** Python's round: halves to even. */
function pyRound(x, nd) {
    const f = 10 ** nd;
    const v = x * f;
    let r = Math.round(v);
    if (Math.abs(v % 1) === 0.5 && r % 2 !== 0) r -= 1;
    return nd ? r / f : r;
}

/** `v` formatted by an f-string spec: [[fill]align][sign][0][width][,][.prec][type]. */
function formatSpec(v, spec, node) {
    if (!spec) return str(v);
    const m = /^(?:(.)?([<>^=]))?([+\- ])?(0)?(\d+)?([,_])?(?:\.(\d+))?([sdfFeE%gn])?$/.exec(spec);
    if (!m) throw err('ValueError', `invalid format specifier '${spec}'`, node);
    let [, fill, align] = m;
    const [, , , sign, zero, width, group, prec] = m;
    let type = m[8];
    // A number with a sign, grouping or zero padding and no type: as str() writes it, grouped.
    if (!type && isNum(v) && (group || sign || zero)) type = prec !== undefined ? 'g' : 'r';
    let s;
    if (type && type !== 's') {
        if (!isNum(v)) throw err('ValueError', `unknown format code '${type}' for object of type '${typeName(v)}'`, node);
        const x = Number(v);
        const p = prec !== undefined ? parseInt(prec, 10) : 6;
        if (type === 'd' || type === 'n') {
            if (!Number.isInteger(x)) throw err('ValueError', "unknown format code 'd' for object of type 'float'", node);
            s = String(Math.abs(x));
        } else if (type === 'f' || type === 'F') s = Math.abs(x).toFixed(p);
        else if (type === 'e' || type === 'E') s = Math.abs(x).toExponential(p).replace(/e([+-])(\d)$/, 'e$10$2');
        else if (type === '%') s = `${(Math.abs(x) * 100).toFixed(p)}%`;
        else if (type === 'r') s = numStr(Math.abs(x));
        else s = String(Number(Math.abs(x).toPrecision(prec !== undefined ? Math.max(1, p) : 6)));
        if (type === 'E') s = s.toUpperCase();
        if (group) {
            const [int, frac] = s.split('.');
            s = int.replace(/\B(?=(\d{3})+(?!\d))/g, group) + (frac !== undefined ? `.${frac}` : '');
        }
        const neg = x < 0 || Object.is(x, -0);
        const sg = neg ? '-' : sign === '+' ? '+' : sign === ' ' ? ' ' : '';
        if (zero && !align) { fill = '0'; align = '='; }
        s = { body: s, sign: sg };
    } else {
        if (isNum(v) && prec !== undefined && !type) s = { body: Math.abs(Number(v)).toFixed(parseInt(prec, 10)), sign: Number(v) < 0 ? '-' : '' };
        else s = { body: prec !== undefined && typeof v === 'string' ? v.slice(0, parseInt(prec, 10)) : str(v), sign: '' };
        if (!align) align = isNum(v) ? '>' : '<';
    }
    const w = width ? parseInt(width, 10) : 0;
    const f = fill || ' ';
    const total = s.sign.length + s.body.length;
    if (total >= w) return s.sign + s.body;
    const pad = w - total;
    if (align === '=') return s.sign + f.repeat(pad) + s.body;
    if (align === '<') return s.sign + s.body + f.repeat(pad);
    if (align === '^') return f.repeat(Math.floor(pad / 2)) + s.sign + s.body + f.repeat(pad - Math.floor(pad / 2));
    return f.repeat(pad) + s.sign + s.body;
}

const needArgs = (name, args, lo, hi, node) => {
    if (args.length < lo || args.length > hi) {
        const want = lo === hi ? `exactly ${lo}` : hi === Infinity ? `at least ${lo}` : `${lo} to ${hi}`;
        throw err('TypeError', `${name}() takes ${want} argument${hi === 1 && lo === 1 ? '' : 's'} (${args.length} given)`, node);
    }
};
const needNum = (name, v, node) => {
    if (!isNum(v)) throw err('TypeError', `${name}() needs a number, not '${typeName(v)}'`, node);
    return Number(v);
};
const needStr = (name, v, node) => {
    if (typeof v !== 'string') throw err('TypeError', `${name}() needs a str, not '${typeName(v)}'`, node);
    return v;
};
const iterOf = (name, v, node) => {
    if (typeof v === 'string') return v.split('');
    if (Array.isArray(v)) return v;
    throw err('TypeError', `'${typeName(v)}' object is not iterable`, node);
};
const extreme = (name, pick) => new Builtin(name, (args, node) => {
    needArgs(name, args, 1, Infinity, node);
    const xs = args.length === 1 ? iterOf(name, args[0], node) : args;
    if (!xs.length) throw err('ValueError', `${name}() arg is an empty sequence`, node);
    return xs.reduce((a, b) => (pick(compare(b, a, '<', node)) ? b : a));
});

const mathFn = (name, f, arity = 1) => new Builtin(`math.${name}`, (args, node) => {
    needArgs(name, args, arity, arity, node);
    const r = f(...args.map((a) => needNum(name, a, node)));
    if (Number.isNaN(r)) throw err('ValueError', 'math domain error', node);
    return r;
});

const MATH = new Module('math', {
    pi: Math.PI,
    e: Math.E,
    tau: Math.PI * 2,
    inf: Infinity,
    nan: NaN,
    sin: mathFn('sin', Math.sin),
    cos: mathFn('cos', Math.cos),
    tan: mathFn('tan', Math.tan),
    asin: mathFn('asin', Math.asin),
    acos: mathFn('acos', Math.acos),
    atan: mathFn('atan', Math.atan),
    atan2: mathFn('atan2', Math.atan2, 2),
    sinh: mathFn('sinh', Math.sinh),
    cosh: mathFn('cosh', Math.cosh),
    tanh: mathFn('tanh', Math.tanh),
    sqrt: mathFn('sqrt', Math.sqrt),
    exp: mathFn('exp', Math.exp),
    log: new Builtin('math.log', (args, node) => {
        needArgs('log', args, 1, 2, node);
        const x = needNum('log', args[0], node);
        if (x <= 0) throw err('ValueError', 'math domain error', node);
        return args.length > 1 ? Math.log(x) / Math.log(needNum('log', args[1], node)) : Math.log(x);
    }),
    log2: mathFn('log2', Math.log2),
    log10: mathFn('log10', Math.log10),
    floor: mathFn('floor', Math.floor),
    ceil: mathFn('ceil', Math.ceil),
    trunc: mathFn('trunc', Math.trunc),
    fabs: mathFn('fabs', Math.abs),
    hypot: new Builtin('math.hypot', (args, node) => Math.hypot(...args.map((a) => needNum('hypot', a, node)))),
    radians: mathFn('radians', (x) => (x * Math.PI) / 180),
    degrees: mathFn('degrees', (x) => (x * 180) / Math.PI),
    pow: mathFn('pow', Math.pow, 2),
    fmod: mathFn('fmod', (a, b) => a % b, 2),
    isclose: new Builtin('math.isclose', (args, node) => {
        needArgs('isclose', args, 2, 2, node);
        const a = needNum('isclose', args[0], node);
        const b = needNum('isclose', args[1], node);
        return Math.abs(a - b) <= Math.max(1e-9 * Math.max(Math.abs(a), Math.abs(b)), 0);
    }),
});

/** Built-in names, with a line on each for the editor's completions. */
export const BUILTINS = {
    len: new Builtin('len', (args, node) => {
        needArgs('len', args, 1, 1, node);
        const v = args[0];
        if (typeof v === 'string' || Array.isArray(v)) return v.length;
        throw err('TypeError', `object of type '${typeName(v)}' has no len()`, node);
    }),
    str: new Builtin('str', (args, node) => { needArgs('str', args, 0, 1, node); return args.length ? str(args[0]) : ''; }),
    repr: new Builtin('repr', (args, node) => { needArgs('repr', args, 1, 1, node); return repr(args[0]); }),
    int: new Builtin('int', (args, node) => {
        needArgs('int', args, 0, 2, node);
        if (!args.length) return 0;
        const v = args[0];
        if (typeof v === 'string') {
            const base = args.length > 1 ? needNum('int', args[1], node) : 10;
            const s = v.trim().replace(/_/g, '');
            const ok = base === 10 ? /^[+-]?\d+$/.test(s) : base === 16 ? /^[+-]?(0[xX])?[0-9a-fA-F]+$/.test(s) : base === 2 ? /^[+-]?(0[bB])?[01]+$/.test(s) : false;
            if (!ok) throw err('ValueError', `invalid literal for int() with base ${base}: ${repr(v)}`, node);
            return parseInt(s.replace(/^([+-]?)0[xXbB]/, '$1'), base);
        }
        const x = needNum('int', v, node);
        if (!Number.isFinite(x)) throw err('OverflowError', 'cannot convert float infinity or NaN to integer', node);
        return Math.trunc(x);
    }),
    float: new Builtin('float', (args, node) => {
        needArgs('float', args, 0, 1, node);
        if (!args.length) return 0;
        const v = args[0];
        if (typeof v === 'string') {
            const s = v.trim().toLowerCase();
            if (['inf', '+inf', 'infinity'].includes(s)) return Infinity;
            if (['-inf', '-infinity'].includes(s)) return -Infinity;
            if (s === 'nan') return NaN;
            if (!/^[+-]?(\d[\d_]*\.?[\d_]*|\.\d+)(e[+-]?\d+)?$/.test(s)) throw err('ValueError', `could not convert string to float: ${repr(v)}`, node);
            return Number(s.replace(/_/g, ''));
        }
        return needNum('float', v, node);
    }),
    bool: new Builtin('bool', (args, node) => { needArgs('bool', args, 0, 1, node); return args.length ? truthy(args[0]) : false; }),
    round: new Builtin('round', (args, node) => {
        needArgs('round', args, 1, 2, node);
        const x = needNum('round', args[0], node);
        if (args.length < 2 || args[1] === null) return pyRound(x, 0);
        return pyRound(x, needNum('round', args[1], node));
    }),
    abs: new Builtin('abs', (args, node) => { needArgs('abs', args, 1, 1, node); return Math.abs(needNum('abs', args[0], node)); }),
    min: extreme('min', (less) => less),
    max: extreme('max', (less) => !less),
    sum: new Builtin('sum', (args, node) => {
        needArgs('sum', args, 1, 2, node);
        return iterOf('sum', args[0], node).reduce((a, b) => binop('+', a, b, node), args.length > 1 ? args[1] : 0);
    }),
    any: new Builtin('any', (args, node) => { needArgs('any', args, 1, 1, node); return iterOf('any', args[0], node).some(truthy); }),
    all: new Builtin('all', (args, node) => { needArgs('all', args, 1, 1, node); return iterOf('all', args[0], node).every(truthy); }),
    list: new Builtin('list', (args, node) => { needArgs('list', args, 0, 1, node); return args.length ? iterOf('list', args[0], node).slice() : []; }),
    clamp: new Builtin('clamp', (args, node) => {
        needArgs('clamp', args, 3, 3, node);
        const [x, lo, hi] = args.map((a) => needNum('clamp', a, node));
        return Math.min(Math.max(x, lo), hi);
    }),
    lerp: new Builtin('lerp', (args, node) => {
        needArgs('lerp', args, 3, 3, node);
        const [a, b, u] = args.map((v) => needNum('lerp', v, node));
        return a + (b - a) * u;
    }),
    math: MATH,
};

/** A line on each built-in, for the editor. */
export const BUILTIN_DOCS = {
    len: 'len(x): how many characters or items',
    str: 'str(x): x as text',
    repr: 'repr(x): x as Python would write it',
    int: 'int(x): a whole number (cuts toward 0; reads text too)',
    float: 'float(x): a number (reads text too)',
    bool: 'bool(x): True or False',
    round: 'round(x, n=0): to n decimals, halves to even',
    abs: 'abs(x): without its sign',
    min: 'min(a, b, …) or min(list): the smallest',
    max: 'max(a, b, …) or max(list): the largest',
    sum: 'sum(list): the items added up',
    any: 'any(list): whether any item is true',
    all: 'all(list): whether every item is true',
    list: 'list(x): a list of the items (or characters)',
    clamp: 'clamp(x, lo, hi): x kept between lo and hi',
    lerp: 'lerp(a, b, u): a when u is 0, b when u is 1',
    math: 'math: sin cos tan sqrt exp log floor ceil pi tau e…',
};
export const MATH_NAMES = Object.keys(MATH.members);

const STR_METHODS = {
    lower: [0, 0, (s) => s.toLowerCase()],
    upper: [0, 0, (s) => s.toUpperCase()],
    strip: [0, 1, (s, chars) => stripChars(s, chars, true, true)], // eslint-disable-line no-use-before-define
    lstrip: [0, 1, (s, chars) => stripChars(s, chars, true, false)], // eslint-disable-line no-use-before-define
    rstrip: [0, 1, (s, chars) => stripChars(s, chars, false, true)], // eslint-disable-line no-use-before-define
    startswith: [1, 1, (s, p, node) => (Array.isArray(p) ? p.some((x) => s.startsWith(needStr('startswith', x, node))) : s.startsWith(needStr('startswith', p, node)))],
    endswith: [1, 1, (s, p, node) => (Array.isArray(p) ? p.some((x) => s.endsWith(needStr('endswith', x, node))) : s.endsWith(needStr('endswith', p, node)))],
    replace: [2, 3, (s, a, b, k, node) => {
        needStr('replace', a, node);
        needStr('replace', b, node);
        if (k === undefined || Number(k) < 0) return a === '' ? s.split('').join(b).replace(/^/, b) + b : s.split(a).join(b);
        let out = s;
        let n = Number(k);
        let from = 0;
        while (n-- > 0) {
            const i = out.indexOf(a, from);
            if (i < 0) break;
            out = out.slice(0, i) + b + out.slice(i + a.length);
            from = i + b.length;
        }
        return out;
    }],
    split: [0, 2, (s, sep, k) => {
        const lim = k === undefined || Number(k) < 0 ? Infinity : Number(k);
        if (sep === undefined || sep === null) {
            const parts = s.trim().split(/\s+/).filter(Boolean);
            if (lim >= parts.length) return parts;
            const out = [];
            let rest = s.trimStart();
            for (let i = 0; i < lim; i++) {
                const m = /^(\S+)\s+/.exec(rest);
                if (!m) break;
                out.push(m[1]);
                rest = rest.slice(m[0].length);
            }
            out.push(rest);
            return out;
        }
        const all = s.split(sep);
        return lim >= all.length - 1 ? all : [...all.slice(0, lim), all.slice(lim).join(sep)];
    }],
    join: [1, 1, (s, xs, node) => iterOf('join', xs, node).map((x) => needStr('join', x, node)).join(s)],
    find: [1, 1, (s, sub, node) => s.indexOf(needStr('find', sub, node))],
    count: [1, 1, (s, sub, node) => {
        needStr('count', sub, node);
        if (sub === '') return s.length + 1;
        return s.split(sub).length - 1;
    }],
    title: [0, 0, (s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (a, b, c) => b + c.toUpperCase())],
    capitalize: [0, 0, (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()],
    zfill: [1, 1, (s, w, node) => {
        const n = needNum('zfill', w, node);
        const sg = /^[+-]/.test(s) ? s[0] : '';
        const body = sg ? s.slice(1) : s;
        return sg + body.padStart(Math.max(0, n - sg.length), '0');
    }],
    isdigit: [0, 0, (s) => /^\d+$/.test(s)],
    isalpha: [0, 0, (s) => /^\p{L}+$/u.test(s)],
};
export const STR_METHOD_NAMES = Object.keys(STR_METHODS);

function stripChars(s, chars, left, right) {
    if (chars === undefined || chars === null) {
        let out = s;
        if (left) out = out.trimStart();
        if (right) out = out.trimEnd();
        return out;
    }
    let a = 0;
    let b = s.length;
    if (left) while (a < b && chars.includes(s[a])) a++;
    if (right) while (b > a && chars.includes(s[b - 1])) b--;
    return s.slice(a, b);
}

const LIST_METHODS = {
    index: [1, 1, (xs, v, node) => {
        const i = xs.findIndex((x) => eq(x, v));
        if (i < 0) throw err('ValueError', `${repr(v)} is not in list`, node);
        return i;
    }],
    count: [1, 1, (xs, v) => xs.filter((x) => eq(x, v)).length],
    append: [1, 1, (xs, v, node) => {
        if (xs.tuple) throw err('AttributeError', "'tuple' object has no attribute 'append'", node);
        xs.push(v);
        return null;
    }],
};

function method(obj, name, node) {
    const table = typeof obj === 'string' ? STR_METHODS : Array.isArray(obj) ? LIST_METHODS : null;
    const m = table && Object.prototype.hasOwnProperty.call(table, name) ? table[name] : null;
    if (!m) return null;
    const [lo, hi, f] = m;
    return new Builtin(name, (args, callNode) => {
        needArgs(name, args, lo, hi, callNode);
        const padded = args.slice();
        while (padded.length < hi) padded.push(undefined);
        return f(obj, ...padded, callNode);
    });
}

// ---- Running -----------------------------------------------------------------------

/**
 * A host gives names their meaning:
 *   global(name)               a value, or undefined if it isn't one
 *   getAttr(ref, name, node)   a Ref's attribute (throws a ScriptError if none)
 *   setAttr(ref, name, v, node)
 */
function evaluate(n, env) {
    switch (n.k) {
        case 'num': case 'str': case 'const': return n.v;
        case 'name': {
            if (Object.prototype.hasOwnProperty.call(env.locals, n.id)) return env.locals[n.id];
            const g = env.host.global(n.id);
            if (g !== undefined) return g;
            if (Object.prototype.hasOwnProperty.call(BUILTINS, n.id)) return BUILTINS[n.id];
            throw err('NameError', `name '${n.id}' is not defined`, n);
        }
        case 'fstr':
            return n.parts.map((p) => {
                if (typeof p === 'string') return p;
                let v = evaluate(p.expr, env);
                if (p.conv === 'r') v = repr(v);
                else if (p.conv === 's') v = str(v);
                return formatSpec(v, p.spec, p.expr);
            }).join('');
        case 'list': return n.items.map((x) => evaluate(x, env));
        case 'tuple': { const r = n.items.map((x) => evaluate(x, env)); r.tuple = true; return r; }
        case 'attr': {
            const obj = evaluate(n.obj, env);
            const at = { at: n.nameAt, end: n.end };
            if (obj instanceof Ref) return env.host.getAttr(obj, n.name, at);
            if (obj instanceof Module) {
                if (Object.prototype.hasOwnProperty.call(obj.members, n.name)) return obj.members[n.name];
                throw err('AttributeError', `module '${obj.name}' has no attribute '${n.name}'`, at);
            }
            const m = method(obj, n.name, at);
            if (m) return m;
            throw err('AttributeError', `'${typeName(obj)}' object has no attribute '${n.name}'`, at);
        }
        case 'index': {
            const obj = evaluate(n.obj, env);
            if (n.idx.k === 'slice') {
                const s = n.idx;
                return slice(obj, s.lo && evaluate(s.lo, env), s.hi && evaluate(s.hi, env), s.step && evaluate(s.step, env), n);
            }
            return index(obj, evaluate(n.idx, env), n);
        }
        case 'call': {
            const fn = evaluate(n.fn, env);
            const args = n.args.map((a) => evaluate(a, env));
            if (fn instanceof Builtin) return fn.fn(args, n);
            throw err('TypeError', `'${typeName(fn)}' object is not callable`, n);
        }
        case 'un': {
            const v = evaluate(n.x, env);
            if (!isNum(v)) throw err('TypeError', `bad operand type for unary ${n.op}: '${typeName(v)}'`, n);
            return n.op === '-' ? -Number(v) : Number(v);
        }
        case 'not': return !truthy(evaluate(n.x, env));
        case 'logic': {
            const a = evaluate(n.a, env);
            if (n.op === 'and') return truthy(a) ? evaluate(n.b, env) : a;
            return truthy(a) ? a : evaluate(n.b, env);
        }
        case 'bin': return binop(n.op, evaluate(n.a, env), evaluate(n.b, env), n);
        case 'cmp': {
            let a = evaluate(n.xs[0], env);
            for (let i = 0; i < n.ops.length; i++) {
                const b = evaluate(n.xs[i + 1], env);
                const { op } = n.ops[i];
                const where = { at: n.xs[i].at, end: n.xs[i + 1].end };
                let ok;
                switch (op) {
                    case '==': ok = eq(a, b); break;
                    case '!=': ok = !eq(a, b); break;
                    case 'in': ok = contains(b, a, where); break;
                    case 'not in': ok = !contains(b, a, where); break;
                    case 'is': ok = a === b || (a == null && b == null); break; // eslint-disable-line eqeqeq
                    case 'is not': ok = !(a === b || (a == null && b == null)); break; // eslint-disable-line eqeqeq
                    default: ok = compare(a, b, op, where);
                }
                if (!ok) return false;
                a = b;
            }
            return true;
        }
        case 'ifexp': return truthy(evaluate(n.cond, env)) ? evaluate(n.a, env) : evaluate(n.b, env);
        case 'slice': throw err('SyntaxError', 'a slice only goes in [ ]', n);
        default: throw err('SyntaxError', 'invalid syntax', n);
    }
}

function assign(t, v, env) {
    if (t.k === 'name') {
        env.locals[t.id] = v;
        return;
    }
    if (t.k === 'attr') {
        const obj = evaluate(t.obj, env);
        const at = { at: t.nameAt, end: t.end };
        if (obj instanceof Ref) { env.host.setAttr(obj, t.name, v, at, t); return; }
        throw err('AttributeError', `'${typeName(obj)}' object attribute '${t.name}' is read-only`, at);
    }
    if (t.k === 'index') {
        const obj = evaluate(t.obj, env);
        if (!Array.isArray(obj) || obj.tuple) throw err('TypeError', `'${typeName(obj)}' object does not support item assignment`, t);
        if (t.idx.k === 'slice') throw err('TypeError', "slices can't be assigned to in scripts", t);
        const i = evaluate(t.idx, env);
        index(obj, i, t);
        obj[Number(i) < 0 ? obj.length + Number(i) : Number(i)] = v;
        return;
    }
    // a, b = …
    const items = typeof v === 'string' ? v.split('') : v;
    if (!Array.isArray(items)) throw err('TypeError', `cannot unpack non-iterable ${typeName(v)} object`, t);
    if (items.length !== t.items.length) {
        throw err('ValueError', items.length > t.items.length ? `too many values to unpack (expected ${t.items.length})` : `not enough values to unpack (expected ${t.items.length}, got ${items.length})`, t);
    }
    t.items.forEach((x, i) => assign(x, items[i], env));
}

function exec(stmts, env) {
    for (const s of stmts) {
        switch (s.k) {
            case 'pass': break;
            case 'expr': evaluate(s.x, env); break;
            case 'assign': {
                const v = evaluate(s.value, env);
                s.targets.forEach((t) => assign(t, v, env));
                break;
            }
            case 'aug': {
                const cur = evaluate(s.target, env);
                assign(s.target, binop(s.op, cur, evaluate(s.value, env), s), env);
                break;
            }
            case 'if': {
                const hit = s.branches.find((b) => truthy(evaluate(b.cond, env)));
                if (hit) exec(hit.body, env);
                else if (s.orelse) exec(s.orelse, env);
                break;
            }
            default:
        }
    }
}

const parsed = new Map();

/**
 * `src` parsed (cached): `{ body }`, or `{ error }` (a ScriptError) if it
 * can't be.
 */
export function compileScript(src) {
    const key = String(src ?? '');
    let c = parsed.get(key);
    if (c) return c;
    try {
        c = { body: parseScript(key) };
    } catch (e) {
        if (!(e instanceof ScriptError)) throw e;
        c = { error: e };
    }
    if (parsed.size > 500) parsed.clear();
    parsed.set(key, c);
    return c;
}

/**
 * Run a compiled script against `host`. Returns its locals; throws a
 * ScriptError where it fails.
 */
export function runScript(compiled, host) {
    if (compiled.error) throw compiled.error;
    const env = { locals: Object.create(null), host };
    exec(compiled.body, env);
    return env.locals;
}

/** Line and column (both from 1) of offset `at` in `src`. */
export function lineCol(src, at) {
    let line = 1;
    let col = 1;
    for (let i = 0; i < at && i < src.length; i++) {
        if (src[i] === '\n') { line++; col = 1; } else col++;
    }
    return { line, col };
}

export { truthy, Builtin, Module };
