"""Buchstaben-Baukasten aus den eigenen Notizen bauen (nach der Bauanleitung „Text → eigene Handschrift“).

    python tools/build_glyphs.py <ausgabe.hwb>

Lernen einer beschrifteten Zeile:
  1. grobe Größe aus den Strichhöhen
  2. Striche zu Gruppen (waagerechte Überlappung > 35 % der schmaleren Breite), kleine Teile (i-Punkte, Umlaute)
     zur Gruppe darunter
  3. Wörter an den größten Lücken trennen
  4. Gruppen per dynamischer Programmierung den Buchstaben zuordnen (1:1, 2–3 Buchstaben : 1 Gruppe,
     1 Buchstabe : 2 Gruppen); unsichere Wörter verwerfen; x-Höhe bei Bedarf aus 7 Kandidaten wählen
  5. x-Höhe aus den Kleinbuchstaben, Grundlinie als Ausgleichsgerade durch die Unterkanten (Schräglage weg)
  6. normalisieren (Einheit x-Höhe, Grundlinie y = 0, y nach unten) und auf Plausibilität prüfen
Modell: vier Filter (Ausreißer, Formtreue zum Medoid, Ähnlichkeit zur Ersatzschrift, keine Fremden),
höchstens 8 Varianten je Zeichen, verbundene Zeichen nur bei mindestens 2 Exemplaren.
Die Ausgabe enthält deine Handschrift: nicht ins öffentliche Repo, nur lokal/Drive.
"""
import json, math, os, statistics as st, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skelett

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'daten')
FOLDERS = ['seiten_v2', 'seiten', 'seiten_rest']
LABELS = ['abschrift_v2.json', 'abschrift.json', 'abschrift_neu.json']
PT_TO_PAGE = 1000 / 595          # Notewise-PDF (A4 in pt) → Seiteneinheiten der App
XH_CHARS = set('acemnorsuvwxz')
UPPER_DIGIT = set('ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ0123456789')
ASC = set('bdfhkltäöüß') | UPPER_DIGIT
DESC = set('gjpqy')
BASE_STAND = XH_CHARS | set('bdhkltäöüßi') | UPPER_DIGIT
MAX_VAR, MAX_WORD_VAR = 8, 3


# ---------------- Daten ----------------
def find_page(page):
    for d in FOLDERS:
        f = os.path.join(ROOT, d, page + '.json')
        if os.path.exists(f):
            return f
    return None


def load_lines():
    lines, seen = [], set()
    for lab in LABELS:
        p = os.path.join(ROOT, lab)
        if not os.path.exists(p):
            continue
        for page, tl in json.load(open(p, encoding='utf-8')).items():
            f = find_page(page)
            if not f:
                continue
            for ln in json.load(open(f, encoding='utf-8'))['lines']:
                lid = f'{page}:{ln["n"]}'
                t = (tl.get(str(ln['n'])) or '').strip()
                if t and ln.get('strokes') and lid not in seen:
                    seen.add(lid)
                    lines.append({'id': lid, 'text': t, 'strokes': ln['strokes']})
    return lines


def bbox(pts):
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


# ---------------- 5.1 Größe ----------------
def est_size(strokes):
    hs = sorted(bbox(s)[3] - bbox(s)[1] for s in strokes)
    big = [h for h in hs if h > 0.3 * hs[-1]] or hs
    return st.median(big) * 0.8


# ---------------- 5.2 Gruppen ----------------
class G:
    def __init__(self, idx, s):
        self.idx = [idx]; self.strokes = [s]
        self.x0, self.y0, self.x1, self.y1 = bbox(s)

    def add(self, o):
        self.idx += o.idx; self.strokes += o.strokes
        self.x0 = min(self.x0, o.x0); self.y0 = min(self.y0, o.y0); self.x1 = max(self.x1, o.x1); self.y1 = max(self.y1, o.y1)

    @property
    def w(self): return self.x1 - self.x0

    @property
    def h(self): return self.y1 - self.y0

    def ordered(self):
        return [s for _, s in sorted(zip(self.idx, self.strokes), key=lambda t: t[0])]


def group(strokes, xh):
    items = sorted((G(i, s) for i, s in enumerate(strokes)), key=lambda g: g.x0)
    groups = []
    for g in items:
        if groups:
            last = groups[-1]
            ov = min(last.x1, g.x1) - max(last.x0, g.x0)
            if ov > 0.35 * max(min(last.w, g.w), 0.25 * xh):
                last.add(g); continue
        groups.append(g)
    # i-Punkte, Umlaute: kleine Gruppen zur nächsten großen Gruppe darunter
    small = [g for g in groups if max(g.w, g.h) < 0.4 * xh]
    big = [g for g in groups if max(g.w, g.h) >= 0.4 * xh]
    for d in small:
        best, bd = None, 1e9
        for b in big:
            side = max(0.0, b.x0 - d.x1, d.x0 - b.x1)
            if side <= 0.35 * xh and d.y1 <= b.y0 + b.h / 3 and b.y1 > d.y1:
                dist = max(0.0, b.y0 - d.y1) + side
                if dist < bd:
                    best, bd = b, dist
        if best:
            best.add(d); groups.remove(d)
    groups.sort(key=lambda g: g.x0)
    return groups


# ---------------- 5.3 Wörter ----------------
def split_words(groups, n):
    if len(groups) < n:
        return None
    gaps, right = [], groups[0].x1
    for i in range(1, len(groups)):
        gaps.append((groups[i].x0 - right, i)); right = max(right, groups[i].x1)
    cuts = sorted(i for _, i in sorted(gaps, reverse=True)[:n - 1])
    out, prev = [], 0
    for c in cuts + [len(groups)]:
        out.append(groups[prev:c]); prev = c
    return out


# ---------------- 5.4 Zuordnen ----------------
def exp_char(c):
    if c in "ijlrtf.,:;!'|()1":
        return 0.4
    if c in 'mwMW':
        return 1.4
    if c.isupper():
        return 1.0
    return 0.8


def exp_w(s):
    return sum(exp_char(c) for c in s) + 0.25 * (len(s) - 1)


def align(word, gs, xh):
    n, m = len(word), len(gs)
    INF = float('inf')
    best = [[INF] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]
    best[0][0] = 0.0
    for i in range(n + 1):
        for j in range(m + 1):
            if best[i][j] == INF:
                continue
            for a, b in ((1, 1), (2, 1), (3, 1), (1, 2)):
                if i + a > n or j + b > m:
                    continue
                part = word[i:i + a]
                if a > 1 and not part.isalpha():
                    continue
                e = exp_w(part)
                w = (max(g.x1 for g in gs[j:j + b]) - gs[j].x0) / xh
                c = abs(w - e) / max(e, 0.4) + 0.25 * (a - 1)
                if b == 2:
                    g1, g2 = gs[j], gs[j + 1]
                    touch = (g2.x0 - g1.x1) / xh < 0.15 and min(g1.w, g2.w) / xh < 0.25
                    c += 0.1 if touch else 0.5
                if best[i][j] + c < best[i + a][j + b]:
                    best[i + a][j + b] = best[i][j] + c
                    back[i + a][j + b] = (i, j)
    if best[n][m] == INF:
        return None, INF
    out, i, j = [], n, m
    while (i, j) != (0, 0):
        pi, pj = back[i][j]
        out.append((word[pi:i], gs[pj:j])); i, j = pi, pj
    out.reverse()
    cost = best[n][m] / len(out)
    return (out, cost) if cost <= 0.45 else (None, cost)


def try_line(strokes, words, xh):
    wg = split_words(group(strokes, xh), len(words))
    if not wg:
        return None
    res, ok, cost = [], 0, 0.0
    for w, gs in zip(words, wg):
        al, c = align(w, gs, xh)
        res.append((w, gs, al))
        if al:
            ok += 1; cost += c
    return {'words': res, 'ok': ok, 'cost': cost, 'xh': xh}


def sure_xh(words, wg):
    hs = [g.h for w, gs in zip(words, wg) if len(w) == len(gs) for ch, g in zip(w, gs) if ch in XH_CHARS]
    return st.median(hs) if len(hs) >= 2 else None


def norm(gs, x0, xh, base):
    return [[[(p[0] - x0) / xh, (p[1] - base(p[0])) / xh, p[2] if len(p) > 2 else 0.8] for p in s]
            for g in gs for s in g.ordered()]


def learn_line(ln):
    strokes, words = [s for s in ln['strokes'] if s], ln['text'].split()
    if not strokes or not words:
        return None
    est = est_size(strokes)
    if est <= 0:
        return None
    wg = split_words(group(strokes, est), len(words))
    xh0 = sure_xh(words, wg) if wg else None
    if xh0:
        r = try_line(strokes, words, xh0)
    else:
        cands = [r for r in (try_line(strokes, words, est * f) for f in (0.55, 0.65, 0.75, 0.85, 1.0, 1.15, 1.3)) if r]
        r = max(cands, key=lambda r: (r['ok'], -r['cost'])) if cands else None
    if not r or not r['ok']:
        return None
    # 5.5 genaue x-Höhe und Grundlinie
    singles = [(pieces, g[0]) for w, gs, al in r['words'] if al for pieces, g in al if len(pieces) == 1 and len(g) == 1]
    hs = [g.h for c, g in singles if c in XH_CHARS]
    if len(hs) >= 2:
        xh = st.median(hs)
    else:
        bs = [g.h for c, g in singles if c in BASE_STAND]
        xh = st.median(bs) / 1.5 if bs else r['xh']
    pts = [((g.x0 + g.x1) / 2, g.y1) for c, g in singles if c in BASE_STAND]
    slope = 0.0
    if len(pts) >= 3:
        mx = st.mean(p[0] for p in pts); my = st.mean(p[1] for p in pts)
        vx = sum((p[0] - mx) ** 2 for p in pts)
        if vx > 0:
            slope = max(-0.1, min(0.1, sum((p[0] - mx) * (p[1] - my) for p in pts) / vx))
    off = st.median(p[1] - slope * p[0] for p in pts) if pts else st.median(g.y1 for w, gs, al in r['words'] for g in gs)
    base = lambda x: off + slope * x
    # 5.6 normalisieren, 5.7 prüfen
    out = {'xh': xh, 'pieces': [], 'words': [], 'gaps': [], 'spaces': []}
    prev_end = None
    for wi, (w, gs, al) in enumerate(r['words']):
        if prev_end is not None:
            out['spaces'].append((gs[0].x0 - prev_end) / xh)
        prev_end = max(g.x1 for g in gs)
        if not al:
            continue
        good = True
        for k, (letters, g) in enumerate(al):
            x0, x1 = g[0].x0, max(gg.x1 for gg in g)
            gap = None
            if k + 1 < len(al):
                gap = (al[k + 1][1][0].x0 - x1) / xh
                if -0.3 <= gap <= 1.5:
                    out['gaps'].append(gap)
                else:
                    gap = None
            v = {'s': norm(g, x0, xh, base), 'w': (x1 - x0) / xh, 'g': gap, 'src': f"{ln['id']}@{wi}.{k}"}
            if v['w'] > 5 or not plausible(letters, v):
                good = False; continue
            out['pieces'].append((letters, v))
        if good and len(w) >= 2:
            out['words'].append((w, {'s': norm(gs, gs[0].x0, xh, base), 'w': (prev_end - gs[0].x0) / xh, 'src': f"{ln['id']}@{wi}"}))
    return out


def extent(v):
    ys = [p[1] for s in v['s'] for p in s]
    return min(ys), max(ys)


def plausible(key, v):
    top, bot = extent(v)
    h, w = bot - top, v['w']
    if len(key) > 1:
        if not (-3.4 <= top <= -0.5 and -0.4 <= bot <= 2.2) or w < 0.75 * exp_w(key):
            return False
        if any(c in ASC for c in key) and top >= -1.05:
            return False
        if any(c in DESC for c in key) and bot <= 0.25:
            return False
        return True
    c = key
    if not (0.02 <= w <= 4):
        return False
    rng = lambda t0, t1, b0, b1: t0 <= top <= t1 and b0 <= bot <= b1
    if c in XH_CHARS: return rng(-1.6, -0.55, -0.35, 0.45)
    if c == 'i': return rng(-2.4, -0.8, -0.35, 0.45)
    if c == 'j': return rng(-2.4, -0.6, 0.25, 2.2)
    if c in 'äöü': return rng(-2.6, -1.0, -0.35, 0.45)
    if c in 'gpqy': return rng(-1.7, -0.45, 0.25, 2.2)
    if c == 'f': return rng(-3.4, -2.0, -0.35, 2.2)
    if c in 'bdhkltß': return rng(-3.4, -1.05, -0.35, 0.6)
    if c in UPPER_DIGIT: return rng(-3.4, -0.95, -0.4, 0.6)
    if c in '.,:;': return h < 1.3 and -0.5 <= bot <= 1.0
    if c in '-–': return h < 0.6 and -1.2 <= top <= -0.1
    return True


# ---------------- 6. Modell ----------------
def raster(v, cols=10, rows=16):
    """Belegungsraster: x relativ zur Breite, y fest von -2,4 bis +1,2 x-Höhen; Mitte 1, Nachbarn 0,3"""
    g = [0.0] * (cols * rows)
    w = max(v['w'], 0.05)
    for s in v['s']:
        seq = s if len(s) > 1 else s * 2
        for a, b in zip(seq, seq[1:]):
            n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05))
            for k in range(n + 1):
                x = a[0] + (b[0] - a[0]) * k / n; y = a[1] + (b[1] - a[1]) * k / n
                cx = min(cols - 1, max(0, int(x / w * cols))); cy = min(rows - 1, max(0, int((y + 2.4) / 3.6 * rows)))
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        xx, yy = cx + dx, cy + dy
                        if 0 <= xx < cols and 0 <= yy < rows:
                            i = yy * cols + xx
                            g[i] = max(g[i], 1.0 if dx == dy == 0 else 0.3)
    return g


def cos(a, b):
    num = sum(x * y for x, y in zip(a, b))
    den = math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))
    return num / den if den else 0.0


def without_outliers(vs):
    if len(vs) < 3:
        return vs
    ex = [extent(v) for v in vs]
    mw, mt, mb = st.median(v['w'] for v in vs), st.median(e[0] for e in ex), st.median(e[1] for e in ex)
    mh = mb - mt
    return [v for v, e in zip(vs, ex)
            if abs(v['w'] - mw) <= 0.45 * mw + 0.1 and abs(e[0] - mt) <= 0.3 * mh + 0.15 and abs(e[1] - mb) <= 0.3 * mh + 0.15]


def form_true(vs):
    """nur Varianten, die dem Medoid (typischsten Exemplar) ähneln; typischste zuerst"""
    if len(vs) < 3:
        return vs
    rs = [raster(v) for v in vs]
    sims = [[cos(a, b) for b in rs] for a in rs]
    med = max(range(len(vs)), key=lambda i: sum(sims[i]))
    order = sorted(range(len(vs)), key=lambda i: -sims[med][i])
    return [vs[i] for i in order if sims[med][i] >= 0.45]


SK = skelett.load()
SRC = {}


def skeleton_ref(key):
    x, strokes = 0.0, []
    for c in key:
        g = SK.get(c)
        if not g:
            return None
        strokes += [[[p[0] + x, p[1], p[2]] for p in s] for s in g['s']]
        x += g['w'] + 0.25
    return {'s': strokes, 'w': x - 0.25}


def skeleton_like(key, vs):
    ref = skeleton_ref(key)
    if not ref:
        return vs
    r = raster(ref)
    return [v for v in vs if (len(key) == 1 and v['w'] < 0.45) or cos(raster(v), r) >= 0.3]


def without_strangers(lib):
    """Variante raus, wenn sie dem Vorbild eines anderen Zeichens deutlich ähnlicher ist als ihren Geschwistern"""
    protos = {k: raster(vs[0]) for k, vs in lib.items() if len(k) == 1 and len(vs) >= 5}
    out = {}
    for k, vs in lib.items():
        if len(k) != 1 or len(vs) < 2:
            out[k] = vs; continue
        rs = [raster(v) for v in vs]
        keep = []
        for i, r in enumerate(rs):
            own = st.mean(cos(r, q) for j, q in enumerate(rs) if j != i)
            if not any(o != k and cos(r, p) >= 0.88 and cos(r, p) > own + 0.1 for o, p in protos.items()):
                keep.append(vs[i])
        out[k] = keep
    return out


def thin(v, step=0.04):
    out = []
    for s in v['s']:
        keep = [s[0]]
        for p in s[1:-1]:
            if math.hypot(p[0] - keep[-1][0], p[1] - keep[-1][1]) >= step:
                keep.append(p)
        if len(s) > 1:
            keep.append(s[-1])
        out.append([[round(p[0], 3), round(p[1], 3), round(p[2], 2)] for p in keep])
    r = {'s': out, 'w': round(v['w'], 3)}
    if v.get('g') is not None:
        r['g'] = round(v['g'], 3)
    return r


def build(lines):
    raw, words, gaps, spaces, xhs, pres = {}, {}, [], [], [], []
    stats = {'lines': len(lines), 'learned': 0}
    for ln in lines:
        r = learn_line(ln)
        if not r:
            continue
        stats['learned'] += 1
        xhs.append(r['xh']); gaps += r['gaps']; spaces += [s for s in r['spaces'] if 0.3 <= s <= 4]
        for k, v in r['pieces']:
            raw.setdefault(k, []).append(v)
            pres += [p[2] for s in v['s'] for p in s]
        for w, v in r['words']:
            words.setdefault(w, []).append(v)
    excl = {}
    xp = os.path.join(ROOT, 'ausschluss.json')
    if os.path.exists(xp):
        excl = json.load(open(xp, encoding='utf-8'))
    drop = lambda k, v: excl.get(k) == '*' or v.get('src') in (excl.get(k) or [])
    raw = {k: [v for v in vs if not drop(k, v)] for k, vs in raw.items()}
    words = {k: [v for v in vs if not drop('#' + k, v)] for k, vs in words.items()}
    lib = {}
    for k, vs in raw.items():
        vs = skeleton_like(k, form_true(without_outliers(vs)))
        if vs and (len(k) == 1 or len(vs) >= 2):
            lib[k] = vs
    lib = without_strangers(lib)
    lib = {k: vs[:MAX_VAR] for k, vs in lib.items() if vs and (len(k) == 1 or len(vs) >= 2)}
    # ganze Wörter (Zusatz zur Anleitung): nur, wenn Breite und grobes Aussehen zu den eigenen Einzelbuchstaben
    # passen; fängt falsch abgegrenzte Wörter ab (z. B. „Da“, das in Wahrheit „ist“ war)
    g0 = st.median(gaps) if gaps else 0.25

    def word_ok(w, v):
        x, S = 0.0, []
        for c in w:
            if c not in lib:
                return False
            u = lib[c][0]
            S += [[[p[0] + x, p[1], p[2]] for p in s] for s in u['s']]; x += u['w'] + g0
        ref = {'s': S, 'w': x - g0}
        n = 6 * len(w)
        return 0.7 <= v['w'] / max(ref['w'], 0.05) <= 1.4 and cos(raster(v, n), raster(ref, n)) >= 0.6

    wl = {}
    for w, vs in words.items():
        vs = form_true(without_outliers([v for v in vs if word_ok(w, v)]))
        if vs:
            wl[w] = vs[:MAX_WORD_VAR]
    # Herkunft je Variante für die Sichtprüfung (nur lokal, nicht in der .hwb)
    SRC.clear()
    SRC.update({k: [v.get('src') for v in vs] for k, vs in lib.items()})
    SRC.update({'#' + k: [v.get('src') for v in vs] for k, vs in wl.items()})
    lib = {k: [thin(v) for v in vs] for k, vs in lib.items()}
    wl = {k: [thin(v) for v in vs] for k, vs in wl.items()}
    stats['pieces'] = sum(len(v) for v in raw.values())
    meta = {
        'v': 2, 'kind': 'glyphs',
        'gap': round(st.median(gaps), 3) if gaps else 0.25,
        'space': round(st.median(spaces), 3) if spaces else 1.0,
        'xhPage': round(st.median(xhs) * PT_TO_PAGE, 3),      # typische x-Höhe in Seiteneinheiten der App
        'pressure': round(st.median(pres), 3) if pres else 0.8,
        'stats': stats,
    }
    return meta, lib, wl


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    out = args[0] if args else 'meine-buchstaben.hwb'
    meta, glyphs, words = build(load_lines())
    singles = sorted((k for k in glyphs if len(k) == 1), key=lambda k: -len(glyphs[k]))
    print('Zeilen:', meta['stats'])
    print('Einzelzeichen:', len(singles), ' '.join(f'{k}:{len(glyphs[k])}' for k in singles))
    print('Verbunden:', ' '.join(f'{k}:{len(v)}' for k, v in glyphs.items() if len(k) > 1))
    print('ganze Wörter:', len(words))
    print('Lücke, Wortabstand, x-Höhe (Seite), Druck:', meta['gap'], meta['space'], meta['xhPage'], meta['pressure'])
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'meta': meta, 'glyphs': glyphs, 'words': words}, f, ensure_ascii=False, separators=(',', ':'))
    print(out, round(os.path.getsize(out) / 1e6, 2), 'MB')
    json.dump(SRC, open(os.path.join(ROOT, 'buchstaben_herkunft.json'), 'w', encoding='utf-8'), ensure_ascii=False)


if __name__ == '__main__':
    main()
