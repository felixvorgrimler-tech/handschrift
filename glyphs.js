// Text aus echten eigenen Buchstaben setzen (Buchstaben-Baukasten, .hwb-Datei aus tools/build_glyphs.py).
// Ablauf je Wort: ganzes echtes Wort, sonst möglichst lange echte Stücke („ch“, „st“, „en“) bzw. einzelne
// Buchstaben, zufällige Varianten, leicht wandernde Grundlinie. Dauert nur Millisekunden.
// Einheiten der Datei: x-Höhen, Grundlinie bei y = 0, y wächst nach unten.
const Glyphs = (() => {
  let lib = null;          // { meta, glyphs, words }

  // Ersatz für Zeichen, die in den eigenen Notizen nie vorkamen (einfache Einzelstriche)
  const ell = (cx, cy, rx, ry, a0 = 0, a1 = Math.PI * 2, n = 18) =>
    Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (a1 - a0) * i / n; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a), 1]; });
  const dot = (x, y) => [[x, y, 1], [x + 0.04, y + 0.02, 1]];
  const FALLBACK = {
    '0': { w: 0.9, s: [ell(0.45, -1.05, 0.45, 1.05)] },
    '6': { w: 0.9, s: [[[0.75, -2.0, 1], [0.35, -1.5, 1], [0.1, -0.8, 1], ...ell(0.45, -0.5, 0.38, 0.5, Math.PI, 3 * Math.PI)]] },
    '!': { w: 0.25, s: [[[0.12, -2.0, 1], [0.1, -0.55, 1]], dot(0.1, -0.05)] },
    '?': { w: 0.8, s: [[...ell(0.4, -1.55, 0.36, 0.42, Math.PI, 2.3 * Math.PI, 12), [0.38, -0.55, 1]], dot(0.38, -0.05)] },
    ';': { w: 0.3, s: [dot(0.15, -0.75), [[0.17, -0.12, 1], [0.12, 0.3, 1]]] },
    ':': { w: 0.25, s: [dot(0.12, -0.75), dot(0.12, -0.08)] },
    '"': { w: 0.4, s: [[[0.08, -2.1, 1], [0.06, -1.7, 1]], [[0.3, -2.1, 1], [0.28, -1.7, 1]]] },
    '„': { w: 0.4, s: [[[0.1, -0.1, 1], [0.04, 0.3, 1]], [[0.32, -0.1, 1], [0.26, 0.3, 1]]] },
    '“': { w: 0.4, s: [[[0.06, -1.7, 1], [0.12, -2.1, 1]], [[0.28, -1.7, 1], [0.34, -2.1, 1]]] },
    '%': { w: 1.0, s: [[[0.9, -2.0, 1], [0.1, 0, 1]], ell(0.22, -1.65, 0.16, 0.25), ell(0.78, -0.35, 0.16, 0.25)] },
    '&': { w: 1.0, s: [[[0.95, 0, 1], [0.2, -1.4, 1], ...ell(0.4, -1.65, 0.2, 0.3, Math.PI * 0.2, Math.PI * 1.9, 10), [0.2, -0.6, 1], ...ell(0.4, -0.35, 0.3, 0.35, Math.PI, Math.PI * 1.9, 8), [0.9, -0.8, 1]]] },
    '+': { w: 0.8, s: [[[0.05, -0.6, 1], [0.75, -0.6, 1]], [[0.4, -1.0, 1], [0.4, -0.2, 1]]] },
    '=': { w: 0.8, s: [[[0.05, -0.8, 1], [0.75, -0.8, 1]], [[0.05, -0.4, 1], [0.75, -0.4, 1]]] },
    '/': { w: 0.7, s: [[[0.65, -2.0, 1], [0.05, 0.2, 1]]] },
    '(': { w: 0.4, s: [ell(0.4, -0.9, 0.3, 1.2, Math.PI * 0.65, Math.PI * 1.35, 10)] },
    ')': { w: 0.4, s: [ell(0.0, -0.9, 0.3, 1.2, -Math.PI * 0.35, Math.PI * 0.35, 10)] },
    '-': { w: 0.7, s: [[[0.05, -0.95, 1], [0.65, -0.98, 1]]] },
    '.': { w: 0.1, s: [dot(0.03, -0.05)] },
    ',': { w: 0.2, s: [[[0.12, -0.12, 1], [0.06, 0.3, 1]]] },
  };
  const UML = { 'ä': 'a', 'ö': 'o', 'ü': 'u', 'Ä': 'A', 'Ö': 'O', 'Ü': 'U' };

  function use(data) {
    if (!data || !data.glyphs || !data.meta || data.meta.kind !== 'glyphs') throw new Error('Keine Buchstaben-Datei (.hwb)');
    lib = data;
    return stats();
  }
  const ready = () => !!lib;
  function stats() {
    if (!lib) return null;
    const keys = Object.keys(lib.glyphs);
    return { chars: keys.filter((k) => k.length === 1).length, pieces: keys.filter((k) => k.length > 1).length, words: Object.keys(lib.words || {}).length };
  }

  const pick = (vs, rnd) => vs[Math.floor(rnd() * vs.length) % vs.length];
  const scaled = (v, f) => ({ w: v.w * f, s: v.s.map((s) => s.map((p) => [p[0] * f, p[1] * f, p[2]])) });

  // eine Variante für ein Zeichen (auch mit Ersatz: Groß/klein getauscht, Umlaut = Grundbuchstabe + Punkte)
  function glyph(ch, rnd) {
    const G = lib.glyphs;
    // seltene Satzzeichen (kaum Beispiele, oft falsch zerlegt): lieber die saubere Ersatzform
    if (G[ch] && !(FALLBACK[ch] && /[^\p{L}\p{N}]/u.test(ch) && G[ch].length < 3)) return pick(G[ch], rnd);
    const sw = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
    if (UML[ch] && (G[UML[ch]] || G[sw])) {
      const b = glyph(UML[ch], rnd);
      if (b) {
        const top = Math.min(...b.s.flat().map((p) => p[1]));
        const y = top - 0.35, m = b.w / 2;
        return { w: b.w, s: [...b.s, dot(m - 0.18, y), dot(m + 0.14, y)] };
      }
    }
    if (sw !== ch && sw.length === 1 && G[sw]) return scaled(pick(G[sw], rnd), ch === sw.toLowerCase() ? 0.72 : 1.35);
    return FALLBACK[ch] || null;
  }

  // Wort in möglichst wenige vorhandene Stücke zerlegen (lange echte Stücke bevorzugt, fehlende Zeichen teuer)
  function cover(word) {
    const G = lib.glyphs, n = word.length;
    const best = new Array(n + 1).fill(null);
    best[0] = { c: 0, keys: [] };
    for (let i = 0; i < n; i++) {
      if (!best[i]) continue;
      for (let j = i + 1; j <= Math.min(n, i + 4); j++) {
        const k = word.slice(i, j);
        const have = !!G[k];
        if (!have && j > i + 1) continue;
        const c = best[i].c + (have ? 1 : 3);
        if (!best[j] || c < best[j].c) best[j] = { c, keys: [...best[i].keys, k] };
      }
    }
    return best[n].keys;
  }

  // ein Wort setzen → { s: Striche (x ab 0), w: Breite } in x-Höhen
  function word(w, rnd) {
    const W = lib.words || {};
    const dy = (rnd() - 0.5) * 0.1, sz = 1 + (rnd() - 0.5) * 0.05;
    if (W[w] && rnd() < 0.85) {
      const v = pick(W[w], rnd);
      return { w: v.w * sz, s: v.s.map((s) => s.map((p) => [p[0] * sz, p[1] * sz + dy, p[2]])) };
    }
    const out = [];
    let x = 0, drift = dy, first = true;
    for (const k of cover(w)) {
      const v = k.length > 1 ? pick(lib.glyphs[k], rnd) : k === 'ß' && !lib.glyphs['ß'] ? word('ss', rnd) : glyph(k, rnd);
      if (!v) { x += 0.6; continue; }
      if (!first) x += lib.meta.gap * (0.7 + rnd() * 0.5);
      first = false;
      for (const s of v.s) out.push(s.map((p) => [x + p[0] * sz, p[1] * sz + drift, p[2]]));
      x += v.w * sz;
      drift += (rnd() - 0.5) * 0.04;
    }
    return { w: x, s: out };
  }

  // Text auf Zeilen setzen. opts: x, y (Grundlinie der ersten Zeile), right, lineSpacing, next(y) → nächste Zeile
  // Ergebnis: [{ x, y, strokes: [[[x,y,p]…]…] }] in Seitenkoordinaten
  function layout(text, opts) {
    const rnd = opts.rnd || Math.random;
    const pitch = Math.min(6.5, Math.max(3.5, lib.meta.pitch || 5));
    const u = opts.lineSpacing / pitch * (opts.size || 1);       // eine x-Höhe in Seiteneinheiten
    const space = (lib.meta.space || 1.4);
    const lines = [];
    let y = opts.y;
    for (const para of text.replace(/\r/g, '').split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      let cur = [], x = 0;
      const flush = () => { lines.push({ x: opts.x, y, strokes: cur }); cur = []; x = 0; y = opts.next(y); };
      if (!words.length) { flush(); continue; }
      for (const t of words) {
        let wd = word(t, rnd);
        const avail = (opts.right - opts.x) / u;
        if (x > 0 && x + space + wd.w > avail) flush();
        if (wd.w > avail) {        // einzelnes überlanges Wort: auf die Zeilenbreite stauchen
          const f = avail / wd.w;
          wd = { w: avail, s: wd.s.map((s) => s.map((p) => [p[0] * f, p[1], p[2]])) };
        }
        const x0 = x > 0 ? x + space * (0.85 + rnd() * 0.3) : 0;
        for (const s of wd.s) cur.push(s.map((p) => [opts.x + (x0 + p[0]) * u, y + p[1] * u, Math.min(1, p[2] * 0.58)]));
        x = x0 + wd.w;
      }
      flush();
    }
    return lines;
  }

  return { use, ready, stats, layout };
})();
