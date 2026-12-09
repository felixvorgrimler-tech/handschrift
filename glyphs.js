// Text aus echten eigenen Buchstaben setzen (Buchstaben-Baukasten, .hwb-Datei aus tools/build_glyphs.py),
// nach der Bauanleitung „Text → eigene Handschrift“:
//  - je Zeichen zufällige echte Variante (nie zweimal hintereinander dieselbe), gelernte Verbindungen („ch“, „en“)
//    mit 80 % Wahrscheinlichkeit, dazu (eigene Ergänzung) manchmal ein ganzes echtes Wort
//  - Schwankungen je Buchstabe (Größe, Höhe, Drehung), je Wort (Größe), je Zeile (Anfang, Neigung, Welle)
//  - fehlende Zeichen: Umlaut aus Grundbuchstabe + eigenem i-Punkt, sonst Ersatzschrift (skelett.json),
//    sonst Unicode-Normalisierung, zuletzt ein sichtbares „?“
//  - Hoch-/Tiefstellung, Akzente (Vektorpfeil, Strich, Punkt, Dach, Tilde)
// Einheiten der Datei: x-Höhen, Grundlinie bei y = 0, y wächst nach unten.
const Glyphs = (() => {
  let lib = null;            // { meta, glyphs, words }
  let SK = null;             // Ersatzschrift: Zeichen → { w, s: [[ [x,y], … ], …] }
  let last = {};             // zuletzt benutzte Variante je Zeichen
  let R = Math.random;

  const SUP_ON = '', SUB_ON = '', IDX_OFF = '';
  const SUPMAP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')', 'ⁿ': 'n', 'ⁱ': 'i' };
  const SUBMAP = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')',
    'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o', 'ₓ': 'x', 'ₕ': 'h', 'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm', 'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't', 'ᵢ': 'i', 'ⱼ': 'j', 'ᵣ': 'r', 'ᵤ': 'u', 'ᵥ': 'v' };
  const ACCENTS = { '⃗': 'vec', '̅': 'bar', '̄': 'bar', '̇': 'dot', '̈': 'ddot', '̂': 'hat', '̃': 'tilde' };
  const REPL = { '−': '-', '—': '–', '′': "'", '″': '"', '∗': '*', '⋅': '·', '‚': ',', '‘': "'", '’': "'", '«': '"', '»': '"' };
  const UML = { 'ä': 'a', 'ö': 'o', 'ü': 'u', 'Ä': 'A', 'Ö': 'O', 'Ü': 'U' };

  // angenäherte Normalverteilung, auf ±2,5 σ begrenzt
  const um = (m, s) => m + s * Math.max(-2.5, Math.min(2.5, (R() + R() + R() - 1.5) * 2));

  // ---------------- Ersatzschrift ----------------
  function parsePath(path) {
    const t = path.trim().split(/\s+/);
    const pts = [];
    let cur = null, i = 0;
    const cv = (x, y) => [x / 20, (y - 30) / 20];
    while (i < t.length) {
      if (t[i] === 'C') {
        const c1 = cv(+t[i + 1], +t[i + 2]), c2 = cv(+t[i + 3], +t[i + 4]), e = cv(+t[i + 5], +t[i + 6]);
        i += 7;
        for (let k = 1; k <= 12; k++) {
          const u = k / 12, m = 1 - u;
          pts.push([m * m * m * cur[0] + 3 * m * m * u * c1[0] + 3 * m * u * u * c2[0] + u * u * u * e[0],
            m * m * m * cur[1] + 3 * m * m * u * c1[1] + 3 * m * u * u * c2[1] + u * u * u * e[1]]);
        }
        cur = e;
      } else {
        const p = cv(+t[i], +t[i + 1]); i += 2;
        if (cur) {   // gerade Abschnitte auf Abstände ≤ 0,1 unterteilen
          const n = Math.max(1, Math.ceil(Math.hypot(p[0] - cur[0], p[1] - cur[1]) / 0.1));
          for (let k = 1; k <= n; k++) pts.push([cur[0] + (p[0] - cur[0]) * k / n, cur[1] + (p[1] - cur[1]) * k / n]);
        } else pts.push(p);
        cur = p;
      }
    }
    return pts;
  }
  function useSkeleton(data) {
    SK = {};
    for (const [ch, spec] of Object.entries(data)) {
      if (ch.length > 1 && ch.startsWith('_')) continue;   // _info
      SK[ch] = { w: spec[0] / 20, s: spec.slice(1).map(parsePath) };
    }
  }
  async function loadSkeleton() {
    if (SK) return;
    const r = await fetch('skelett.json');
    useSkeleton(await r.json());
  }
  // „vermenschlichen“: Schräge, Breite, weiches Zittern; Druck = null (bekommt später ein natürliches Profil)
  function humanSkeleton(g) {
    const slant = um(0.06, 0.04), sw = um(1, 0.06), wave = um(4, 1), ph = R() * 6.28;
    const s = g.s.map((st) => {
      let len = 0;
      return st.map((p, i) => {
        if (i) len += Math.hypot(p[0] - st[i - 1][0], p[1] - st[i - 1][1]);
        return [p[0] * sw - p[1] * slant + 0.03 * Math.sin(len * wave + ph), p[1] + 0.03 * Math.cos(len * wave + ph), null];
      });
    });
    return { w: g.w * sw, s };
  }

  // ---------------- Bibliothek ----------------
  function use(data) {
    if (!data || !data.glyphs || !data.meta || data.meta.kind !== 'glyphs') throw new Error('Keine Buchstaben-Datei (.hwb)');
    lib = data; last = {};
    return stats();
  }
  const ready = () => !!lib;
  function stats() {
    if (!lib) return null;
    const keys = Object.keys(lib.glyphs);
    return { chars: keys.filter((k) => k.length === 1).length, pieces: keys.filter((k) => k.length > 1).length, words: Object.keys(lib.words || {}).length };
  }
  // x-Höhe in Seiteneinheiten: eigene gelernte Größe, auf 20–45 % des Zeilenabstands begrenzt
  // (Anleitung: ab 28 %; gesenkt, damit die eigene, etwas kleinere Schrift unverändert bleibt)
  function xHeight(lineSpacing) {
    const own = lib.meta.xhPage || lineSpacing * 0.3;
    return Math.min(0.45 * lineSpacing, Math.max(0.2 * lineSpacing, own));
  }

  function pick(key) {
    const vs = lib.glyphs[key];
    if (!vs || !vs.length) return null;
    let i = Math.floor(R() * vs.length);
    if (vs.length > 1 && i === last[key]) i = (i + 1 + Math.floor(R() * (vs.length - 1))) % vs.length;
    last[key] = i;
    return vs[i];
  }
  // eigener i-Punkt (Strich oben in einem „i“), sonst ein kurzer Strich
  function iDot() {
    const v = lib.glyphs.i && pick('i');
    if (v) {
      const small = v.s.filter((s) => Math.max(...s.map((p) => p[1])) < -0.9);
      if (small.length) {
        const s = small[0], cx = s.reduce((a, p) => a + p[0], 0) / s.length, cy = s.reduce((a, p) => a + p[1], 0) / s.length;
        return s.map((p) => [p[0] - cx, p[1] - cy, p[2]]);
      }
    }
    return [[-0.03, 0, null], [0.03, 0.02, null]];
  }
  function umlaut(base) {
    const b = glyph(base, false);
    if (!b) return null;
    const top = Math.min(...b.s.flat().map((p) => p[1])) - 0.38;
    const dots = [0.3, 0.7].map((f) => iDot().map((p) => [p[0] + b.w * f, p[1] + top, p[2]]));
    return { w: b.w, s: [...b.s, ...dots], g: b.g };
  }
  // eine Glyphe für ein Zeichen (Ausweich-Reihenfolge wie in der Anleitung)
  function glyph(ch, fallbackQ = true) {
    if (UML[ch] && (lib.glyphs[ch] || []).length < 2) { const u = umlaut(UML[ch]); if (u) return u; }
    const own = pick(ch);
    if (own) return own;
    if (SK && SK[ch]) return humanSkeleton(SK[ch]);
    const n = REPL[ch] || ch.normalize('NFKC');
    if (n !== ch && [...n].length === 1) return glyph(n, fallbackQ);
    if (!fallbackQ) return null;
    return pick('?') || (SK && SK['?'] ? humanSkeleton(SK['?']) : null);
  }

  // ---------------- Wort ----------------
  // Ergebnis: { items: [{ s: Striche (x-Höhen, x ab Wortanfang), x0, x1, brk }], w }
  // brk = hier darf ein überlanges Wort umbrochen werden (nicht innerhalb einer Hoch-/Tiefstellung)
  function word(text) {
    const W = lib.words || {};
    const wsz = um(1, 0.03);
    const plain = !/[-̀-ͯ⃐-⃿]/.test(text) && ![...text].some((c) => SUPMAP[c] || SUBMAP[c]);
    if (plain && W[text] && R() < 0.5) {        // ganzes echtes Wort (eigene Ergänzung)
      const v = W[text][Math.floor(R() * W[text].length)];
      const s = v.s.map((st) => st.map((p) => [p[0] * wsz, p[1] * wsz, p[2]]));
      return { items: [{ s, x0: 0, x1: v.w * wsz, brk: true, sz: wsz }], w: v.w * wsz };
    }
    const chars = [...text];
    const items = [];
    const stack = [];          // 'sup' | 'sub'
    let x = 0, prevGap = 0, i = 0;
    while (i < chars.length) {
      let c = chars[i];
      if (c === SUP_ON || c === SUB_ON) { stack.push(c === SUP_ON ? 'sup' : 'sub'); x += 0.12 * wsz; i++; continue; }
      if (c === IDX_OFF) { stack.pop(); i++; continue; }
      if (ACCENTS[c]) { if (items.length) accent(items[items.length - 1], ACCENTS[c]); i++; continue; }
      let mode = null;
      if (SUPMAP[c]) { c = SUPMAP[c]; mode = 'sup'; } else if (SUBMAP[c]) { c = SUBMAP[c]; mode = 'sub'; }
      // Verbindungen („sch“, „ch“, „en“) nur in normaler Schrift
      let n = 1, v = null;
      if (!mode && !stack.length) {
        for (const k of [3, 2]) {
          const part = chars.slice(i, i + k);
          const key = part.join('');
          if (part.length === k && part.every((q) => /\p{L}/u.test(q)) && lib.glyphs[key] && R() < 0.8) {
            v = pick(key); n = k; break;
          }
        }
      }
      if (!v) v = glyph(c);
      i += n;
      if (!v) { x += 0.5 * wsz; continue; }
      // Größe und Lage (Hoch-/Tiefstellung auch verschachtelt)
      const stk = mode ? [...stack, mode] : stack;
      let off = 0, scale = 1;
      for (const m of stk) { off += (m === 'sup' ? -1.3 : 0.5) * scale; scale *= 0.62; }
      if (mode) x += 0.12 * wsz;
      const sz = wsz * um(1, 0.035) * scale, dy = um(0, 0.035);
      const rot = um(0, 0.025), co = Math.cos(rot), si = Math.sin(rot), w2 = v.w / 2;
      const s = v.s.map((st) => st.map((p) => {
        const lx = p[0] - w2, ly = p[1] + dy;
        return [x + (w2 + co * lx - si * ly) * sz, off * wsz + (si * lx + co * ly) * sz, p[2]];
      }));
      items.push({ s, x0: x, x1: x + v.w * sz, brk: !stk.length, sz });
      // Lücke danach: gemessene Lücke dieser Variante, zur Hälfte zum Median gezogen (einzelne gemessene Lücken
      // sind oft eigentlich Wortabstände), mit Schwankung
      const mg = lib.meta.gap ?? 0.25, vg = v.g ?? mg;
      const g = Math.max(-0.15, Math.min(0.6, (vg + mg) / 2 * um(1, 0.15)));
      prevGap = g * sz;
      x += v.w * sz + prevGap;
    }
    return { items, w: Math.max(0, x - prevGap) };
  }
  // Akzent über die letzte Glyphe zeichnen (0,3 über ihrer Oberkante)
  function accent(it, kind) {
    const sz = it.sz || 1;
    const top = Math.min(...it.s.flat().map((p) => p[1])) - 0.3 * sz, a = it.x0, b = Math.max(it.x1, a + 0.4 * sz), m = (a + b) / 2;
    const P = (x, y) => [x, y, null];
    const dot = (dx) => iDot().map((p) => [p[0] * sz + m + dx, p[1] * sz + top, p[2]]);
    let add = [];
    if (kind === 'vec') add = [[P(a, top), P(b, top)], [P(b - 0.18 * sz, top - 0.12 * sz), P(b, top), P(b - 0.18 * sz, top + 0.12 * sz)]];
    else if (kind === 'bar') add = [[P(a, top), P(b, top)]];
    else if (kind === 'dot') add = [dot(0)];
    else if (kind === 'ddot') add = [dot(-0.15 * sz), dot(0.15 * sz)];
    else if (kind === 'hat') add = [[P(m - 0.2 * sz, top + 0.1 * sz), P(m, top - 0.12 * sz), P(m + 0.2 * sz, top + 0.1 * sz)]];
    else if (kind === 'tilde') add = [Array.from({ length: 9 }, (_, k) => P(m + (k / 8 - 0.5) * 0.5 * sz, top + 0.06 * sz * Math.sin(k / 8 * 6.28)))];
    it.s.push(...add);
  }

  // ---------------- Zeilen ----------------
  // opts: x, y (Grundlinie der ersten Zeile), right, lineSpacing, next(y) → nächste Grundlinie,
  //       pressure (eigener Druck), rnd (Zufall, für Tests fest)
  // Ergebnis: [{ y, strokes: [[[x,y,p]…]…] }] in Seitenkoordinaten
  function layout(text, opts) {
    R = opts.rnd || Math.random;
    const xh = opts.xh || xHeight(opts.lineSpacing);
    const own = opts.pressure || 0.5, medP = lib.meta.pressure || 0.8;
    const avail = (opts.right - opts.x) / xh;
    const lines = [];
    let y = opts.y, cur = null;
    const newLine = () => {
      if (cur) { lines.push(cur); y = opts.next(y); }
      cur = { y, x: um(0, 0.12), slope: um(0, 0.008), amp: um(0, 0.05), wl: 5 + R() * 6, ph: R() * 6.28, items: [], started: false };
    };
    newLine();
    const paras = text.split('\n');
    paras.forEach((para, pi) => {
      for (const t of para.split(/ +/).filter(Boolean)) {
        const wd = word(t);
        const space = cur.started ? (lib.meta.space || 1) * um(1, 0.15) : 0;
        if (cur.started && cur.x + space + wd.w > avail) newLine();
        else cur.x += space;
        if (wd.w > avail - cur.x) {      // länger als eine Zeile: zeichenweise umbrechen
          let base = 0;
          for (const it of wd.items) {
            if (cur.started && it.brk && it.x0 > base && cur.x + (it.x1 - base) > avail) { newLine(); base = it.x0; }
            cur.items.push({ s: it.s, dx: cur.x - base });
            cur.started = true;
          }
          cur.x += wd.w - base;
        } else {
          for (const it of wd.items) cur.items.push({ s: it.s, dx: cur.x });
          cur.x += wd.w;
        }
        cur.started = true;
      }
      if (pi < paras.length - 1) newLine();
    });
    lines.push(cur);
    // in Seitenkoordinaten: Grundlinie mit Neigung und Welle; Druck an den eigenen angleichen
    return lines.map((ln) => {
      const base = (x) => ln.y + ln.slope * x * xh + ln.amp * xh * Math.sin(x / ln.wl * 6.283 + ln.ph);
      const strokes = [];
      for (const it of ln.items) {
        for (const st of it.s) {
          if (!st.length) continue;
          const tot = st.reduce((a, p, k) => a + (k ? Math.hypot(p[0] - st[k - 1][0], p[1] - st[k - 1][1]) : 0), 0) || 1;
          let L = 0;
          strokes.push(st.map((p, k) => {
            if (k) L += Math.hypot(p[0] - st[k - 1][0], p[1] - st[k - 1][1]);
            const gx = it.dx + p[0];
            const pr = p[2] == null ? (0.42 + 0.22 * Math.sin(Math.PI * L / tot)) * own / 0.5 : p[2] * own / medP;
            return [opts.x + gx * xh, base(gx) + p[1] * xh, Math.max(0.05, Math.min(1, pr))];
          }));
        }
      }
      return { y: ln.y, strokes };
    }).filter((l) => l.strokes.length);
  }

  // geübte Zeichen in die Bibliothek: neue Proben zuerst, höchstens 8 je Zeichen
  function addSamples(ch, vs) {
    if (!lib || !vs.length) return 0;
    lib.glyphs[ch] = [...vs, ...(lib.glyphs[ch] || [])].slice(0, 8);
    last = {};
    return lib.glyphs[ch].length;
  }
  const count = (ch) => (lib && lib.glyphs[ch] ? lib.glyphs[ch].length : 0);
  const data = () => lib;
  return { use, ready, stats, layout, loadSkeleton, useSkeleton, xHeight, addSamples, count, data };
})();
