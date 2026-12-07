"""Sichtprüfung: alle Varianten des Baukastens nummeriert auf Bögen zeichnen.
    python tools/glyph_sheet.py <datei.hwb> <ordner>   → bogen_00.png …  (Zeile = Zeichen, Zahl = Variante)"""
import json, sys, os
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt

L = json.load(open(sys.argv[1], encoding='utf-8'))
out = sys.argv[2]
keys = sorted(L['glyphs'], key=lambda k: (len(k) > 1, k))
per = 22
for b in range(0, len(keys), per):
    part = keys[b:b + per]
    fig, axes = plt.subplots(len(part), 1, figsize=(14, 0.95 * len(part)))
    for ax, k in zip(axes, part):
        x = 0
        for i, v in enumerate(L['glyphs'][k]):
            for s in v['s']:
                ax.plot([p[0] + x for p in s], [-p[1] for p in s], color='#1b2a4a', lw=1.1)
            ax.text(x, 1.15, str(i), fontsize=7, color='red')
            x += max(v['w'], 0.4) + 0.9
        ax.axhline(0, color='#ddd', lw=0.4, zorder=0)
        ax.set_xlim(-2.2, max(x, 14)); ax.set_ylim(-1.6, 3.2)
        ax.text(-2.0, 0.8, repr(k), fontsize=11, color='blue')
        ax.set_aspect('equal'); ax.axis('off')
    plt.tight_layout(); fig.savefig(os.path.join(out, f'bogen_{b // per:02d}.png'), dpi=70, facecolor='white'); plt.close(fig)
print(len(keys), 'Zeichen')
