// Ausfüllen mit Claude: freie Antwortfelder im Bild finden und Antworten nur auf freie Stellen setzen.
//  - Tintenmaske: dunkle Pixel (gedruckter Text, Schrift, Linien); helles Karo-/Linienpapier zählt nicht als Tinte
//  - Antwortlinien: waagerechte, dünne, lange Striche mit freiem Platz darüber (Lücken „______“, Antwortzeilen)
//  - freie Stelle: Rechteck mit (fast) keiner Tinte; Suche zuerst nach rechts auf derselben Zeile, dann Zeile für Zeile nach unten
// Reine Funktionen auf Pixeldaten, ohne App-Zustand (Einheiten: Pixel des übergebenen Bildes).
const Fill = (() => {
  // Tinte: dunkel genug (gedruckt/geschrieben) oder kräftig farbig (blauer Stift, roter Stempel); Karo-Raster ist hell
  function inkMask(img, thr = 150) {
    const { width: w, height: h, data: d } = img;
    const m = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < m.length; i += 4, j++) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum < thr || (sat > 90 && lum < 200)) m[j] = 1;
    }
    return { m, w, h };
  }

  // Summentabelle: Tinte in beliebigen Rechtecken in O(1)
  function integral(mask) {
    const { m, w, h } = mask, W = w + 1;
    const I = new Int32Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) { row += m[y * w + x]; I[(y + 1) * W + x + 1] = I[y * W + x + 1] + row; }
    }
    return { I, w, h };
  }
  // Anteil Tinte im Rechteck (außerhalb des Bildes: unbekannt → als frei gezählt, Rand wird separat begrenzt)
  function inkRatio(S, x0, y0, x1, y1) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(S.w, Math.ceil(x1)); y1 = Math.min(S.h, Math.ceil(y1));
    if (x1 <= x0 || y1 <= y0) return 0;
    const W = S.w + 1, I = S.I;
    const s = I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0];
    return s / ((x1 - x0) * (y1 - y0));
  }

  // Antwortlinien finden. xh = Höhe eines kleinen x in Pixeln (Maß für Abstände).
  // light = Maske mit hellerer Schwelle (fotografierte Linien sind oft nur grau), S = Summentabelle der normalen Maske,
  // SL = Summentabelle von light. Rückgabe: [{ x0, x1, y }] mit y = Oberkante der Linie (darauf wird geschrieben)
  function findLines(light, S, SL, xh) {
    const { w, h } = light, L = light.m;
    const minLen = Math.max(16, xh * 4), maxThick = Math.max(4, Math.round(xh * 0.45)), holeMax = Math.max(3, Math.round(xh * 0.6));
    // nur dünne Tinte (senkrechte Ausdehnung klein): Linien ja, Buchstaben-Senkrechten nein
    const thin = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      let y = 0;
      while (y < h) {
        if (!L[y * w + x]) { y++; continue; }
        let y1 = y; while (y1 < h && L[y1 * w + x]) y1++;
        if (y1 - y <= maxThick) for (let k = y; k < y1; k++) thin[k * w + x] = 1;
        y = y1;
      }
    }
    // fotografierte Linien sind leicht schräg: drei Pixelzeilen zusammen betrachten
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = thin[i] | (i + w < m.length ? thin[i + w] : 0) | (i + 2 * w < m.length ? thin[i + 2 * w] : 0);
    // 1. waagerechte Läufe je Pixelzeile (kleine Löcher überbrücken)
    const segs = [];
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        if (!m[y * w + x]) { x++; continue; }
        let x1 = x, hole = 0, end = x;
        while (x1 < w && hole <= holeMax) { if (m[y * w + x1]) { end = x1; hole = 0; } else hole++; x1++; }
        if (end - x + 1 >= minLen) segs.push({ x0: x, x1: end, y0: y, y1: y });
        x = end + 1;
      }
    }
    // 2. Läufe benachbarter Pixelzeilen mit großer Überdeckung = dieselbe Linie
    const lines = [];
    for (const s of segs) {
      const G = lines.find((l) => s.y0 - l.y1 <= 1 && Math.min(l.x1, s.x1) - Math.max(l.x0, s.x0) > 0.5 * Math.min(l.x1 - l.x0, s.x1 - s.x0));
      if (G) { G.y1 = s.y0; G.x0 = Math.min(G.x0, s.x0); G.x1 = Math.max(G.x1, s.x1); } else lines.push({ ...s });
    }
    // 3. Enden kürzen, über denen Schrift steht (Linie läuft in ein Wort hinein); dann Platz darüber und darunter prüfen
    const out = [];
    const above = (x, l) => inkRatio(S, x, l.y0 - xh * 1.8, x + 1, l.y0 - Math.max(2, xh * 0.3)) > 0;
    for (const l of lines) {
      while (l.x1 - l.x0 >= minLen && above(l.x0, l)) l.x0++;
      while (l.x1 - l.x0 >= minLen && above(l.x1, l)) l.x1--;
      if (l.x1 - l.x0 < minLen) continue;
      const pad = Math.min(xh * 0.5, (l.x1 - l.x0) * 0.05);
      if (inkRatio(S, l.x0 + pad, l.y0 - xh * 2.2, l.x1 - pad, l.y0 - Math.max(2, xh * 0.3)) > 0.02) continue;
      if (inkRatio(SL, l.x0 + pad, l.y0 - xh * 1.6, l.x1 - pad, l.y0 - Math.max(2, xh * 0.3)) > 0.03) continue;
      // Oberkante eines Kastens: an beiden Enden geht ein Rand nach unten
      const side = (x) => inkRatio(S, x - 3, l.y1 + 2, x + 4, l.y1 + 2 + xh * 1.2) > 0.25;
      if (side(l.x0) && side(l.x1)) continue;
      // direkt darunter frei: sonst ist es die Oberkante einer Textzeile oder eines Kastens
      if (inkRatio(S, l.x0 + pad, l.y1 + 3, l.x1 - pad, l.y1 + 3 + xh * 0.8) > 0.05) continue;
      out.push({ x0: l.x0, x1: l.x1, y: l.y0 });
    }
    out.sort((a, b) => a.y - b.y || a.x0 - b.x0);
    return out.filter((a, i) => !out.slice(0, i).some((b) => Math.abs(a.y - b.y) < xh * 0.6 && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0));
  }

  // Kästchen und Tabellenzellen: rundum von Linien eingeschlossene, annähernd rechteckige Flächen (gedruckt oder von Hand gezeichnet).
  // Rückgabe: [{ x0, y0, x1, y1, frei, tab, zeile, spalte, zeilen, spalten }]; tab = Nummer der Tabelle (0 = einzelnes Kästchen)
  function findCells(mask, S, xh) {
    const { m, w, h } = mask, minW = xh * 2.4, minH = xh * 1.7;
    // Tinte um 1 Pixel dicker: kleine Lücken in gezeichneten Linien schließen
    const wall = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) wall[Y * w + X] = 1; }
    }
    const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), cells = [];
    for (let s = 0; s < seen.length; s++) {
      if (seen[s] || wall[s]) continue;
      let n = 0, area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
      stack[n++] = s; seen[s] = 1;
      while (n) {
        const i = stack[--n], x = i % w, y = (i / w) | 0; area++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x && !seen[i - 1] && !wall[i - 1]) { seen[i - 1] = 1; stack[n++] = i - 1; }
        if (x < w - 1 && !seen[i + 1] && !wall[i + 1]) { seen[i + 1] = 1; stack[n++] = i + 1; }
        if (y && !seen[i - w] && !wall[i - w]) { seen[i - w] = 1; stack[n++] = i - w; }
        if (y < h - 1 && !seen[i + w] && !wall[i + w]) { seen[i + w] = 1; stack[n++] = i + w; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < minW || bh < minH || !x0 || !y0 || x1 === w - 1 || y1 === h - 1 || bw * bh > w * h * 0.5) continue;
      const fuell = area / (bw * bh);
      if (fuell < 0.5) continue;
      const px = bw * 0.06 + 1, py = bh * 0.08 + 1;
      const frei = fuell > 0.8 && inkRatio(S, x0 + px, y0 + py, x1 - px, y1 - py) < 0.004;
      if (!frei && fuell > 0.97) continue;
      cells.push({ x0, y0, x1, y1, frei });
    }
    // Zellen mit gemeinsamer Wand gehören zu einer Tabelle
    const gap = Math.max(6, xh * 0.7), grp = cells.map((_, i) => i);
    const root = (i) => { while (grp[i] !== i) i = grp[i] = grp[grp[i]]; return i; };
    for (let i = 0; i < cells.length; i++) for (let j = 0; j < i; j++) {
      const a = cells[i], b = cells[j], ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if ((ox > 0 && oy < 0 && -oy <= gap) || (oy > 0 && ox < 0 && -ox <= gap)) grp[root(i)] = root(j);
    }
    const byRoot = new Map();
    cells.forEach((c, i) => { const r = root(i); if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(c); });
    let tab = 0;
    const rank = (list, key, tol) => { const v = []; for (const c of [...list].sort((a, b) => a[key] - b[key])) if (!v.length || c[key] - v[v.length - 1] > tol) v.push(c[key]); return v; };
    for (const list of [...byRoot.values()].sort((a, b) => a[0].y0 - b[0].y0)) {
      if (list.length < 2) { list[0].tab = 0; continue; }
      tab++;
      const minh = Math.min(...list.map((c) => c.y1 - c.y0)), minw = Math.min(...list.map((c) => c.x1 - c.x0));
      const rows = rank(list, 'y0', minh * 0.6), cols = rank(list, 'x0', minw * 0.6);
      const at = (v, x, tol) => { let k = 0; while (k + 1 < v.length && x - v[k + 1] > -tol) k++; return k + 1; };
      for (const c of list) { c.tab = tab; c.zeile = at(rows, c.y0, 2); c.spalte = at(cols, c.x0, 2); c.zeilen = rows.length; c.spalten = cols.length; }
    }
    return cells.sort((a, b) => a.tab - b.tab || (a.zeile || 0) - (b.zeile || 0) || (a.spalte || 0) - (b.spalte || 0) || a.y0 - b.y0 || a.x0 - b.x0);
  }

  // Freie Flächen für längere Antworten: nacheinander das jeweils größte leere Rechteck. busy = belegte Rechtecke (Linien, Zellen …)
  function findAreas(S, busy, xh, { left = 0, right = S.w, top = 0, bottom = S.h, max = 8, minW = xh * 9, minH = xh * 3 } = {}) {
    const g = Math.max(2, xh * 0.5), W = Math.ceil(S.w / g), H = Math.ceil(S.h / g);
    const occ = new Uint8Array(W * H);
    const mark = (b, pad) => {
      for (let y = Math.max(0, Math.floor((b.y0 - pad) / g)); y < Math.min(H, Math.ceil((b.y1 + pad) / g)); y++)
        for (let x = Math.max(0, Math.floor((b.x0 - pad) / g)); x < Math.min(W, Math.ceil((b.x1 + pad) / g)); x++) occ[y * W + x] = 1;
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const b = { x0: x * g, y0: y * g, x1: (x + 1) * g, y1: (y + 1) * g };
      if (b.x0 < left || b.x1 > right || b.y0 < top || b.y1 > bottom) occ[y * W + x] = 1;
      else if (inkRatio(S, b.x0 - g, b.y0 - g, b.x1 + g, b.y1 + g) > 0.002) occ[y * W + x] = 1;   // mit etwas Abstand zu Geschriebenem
    }
    for (const b of busy) mark(b, g);
    const out = [], hgt = new Int32Array(W);
    while (out.length < max) {
      hgt.fill(0);
      let best = null;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) hgt[x] = occ[y * W + x] ? 0 : hgt[x] + 1;
        const st = [];
        for (let x = 0; x <= W; x++) {
          const cur = x < W ? hgt[x] : 0; let from = x;
          while (st.length && st[st.length - 1].h > cur) {
            const t = st.pop(); from = t.x;
            const bw = (x - t.x) * g, bh = t.h * g, a = bw ** 1.5 * Math.min(bh, xh * 40);   // lieber breit als hoch
            if (bw >= minW && bh >= minH && (!best || a > best.a)) best = { a, x0: t.x * g, x1: x * g, y0: (y + 1 - t.h) * g, y1: (y + 1) * g };
          }
          if (cur && (!st.length || st[st.length - 1].h < cur)) st.push({ x: from, h: cur });
        }
      }
      if (!best) break;
      out.push({ x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1 }); mark(best, 0);
    }
    return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }

  // Liegt ein Rechteck frei (Tinte und schon gesetzte Antworten)?
  function isFree(S, taken, b, tol = 0.003) {
    if (inkRatio(S, b.x0, b.y0, b.x1, b.y1) > tol) return false;
    return !taken.some((t) => b.x0 < t.x1 && b.x1 > t.x0 && b.y0 < t.y1 && b.y1 > t.y0);
  }

  // Nächste freie Stelle für einen Kasten der Größe bw × (asc über / desc unter der Grundlinie).
  // Suche: gleiche Zeile nach rechts, dann je Zeile darunter (von x nach rechts, dann vom linken Rand bis x).
  function findSpot(S, taken, { x, y, bw, asc, desc, left, right, step, maxY, dx }) {
    const box = (xx, yy) => ({ x0: xx, y0: yy - asc, x1: xx + bw, y1: yy + desc });
    for (let k = 0, yy = y; yy <= maxY; k++, yy = y + k * step) {
      const xs = [];
      for (let xx = k ? x : x; xx + bw <= right; xx += dx) xs.push(xx);
      if (k) for (let xx = left; xx < x && xx + bw <= right; xx += dx) xs.push(xx);
      for (const xx of xs) { const b = box(xx, yy); if (isFree(S, taken, b)) return { x: xx, y: yy }; }
    }
    return null;
  }

  return { inkMask, integral, inkRatio, findLines, findCells, findAreas, isFree, findSpot };
})();
if (typeof module !== 'undefined') module.exports = Fill;
