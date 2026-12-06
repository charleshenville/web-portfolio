"""Find where samples come from: the compositor's sample breakdown matcher.

    python match.py <job.bin>     prints the matches as JSON; progress on stderr

Each sample (a resample: chops of the sources played in some order) is
matched against the sources (the originals): which stretches of it are
which stretches of which source, and how they were changed on the way. The
changes tried are a grid of candidates:

  resample   speed and pitch together, as a resampler (or a record sped
             up) does: s semitones up plays 2^(s/12) as fast
  pitch      pitch alone (time kept)
  stretch    time alone (pitch kept), as a chop stretched to a tempo is

How:

  1. Both sides become log-frequency spectrograms, one bin a semitone (so a
     pitch change is a shift along the bins). Only the bins both have sound
     in are compared, and the sample's overall tone is evened out to the
     source's: a chop filtered, EQ'd or bounced through effects still
     matches. Each frame is made zero-mean and unit-length, so loudness
     doesn't count.
  2. The sample is cut into chops: at its silences and onsets (where the
     sound changes suddenly, as it does where one chop ends and the next
     starts). Cutting too finely is fine; pieces that carry on from each
     other are joined again in 5.
  3. Each chop is laid along each source at every place, for every
     candidate change, as a whole: its frames against the source's frames in
     step, averaged. The place and change that fit it best are kept, with how
     far that fit stands out from the chop's fit everywhere else in the
     source (a chop that fits everywhere equally is no match).
  4. A resample's chops were usually all changed the same way (stretched to
     the same tempo, pitched the same). The change most of them agree on is
     found, finely, and each chop takes it unless another fits it clearly
     better.
  5. Chops that carry on from each other (the same source, the same change,
     the next stretch of it) are joined into one match. A chop whose fit
     falls away partway (two chops with no onset between) is split there
     and its rest matched again. Unchanged matches get their start found to
     the sample by cross-correlating the two waveforms.

The job file: a little-endian uint32 header length, that many bytes of
JSON header, then float32 mono audio at the header's rate:

  { "rate": 22050, "params": {...},
    "samples": [{ "id", "offset", "length" }], "sources": [...] }

with each offset and length counted in floats from the end of the header.
"""

import json
import math
import struct
import sys
import time

import numpy as np

DEFAULTS = {
    'semitones': [-12, 12],   # resample candidates, semitones (speed with them)
    'semitoneStep': 1.0,
    'linked': True,           # resample (speed with pitch); False: pitch alone
    'stretch': [0.5, 2.0],    # time-alone candidates, as source seconds a sample second
    'stretchStep': 0.04,      # between them, a fraction
    'threshold': 0.5,         # how well a chop must fit (0..1)
    'distinct': 0.1,          # how much better it must fit the source than the source backwards
    'changePenalty': 0.002,   # taken off a fit a semitone (or semitone's worth of stretch) changed
    'minLength': 0.08,        # seconds: shorter chops are joined to a neighbour or dropped
    'consensus': True,        # prefer the change most chops agree on
    'margin': 0.03,           # how much better another change must fit a chop to win
    'join': 0.35,             # seconds of gap a match carries on over
    'refine': True,           # find unchanged matches' starts to the sample
}

N_FFT = 2048
MIDI_LO = 28   # E1
N_BINS = 90    # to B8


def progress(frac, msg=''):
    sys.stderr.write(f'PROGRESS {max(0.0, min(1.0, frac)):.4f} {msg}\n')
    sys.stderr.flush()


def read_job(path):
    with open(path, 'rb') as f:
        data = f.read()
    n = struct.unpack('<I', data[:4])[0]
    head = json.loads(data[4:4 + n].decode('utf-8'))
    body = np.frombuffer(data, dtype='<f4', offset=4 + n)
    take = lambda x: body[int(x['offset']):int(x['offset']) + int(x['length'])].astype(np.float32)
    samples = [{**s, 'audio': take(s)} for s in head.get('samples', [])]
    sources = [{**s, 'audio': take(s)} for s in head.get('sources', [])]
    params = {**DEFAULTS, **{k: v for k, v in (head.get('params') or {}).items() if v is not None}}
    return int(head.get('rate', 22050)), params, samples, sources


# ---------------------------------------------------------------- features

_weights = {}


def semitone_weights(sr):
    """STFT bin -> semitone bin weights (a triangle a semitone each side)."""
    if sr in _weights:
        return _weights[sr]
    freqs = np.arange(N_FFT // 2 + 1) * sr / N_FFT
    midi = np.full_like(freqs, -1e9)
    midi[1:] = 69 + 12 * np.log2(freqs[1:] / 440.0)
    centres = MIDI_LO + np.arange(N_BINS)
    W = np.maximum(0.0, 1.0 - np.abs(midi[:, None] - centres[None, :])).astype(np.float32)
    # Low semitones narrower than an STFT bin: the nearest one.
    for b in np.where(W.sum(0) == 0)[0]:
        W[np.argmin(np.abs(midi - centres[b])), b] = 1.0
    _weights[sr] = W
    return W


def log_energy(x, sr, hop):
    """(frames, N_BINS) log energies, and which frames have sound in them."""
    if len(x) < N_FFT:
        x = np.pad(x, (0, N_FFT - len(x)))
    pad = N_FFT // 2
    xp = np.pad(x, (pad, pad))
    n = 1 + (len(xp) - N_FFT) // hop
    frames = np.lib.stride_tricks.as_strided(xp, shape=(n, N_FFT), strides=(xp.strides[0] * hop, xp.strides[0]))
    win = np.hanning(N_FFT).astype(np.float32)
    out = np.empty((n, N_BINS), np.float32)
    W = semitone_weights(sr)
    for a in range(0, n, 512):
        spec = np.fft.rfft(frames[a:a + 512] * win, axis=1)
        out[a:a + 512] = (spec.real ** 2 + spec.imag ** 2).astype(np.float32) @ W
    total = out.sum(1)
    loud = total > (total.max() if len(total) else 0) * 1e-4   # -40 dB
    return np.log(out + 1e-10), loud


def shift_bins(E, s):
    """Energies `E` of a sample pitched s semitones up, brought back down (fractional s interpolates)."""
    if abs(s) < 1e-6:
        return E
    idx = np.arange(N_BINS) + s
    lo = np.clip(np.floor(idx).astype(int), 0, N_BINS - 1)
    hi = np.clip(lo + 1, 0, N_BINS - 1)
    f = (idx - np.floor(idx)).astype(np.float32)
    out = E[:, lo] * (1 - f) + E[:, hi] * f
    out[:, (idx < 0) | (idx > N_BINS - 1)] = E.min()
    return out


def smooth_bins(v, w=13):
    h = w // 2
    return np.convolve(np.pad(v, h, mode='edge'), np.ones(w) / w, 'valid')


def common_bins(Es, ls, Er, lr):
    """Which bins to compare a sample with a source by (where both have sound),
    and the sample's overall tone against the source's, smoothed (its EQ)."""
    ms = Es[ls].mean(0) if ls.any() else Es.mean(0)
    mr = Er[lr].mean(0) if lr.any() else Er.mean(0)
    tone = smooth_bins(ms - mr)
    mid = (np.arange(N_BINS) + MIDI_LO >= 48) & (np.arange(N_BINS) + MIDI_LO <= 96)   # 130 Hz..2 kHz
    ref = np.median(tone[mid])
    # Bins the sample has lost (filtered off), or the source has nothing in.
    keep = (tone > ref - 2.3) & (mr > mr.max() - 13.8) & (ms > ms.max() - 13.8)
    keep[:4] = False   # rumble
    if keep.sum() < 12:
        keep[:] = True
        keep[:4] = False
    return keep, tone, mr


def frames_of(E, loud, keep, tone=None):
    X = E[:, keep]
    if tone is not None:
        X = X - tone[keep]
    F = X - X.mean(1, keepdims=True)
    F /= np.maximum(np.linalg.norm(F, axis=1, keepdims=True), 1e-6)
    F[~loud] = 0
    return np.ascontiguousarray(F, dtype=np.float32)


def warp(F, r):
    """Frames of a sample played so a second of it is r seconds of the source (r x as many frames)."""
    if abs(r - 1) < 1e-6:
        return F
    n = len(F)
    k = np.arange(max(1, int(round(n * r))))
    x = np.clip(k / r, 0, n - 1)
    i0 = np.floor(x).astype(int)
    i1 = np.minimum(i0 + 1, n - 1)
    f = (x - i0)[:, None].astype(np.float32)
    out = F[i0] * (1 - f) + F[i1] * f
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-6)
    return np.ascontiguousarray(out, dtype=np.float32)


def candidates(p):
    """(semitones, rate) changes: rate the source seconds a sample second is."""
    out = []
    lo, hi = p['semitones']
    step = max(0.05, float(p['semitoneStep']))
    s = float(lo)
    while s <= hi + 1e-9:
        out.append((round(s, 3), round(2 ** (s / 12), 5) if p['linked'] else 1.0))
        s += step
    a, b = sorted(float(v) for v in p['stretch'])
    if b > a or abs(a - 1) > 1e-6:
        r = a
        while r <= b * 1.0001:
            out.append((0.0, round(r, 4)))
            r *= 1 + max(0.005, float(p['stretchStep']))
    seen, uniq = set(), []
    for c in out + [(0.0, 1.0)]:
        if c not in seen:
            seen.add(c)
            uniq.append(c)
    return uniq


def change_of(s, r):
    """How much a change changes, in semitones."""
    return abs(s) if abs(s) > 1e-6 else 12 * abs(math.log2(r))


# ---------------------------------------------------------------- chops

def onsets(E, loud, sr, hop):
    """Frames where the sound changes suddenly: spectral flux peaks."""
    X = E[:, 8:80]
    d = np.diff(X, axis=0, prepend=X[:1])
    flux = np.maximum(d, 0).mean(1)
    flux[~loud] = 0
    w = max(3, int(0.4 * sr / hop))
    c = np.cumsum(np.concatenate([[0.0], flux]))
    i = np.arange(len(flux))
    a = np.clip(i - w, 0, len(flux))
    b = np.clip(i + w + 1, 0, len(flux))
    local = (c[b] - c[a]) / np.maximum(1, b - a)
    lit = flux[loud]
    floor = np.percentile(lit, 60) if len(lit) else 0
    peak = (flux > 1.6 * local) & (flux > floor)
    out = []
    for t in np.where(peak)[0]:
        if flux[t] >= flux[max(0, t - 3):t + 4].max():
            out.append(int(t))
    return out


def chops_of(E, loud, sr, hop, min_len):
    """Stretches of the sample (start frame, end frame) to match one by one."""
    n = len(E)
    gap = max(1, int(round(0.03 * sr / hop)))
    min_f = max(2, int(round(min_len * sr / hop)))
    # Runs of sound, split at silences longer than `gap`.
    runs = []
    t = 0
    while t < n:
        if not loud[t]:
            t += 1
            continue
        a = t
        quiet = 0
        while t < n and quiet <= gap:
            quiet = 0 if loud[t] else quiet + 1
            t += 1
        runs.append((a, t - quiet))
    cuts = onsets(E, loud, sr, hop)
    out = []
    longest = int(round(2.5 * sr / hop))
    for a, b in runs:
        inner = [c for c in cuts if a + min_f <= c <= b - min_f]
        pts = [a]
        for c in inner:
            if c - pts[-1] >= min_f:
                pts.append(c)
        if b - pts[-1] < min_f and len(pts) > 1:
            pts.pop()
        pts.append(b)
        for x, y in zip(pts, pts[1:]):
            # Long ones in pieces (joined again if they carry on).
            k = max(1, int(math.ceil((y - x) / longest)))
            for i in range(k):
                u, v = x + (y - x) * i // k, x + (y - x) * (i + 1) // k
                if v - u >= min_f:
                    out.append((u, v))
    return out


# ---------------------------------------------------------------- fitting

def diag_means(A, R):
    """The mean of A[t] . R[j + t] over t, for every j: A laid along R at each place."""
    L, m = len(A), len(R)
    if L == 0 or m < L:
        return np.zeros(0, np.float32)
    out = np.empty(m - L + 1, np.float32)
    step = max(256, int(2.5e7 // max(1, L)))
    for j0 in range(0, m - L + 1, step):
        j1 = min(m - L + 1, j0 + step)
        S = np.ascontiguousarray(A @ R[j0:j1 + L - 1].T)
        Sk = np.lib.stride_tricks.as_strided(S, shape=(L, j1 - j0), strides=(S.strides[0] + S.strides[1], S.strides[1]))
        out[j0:j1] = Sk.sum(0)
    return out / L


def fit(Fw, R, ka, kb):
    """The best place for warped sample frames ka..kb in source frames R: (fit, place)."""
    D = diag_means(Fw[ka:kb], R)
    if len(D) == 0:
        return -1.0, 0
    j = int(D.argmax())
    return float(D[j]), j


class Pair:
    """A sample against a source, at each candidate change: the warped frames.

    Each fit comes with the same fit against the source played backwards: as
    like the source as anything can be, sound for sound, but with no chop of
    it in order. How far a fit beats that (its lead) is how sure it is."""

    def __init__(self, Es, ls, Er, lr):
        self.Es, self.ls, self.Er, self.lr = Es, ls, Er, lr
        self.by_shift = {}
        self.by_cand = {}

    def shifted(self, s):
        if s not in self.by_shift:
            E = shift_bins(self.Es, s)
            keep, tone, mr = common_bins(E, self.ls, self.Er, self.lr)
            # Both less the source's usual balance of lows and highs, which
            # every frame of it shares and would make any two frames alike.
            R = frames_of(self.Er, self.lr, keep, mr)
            self.by_shift[s] = (frames_of(E, self.ls, keep, tone + mr), R, np.ascontiguousarray(R[::-1]))
        return self.by_shift[s]

    def at(self, s, r):
        key = (s, r)
        if key not in self.by_cand:
            F, R, Rb = self.shifted(s)
            self.by_cand[key] = (warp(F, r), R, Rb)
            if len(self.by_cand) > 80:
                self.by_cand.pop(next(iter(self.by_cand)))
        return self.by_cand[key]

    def fit(self, s, r, a, b):
        """(fit, place, the backwards source's fit) for sample frames a..b."""
        Fw, R, Rb = self.at(s, r)
        ka = int(round(a * r))
        kb = max(ka + 1, min(len(Fw), int(round(b * r))))
        v, j = fit(Fw, R, ka, kb)
        w, _ = fit(Fw, Rb, ka, kb)
        return v, j, w

    def along(self, s, r, a, b, y):
        """How well each sample frame a..b fits the source frame it lands on (place y for frame a)."""
        Fw, R, _ = self.at(s, r)
        out = np.full(b - a, -1.0, np.float32)
        for i, t in enumerate(range(a, b)):
            k = int(round(t * r))
            j = y + int(round((t - a) * r))
            if 0 <= k < len(Fw) and 0 <= j < len(R):
                out[i] = float(Fw[k] @ R[j])
        return out


class Chop:
    """A stretch a..b of the sample, and how each candidate change fits it in each source."""

    def __init__(self, a, b):
        self.a, self.b = a, b
        self.t = {}   # (source, cand) -> (fit, place, backwards fit)

    def fill(self, pairs, cands, which):
        for si, pair in enumerate(pairs):
            for ci in which:
                if (si, ci) not in self.t:
                    s, r = cands[ci]
                    self.t[si, ci] = pair.fit(s, r, self.a, self.b)

    def pick(self, si, ci, cands, p, lead_over):
        v, j, _ = self.t[si, ci]
        s, r = cands[ci]
        return {'source': si, 'cand': ci, 'fit': v, 'y': j,
                'lead': v - lead_over, 'adj': v - cost(s, r, p)}

    def own(self, cands, p):
        """Its best change and place, whatever they are; its lead over the best any change does backwards."""
        si, ci = max(self.t, key=lambda k: self.t[k][0] - cost(*cands[k[1]], p))
        back = max(w for (s2, _), (_, _, w) in self.t.items() if s2 == si)
        return self.pick(si, ci, cands, p, back)

    def at(self, ci, cands, p):
        """Its best place with change ci; its lead over change ci backwards."""
        best = None
        for (si, c2), (v, j, w) in self.t.items():
            if c2 == ci and (best is None or v - w > best['lead']):
                best = self.pick(si, ci, cands, p, w)
        return best


def cost(s, r, p):
    """A change's cost to a fit: the less a sample was changed, the likelier."""
    if abs(s) < 1e-6 and abs(r - 1) < 1e-6:
        return 0.0
    return 0.003 + float(p['changePenalty']) * change_of(s, r)


def match_sample(sample, sources, src_spec, sr, hop, p, cands, report):
    Es, ls = log_energy(sample['audio'], sr, hop)
    pairs = [Pair(Es, ls, Er, lr) for Er, lr in src_spec]
    chops = [Chop(a, b) for a, b in chops_of(Es, ls, sr, hop, p['minLength'])]
    thr = float(p['threshold'])
    sure = float(p['distinct'])
    likely = 0.4 * sure
    allc = range(len(cands))
    for i, c in enumerate(chops):
        c.fill(pairs, cands, allc)
        report(0.8 * (i + 1) / max(1, len(chops)))

    # The change the chops sure of themselves agree on, found finely.
    cands = list(cands)
    agreed = None
    if p['consensus'] and chops:
        votes = {}
        for c in chops:
            g = c.own(cands, p)
            if g['fit'] >= thr and g['lead'] >= sure:
                votes[g['cand']] = votes.get(g['cand'], 0) + (c.b - c.a) * g['lead']
        if votes:
            # Pooled with their near neighbours (the next stretch or part-semitone along).
            near = lambda i, k: abs(cands[i][0] - cands[k][0]) <= 0.51 and abs(math.log(cands[i][1] / cands[k][1])) <= 0.06
            pooled = {i: sum(v for k, v in votes.items() if near(i, k)) for i in votes}
            c0 = max(pooled, key=lambda i: (pooled[i], votes[i]))
            s0, r0 = cands[c0]
            fine = [(s0, r0)]
            if abs(s0) > 1e-6 and p['linked']:
                st = float(p['semitoneStep']) / 2
                fine += [(round(s0 + d, 3), round(2 ** ((s0 + d) / 12), 5)) for d in np.linspace(-st, st, 11)]
            elif abs(s0) < 1e-6:
                st = max(0.005, float(p['stretchStep']))
                fine += [(0.0, round(r0 * (1 + d), 4)) for d in np.linspace(-st, st, 11)]
            by = [c for c in chops if c.own(cands, p)['cand'] == c0]
            by.sort(key=lambda c: -(c.b - c.a))
            by = by[:16]
            span = sum(c.b - c.a for c in by)

            def score(ch):
                v = 0.0
                for c in by:
                    si = c.own(cands, p)['source']
                    v += pairs[si].fit(ch[0], ch[1], c.a, c.b)[0] * (c.b - c.a)
                return v / max(1, span)
            scored = {ch: score(ch) for ch in dict.fromkeys(fine)}
            best = max(scored, key=scored.get)
            # A whole semitone, or no stretch at all, when it fits as well.
            snap = (round(best[0]), round(2 ** (round(best[0]) / 12), 5)) if abs(best[0]) > 1e-6 else (0.0, 1.0)
            if snap != best and abs(snap[1] - best[1]) / best[1] < 0.02:
                if snap not in scored:
                    scored[snap] = score(snap)
                if scored[snap] >= scored[best] - 0.004:
                    best = snap
            if best not in cands:
                cands.append(best)
            agreed = cands.index(best)
            for c in chops:
                c.fill(pairs, cands, [agreed])
    report(0.86)

    def choose(c):
        own = c.own(cands, p)
        is_sure = own['fit'] >= thr and own['lead'] >= sure
        if agreed is not None:
            h = c.at(agreed, cands, p)
            h_ok = h is not None and h['fit'] >= thr and h['lead'] >= likely
            if h_ok and (own['adj'] - h['adj'] <= float(p['margin']) or not is_sure):
                return h
        return own if is_sure else None

    found = []
    for c in chops:
        g = choose(c)
        if g:
            found.append({'a': c.a, 'b': c.b, **g})

    # A chop whose fit falls away partway (two chops with no onset between):
    # kept where it fits, the rest matched again.
    min_f = max(2, int(round(p['minLength'] * sr / hop)))
    keep = []
    for g in found:
        s, r = cands[g['cand']]
        sim = pairs[g['source']].along(s, r, g['a'], g['b'], g['y'])
        w = np.convolve(sim, np.ones(7) / 7, 'same')
        good = (w >= max(0.1, g['fit'] - 0.4)) | ~ls[g['a']:g['b']]
        if good.all() or (g['b'] - g['a']) < 3 * min_f:
            keep.append(g)
            continue
        best, run = (0, 0), None
        for i, v in enumerate(list(good) + [False]):
            if v and run is None:
                run = i
            elif not v and run is not None:
                if i - run > best[1] - best[0]:
                    best = (run, i)
                run = None
        u, v = best
        if v - u >= min_f:
            keep.append({**g, 'a': g['a'] + u, 'b': g['a'] + v, 'y': g['y'] + int(round(u * r))})
        for x, y in ((g['a'], g['a'] + u), (g['a'] + v, g['b'])):
            if y - x >= min_f and ls[x:y].any():
                c = Chop(x, y)
                c.fill(pairs, cands, allc)
                h = choose(c)
                if h:
                    keep.append({'a': x, 'b': y, **h})
    report(0.94)

    # Chops that carry on from each other: one match. A short one between
    # two that carry on from each other (a wrong guess for a bit of the same
    # chop) is taken into them.
    keep.sort(key=lambda g: g['a'])
    join_f = int(round(float(p['join']) * sr / hop))
    short_f = int(round(0.3 * sr / hop))

    def carries(h, g):
        (sh, rh), (sg, rg) = cands[h['cand']], cands[g['cand']]
        if h['source'] != g['source'] or abs(sh - sg) > 0.01 or abs(rh / rg - 1) > 0.03 or not (-2 <= g['a'] - h['b'] <= join_f):
            return False
        r = rh
        expect = h['y'] + (g['a'] - h['a']) * r
        return abs(expect - g['y']) <= 2 + 0.03 * (g['a'] - h['a'])

    def take(h, g):
        w0, w1 = h['b'] - h['a'], g['b'] - g['a']
        if w1 > w0 and h['cand'] != g['cand']:
            # The longer one's change; the start where it would put it.
            h['y'] = int(round(g['y'] - (g['a'] - h['a']) * cands[g['cand']][1]))
            h['cand'] = g['cand']
        h['fit'] = (h['fit'] * w0 + g['fit'] * w1) / (w0 + w1)
        h['lead'] = max(h['lead'], g['lead'])
        h['b'] = max(h['b'], g['b'])

    joined = []
    for g in keep:
        if joined and carries(joined[-1], g):
            take(joined[-1], g)
            continue
        if len(joined) >= 2 and joined[-1]['b'] - joined[-1]['a'] <= short_f and carries(joined[-2], g):
            joined.pop()
            take(joined[-1], g)
            continue
        joined.append(dict(g))

    out = []
    t = hop / sr
    dur_s = len(sample['audio']) / sr
    for g in joined:
        s, r = cands[g['cand']]
        src = sources[g['source']]
        a0, a1 = g['a'] * t, min(dur_s, g['b'] * t)
        y0 = g['y'] * t
        if p['refine'] and abs(r - 1) < 1e-6 and abs(s) < 1e-6:
            y0 = refine(sample['audio'], src['audio'], sr, a0, y0, a1 - a0, 1.5 * t)
        y1 = min(len(src['audio']) / sr, y0 + (a1 - a0) * r)
        out.append({
            'sample': sample['id'], 'source': src['id'],
            'sampleStart': round(a0, 4), 'sampleEnd': round(a1, 4),
            'sourceStart': round(max(0.0, y0), 4), 'sourceEnd': round(y1, 4),
            'semitones': round(s, 3), 'rate': round(r, 5),
            'score': round(g['fit'], 3), 'lead': round(g['lead'], 3),
        })
    report(1.0)
    return out


def refine(q, src, sr, a0, y0, dur, search):
    """An unchanged match's source start found to the sample: the waveforms cross-correlated nearby."""
    i0 = int(a0 * sr)
    seg = q[i0:i0 + int(min(dur, 1.0) * sr)]
    if len(seg) < sr * 0.04 or np.abs(seg).max() < 1e-4:
        return y0
    d = int(search * sr)
    j0 = int(y0 * sr) - d
    lo = max(0, j0)
    win = src[lo:j0 + 2 * d + len(seg)]
    if len(win) < len(seg) + 1:
        return y0
    nfft = 1 << int(math.ceil(math.log2(len(win) + len(seg))))
    corr = np.fft.irfft(np.fft.rfft(win, nfft) * np.conj(np.fft.rfft(seg, nfft)), nfft)[:len(win) - len(seg) + 1]
    energy = np.sqrt(np.convolve(win ** 2, np.ones(len(seg)), 'valid')[:len(corr)] + 1e-9)
    nc = corr / (energy * (np.linalg.norm(seg) + 1e-9))
    k = int(np.argmax(nc))
    # Only where the waveforms clearly agree (a filtered or effected chop may not).
    return (lo + k) / sr if nc[k] > 0.5 else y0


def main(path):
    t0 = time.time()
    sr, p, samples, sources = read_job(path)
    if not samples or not sources:
        json.dump({'matches': [], 'error': 'nothing to match'}, sys.stdout)
        return
    cands = candidates(p)
    # Long pairs at a coarser hop, so the comparisons stay quick.
    most = max(len(s['audio']) for s in samples) * sum(len(s['audio']) for s in sources)
    hop = 256 if most / (256 * 256) < 4e7 else 512
    progress(0.01, 'Reading the originals')
    src_spec = [log_energy(s['audio'], sr, hop) for s in sources]
    matches = []
    for i, smp in enumerate(samples):
        base = 0.04 + 0.96 * i / len(samples)
        span = 0.96 / len(samples)
        name = smp.get('name') or smp['id']
        progress(base, f'Matching {name}')
        matches += match_sample(smp, sources, src_spec, sr, hop, p, cands,
                                lambda f, b=base, s=span, nm=name: progress(b + s * f, f'Matching {nm}'))
    progress(1.0, 'Done')
    json.dump({
        'matches': matches, 'candidates': len(cands), 'hop': hop / sr,
        'seconds': round(time.time() - t0, 2),
    }, sys.stdout)


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    main(sys.argv[1])
