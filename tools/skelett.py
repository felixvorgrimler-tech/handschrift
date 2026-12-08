"""Einstrich-Ersatzschrift (skelett.json) lesen: Pfade → Punktlisten in x-Höhen (Grundlinie y = 0, y nach unten)."""
import json, math, os

HERE = os.path.dirname(os.path.abspath(__file__))


def parse_path(path, step=0.1):
    """'x y x y C c1x c1y c2x c2y x y …' → [[x, y], …] in x-Höhen, dicht abgetastet."""
    tok = path.split()
    pts, i, cur = [], 0, None
    conv = lambda x, y: (float(x) / 20, (float(y) - 30) / 20)
    while i < len(tok):
        if tok[i] == 'C':
            c1, c2, e = conv(tok[i + 1], tok[i + 2]), conv(tok[i + 3], tok[i + 4]), conv(tok[i + 5], tok[i + 6])
            i += 7
            n = 12
            for k in range(1, n + 1):
                t = k / n; m = 1 - t
                pts.append((m ** 3 * cur[0] + 3 * m * m * t * c1[0] + 3 * m * t * t * c2[0] + t ** 3 * e[0],
                            m ** 3 * cur[1] + 3 * m * m * t * c1[1] + 3 * m * t * t * c2[1] + t ** 3 * e[1]))
            cur = e
        else:
            p = conv(tok[i], tok[i + 1]); i += 2
            if cur is not None:   # gerade Abschnitte unterteilen
                d = math.hypot(p[0] - cur[0], p[1] - cur[1])
                n = max(1, int(d / step))
                for k in range(1, n + 1):
                    pts.append((cur[0] + (p[0] - cur[0]) * k / n, cur[1] + (p[1] - cur[1]) * k / n))
            else:
                pts.append(p)
            cur = p
    return [[x, y] for x, y in pts]


def load():
    data = json.load(open(os.path.join(HERE, '..', 'skelett.json'), encoding='utf-8'))
    out = {}
    for ch, spec in data.items():
        if len(ch) > 1 and ch.startswith('_'):   # _info
            continue
        out[ch] = {'w': spec[0] / 20, 's': [[[x, y, 0.5] for x, y in parse_path(p)] for p in spec[1:]]}
    return out


if __name__ == '__main__':
    import sys
    import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
    sk = load()
    keys = list(sk)
    per = 26
    rows = [keys[i:i + per] for i in range(0, len(keys), per)]
    fig, axes = plt.subplots(len(rows), 1, figsize=(16, 1.6 * len(rows)))
    for ax, row in zip(axes, rows):
        x = 0
        for ch in row:
            for s in sk[ch]['s']:
                ax.plot([p[0] + x for p in s], [-p[1] for p in s], color='#1b2a4a', lw=1.4)
            x += sk[ch]['w'] + 0.5
        ax.axhline(0, color='#ccc', lw=0.5); ax.axhline(-1, color='#eee', lw=0.5)
        ax.set_aspect('equal'); ax.axis('off')
    plt.tight_layout(); fig.savefig(sys.argv[1], dpi=80, facecolor='white')
