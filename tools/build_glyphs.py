"""Buchstaben-Baukasten aus den eigenen Notizen bauen (wie die „Handschrift-App“-Bauanleitung, Abschnitt 9).

    python tools/build_glyphs.py [--ocr] <ausgabe.hwb>

1. Lernen: Zeilen mit bekanntem Text (Abschriften; mit --ocr zusätzlich sicher erkannte Zeilen) werden zerlegt:
   - Striche, die sich waagerecht überlappen, bilden ein Zeichen (t-Strich, i-Punkt, Umlaute).
   - Die größten Lücken trennen die Wörter.
   - Zeichengruppen werden den Buchstaben über die typische Buchstabenbreite zugeordnet (dynamische Programmierung):
     ein Strich-Block kann ein Buchstabe sein oder mehrere verbundene („ch“, „en“, „sch“).
   - Nur Zuordnungen, deren Breiten gut passen, werden übernommen.
2. Prüfen: je Zeichen nur Varianten, die dem typischen Aussehen ähneln (Ausreißer = falsch zerlegt).
3. Ausgabe: JSON mit mehreren echten Varianten je Zeichen, Paar und häufigem Wort, alles in x-Höhen
   relativ zur Grundlinie. Die Datei enthält deine Handschrift: nicht ins öffentliche Repo, nur lokal/Drive.
"""
import json, math, os, random, statistics as st, sys, glob

ROOT = os.path.join(os.path.dirname(__file__), '..', 'daten')
SOURCES = [('seiten_v2', 'abschrift_v2.json'), ('seiten', 'abschrift.json')]
XH_CHARS = set('acemnorsuvwxz')
XH_RATIO = 1.45     # typische Blockhöhe / x-Höhe (in build() aus den gut messbaren Zeilen bestimmt)
MAX_VAR = 14          # höchstens so viele Varianten je Zeichen/Paar in der Datei
MAX_WORD_VAR = 4
COST_MAX = 0.10      # mittlere Breitenabweichung (log²) je Block, darüber gilt die Zuordnung als unsicher


def bbox(s):
    xs = [p[0] for p in s]; ys = [p[1] for p in s]
    return min(xs), min(ys), max(xs), max(ys)


def clusters(strokes):
    """Striche, die sich waagerecht überlappen, gehören zu einem Block."""
    items = sorted(((bbox(s), s) for s in strokes if len(s) > 1), key=lambda t: t[0][0])
    out = []
    for b, s in items:
        if out and b[0] <= out[-1]['x1']:
            c = out[-1]; c['strokes'].append(s)
            c['x1'] = max(c['x1'], b[2]); c['y0'] = min(c['y0'], b[1]); c['y1'] = max(c['y1'], b[3])
        else:
            out.append({'x0': b[0], 'x1': b[2], 'y0': b[1], 'y1': b[3], 'strokes': [s]})
    return out


def load_lines(extra=None):
    seen, lines = set(), []
    for folder, ab in SOURCES:
        abp = os.path.join(ROOT, ab)
        if not os.path.exists(abp):
            continue
        texts = json.load(open(abp, encoding='utf-8'))
        for page, tl in texts.items():
            f = os.path.join(ROOT, folder, page + '.json')
            if page in seen or not os.path.exists(f):
                continue
            seen.add(page)
            for ln in json.load(open(f, encoding='utf-8'))['lines']:
                t = (tl.get(str(ln['n'])) or '').strip()
                if t and ln.get('strokes'):
                    lines.append({'id': f'{page}:{ln["n"]}', 'text': t, 'strokes': ln['strokes'], 'src': 'abschrift'})
    if extra:
        for it in extra:
            if it['id'].split(':')[0] not in seen:
                lines.append(it)
    return lines


def split_words(cl, n):
    """n Wörter: an den n-1 größten Lücken trennen."""
    if len(cl) < n:
        return None
    gaps = sorted(range(1, len(cl)), key=lambda i: cl[i]['x0'] - cl[i - 1]['x1'], reverse=True)[:n - 1]
    groups, prev = [], 0
    for c in sorted(gaps) + [len(cl)]:
        groups.append(cl[prev:c]); prev = c
    return groups


def align(word, blocks, cw, xh):
    """Buchstaben den Blöcken zuordnen: (Buchstabenfolge, Blockfolge)-Paare mit kleinster Breitenabweichung.
    Ein Block = 1–4 Buchstaben, oder ein Buchstabe = 2–3 Blöcke (z. B. „k“, „E“ aus getrennten Strichen)."""
    n, m = len(word), len(blocks)
    INF = float('inf')
    best = [[INF] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]
    best[0][0] = 0.0
    exp = lambda a, b: sum(cw.get(ch, 0.55) for ch in word[a:b]) + 0.08 * (b - a - 1)
    width = lambda a, b: (blocks[b - 1]['x1'] - blocks[a]['x0']) / xh
    for i in range(n + 1):
        for j in range(m + 1):
            if best[i][j] == INF:
                continue
            steps = [(a, 1) for a in range(1, 5)] + [(1, b) for b in (2, 3)]
            for a, b in steps:
                if i + a > n or j + b > m:
                    continue
                e, w = exp(i, i + a), width(j, j + b)
                c = math.log(max(w, 0.02) / max(e, 0.02)) ** 2 + (0.05 * (a - 1)) + (0.15 * (b - 1))
                if best[i][j] + c < best[i + a][j + b]:
                    best[i + a][j + b] = best[i][j] + c
                    back[i + a][j + b] = (i, j)
    if best[n][m] == INF:
        return None, INF
    out, i, j = [], n, m
    while (i, j) != (0, 0):
        pi, pj = back[i][j]
        out.append((word[pi:i], blocks[pj:j]))
        i, j = pi, pj
    out.reverse()
    return out, best[n][m] / max(1, len(out))


def line_metrics(groups, words):
    """Grundlinie und x-Höhe einer Zeile aus den Blöcken der x-Höhen-Buchstaben (a, c, e, m, n, o …)."""
    bottoms, heights = [], []
    for w, g in zip(words, groups):
        if len(g) == len(w):
            for ch, c in zip(w, g):
                if ch in XH_CHARS:
                    bottoms.append(c['y1']); heights.append(c['y1'] - c['y0'])
    if len(heights) >= 3:
        return st.median(bottoms), st.median(heights)
    # zu wenig einzelne Buchstaben (verbundene Schrift): aus allen Blöcken schätzen
    # (Median der Unterkanten = Grundlinie; Median der Blockhöhen / XH_RATIO = x-Höhe)
    cl = [c for g in groups for c in g]
    if len(cl) < 4:
        return None, None
    return st.median(c['y1'] for c in cl), st.median(c['y1'] - c['y0'] for c in cl) / XH_RATIO


def norm_strokes(blocks, x0, base, xh):
    return [[[round((p[0] - x0) / xh, 3), round((p[1] - base) / xh, 3), round(p[2], 2)] for p in s]
            for c in blocks for s in c['strokes']]


def raster(v, rows=14, cols=None):
    """grobes Bild: feste Höhe (Oberlänge bis Unterlänge), Breite aufs Stück bezogen; Linien statt nur Punkte, leicht weichgezeichnet"""
    cols = cols or rows
    g = [0.0] * (rows * cols)
    w = max(v['w'], 0.05)
    for s in v['s']:
        for a, b in zip(s, s[1:] or s):
            for t in (0, .25, .5, .75):
                x = a[0] + (b[0] - a[0]) * t; y = a[1] + (b[1] - a[1]) * t
                cx = min(cols - 1, max(0, int(x / w * cols))); cy = min(rows - 1, max(0, int((y + 2.0) / 2.6 * rows)))
                g[cy * cols + cx] = 1.0
    o = [0.0] * (rows * cols)
    for y in range(rows):
        for x in range(cols):
            tot = c = 0
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if 0 <= x + dx < cols and 0 <= y + dy < rows:
                        tot += g[(y + dy) * cols + x + dx]; c += 1
            o[y * cols + x] = tot / c
    return o


def dist(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b))


def typical(vs, keep):
    """Ausreißer weg: übliche Strichzahl, typische Breite/Höhe, dann die dem Medoid (typischsten Exemplar) ähnlichsten Varianten."""
    if len(vs) >= 4:
        # zusätzliche oder fehlende Striche = falsch zerlegt (z. B. „l“ mit fremdem i-Punkt, „t“ ohne Querstrich)
        cnt = {}
        for v in vs:
            cnt[len(v['s'])] = cnt.get(len(v['s']), 0) + 1
        mode = max(cnt, key=cnt.get)
        same = [v for v in vs if len(v['s']) == mode]
        if len(same) >= 3:
            vs = same
    if len(vs) >= 4:
        ws = [v['w'] for v in vs]
        hs = [max(p[1] for s in v['s'] for p in s) - min(p[1] for s in v['s'] for p in s) for v in vs]
        mw, mh = st.median(ws), st.median(hs)
        vs = [v for v, w, h in zip(vs, ws, hs) if 0.7 * mw <= w <= 1.4 * mw and 0.75 * mh <= h <= 1.3 * mh] or vs
    if len(vs) >= 4:
        rs = [raster(v) for v in vs]
        tot = [sum(dist(r, q) for q in rs) for r in rs]
        med = rs[tot.index(min(tot))]
        d = [dist(r, med) for r in rs]
        order = sorted(range(len(vs)), key=lambda i: (d[i], vs[i]['cost']))
        return [vs[i] for i in order[:min(keep, max(2, len(vs) // 2))]]
    vs.sort(key=lambda v: v['cost'])
    return vs[:keep]


def grounded(ch, v):
    """Buchstaben stehen auf der Grundlinie: mindestens ein längerer senkrechter Strich muss bis zur Grundlinie reichen.
    Fängt Stücke ab, die nur aus i-Punkt und einem Rest bestehen (der eigentliche Strich hing am Nachbarn)."""
    if not ch.isalpha():
        return True
    for s in v['s']:
        ys = [p[1] for p in s]
        if max(ys) >= -0.2 and max(ys) - min(ys) >= 0.45:
            return True
    return False


def extent(v):
    """oberste und unterste Stelle (y) eines Stücks"""
    ys = [p[1] for s in v['s'] for p in s]
    return min(ys), max(ys)


def compose_ref(key, singles, gap):
    """Bezugsbild für ein Paar/Wort: die typischen Einzelbuchstaben nebeneinander"""
    x, strokes = 0.0, []
    for ch in key:
        v = singles.get(ch) or singles.get(ch.swapcase())
        if not v:
            return None
        strokes += [[[p[0] + x, p[1]] for p in s] for s in v['s']]
        x += v['w'] + gap
    return {'s': strokes, 'w': x - gap}


def consistent(groups, singles, gap, limit, min_keep):
    """Mehrbuchstabige Stücke prüfen: Breite und grobes Aussehen müssen zu den eigenen Einzelbuchstaben passen.
    Fängt falsch zerlegte Stücke ab (z. B. ein „G“, das als „st“ eingeordnet war, oder ein „e“ als „ie“)."""
    out, dd = {}, {}
    for k, vs in groups.items():
        ref = compose_ref(k, singles, gap)
        if not ref:
            continue
        cols = 8 * len(k)
        R = raster(ref, 14, cols)
        rt, rb = extent(ref)
        dots = sum(1 for ch in k if ch in 'ijäöü')
        ok = lambda v: (len(v['s']) >= 1 + dots and abs(extent(v)[0] - rt) <= 0.35 and abs(extent(v)[1] - rb) <= 0.35)
        dd[k] = [(v, dist(raster(v, 14, cols), R) / len(k), v['w'] / max(ref['w'], 0.05)) for v in vs if ok(v)]
    allD = sorted(d for arr in dd.values() for _, d, _ in arr)
    if not allD:
        return out
    lim = limit * allD[len(allD) // 2]
    for k, arr in dd.items():
        good = [v for v, d, r in arr if d <= lim and 0.75 <= r <= 1.35]
        if len(good) >= min_keep:
            out[k] = good
    return out


def thin(strokes, step=0.05):
    """Punkte ausdünnen (Mindestabstand in x-Höhen) und runden: kleinere Datei, gleiches Aussehen"""
    out = []
    for s in strokes:
        keep = [s[0]]
        for p in s[1:-1]:
            if math.hypot(p[0] - keep[-1][0], p[1] - keep[-1][1]) >= step:
                keep.append(p)
        if len(s) > 1:
            keep.append(s[-1])
        out.append([[round(p[0], 2), round(p[1], 2), round(p[2], 1)] for p in keep])
    return out


def calibrate(lines):
    """Verhältnis Blockhöhe/x-Höhe auf Zeilen bestimmen, die genug einzelne x-Höhen-Buchstaben haben."""
    global XH_RATIO
    r = []
    for ln in lines:
        words = ln['text'].split()
        g = split_words(clusters(ln['strokes']), len(words))
        if not g:
            continue
        hs = [c['y1'] - c['y0'] for w, gg in zip(words, g) if len(gg) == len(w) for ch, c in zip(w, gg) if ch in XH_CHARS]
        if len(hs) >= 3:
            r.append(st.median(c['y1'] - c['y0'] for gg in g for c in gg) / st.median(hs))
    if r:
        XH_RATIO = st.median(r)


def build(lines):
    calibrate(lines)
    # Durchgang 1: einfache Wörter (Blockzahl = Buchstabenzahl) → typische Breite je Buchstabe
    widths = {}
    prepared = []
    for ln in lines:
        words = ln['text'].split()
        cl = clusters(ln['strokes'])
        groups = split_words(cl, len(words))
        if not groups:
            continue
        base, xh = line_metrics(groups, words)
        if not xh or xh <= 0:
            continue
        prepared.append((ln, words, groups, base, xh))
        for w, g in zip(words, groups):
            if len(g) == len(w):
                for ch, c in zip(w, g):
                    widths.setdefault(ch, []).append((c['x1'] - c['x0']) / xh)
    cw = {ch: st.median(v) for ch, v in widths.items() if len(v) >= 3}
    # Zeilenabstand der Vorlage (für die Größe in der App): Abstand der Grundlinien benachbarter Zeilen
    pitch = []
    byPage = {}
    for ln, words, groups, base, xh in prepared:
        pg, n = ln['id'].rsplit(':', 1)
        byPage.setdefault(pg, []).append((int(n), base, xh))
    for pg, arr in byPage.items():
        arr.sort()
        for (n1, b1, x1), (n2, b2, x2) in zip(arr, arr[1:]):
            if n2 == n1 + 1 and b2 > b1:
                pitch.append((b2 - b1) / ((x1 + x2) / 2))
    # Durchgang 2: alle Wörter zuordnen
    glyphs, words_out, gaps, spaces = {}, {}, [], []
    stats = {'lines': len(prepared), 'words': 0, 'aligned': 0}
    for ln, words, groups, base, xh in prepared:
        for wi, (w, g) in enumerate(zip(words, groups)):
            stats['words'] += 1
            if wi > 0:
                spaces.append((g[0]['x0'] - groups[wi - 1][-1]['x1']) / xh)
            al, cost = align(w, g, cw, xh)
            if not al or cost > COST_MAX:
                continue
            stats['aligned'] += 1
            x0 = g[0]['x0']
            wv = {'s': norm_strokes(g, x0, base, xh), 'w': round((g[-1]['x1'] - x0) / xh, 3), 'cost': cost}
            if len(w) >= 2:
                words_out.setdefault(w, []).append(wv)
            prev = None
            for letters, blocks in al:
                bx0 = blocks[0]['x0']
                if prev is not None:
                    gaps.append((bx0 - prev) / xh)
                prev = blocks[-1]['x1']
                glyphs.setdefault(letters, []).append({'s': norm_strokes(blocks, bx0, base, xh),
                                                       'w': round((blocks[-1]['x1'] - bx0) / xh, 3), 'cost': cost})
    gap = st.median([g for g in gaps if -0.3 < g < 1.0])
    singles = {k: typical([v for v in vs if grounded(k, v)] or vs, MAX_VAR) for k, vs in glyphs.items() if len(k) == 1}
    medoid = {k: vs[0] for k, vs in singles.items() if vs}
    multi = {k: typical(vs, MAX_VAR) for k, vs in glyphs.items() if len(k) > 1 and len(vs) >= 2}
    multi = consistent(multi, medoid, gap, 1.3, 2)
    wordsel = consistent({k: typical(vs, MAX_WORD_VAR) for k, vs in words_out.items()}, medoid, gap, 1.4, 1)
    stats['dropped_pairs'] = sum(1 for k, vs in glyphs.items() if len(k) > 1 and len(vs) >= 2) - len(multi)
    pack = lambda vs: [{'s': thin(v['s']), 'w': v['w']} for v in vs]
    out_g = {k: pack(vs) for k, vs in list(singles.items()) + list(multi.items())}
    out_w = {k: pack(vs) for k, vs in wordsel.items()}
    meta = {
        'v': 1, 'kind': 'glyphs',
        'gap': round(gap, 3),
        'space': round(st.median([s for s in spaces if 0.2 < s < 3]), 3),
        'pitch': round(st.median(pitch), 3) if pitch else 3.2,   # Zeilenabstand in x-Höhen
        'stats': stats,
    }
    return meta, out_g, out_w


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    out = args[0] if args else 'meine-buchstaben.hwb'
    extra = None
    if '--ocr' in sys.argv:
        ocrf = os.path.join(ROOT, 'ocr_zeilen.json')
        extra = json.load(open(ocrf, encoding='utf-8')) if os.path.exists(ocrf) else None
    lines = load_lines(extra)
    meta, glyphs, words = build(lines)
    singles = sorted((k for k in glyphs if len(k) == 1), key=lambda k: -len(glyphs[k]))
    print('Blockhöhe/x-Höhe:', round(XH_RATIO, 2))
    print('Zeilen:', len(lines), '| genutzt:', meta['stats'])
    print('Einzelzeichen:', len(singles), ' '.join(f'{k}:{len(glyphs[k])}' for k in singles))
    print('Paare/Silben:', sum(1 for k in glyphs if len(k) > 1), '| ganze Wörter:', len(words))
    print('Abstand Buchstaben/Wörter/Zeilen (x-Höhen):', meta['gap'], meta['space'], meta['pitch'])
    data = {'meta': meta, 'glyphs': glyphs, 'words': words}
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print(out, round(os.path.getsize(out) / 1e6, 2), 'MB')


if __name__ == '__main__':
    main()
