// Notiz-App mit KI-Handschrift.
(function () {
  'use strict';

  const PAGE_W = 1000;        // Seitenbreite in Einheiten
  const TOP = 90;             // erste Linie
  const LEFT = 70;            // Rand links (Text-Einfügen)
  const RIGHT = 965;          // Rand rechts
  // Seiten im A4-Format wie in Notewise (3508 × 4960): eine App-Seite wird genau eine Notewise-Seite
  let PAGE_H = Math.round(PAGE_W * 4960 / 3508);   // 1414 (A4 hoch); je Notiz anders, siehe setPageSize
  let PAGE_MM = 210;          // echte Seitenbreite in mm (für Rastergröße und PDF-Export)
  const PAGE_SIZES = { A5: [148, 210], A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4], Legal: [215.9, 355.6], Quadrat: [210, 210] };
  function sizeDims(z) {
    const d = PAGE_SIZES[(z && z.name) || 'A4'] || PAGE_SIZES.A4;
    return z && z.landscape ? [d[1], d[0]] : d;
  }
  const sizeHeight = (z) => { const [w, hh] = sizeDims(z); return (!z || (z.name || 'A4') === 'A4') && !(z && z.landscape) ? 1414 : Math.round(PAGE_W * hh / w); };
  function setPageSize(z) {
    PAGE_H = sizeHeight(z);
    PAGE_MM = sizeDims(z)[0];
    document.documentElement.style.setProperty('--page-ratio', `${PAGE_W} / ${PAGE_H}`);
  }
  const BOTTOM = 60;          // unterer Rand: keine Linie tiefer als PAGE_H − BOTTOM
  // Seiten mit eigener Größe (wie Notewise: Arbeitsblätter, Querformat, A3 – mittig untereinander, gleicher Maßstab).
  // note.sizes = [[breite, höhe], …] in Einheiten (A4 hoch = PAGE_W × 1414); Seiten ohne Eintrag: PAGE_W × PAGE_H.
  // Seite p liegt waagerecht bei pX(p) … pX(p) + pW(p) (um die Mitte der A4-Breite), senkrecht ab pTop(p).
  let LAYOUT = null;   // null = alle Seiten gleich groß
  function setPageLayout(sizes) {
    if (!sizes || !sizes.length) { LAYOUT = null; return; }
    const top = [], w = [], h = [];
    let y = 0, maxW = PAGE_W, minX = 0;
    for (const [pw, ph] of sizes) {
      top.push(y); w.push(pw); h.push(ph); y += ph;
      maxW = Math.max(maxW, pw); minX = Math.min(minX, (PAGE_W - pw) / 2);
    }
    LAYOUT = { top, w, h, end: y, minX, maxX: minX + maxW };
  }
  const sized = (p) => !!LAYOUT && p >= 0 && p < LAYOUT.w.length;
  const pW = (p) => (sized(p) ? LAYOUT.w[p] : PAGE_W);
  const pH = (p) => (sized(p) ? LAYOUT.h[p] : PAGE_H);
  const pX = (p) => (PAGE_W - pW(p)) / 2;
  const pTop = (p) => {
    if (!LAYOUT) return p * PAGE_H;
    const n = LAYOUT.top.length;
    return p < n ? LAYOUT.top[Math.max(0, p)] : LAYOUT.end + (p - n) * PAGE_H;
  };
  const pageOf = (y) => {
    if (!LAYOUT) return Math.max(0, Math.floor(y / PAGE_H));
    if (y >= LAYOUT.end) return LAYOUT.top.length + Math.floor((y - LAYOUT.end) / PAGE_H);
    let lo = 0, hi = LAYOUT.top.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (LAYOUT.top[m] <= y) lo = m; else hi = m - 1; }
    return lo;
  };
  // waagerechter Bereich aller Seiten
  const spanX0 = () => (LAYOUT ? LAYOUT.minX : 0), spanX1 = () => (LAYOUT ? LAYOUT.maxX : PAGE_W);
  const TILE = 512;   // Kachelgröße in Pixeln
  // Notewise-Karo („Alphabet Handwritten Grid“): Kästchen 120 Notewise-Einheiten, erste Linie bei 84
  // (gemessen an einem importierten Export). Eine Kästchenzeile = eine Schreibzeile, wie in deinen Notizen.
  const NW_UNIT = 3508 / PAGE_W;
  const GRID = 120 / NW_UNIT, GRID_OFF = 84 / NW_UNIT;
  const nwGrid = () => state.settings.paper === 'nwgrid';
  // erste Schreiblinie einer Seite, linker und rechter Rand: deine Zeilen beginnen auf der ersten
  // Kästchenlinie (~3 % der Breite) und gehen bis ~98 % der Breite
  const firstLine = () => (nwGrid() ? GRID_OFF + GRID : TOP);
  const leftEdge = () => (nwGrid() ? GRID_OFF + 6 : LEFT);
  const rightEdge = () => (nwGrid() ? 978 : RIGHT);
  const COLORS = ['#000000', '#D10000', '#FEC800', '#0009D1', '#03D100'];   // Notewise-Stiftfarben
  const PAD_H = 150, PAD_LINE = 105;

  const SAMPLE_SENTENCES = [
    'Franz jagt im komplett verwahrlosten Taxi quer durch Bayern.',
    'Heute schreibe ich ein paar Worte, damit die KI mich kennt.',
    'Wir treffen uns morgen um halb acht vor dem Bahnhof.',
    'Bitte vergiss nicht, Milch, Brot und Kaffee zu kaufen.',
    'Das Wetter ist seit Tagen wirklich herrlich, oder?',
    'Jakob wohnt mit seiner Familie in einem alten Haus.',
    'Am Wochenende fahren wir an den See und grillen.',
    'Vielen Dank, das war wirklich sehr nett von dir!',
  ];

  const APP_VERSION = '2026-12-12a';   // bei jeder Änderung hochzählen (Anzeige in den Einstellungen)
  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ---------------- Speicher (IndexedDB, Rückfall: Arbeitsspeicher) ----------------
  const Store = window.NativeKV || (() => {
    const mem = new Map();
    let dbp = null;
    function open() {
      if (!dbp) {
        dbp = new Promise((res, rej) => {
          const r = indexedDB.open('handschrift', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('kv');
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      }
      return dbp;
    }
    async function get(k) {
      try {
        const db = await open();
        return await new Promise((res, rej) => {
          const q = db.transaction('kv').objectStore('kv').get(k);
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
      } catch (e) { return mem.get(k); }
    }
    // (get liefert bei funktionierender IndexedDB deren Wert; der Arbeitsspeicher ist nur Rückfall)
    async function set(k, v) {
      try {
        const db = await open();
        await new Promise((res, rej) => {
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(v, k);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
        });
        mem.delete(k);
      } catch (e) { mem.set(k, v); /* ohne IndexedDB: nur im Arbeitsspeicher */ }
    }
    async function del(k) {
      mem.delete(k);
      try {
        const db = await open();
        db.transaction('kv', 'readwrite').objectStore('kv').delete(k);
      } catch (e) { /* egal */ }
    }
    // mehrere Einträge in einer Transaktion (Import: schneller und weniger anfällig auf dem Tablet)
    async function setMany(entries, dels = []) {
      let db;
      try { db = await open(); } catch (e) {   // ohne IndexedDB: nur im Arbeitsspeicher
        for (const [k, v] of entries) mem.set(k, v);
        for (const k of dels) mem.delete(k);
        return;
      }
      await new Promise((res, rej) => {
        const tx = db.transaction('kv', 'readwrite');
        const os = tx.objectStore('kv');
        for (const [k, v] of entries) os.put(v, k);
        for (const k of dels) os.delete(k);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error || new Error('Speichern abgebrochen (Speicher voll?)'));
      });
    }
    async function getMany(keys) {
      try {
        const db = await open();
        return await new Promise((res, rej) => {
          const tx = db.transaction('kv'), os = tx.objectStore('kv'), out = new Array(keys.length);
          keys.forEach((k, i) => { const q = os.get(k); q.onsuccess = () => { out[i] = q.result; }; });
          tx.oncomplete = () => res(out);
          tx.onerror = () => rej(tx.error);
        });
      } catch (e) { return keys.map((k) => mem.get(k)); }
    }
    return { get, set, del, setMany, getMany };
  })();

  // ---------------- KI-Engine (Web Worker, Rückfall: Hauptthread) ----------------
  class EnginePool {
    constructor() {
      this.workers = [];
      this.queue = [];
      this.pending = new Map();
      this.nextId = 1;
      this.ready = null;
      this.local = null;
    }

    init() {
      if (this.ready) return this.ready;
      this.ready = (async () => {
        // eigenes, nachtrainiertes Modell (nur lokal in IndexedDB) oder das Standardmodell
        const custom = await Store.get('customModel');
        let meta, buf;
        if (custom) {
          meta = custom.meta;
          buf = custom.buffer.slice(0);
        } else {
          [meta, buf] = await Promise.all([
            fetch('model/meta.json').then((r) => r.json()),
            fetch('model/weights.bin').then((r) => r.arrayBuffer()),
          ]);
        }
        this.custom = custom ? { name: custom.name, primes: meta.primes || [], lines: meta.lines } : null;
        // Zeichen, die das Modell nicht sauber kann (meta.avoid), schreibt die App selbst (Pünktchen, ss)
        // kleine Umlaute schreibt das Modell trotz avoid selbst (nur ohne Pünktchen, siehe toModelText)
        Ink.setAlphabet(meta.alphabet.filter((c) => 'äöü'.includes(c) || !(meta.avoid || []).includes(c)));
        this.presets = await fetch('model/presets.json').then((r) => r.json());
        const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
        try {
          for (let i = 0; i < n; i++) this.workers.push(await this.spawn(buf.slice(0), meta));
        } catch (e) {
          console.warn('Worker nicht verfügbar, rechne im Hauptthread', e);
          this.workers.forEach((w) => w.w.terminate());
          this.workers = [];
          this.local = new HWEngine.Model(buf, meta);
          this.kernel = (await this.local.useWasm('kern.wasm')) ? 'wasm' : 'js';
          this.localPrimed = new Map();
        }
      })();
      return this.ready;
    }

    // nach Modellwechsel: alles verwerfen, beim nächsten init() neu laden
    reset() {
      this.workers.forEach((w) => w.w.terminate());
      this.workers = [];
      this.local = null;
      this.ready = null;
      this.queue = [];
      this.pending.clear();
    }

    spawn(buf, meta) {
      return new Promise((res, rej) => {
        const w = new Worker('engine.js');
        const slot = { w, busy: false };
        const timer = setTimeout(() => rej(new Error('Worker-Timeout')), 30000);
        w.onerror = (e) => { clearTimeout(timer); rej(e); };
        w.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'ready') { clearTimeout(timer); this.kernel = m.kern; res(slot); return; }
          if (m.type === 'score') {   // Gründlich: Variante lesen lassen
            OCR.score(m.seg, m.points, m.read).catch(() => 0).then((err) => w.postMessage({ type: 'scored', ask: m.ask, err }));
            return;
          }
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          slot.busy = false;
          if (p) m.type === 'result' ? p.resolve(m.points) : p.reject(new Error(m.error));
          this.pump();
        };
        w.postMessage({ type: 'init', buffer: buf, meta }, [buf]);
      });
    }

    // segments: Liste kurzer Textstücke einer Zeile, die nacheinander weitergeschrieben werden
    // check: jede Variante per Texterkennung lesen lassen und die lesbarste nehmen (langsamer)
    generate(text, sample, bias, segments = null, check = false) {
      return this.init().then(() => new Promise((resolve, reject) => {
        const id = this.nextId++;
        const prime = sample.offsets.length ? { key: sample.id, text: sample.text, offsets: sample.offsets } : null;
        this.queue.push({ id, text, segments, prime, bias, check, resolve, reject });
        this.pump();
      }));
    }

    pump() {
      if (this.local) {
        if (this.localBusy || !this.queue.length) return;
        const job = this.queue.shift();
        this.localBusy = true;
        setTimeout(() => {
          (async () => {
            let st = null;
            if (job.prime) {
              st = this.localPrimed.get(job.prime.key);
              if (!st) { st = this.local.prime(job.prime.offsets, job.prime.text); this.localPrimed.set(job.prime.key, st); }
            }
            const o = { bias: job.bias, primedState: st, primeText: job.prime ? job.prime.text : '' };
            if (job.check) o.score = (seg, pts, read) => OCR.score(seg, pts, read).catch(() => 0);
            job.resolve(await (job.segments ? this.local.generateLine(job.segments, o) : this.local.generateBest(job.text, o)));
          })().catch((e) => job.reject(e)).then(() => {
            this.localBusy = false;
            this.pump();
          });
        }, 30);
        return;
      }
      for (const slot of this.workers) {
        if (!this.queue.length) return;
        if (slot.busy) continue;
        const job = this.queue.shift();
        slot.busy = true;
        this.pending.set(job.id, job);
        slot.w.postMessage({ type: 'generate', id: job.id, text: job.text, segments: job.segments, prime: job.prime, bias: job.bias, check: job.check });
      }
    }
  }
  const engine = new EnginePool();

  // ---------------- Zeichenfläche ----------------
  function drawPaper(ctx, s, x0, y0, w, h, scrollY, opts) {
    const sx = opts.scrollX || 0;   // waagerechter Versatz (gezoomt)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x0, y0, w, h);
    const ls = opts.lineSpacing;
    ctx.lineWidth = Math.max(1, s * 0.8);
    if (opts.paper === 'nwgrid' && !opts.single) {
      ctx.strokeStyle = '#dcdcdc';
      ctx.lineWidth = Math.max(1, s * 1.1);
      ctx.beginPath();
      for (let p = pageOf(scrollY); (pTop(p) - scrollY) * s < h; p++) {
        for (let y = pTop(p) + GRID_OFF; y < pTop(p + 1); y += GRID) {
          if ((y - scrollY) * s < 0 || (y - scrollY) * s > h) continue;
          ctx.moveTo(x0, (y - scrollY) * s); ctx.lineTo(x0 + w, (y - scrollY) * s);
        }
      }
      for (let x = GRID_OFF; x <= PAGE_W; x += GRID) { ctx.moveTo((x - sx) * s, 0); ctx.lineTo((x - sx) * s, h); }
      ctx.stroke();
    } else if (opts.paper === 'nwgrid' || opts.paper === 'lined' || opts.paper === 'grid') {
      ctx.strokeStyle = opts.paper === 'grid' ? '#dfe7f1' : '#c9d8ea';
      const first = opts.single ? opts.single : TOP;
      const step = opts.paper === 'grid' ? ls / 2 : ls;
      ctx.beginPath();
      if (opts.single) {
        ctx.moveTo(x0, (first - scrollY) * s); ctx.lineTo(x0 + w, (first - scrollY) * s);
      } else {
        // Linien je Seite: ab TOP bis zum unteren Rand (bei kariert durchgehend im Raster)
        for (let p = pageOf(scrollY); (pTop(p) - scrollY) * s < h; p++) {
          const y0p = pTop(p), y1p = pTop(p + 1);
          const from = opts.paper === 'grid' ? y0p + (TOP % step) : y0p + TOP;
          const to = opts.paper === 'grid' ? y1p : y1p - BOTTOM;
          for (let y = from; y <= to; y += step) {
            if ((y - scrollY) * s < 0 || (y - scrollY) * s > h) continue;
            ctx.moveTo(x0, (y - scrollY) * s); ctx.lineTo(x0 + w, (y - scrollY) * s);
          }
        }
        if (opts.paper === 'grid') {
          for (let x = 0; x <= PAGE_W; x += step) { ctx.moveTo((x - sx) * s, 0); ctx.lineTo((x - sx) * s, h); }
        }
      }
      ctx.stroke();
    }
    if (opts.paper === 'lined' && !opts.single) {
      ctx.strokeStyle = '#f2c4c4';
      ctx.beginPath(); ctx.moveTo((LEFT - 12 - sx) * s, 0); ctx.lineTo((LEFT - 12 - sx) * s, h); ctx.stroke();
    }
    // Seitenwechsel: grauer Streifen mit Seitenzahl
    if (!opts.single && !opts.noBreaks) {
      for (let p = Math.max(1, pageOf(scrollY)); (pTop(p) - scrollY) * s < h + 20 * s; p++) {
        const y = (pTop(p) - scrollY) * s;
        ctx.fillStyle = '#e4e0d6';
        ctx.fillRect(x0, y - 4 * s, w, 8 * s);
        ctx.fillStyle = '#9a958a';
        ctx.font = `${12 * s}px system-ui, sans-serif`;
        ctx.textAlign = 'right';
        ctx.fillText(`Seite ${p + 1}`, x0 + w - 12 * s, y + 18 * s);
        ctx.textAlign = 'left';
      }
    }
  }

  class Surface {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', opts.pages ? { alpha: false } : undefined);
      this.opts = opts;
      this.strokes = [];
      this.ghosts = [];
      this.marker = null;
      this.scrollY = 0;
      this.scrollX = 0;
      this.userZoom = 1;   // 1 = Seitenbreite füllt den Bildschirm, bis 5 (500 %)
      this.live = null;
      this.base = document.createElement('canvas');
      this.pointers = new Map();
      this.bind();
      this.resize();
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement || canvas);
    }

    get settings() { return this.opts.settings(); }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const cssW = this.canvas.clientWidth || this.canvas.parentElement.clientWidth;
      if (!cssW) return; // unsichtbar (z. B. geschlossener Dialog)
      this.fit = cssW / PAGE_W;   // eine Notewise-Seite füllt die Breite; breitere Seiten: verschieben oder herauszoomen
      this.zoom = this.fit * this.userZoom;
      if (this.opts.fixedHeight) this.canvas.style.height = this.opts.fixedHeight * this.zoom + 'px';
      const cssH = this.canvas.clientHeight;
      this.dpr = dpr;
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.base.width = this.canvas.width;
      this.base.height = this.canvas.height;
      // nach dem Drehen: Position in die neuen Grenzen holen
      if (!this.opts.fixedHeight && !this.opts.locked) {
        this.scrollY = Math.min(this.scrollY, this.maxScroll());
        this.scrollX = this.clampX(this.scrollX);
      }
      this.render();
    }

    maxScrollX() { const a = this.opts.pages ? spanX0() : 0, b = this.opts.pages ? spanX1() : PAGE_W; return Math.max(a, b - this.canvas.clientWidth / this.zoom); }
    // waagerecht: schmaler als der Bildschirm → Seiten mittig, sonst innerhalb der breitesten Seite
    clampX(x) {
      const view = this.canvas.clientWidth / this.zoom;
      const a = this.opts.pages ? spanX0() : 0, b = this.opts.pages ? spanX1() : PAGE_W;
      if (view >= b - a) return (a + b) / 2 - view / 2;
      return Math.min(Math.max(a, x), b - view);
    }
    // herauszoomen bis die ganze Seitenhöhe zu sehen ist (wie Notewise), nur in der Notiz selbst
    minZoom() {
      if (!this.opts.pages) return 1;
      return Math.min(1, Math.max(0.15, (this.visibleHeight() - 40) / (Math.max(PAGE_H, ...(LAYOUT ? LAYOUT.h : [])) * this.fit)));
    }

    // Zoomen um einen Bildschirmpunkt (cx, cy): der Punkt darunter bleibt an seiner Stelle
    zoomAt(userZoom, cx, cy) {
      if (this.opts.fixedHeight || this.opts.locked) return;
      const r = this.canvas.getBoundingClientRect();
      const ux = (cx - r.left) / this.zoom + this.scrollX, uy = (cy - r.top) / this.zoom + this.scrollY;
      this.userZoom = Math.min(5, Math.max(this.minZoom(), userZoom));
      this.zoom = this.fit * this.userZoom;
      this.scrollX = this.clampX(ux - (cx - r.left) / this.zoom);
      this.scrollY = Math.min(Math.max(0, uy - (cy - r.top) / this.zoom), Math.max(this.maxScroll(), 0));
      this.zoomT = performance.now();
      this.scheduleRender(true);
    }

    // tatsächlich sichtbare Höhe der Fläche (Tastatur, Browser- oder Navigationsleiste können sie verdecken)
    visibleHeight() {
      const r = this.canvas.getBoundingClientRect();
      const vv = window.visualViewport;
      const bottom = Math.min(r.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight);
      return Math.max(80, bottom - Math.max(r.top, 0));
    }

    // Scroll-Grenze: das Ende des Textes lässt sich immer bis in die Bildschirmmitte holen, außerdem bis zum
    // Ende der Seite mit dem letzten Strich und ein Stück in die nächste (dort weiterschreiben)
    maxScroll() {
      const vis = this.visibleHeight() / this.zoom, cb = this.contentBottom();
      // mit Seitenzahl (Notizbuch): bis zum Ende der letzten Seite; sonst ein Stück in die nächste Seite
      const pagesEnd = this.opts.pages ? pTop(Math.max(this.opts.pages(), pageOf(cb) + 1)) + 20 : pTop(pageOf(cb) + 1) + 300;
      const end = Math.max(cb + vis * 0.6, pagesEnd);
      return Math.max(0, end - vis);
    }

    toUnits(e) {
      const r = this.canvas.getBoundingClientRect();
      return [(e.clientX - r.left) / this.zoom + this.scrollX, (e.clientY - r.top) / this.zoom + this.scrollY];
    }

    contentBottom() { return this.strokeIndex().bottom; }

    // Striche nach Seiten einsortiert (wird nur nach Änderungen neu aufgebaut):
    // Zeichnen und Suchen sehen nur noch die Striche der betroffenen Seiten statt der ganzen Notiz
    strokeIndex() {
      const ix = this.sIdx, list = this.strokes;
      if (ix && !this.sIdxDirty && ix.ref === list && ix.len === list.length) return ix;
      const by = new Map();
      let bottom = 0;
      for (const st2 of list) {
        const bb = st2.bounds || (st2.bounds = Ink.strokeBounds(st2));
        if (!(bb.y1 >= bb.y0)) continue;   // leer
        if (bb.y1 > bottom) bottom = bb.y1;
        const p0 = pageOf(bb.y0 - 10), p1 = Math.min(pageOf(bb.y1 + 10), p0 + 2000);
        for (let p = p0; p <= p1; p++) { let a = by.get(p); if (!a) by.set(p, (a = [])); a.push(st2); }
      }
      this.sIdxDirty = false;
      return (this.sIdx = { ref: list, len: list.length, by, bottom });
    }

    scrollBy(dy, dx = 0, user = true) {
      if (this.opts.fixedHeight || this.opts.locked) return false;
      // ganz unten weiter nach unten ziehen: Zug sammeln, ab einem Stück wird eine neue Seite angelegt
      if (user && this.opts.onPullPage && dy > 0 && this.scrollY >= this.maxScroll() - 0.5) {
        const now = performance.now();
        if (now - (this.pullT || 0) > 400) this.pull = 0;   // neuer Zug
        if (now - (this.pullDone || 0) > 900) {
          this.pull = (this.pull || 0) + dy * this.zoom;
          this.pullT = now;
          if (this.pull > 160) { this.pull = 0; this.pullDone = now; this.opts.onPullPage(); }
          else { clearTimeout(this.pullTimer); this.pullTimer = setTimeout(() => { this.pull = 0; this.render(true); }, 450); this.scheduleRender(true); }
        }
      } else if (dy < 0) this.pull = 0;
      const before = this.scrollY, beforeX = this.scrollX;
      this.scrollY = Math.min(Math.max(0, this.scrollY + dy), Math.max(this.maxScroll(), this.scrollY));
      this.scrollX = this.clampX(this.scrollX + dx);
      const moved = this.scrollY !== before || this.scrollX !== beforeX;
      if (moved) { this.showBar = performance.now(); this.scheduleRender(true); }
      return moved;
    }

    // höchstens einmal pro Bild neu zeichnen (beim Scrollen kommen viele Bewegungen pro Bild)
    scheduleRender(keep) {
      if (!keep) this.renderDirty = true;
      if (this.rafRender) return;
      this.rafRender = requestAnimationFrame(() => {
        this.rafRender = 0;
        const dirty = this.renderDirty; this.renderDirty = false;
        this.render(!dirty);
      });
    }

    // ---- Kacheln: der Inhalt (Vorlage, Hintergrund, Striche) wird in Quadraten zu 512 Pixeln einmal
    //      fertig gezeichnet, beim Scrollen werden nur noch diese Bilder verschoben. Anders als ganze
    //      Seitenbilder passen sie auch gezoomt und im Querformat in den Speicher. ----
    tileable() { return !!(this.opts.pages && this.opts.template && !this.opts.locked); }
    dropTiles(b) {
      this.sIdxDirty = true;
      if (!this.tiles) return;
      if (!b) { this.tiles.clear(); return; }
      for (const [key, t] of this.tiles) {
        if (b.x1 + 40 < t.x0 || b.x0 - 40 > t.x0 + t.w || b.y1 + 40 < t.y0 || b.y0 - 40 > t.y0 + t.w) continue;
        this.tiles.delete(key);
      }
    }
    // Inhalt eines Ausschnitts zeichnen (Pixel ab 0,0; sx/sy = linke obere Ecke in Einheiten)
    drawContent(c, s, sx, sy, W, H) {
      const top = sy, bottom = sy + H / s;
      c.setTransform(1, 0, 0, 1, 0, 0);
      if (this.opts.template) {   // Vorlage je Seite (Blanko, Liniert, Kariert, Punktiert, Papierfarbe)
        for (let p = pageOf(top); pTop(p) < bottom; p++) {
          const t = this.opts.template(p);
          if (t) drawTemplate(c, s, sx, (pTop(p) - sy) * s, H, t, p);
        }
      }
      c.setTransform(s, 0, 0, s, -sx * s, -sy * s);
      if (this.opts.background) {
        for (let p = pageOf(top); pTop(p) < bottom; p++) {
          const bg = this.opts.background(p);
          if (bg) c.drawImage(bg.img, bg.rect[0], pTop(p) + bg.rect[1], bg.rect[2], bg.rect[3]);
        }
      }
      this.paintStrokes(c, sx, top, sx + W / s, bottom);
    }
    // Striche eines Ausschnitts; im Notizbuch je Seite abgeschnitten (nichts ragt auf die Nachbarseite)
    paintStrokes(c, left, top, right, bottom, only) {
      const pages = !!this.opts.pages;
      const p0 = pages ? pageOf(top) : 0, p1 = pages ? pageOf(bottom) : 0;
      for (let p = p0; p <= p1; p++) {
        const list = only || (pages ? this.strokeIndex().by.get(p) : this.strokes);
        if (!list || !list.length) continue;
        if (pages) { c.save(); c.beginPath(); c.rect(left - 100, pTop(p), right - left + 200, pH(p)); c.clip(); }
        // Textmarker zuerst (unter der Schrift, wie in Notewise): die Schrift bleibt immer voll sichtbar
        const isMark = (q) => !q.type && !q.tape && q.alpha > 0 && q.alpha < 1;
        const ordered = list.some(isMark) ? [...list.filter(isMark), ...list.filter((q) => !isMark(q))] : list;
        for (const st2 of ordered) {
          const bb = st2.bounds || (st2.bounds = Ink.strokeBounds(st2));
          const m = st2.type ? 40 : 10 + (st2.width || 2.2) * 1.5;
          if (bb.y1 + m < top || bb.y0 - m > bottom || bb.x1 + m < left || bb.x0 - m > right) continue;
          if (pages && (bb.y1 + m < pTop(p) || bb.y0 - m > pTop(p + 1))) continue;
          Ink.drawStroke(c, st2, 1);
        }
        if (pages) c.restore();
      }
    }
    tileAt(col, row, s) {
      const key = s + ':' + col + ':' + row;
      let t = this.tiles.get(key);
      if (t) { t.used = performance.now(); return t; }
      const cv = (this.tilePool && this.tilePool.pop()) || document.createElement('canvas');
      if (cv.width !== TILE) { cv.width = TILE; cv.height = TILE; }
      const c = cv.getContext('2d');
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, TILE, TILE);
      const x0 = col * TILE / s, y0 = row * TILE / s;
      this.drawContent(c, s, x0, y0, TILE, TILE);
      t = { cv, s, x0, y0, w: TILE / s, used: performance.now() };
      this.tiles.set(key, t);
      if (this.tiles.size > (this.tileMax || 48)) this.trimTiles();
      return t;
    }
    // am längsten nicht gebrauchte Kacheln abgeben (Speicher)
    trimTiles() {
      const max = this.tileMax || 48;
      const all = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used);
      this.tilePool = this.tilePool || [];
      for (let i = 0; i < all.length - max; i++) {
        this.tiles.delete(all[i][0]);
        if (this.tilePool.length < 8) this.tilePool.push(all[i][1].cv);
      }
    }
    // sichtbare Kachel-Spalten/-Zeilen bei Maßstab ts
    tileRange(ts) {
      const s = this.zoom * this.dpr;
      const vx1 = this.scrollX + this.base.width / s, vy1 = this.scrollY + this.base.height / s;
      const n = Math.max(this.opts.pages(), 1);
      return {
        c0: Math.max(Math.floor(spanX0() * ts / TILE), Math.floor(this.scrollX * ts / TILE)), c1: Math.min(Math.floor(vx1 * ts / TILE), Math.ceil(spanX1() * ts / TILE) - 1),
        r0: Math.max(0, Math.floor(this.scrollY * ts / TILE)), r1: Math.min(Math.floor(vy1 * ts / TILE), Math.ceil(pTop(n) * ts / TILE) - 1),
        rmax: Math.ceil(pTop(n) * ts / TILE) - 1,
      };
    }
    // in Pausen die Kacheln knapp über und unter dem Bildschirm vorbereiten: beim Weiterscrollen sind sie schon fertig
    prefetchTiles() {
      if (this.prefT || !this.tileable()) return;
      const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 6 }), 40));
      const run = (dl) => {
        this.prefT = 0;
        const s = this.zoom * this.dpr;
        if (this.tileS !== s || performance.now() - (this.zoomT || 0) < 400 || this.live || this.pointers.size > 1) return;
        const r = this.tileRange(s), extra = Math.max(1, Math.ceil((r.r1 - r.r0 + 1) / 2));
        for (let d = 1; d <= extra; d++) {
          for (const row of [r.r1 + d, r.r0 - d]) {
            if (row < 0 || row > r.rmax) continue;
            for (let col = r.c0; col <= r.c1; col++) {
              if (this.tiles.has(s + ':' + col + ':' + row)) continue;
              const t = this.tileAt(col, row, s);
              t.used -= 1000 * d;   // Vorrat zählt weniger als Sichtbares
              if (dl.timeRemaining() < 3) { this.prefT = idle(run, { timeout: 500 }); return; }
            }
          }
        }
      };
      this.prefT = idle(run, { timeout: 500 });
    }
    // neuen Strich nur dazumalen statt die Kacheln neu aufzubauen
    addToTiles(st2) {
      if (!this.tiles || !this.tiles.size) return;
      const bb = st2.bounds || (st2.bounds = Ink.strokeBounds(st2));
      // Textmarker gehört unter die Schrift: betroffene Kacheln neu aufbauen statt obendrauf malen
      if (!st2.type && !st2.tape && st2.alpha > 0 && st2.alpha < 1) { this.dropTiles(bb); return; }
      const m = st2.type ? 40 : 10 + (st2.width || 2.2) * 1.5;
      for (const t of this.tiles.values()) {
        if (bb.x1 + m < t.x0 || bb.x0 - m > t.x0 + t.w || bb.y1 + m < t.y0 || bb.y0 - m > t.y0 + t.w) continue;
        const c = t.cv.getContext('2d');
        c.setTransform(t.s, 0, 0, t.s, -t.x0 * t.s, -t.y0 * t.s);
        this.paintStrokes(c, t.x0, t.y0, t.x0 + t.w, t.y0 + t.w, [st2]);
      }
    }

    // Schwung nach dem Loslassen: v in Einheiten/ms, bremst gleichmäßig ab
    fling(v, vx = 0) {
      cancelAnimationFrame(this.flingRaf);
      if (Math.hypot(v, vx) < 0.05) return;
      let last = performance.now();
      const stepFn = (now) => {
        const dt = Math.min(40, now - last); last = now;
        if (!this.scrollBy(v * dt, vx * dt, false)) return;   // Rand erreicht
        const f = Math.pow(0.996, dt); v *= f; vx *= f;
        if (Math.hypot(v, vx) > 0.02) this.flingRaf = requestAnimationFrame(stepFn);
      };
      this.flingRaf = requestAnimationFrame(stepFn);
    }

    // Grundbild: Papier + fertige Striche + Platzhalter (keep: Seitenbilder sind noch aktuell)
    render(keep) {
      if (!this.base.width || !this.base.height) return;
      if (!this.tiles) this.tiles = new Map();
      if (!keep) { this.tiles.clear(); this.sIdxDirty = true; }
      this.baseGen = (this.baseGen || 0) + 1;
      const b = this.base.getContext('2d');
      const s = this.zoom * this.dpr;
      const W = this.base.width, Hh = this.base.height;
      b.setTransform(1, 0, 0, 1, 0, 0);
      const st = this.settings;
      drawPaper(b, s, 0, 0, W, Hh, this.scrollY, {
        paper: this.opts.paper ? this.opts.paper() : st.paper, lineSpacing: st.lineSpacing,
        single: this.opts.singleLine, scrollX: this.scrollX, noBreaks: !!this.opts.pages,
      });
      const top = this.scrollY, bottom = this.scrollY + Hh / s;
      let direct = !this.tileable();
      if (!direct) {
        // während des Zoomens die Kacheln des alten Maßstabs gestreckt zeigen, kurz danach scharf neu aufbauen
        const zooming = performance.now() - (this.zoomT || 0) < 200;
        let ts = zooming && this.tileS ? this.tileS : s;
        let r = this.tileRange(ts);
        if (ts !== s && (r.c1 - r.c0 + 1) * (r.r1 - r.r0 + 1) > 90) { ts = s; r = this.tileRange(s); }
        const count = (r.c1 - r.c0 + 1) * (r.r1 - r.r0 + 1);
        if (ts === s && count > 90) direct = true;   // sehr weit herausgezoomt: direkt zeichnen
        else {
          this.tileMax = Math.max(48, Math.ceil(count * 3) + 6);
          if (ts === s && this.tileS !== s) {   // neuer Maßstab: alte Kacheln weg
            for (const [key, t] of this.tiles) if (t.s !== s) this.tiles.delete(key);
            this.tileS = s;
          }
          b.setTransform(1, 0, 0, 1, 0, 0);
          const ox = Math.round(this.scrollX * s), oy = Math.round(this.scrollY * s);
          for (let row = r.r0; row <= r.r1; row++) {
            for (let col = r.c0; col <= r.c1; col++) {
              const t = this.tileAt(col, row, ts);
              if (ts === s) b.drawImage(t.cv, col * TILE - ox, row * TILE - oy);   // 1:1 auf ganze Pixel: bleibt scharf
              else b.drawImage(t.cv, (t.x0 - this.scrollX) * s, (t.y0 - this.scrollY) * s, TILE * s / ts, TILE * s / ts);
            }
          }
          if (zooming) { clearTimeout(this.tileTimer); this.tileTimer = setTimeout(() => this.render(true), 220); }
          else this.prefetchTiles();
        }
      }
      if (direct) this.drawContent(b, s, this.scrollX, this.scrollY, W, Hh);
      b.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
      // wie Notewise: dunkle Fläche neben und zwischen den Seiten (deckt auch Überstehendes ab)
      if (this.opts.pages) {
        const n = Math.max(this.opts.pages(), 1), gap = 10 / this.zoom, far = 1e5;
        b.fillStyle = '#181818';
        for (let p = pageOf(top); pTop(p) < bottom + gap && p < n; p++) {   // links und rechts jeder Seite
          const y0 = pTop(p), y1 = pTop(p + 1);
          b.fillRect(-far, y0 - 1, far + pX(p), y1 - y0 + 2);
          b.fillRect(pX(p) + pW(p), y0 - 1, far, y1 - y0 + 2);
          if (p > 0) b.fillRect(-far, y0 - gap / 2, 2 * far, gap);
        }
        if (top < 0) b.fillRect(-far, top - 10, 2 * far, -top + 10);
        if (pTop(n) < bottom) b.fillRect(-far, pTop(n), 2 * far, bottom - pTop(n) + 10);
      }
      if (this.opts.overlay) { b.save(); this.opts.overlay(b, top, bottom); b.restore(); }
      for (const g of this.ghosts) {
        b.fillStyle = 'rgba(80, 90, 120, .35)';
        b.font = `italic ${st.lineSpacing * 0.55}px system-ui, sans-serif`;
        b.fillText(g.text, g.x, g.y - 4);
      }
      if (this.marker) {
        b.strokeStyle = '#2f5fd0'; b.lineWidth = 2;
        b.beginPath(); b.moveTo(this.marker.x, this.marker.y + 4); b.lineTo(this.marker.x, this.marker.y - st.lineSpacing * 0.75); b.stroke();
        b.fillStyle = 'rgba(47, 95, 208, .08)';
        b.fillRect(this.marker.x, this.marker.y - st.lineSpacing * 0.8, rightEdge() - this.marker.x, st.lineSpacing * 0.85);
      }
      // Zoom-Fenster selbst: blauer Rand rechts (dort weiterschreiben → springt weiter)
      if (this.opts.marginZone) {
        const vw = this.canvas.clientWidth / this.zoom, m = this.opts.marginZone();
        b.fillStyle = 'rgba(47, 111, 224, .10)'; b.fillRect(this.scrollX + vw * (1 - m), top, vw * m, bottom - top);
        b.strokeStyle = 'rgba(47, 111, 224, .5)'; b.lineWidth = 1.5 / this.zoom;
        b.beginPath(); b.moveTo(this.scrollX + vw * (1 - m), top); b.lineTo(this.scrollX + vw * (1 - m), bottom); b.stroke();
      }
      // Rahmen des Zoom-Fensters (was unten vergrößert zu sehen ist)
      const zb = this.opts.zoomBox && this.opts.zoomBox.get();
      if (zb) {
        b.fillStyle = 'rgba(47, 111, 224, .07)'; b.fillRect(zb.x, zb.y, zb.w, zb.h);
        b.strokeStyle = '#2f6fe0'; b.lineWidth = 2 / this.zoom; b.strokeRect(zb.x, zb.y, zb.w, zb.h);
        b.fillStyle = 'rgba(47, 111, 224, .18)'; b.fillRect(zb.x + zb.w * (1 - zb.margin), zb.y, zb.w * zb.margin, zb.h);
      }
      // Hinweis beim Weiterziehen am Ende: neue Seite
      if (this.pull > 0 && performance.now() - this.pullT < 450) {
        const f = Math.min(1, this.pull / 160), d = this.dpr;
        const text = f >= 0.99 ? 'Loslassen …' : 'Weiterziehen: neue Seite';
        b.setTransform(1, 0, 0, 1, 0, 0);
        b.font = `${14 * d}px system-ui, sans-serif`;
        const tw = b.measureText(text).width, pw = tw + 64 * d, ph = 34 * d;
        const x = (this.base.width - pw) / 2, y = this.visibleHeight() * d - ph - 24 * d;
        b.fillStyle = 'rgba(30, 31, 34, .94)';
        b.beginPath(); b.roundRect(x, y, pw, ph, ph / 2); b.fill();
        b.strokeStyle = '#4c8dff'; b.lineWidth = 3 * d;
        b.beginPath(); b.arc(x + 20 * d, y + ph / 2, 8 * d, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); b.stroke();
        b.fillStyle = '#fff'; b.textBaseline = 'middle';
        b.fillText(text, x + 38 * d, y + ph / 2 + d);
      }
      // Scroll-Leiste rechts, kurz nach dem Scrollen sichtbar
      if (!this.opts.fixedHeight && this.showBar && performance.now() - this.showBar < 1200) {
        const vis = this.visibleHeight() / this.zoom, max = Math.max(1, this.maxScroll());
        const H = this.visibleHeight() * this.dpr;
        const barH = Math.max(40 * this.dpr, H * vis / (max + vis)), y = (H - barH) * Math.min(1, this.scrollY / max);
        b.setTransform(1, 0, 0, 1, 0, 0);
        b.fillStyle = 'rgba(0, 0, 0, .28)';
        b.fillRect(this.base.width - 7 * this.dpr, y, 4 * this.dpr, barH);
        clearTimeout(this.barTimer);
        this.barTimer = setTimeout(() => this.render(true), 1250);
      }
      this.present();
      if (this.opts.onView) this.opts.onView(this);
      if (this.opts.onMoved) this.opts.onMoved();
    }

    // Strich, der stückweise gemalt werden darf (ohne Deckkraft, Form oder Lineal und ohne andere Einblendungen)
    liveIncremental() {
      const l = this.live;
      return !!l && !l.type && !(l.alpha != null && l.alpha < 1) && !l.sharp && !l.straight && !l.shaped && !l.tape && !l.blend
        && !this.eraserAt && !this.ruler && !this.laserLive && !(this.laserTrails && this.laserTrails.length)
        && !this.lassoPts && !this.sel;
    }
    present(liveOnly) {
      const c = this.ctx;
      const view = this.baseGen + ':' + this.scrollX + ':' + this.scrollY + ':' + this.zoom;
      if (liveOnly && this.liveDrawn > 1 && this.liveView === view && this.live && this.liveIncremental()) {
        // nur die neuen Stücke auf das schon sichtbare Bild malen (das Ende folgt mit dem nächsten Punkt)
        const n = this.live.pts.length;
        if (n - 1 > this.liveDrawn) {
          const s = this.zoom * this.dpr;
          c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
          Ink.drawStrokeRange(c, this.live, this.liveDrawn, n - 1);
          this.liveDrawn = n - 1;
        }
        return;
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(this.base, 0, 0);
      this.liveDrawn = 0;
      if (this.live) {
        const s = this.zoom * this.dpr;
        c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
        const n = this.live.pts.length;
        if (n > 2 && this.liveIncremental()) {
          Ink.drawStrokeRange(c, this.live, 1, n - 1);
          this.liveDrawn = n - 1;
          this.liveView = view;
        } else Ink.drawStroke(c, this.live, 1);
      }
      if (this.eraserAt) {
        const s = this.zoom * this.dpr;
        c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
        c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = 1;
        c.lineWidth = 1.2 / this.zoom;
        c.beginPath(); c.arc(this.eraserAt[0], this.eraserAt[1], this.eraseR(), 0, Math.PI * 2); c.stroke();
      }
      const s = this.zoom * this.dpr;
      if (this.ruler) this.drawRuler(c, s);
      const now = performance.now();
      const trails = (this.laserTrails || []).filter((t) => now - t.end < 900);
      if (this.laserLive || trails.length) {
        c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
        c.lineCap = c.lineJoin = 'round';
        for (const t of (this.laserLive ? [{ pts: this.laserLive, end: now }] : []).concat(trails)) {
          const a = 1 - (now - t.end) / 900;
          c.globalAlpha = Math.max(0, a);
          c.shadowColor = '#ff2a2a'; c.shadowBlur = 12;
          c.strokeStyle = '#ff3b30'; c.lineWidth = 4 / this.zoom + 1.5;
          c.beginPath(); t.pts.forEach((q, i) => (i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]))); c.stroke();
        }
        c.globalAlpha = 1; c.shadowBlur = 0;
      }
      if (this.lassoPts && this.lassoPts.length > 1) {
        c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
        c.setLineDash([6 / this.zoom, 5 / this.zoom]);
        c.strokeStyle = this.lassoAi ? '#8a3ffc' : '#2f6fe0'; c.lineWidth = (this.lassoAi ? 2.2 : 1.5) / this.zoom;
        c.fillStyle = this.lassoAi ? 'rgba(138, 63, 252, .08)' : 'rgba(47, 111, 224, .06)';
        c.beginPath(); this.lassoPts.forEach((q, i) => (i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])));
        c.closePath(); c.fill(); c.stroke();
        c.setLineDash([]);
      }
      if (this.sel) {
        const b = this.selBounds();
        if (b) {
          c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
          const pad = 4;
          c.setLineDash([5 / this.zoom, 4 / this.zoom]);
          c.strokeStyle = '#2f6fe0'; c.lineWidth = 1.5 / this.zoom;
          c.strokeRect(b.x0 - pad, b.y0 - pad, b.x1 - b.x0 + 2 * pad, b.y1 - b.y0 + 2 * pad);
          c.setLineDash([]);
          c.fillStyle = '#fff';
          c.beginPath(); c.arc(b.x1 + pad, b.y1 + pad, 7 / this.zoom, 0, Math.PI * 2); c.fill(); c.stroke();
          if (this.selText()) {   // Breiten-Griff rechts in der Mitte
            const gw = 7 / this.zoom, gh = 16 / this.zoom, cy = (b.y0 + b.y1) / 2;
            c.beginPath(); c.roundRect(b.x1 + pad - gw / 2, cy - gh, gw, 2 * gh, gw / 2); c.fill(); c.stroke();
          }
        }
      }
    }

    schedulePresent(liveOnly) {
      if (this.raf) { if (!liveOnly) this.rafFull = true; return; }
      this.rafFull = !liveOnly;
      this.raf = requestAnimationFrame(() => { this.raf = 0; this.present(!this.rafFull); });
    }

    bind() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => this.down(e));
      c.addEventListener('pointermove', (e) => this.move(e));
      c.addEventListener('pointerup', (e) => this.up(e));
      c.addEventListener('pointercancel', (e) => this.up(e, true));
      c.addEventListener('wheel', (e) => {
        e.preventDefault();
        // Strg + Mausrad (bzw. Zwei-Finger-Zoom am Touchpad) zoomt, sonst scrollen
        if (e.ctrlKey) this.zoomAt(this.userZoom * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
        else this.scrollBy(e.deltaY / this.zoom, e.deltaX / this.zoom);
      }, { passive: false });
      c.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    down(e) {
      c_capture(this.canvas, e);
      const st = this.settings;
      if (e.pointerType === 'pen') penSeen = true;
      // Stiftknopf gedrückt, während der Stift nur schwebt (kein Druck): Stift ↔ Radierer
      if (e.pointerType === 'pen' && e.button > 0 && !(e.pressure > 0) && this.opts.onPenButton) {
        this.pointers.set(e.pointerId, { id: e.pointerId, type: 'pen', mode: 'none', start: [0, 0], last: [0, 0] });
        this.opts.onPenButton('pointer:' + e.button);
        return;
      }
      const p = this.toUnits(e);
      const info = { id: e.pointerId, type: e.pointerType, start: p, last: p, lastClient: [e.clientX, e.clientY], mode: null, moved: 0 };
      cancelAnimationFrame(this.flingRaf);   // Finger auflegen stoppt den Schwung
      this.pointers.set(e.pointerId, info);
      // lange an einer Stelle drücken (Finger oder Stift): Einfügen anbieten
      clearTimeout(this.lpTimer);
      if (!this.opts.fixedHeight && this.opts.onLongPress && this.pointers.size === 1 && (!this.opts.canLongPress || this.opts.canLongPress(e.pointerType))) {
        info.lpStart = [e.clientX, e.clientY];
        this.lpTimer = setTimeout(() => {
          if (this.pointers.get(e.pointerId) !== info || this.pointers.size !== 1 || !info.lpStart) return;
          if (!['draw', 'tap', 'tap-or-pan', 'pan', 'lasso', 'ailasso', 'snip', null].includes(info.mode)) return;
          clearTimeout(this.holdTimer);
          this.live = null; this.lassoPts = null; this.lassoAi = false;
          info.mode = 'none';
          this.present();
          if (navigator.vibrate) try { navigator.vibrate(15); } catch (_) { /* egal */ }
          this.opts.onLongPress(p, info.lpStart);
        }, 600);
      }
      const touches = [...this.pointers.values()].filter((q) => q.type === 'touch');
      if (touches.length >= 2) {
        // zwei Finger: zoomen und verschieben (wie in Notewise), angefangenen Strich verwerfen
        const [a, b] = touches;
        touches.forEach((q) => { q.mode = 'pinch'; });
        const mx = (a.lastClient[0] + b.lastClient[0]) / 2, my = (a.lastClient[1] + b.lastClient[1]) / 2;
        const r = this.canvas.getBoundingClientRect();
        this.pinch = {
          d0: Math.hypot(a.lastClient[0] - b.lastClient[0], a.lastClient[1] - b.lastClient[1]) || 1,
          z0: this.userZoom, ux: (mx - r.left) / this.zoom + this.scrollX, uy: (my - r.top) / this.zoom + this.scrollY,
        };
        if (this.live) { this.live = null; this.present(); }
        return;
      }
      const tool = this.opts.tool();
      const fingerPan = e.pointerType === 'touch' && (penSeen || !st.finger) && !this.opts.fixedHeight;
      if (!this.opts.fixedHeight && this.opts.readOnly && this.opts.readOnly()) {
        // Lesemodus: nur ansehen; Klebeband lässt sich trotzdem aufdecken
        const tape = this.tapeAt(p);
        if (tape) { this.toggleTape(tape); info.mode = 'none'; return; }
        info.mode = 'pan'; return;
      }
      // Zoom-Fenster offen: im Rahmen ziehen verschiebt ihn
      if (this.opts.zoomBox && this.opts.zoomBox.hit(p)) { info.mode = 'zbox'; return; }
      // Lineal: mit dem Finger verschieben, am runden Griff drehen
      if (this.ruler && !this.opts.fixedHeight && (e.pointerType !== 'pen' || tool === 'ruler')) {
        const hit = this.rulerHit(p);
        if (hit) { info.mode = hit; info.rulerStart = { ...this.ruler }; return; }
      }
      if (tool === 'ruler' && !this.opts.fixedHeight) { info.mode = 'pan'; return; }   // nur Lineal gewählt: nichts zeichnen
      if (['text', 'textbox', 'sticky', 'table'].includes(tool) && !this.opts.fixedHeight) { info.mode = e.pointerType === 'touch' ? 'tap-or-pan' : 'tap'; return; }
      if (fingerPan) { info.mode = 'pan'; return; }
      if (tool === 'laser' && !this.opts.fixedHeight) {
        info.mode = 'laser';
        this.laserLive = [p];
        this.laserLoop();
        return;
      }
      if (tool === 'tape' && !this.opts.fixedHeight) {
        const hit = this.tapeAt(p);
        if (hit) { this.toggleTape(hit); info.mode = 'none'; return; }
        info.mode = 'shape'; info.shapeKind = 'line';
        this.live = { id: uid(), pts: shapePoints('line', p, p), color: '#8fbce6', width: 16, sharp: true, tape: true };
        return;
      }
      if ((tool === 'ailasso' || tool === 'snip') && !this.opts.fixedHeight) {
        // KI-Lasso: Bereich umkreisen → Ausschnitt als Bild an Claude; Ausschnitt-Werkzeug: → Zwischenablage
        if (this.sel) this.clearSelection();
        info.mode = 'ailasso';
        info.snip = tool === 'snip';
        if (info.snip) { info.mode = 'snip'; this.lassoPts = [p, p, p, p]; return; }   // Ausschnitt: Rechteck aufziehen
        this.lassoAi = true;
        this.lassoPts = [p];
        return;
      }
      if (tool === 'lasso' && !this.opts.fixedHeight) {
        // in die Auswahl: verschieben, Ecke unten rechts: vergrößern; sonst neues Lasso
        const sb = this.sel && this.selBounds();
        if (sb && Math.hypot(p[0] - sb.x1, p[1] - sb.y1) < 14 / this.userZoom + 6) {
          info.mode = 'sel-scale'; this.selStart(p); return;
        }
        // einzelnes Textfeld: Griff am rechten Rand ändert die Breite (Text bricht neu um)
        if (sb && this.selText() && Math.abs(p[0] - sb.x1 - 4) < 10 / this.userZoom + 6 && Math.abs(p[1] - (sb.y0 + sb.y1) / 2) < 16 / this.userZoom + 6) {
          info.mode = 'sel-width'; this.selStart(p); return;
        }
        if (sb && p[0] > sb.x0 - 6 && p[0] < sb.x1 + 6 && p[1] > sb.y0 - 6 && p[1] < sb.y1 + 6) {
          info.mode = 'sel-move'; this.selStart(p); return;
        }
        this.clearSelection();
        info.mode = 'lasso';
        this.lassoPts = [p];
        return;
      }
      if (tool === 'shape' && !this.opts.fixedHeight) {
        info.mode = 'shape'; info.shapeKind = this.opts.shape();
        const ink = this.opts.ink();
        this.live = { id: uid(), pts: shapePoints(this.opts.shape(), p, p), color: ink.color, width: ink.width, sharp: true };
        return;
      }
      if (e.pointerType === 'touch' && this.opts.fixedHeight && penSeen && !st.finger) return;
      const eraserBtn = e.pointerType === 'pen' && this.opts.btnErases && (((e.buttons & 32) && this.opts.btnErases('pointer:5')) || ((e.buttons & 2) && this.opts.btnErases('pointer:2')));
      if (tool === 'eraser' || eraserBtn || (e.button === 2 && e.pointerType !== 'pen')) {
        info.mode = 'erase';
        this.eraseGesture = { removed: [], added: [] };
        this.eraseAt(p);
        return;
      }
      info.mode = 'draw';
      const ink = this.opts.ink();
      const pr = (ev) => (ink.pressure === 'fixed' ? 0.6 : pressureOf(ev));
      this.snapEdge = this.ruler ? this.rulerNearest(p) : null;
      this.snapRuler = !!this.snapEdge && this.snapEdge.dist < 16 / this.userZoom + 6;
      if (this.snapRuler) { const q = this.rulerProject(p); p[0] = q[0]; p[1] = q[1]; }
      this.live = { id: uid(), pts: [[p[0], p[1], pr(e)]], color: ink.color, width: ink.width };
      if (ink.alpha) { this.live.alpha = ink.alpha; this.live.blend = 'multiply'; }
      this.livePressure = pr;
      this.holdAnchor = p;
      this.armStraighten();
      this.schedulePresent();
    }

    // Stift am Ende kurz stillhalten: grobe Form wird sauber (Linie, Kreis/Ellipse, Dreieck, Rechteck … wie in Notewise)
    armStraighten() {
      clearTimeout(this.holdTimer);
      if (this.opts.fixedHeight || !this.live || this.settings.holdShape === false) return;
      this.holdTimer = setTimeout(() => {
        const s = this.live;
        if (!s || s.pts.length < 4 || s.straight || s.shaped) return;
        const r = recognizeShape(s.pts);
        if (!r) return;
        if (r.kind === 'line') s.straight = true;   // Endpunkt folgt danach weiter dem Stift
        else s.shaped = r.kind;
        s.pts = r.pts;
        this.schedulePresent();
        if (navigator.vibrate) try { navigator.vibrate(12); } catch (_) { /* egal */ }
      }, 550);
    }

    // ---- Laserpointer: Spur verblasst nach knapp einer Sekunde ----
    laserLoop() {
      if (this.laserRaf) return;
      const step = () => {
        this.present();
        const now = performance.now();
        this.laserTrails = (this.laserTrails || []).filter((t) => now - t.end < 900);
        if (this.laserLive || this.laserTrails.length) this.laserRaf = requestAnimationFrame(step);
        else { this.laserRaf = 0; this.present(); }
      };
      this.laserRaf = requestAnimationFrame(step);
    }

    // ---- Klebeband: verdeckt, antippen deckt auf bzw. wieder zu ----
    tapeAt(p) {
      for (let i = this.strokes.length - 1; i >= 0; i--) {
        const s = this.strokes[i];
        if (s.tape && strokeNear(s, p, s.width / 2 + 4)) return s;
      }
      return null;
    }
    toggleTape(s) {
      const before = { ...s, pts: s.pts.map((q) => q.slice()) };
      s.revealed = !s.revealed;
      this.opts.onReplace && this.opts.onReplace([before], [{ ...s, pts: s.pts.map((q) => q.slice()) }]);
      this.render();
    }

    // ---- Lineal: Band mit Zentimeter-Strichen; der Stift an der oberen Kante zeichnet gerade ----
    rulerFrame() {
      const r = this.ruler, ca = Math.cos(r.a), sa = Math.sin(r.a);
      return { r, ca, sa, toLocal: (p) => [(p[0] - r.x) * ca + (p[1] - r.y) * sa, -(p[0] - r.x) * sa + (p[1] - r.y) * ca] };
    }
    // Formen (lokale Koordinaten, u nach rechts, v nach unten): Umriss, Kanten zum Anlegen, Drehgriff
    rulerShape() {
      const r = this.ruler, key = (r.kind || 'lineal') + ':' + r.len + ':' + r.w;
      if (this._rs && this._rs.key === key) return this._rs;
      const L = r.len, w = r.w, seg = (a, b, ticks) => ({ a, b, ticks });
      let sh;
      if (r.kind === 'geodreieck') {
        const S = Math.min(L, 560);
        sh = { poly: [[0, 0], [S, 0], [S / 2, S / 2]], edges: [seg([0, 0], [S, 0], 'mitte'), seg([S, 0], [S / 2, S / 2], 'start'), seg([S / 2, S / 2], [0, 0], 'ende')], handle: [S / 2, S * 0.3], arc: { c: [S / 2, 0], R: S * 0.36 } };
      } else if (r.kind === 'dreieck') {
        const S = Math.min(L, 520), H = S * Math.tan(Math.PI / 6);
        sh = { poly: [[0, 0], [S, 0], [0, H]], edges: [seg([0, 0], [S, 0], 'start'), seg([0, 0], [0, H], 'start'), seg([S, 0], [0, H], null)], handle: [S * 0.3, H * 0.3] };
      } else if (r.kind === 'winkelmesser') {
        const R = Math.min(L, 520) / 2, poly = [];
        for (let i = 0; i <= 90; i++) { const t = (i / 90) * Math.PI; poly.push([R + R * Math.cos(t), R * Math.sin(t)]); }
        sh = { poly: [[0, 0], [2 * R, 0], ...poly.slice(1, -1)], edges: [seg([0, 0], [2 * R, 0], 'mitte'), { c: [R, 0], R }], handle: [R, R * 0.55], prot: { c: [R, 0], R } };
      } else {
        sh = { poly: [[0, 0], [L, 0], [L, w], [0, w]], edges: [seg([0, 0], [L, 0], 'start'), seg([0, w], [L, w], null)], handle: [L - 16, w / 2] };
      }
      sh.key = key;
      return (this._rs = sh);
    }
    rulerHit(p) {
      const { toLocal } = this.rulerFrame(), [u, v] = toLocal(p), sh = this.rulerShape();
      if (Math.hypot(u - sh.handle[0], v - sh.handle[1]) < 22) return 'ruler-rotate';
      let inside = false;   // Punkt im Umriss?
      for (let i = 0, j = sh.poly.length - 1; i < sh.poly.length; j = i++) {
        const [xi, yi] = sh.poly[i], [xj, yj] = sh.poly[j];
        if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside ? 'ruler-move' : null;
    }
    // nächste Kante: Abstand und lokaler Lotpunkt (gerade Kanten etwas über die Enden hinaus, Bogen radial)
    rulerNearest(p) {
      const { toLocal } = this.rulerFrame(), q = toLocal(p), sh = this.rulerShape();
      let best = null;
      for (const e of sh.edges) {
        let proj, t = 0.5;
        if (e.c) {
          const dx = q[0] - e.c[0], dy = q[1] - e.c[1], d = Math.hypot(dx, dy) || 1;
          if (dy < -4) continue;   // nur der Halbkreis
          proj = [e.c[0] + (dx / d) * e.R, e.c[1] + (dy / d) * e.R];
        } else {
          const ax = e.b[0] - e.a[0], ay = e.b[1] - e.a[1], l2 = ax * ax + ay * ay;
          t = ((q[0] - e.a[0]) * ax + (q[1] - e.a[1]) * ay) / l2;
          const over = 12 / Math.sqrt(l2);
          if (t < -over || t > 1 + over) continue;
          proj = [e.a[0] + t * ax, e.a[1] + t * ay];
        }
        const dist = Math.hypot(q[0] - proj[0], q[1] - proj[1]);
        if (!best || dist < best.dist) best = { edge: e, dist };
      }
      return best;
    }
    rulerEdgeDist(p) { const n = this.rulerNearest(p); return n ? n.dist : Infinity; }
    rulerProject(p) {
      const { r, ca, sa, toLocal } = this.rulerFrame(), q = toLocal(p);
      const e = (this.snapEdge && this.snapEdge.edge) || (this.rulerNearest(p) || {}).edge;
      if (!e) return p;
      let u, v;
      if (e.c) {
        const dx = q[0] - e.c[0], dy = Math.max(0, q[1] - e.c[1]), d = Math.hypot(dx, dy) || 1;
        u = e.c[0] + (dx / d) * e.R; v = e.c[1] + (dy / d) * e.R;
      } else {
        const ax = e.b[0] - e.a[0], ay = e.b[1] - e.a[1], t = ((q[0] - e.a[0]) * ax + (q[1] - e.a[1]) * ay) / (ax * ax + ay * ay);
        u = e.a[0] + t * ax; v = e.a[1] + t * ay;
      }
      return [r.x + u * ca - v * sa, r.y + u * sa + v * ca];
    }
    drawRuler(c, s) {
      const r = this.ruler, sh = this.rulerShape();
      c.setTransform(s, 0, 0, s, -this.scrollX * s, -this.scrollY * s);
      c.save();
      c.translate(r.x, r.y); c.rotate(r.a);
      c.fillStyle = 'rgba(40, 44, 52, .55)';
      c.beginPath(); sh.poly.forEach(([u, v], i) => (i ? c.lineTo(u, v) : c.moveTo(u, v))); c.closePath(); c.fill();
      c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 1 / this.zoom * 1.2;
      c.stroke();
      const mm = PAGE_W / 210;   // A4-Breite = 210 mm
      c.fillStyle = 'rgba(255,255,255,.9)'; c.font = `${10 / this.zoom + 6}px system-ui, sans-serif`; c.textAlign = 'center';
      for (const e of sh.edges) {
        if (!e.ticks) continue;
        const ax = e.b[0] - e.a[0], ay = e.b[1] - e.a[1], L = Math.hypot(ax, ay), ux = ax / L, uy = ay / L;
        const nx = -uy, ny = ux;   // nach innen (Umriss ist so angelegt, dass links von der Kante innen ist)
        const inward = (u, v) => { const cx = sh.poly.reduce((a, q) => a + q[0], 0) / sh.poly.length, cy = sh.poly.reduce((a, q) => a + q[1], 0) / sh.poly.length; return ((cx - u) * nx + (cy - v) * ny) > 0 ? 1 : -1; };
        const sgn = inward(e.a[0], e.a[1]);
        const from = e.ticks === 'mitte' ? -Math.floor(L / 2 / mm) : 0, to = e.ticks === 'mitte' ? Math.floor(L / 2 / mm) : Math.floor(L / mm);
        const o = e.ticks === 'mitte' ? L / 2 : e.ticks === 'ende' ? L : 0, dir = e.ticks === 'ende' ? -1 : 1;
        for (let i = from; i <= to; i++) {
          const d = o + dir * i * mm;
          if (d < 0 || d > L) continue;
          const len = i % 10 === 0 ? 14 : i % 5 === 0 ? 9 : 5, x = e.a[0] + ux * d, y = e.a[1] + uy * d;
          c.beginPath(); c.moveTo(x, y); c.lineTo(x + nx * sgn * len, y + ny * sgn * len); c.stroke();
          if (i % 10 === 0 && i !== 0 && this.zoom > 0.6) c.fillText(String(Math.abs(i / 10)), x + nx * sgn * 22, y + ny * sgn * 22 + 4);
        }
      }
      const prot = sh.prot || sh.arc;
      if (prot) {   // Winkelskala (Winkelmesser: am Rand, Geodreieck: kleiner Halbkreis innen)
        const R = prot.R;
        for (let g = 0; g <= 180; g++) {
          const t = (g / 180) * Math.PI, ca = Math.cos(t), sa2 = Math.sin(t), len = g % 10 === 0 ? 12 : g % 5 === 0 ? 8 : (sh.prot ? 4 : 0);
          if (!len) continue;
          const x0 = prot.c[0] + ca * R, y0 = prot.c[1] + sa2 * R;
          c.beginPath(); c.moveTo(x0, y0); c.lineTo(x0 - ca * len, y0 - sa2 * len); c.stroke();
          if (g % 30 === 0 && this.zoom > 0.6) c.fillText(String(g), prot.c[0] + ca * (R - 24), prot.c[1] + sa2 * (R - 24) + 4);
        }
        c.beginPath(); c.arc(prot.c[0], prot.c[1], 3, 0, Math.PI * 2); c.fill();
      }
      c.beginPath(); c.arc(sh.handle[0], sh.handle[1], 9, 0, Math.PI * 2); c.fill();
      c.restore();
    }

    // ---- Lasso-Auswahl ----
    selBounds() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const s of this.strokes) {
        if (!this.sel.has(s.id)) continue;
        const b = s.bounds || (s.bounds = Ink.strokeBounds(s));
        x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
      }
      return x0 < Infinity ? { x0, y0, x1, y1 } : null;
    }
    selStart(p) {
      this.selOrig = this.strokes.filter((s) => this.sel.has(s.id)).map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
      this.selFrom = p;
      this.selBox = this.selBounds();
      this.opts.onSelectionMenu && this.opts.onSelectionMenu(null);
    }
    // genau ein Textfeld ausgewählt?
    selText() {
      if (!this.sel || this.sel.size !== 1) return null;
      const it = this.strokes.find((s) => this.sel.has(s.id));
      return it && it.type === 'text' ? it : null;
    }
    selApply(p, scale) {
      const o = this.selFrom, box = this.selBox;
      if (scale === 'width') {
        const it = this.selText(), src = it && this.selOrig.find((q) => q.id === it.id);
        if (!src) return;
        it.pts = src.pts.map((q) => q.slice());
        it.pts[1][0] = Math.min(PAGE_W - 4, Math.max(src.pts[0][0] + it.width * 2, src.pts[1][0] + p[0] - o[0]));
        if (this.opts.fitText) this.opts.fitText(it);
        it.bounds = Ink.strokeBounds(it);
        this.scheduleRender();
        return;
      }
      let f = 1, dx = p[0] - o[0], dy = p[1] - o[1];
      if (scale) {
        const w0 = Math.max(4, box.x1 - box.x0), h0 = Math.max(4, box.y1 - box.y0);
        f = Math.max(0.1, Math.min((box.x1 - box.x0 + dx) / w0, (box.y1 - box.y0 + dy) / h0));
        dx = 0; dy = 0;
      }
      const byId = new Map(this.selOrig.map((s) => [s.id, s]));
      for (const s of this.strokes) {
        const src = byId.get(s.id);
        if (!src) continue;
        s.pts = src.pts.map((q) => [box.x0 + (q[0] - box.x0) * f + dx, box.y0 + (q[1] - box.y0) * f + dy, q[2]]);
        if (scale) s.width = src.width * f;
        s.bounds = Ink.strokeBounds(s);
      }
      this.scheduleRender();
    }
    selectInLasso(poly) {
      const inside = (x, y) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const [xi, yi] = poly[i], [xj, yj] = poly[j];
          if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
        }
        return c;
      };
      const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
      const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
      const sel = new Set();
      for (const s of this.strokes) {
        const b = s.bounds || (s.bounds = Ink.strokeBounds(s));
        if (b.x1 < bx0 || b.x0 > bx1 || b.y1 < by0 || b.y0 > by1) continue;
        let n = 0;
        for (const q of s.pts) if (inside(q[0], q[1])) n++;
        if (n >= s.pts.length * 0.5) sel.add(s.id);
      }
      return sel;
    }
    clearSelection() {
      if (!this.sel) return;
      this.sel = null;
      this.opts.onSelectionMenu && this.opts.onSelectionMenu(null);
      this.render();
    }
    // Bildschirmposition (für das Menü an der Auswahl)
    toClient(ux, uy) {
      const r = this.canvas.getBoundingClientRect();
      return [r.left + (ux - this.scrollX) * this.zoom, r.top + (uy - this.scrollY) * this.zoom];
    }

    move(e) {
      const info = this.pointers.get(e.pointerId);
      if (!info) return;
      if (info.lpStart && Math.hypot(e.clientX - info.lpStart[0], e.clientY - info.lpStart[1]) > 10) { info.lpStart = null; clearTimeout(this.lpTimer); }
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const list = evs.length ? evs : [e];
      if (info.mode === 'pinch') {
        info.lastClient = [e.clientX, e.clientY];
        const two = [...this.pointers.values()].filter((q) => q.mode === 'pinch');
        if (two.length < 2 || !this.pinch) return;
        const [a, b] = two, p = this.pinch;
        const d = Math.hypot(a.lastClient[0] - b.lastClient[0], a.lastClient[1] - b.lastClient[1]);
        const mx = (a.lastClient[0] + b.lastClient[0]) / 2, my = (a.lastClient[1] + b.lastClient[1]) / 2;
        const r = this.canvas.getBoundingClientRect();
        // der Punkt, der zu Beginn zwischen den Fingern lag, bleibt zwischen den Fingern
        this.userZoom = Math.min(5, Math.max(this.minZoom(), p.z0 * d / p.d0));
        this.zoom = this.fit * this.userZoom;
        this.scrollX = this.clampX(p.ux - (mx - r.left) / this.zoom);
        this.scrollY = Math.min(Math.max(0, p.uy - (my - r.top) / this.zoom), Math.max(this.maxScroll(), 0));
        this.showBar = performance.now();
        this.zoomT = performance.now();
        this.scheduleRender(true);
        return;
      }
      if (info.mode === 'zbox') {
        this.opts.zoomBox.move((e.clientX - info.lastClient[0]) / this.zoom, (e.clientY - info.lastClient[1]) / this.zoom);
        info.lastClient = [e.clientX, e.clientY];
        return;
      }
      if (info.mode === 'pan' || info.mode === 'tap-or-pan') {
        const dx = (e.clientX - info.lastClient[0]) / this.zoom;
        const dy = (e.clientY - info.lastClient[1]) / this.zoom;
        info.moved += Math.abs(dy) + Math.abs(e.clientX - info.lastClient[0]) / this.zoom;
        info.lastClient = [e.clientX, e.clientY];
        if (info.mode === 'tap-or-pan' && info.moved > 8) info.mode = 'pan';
        if (info.mode === 'pan') {
          const pans = [...this.pointers.values()].filter((q) => q.mode === 'pan').length || 1;
          this.scrollBy(-dy / pans, -dx / pans);
          const now = performance.now();   // Geschwindigkeit der letzten 100 ms für den Schwung
          info.vel = (info.vel || []).filter((q) => now - q[0] < 100);
          info.vel.push([now, -dy / pans, -dx / pans]);
        }
        return;
      }
      if (info.mode === 'erase') {
        for (const ev of list) this.eraseAt(this.toUnits(ev));
        return;
      }
      if (info.mode === 'laser') {
        for (const ev of list) this.laserLive.push(this.toUnits(ev));
        return;
      }
      if (info.mode === 'ruler-move' || info.mode === 'ruler-rotate') {
        const p = this.toUnits(e), r0 = info.rulerStart;
        if (info.mode === 'ruler-move') { this.ruler.x = r0.x + p[0] - info.start[0]; this.ruler.y = r0.y + p[1] - info.start[1]; }
        else this.ruler.a = Math.atan2(p[1] - r0.y, p[0] - r0.x);
        this.schedulePresent();
        return;
      }
      if (info.mode === 'snip') {
        const [a, b] = info.start, [x, y] = this.toUnits(e);
        this.lassoPts = [[a, b], [x, b], [x, y], [a, y]];
        this.schedulePresent();
        return;
      }
      if (info.mode === 'lasso' || info.mode === 'ailasso') {
        for (const ev of list) this.lassoPts.push(this.toUnits(ev));
        this.schedulePresent();
        return;
      }
      if (info.mode === 'sel-move' || info.mode === 'sel-scale' || info.mode === 'sel-width') {
        this.selApply(this.toUnits(e), info.mode === 'sel-width' ? 'width' : info.mode === 'sel-scale');
        return;
      }
      if (info.mode === 'shape' && this.live) {
        this.live.pts = shapePoints(info.shapeKind, info.start, this.toUnits(e));
        this.schedulePresent();
        return;
      }
      if (info.mode === 'draw' && this.live) {
        if (this.live.straight) {   // gerade gezogen: Endpunkt folgt dem Stift
          const p = this.toUnits(e);
          this.live.pts[1] = [p[0], p[1], 0.6];
          this.schedulePresent();
          return;
        }
        if (this.live.shaped) return;   // erkannte Form bleibt, bis der Stift abhebt
        let far = false;
        for (const ev of list) {
          const p = this.toUnits(ev);
          const lp = this.live.pts[this.live.pts.length - 1];
          if (Math.hypot(p[0] - lp[0], p[1] - lp[1]) < 0.05) continue; // fast nur Duplikate verwerfen, das Tempo soll erhalten bleiben
          const an = this.holdAnchor || p;
          if (Math.hypot(p[0] - an[0], p[1] - an[1]) > 4 / this.zoom) { far = true; this.holdAnchor = p; }
          if (this.snapRuler) { const q = this.rulerProject(p); p[0] = q[0]; p[1] = q[1]; }
          this.live.pts.push([p[0], p[1], this.livePressure(ev)]);
        }
        if (far) this.armStraighten();
        this.schedulePresent(true);
      }
    }

    up(e, cancel) {
      clearTimeout(this.lpTimer);
      const info = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (!info) return;
      if (info.mode === 'zbox') { this.opts.zoomBox.end(); return; }
      if (info.mode === 'pinch') {
        // der verbleibende Finger verschiebt nur noch (kein Strich, kein Antippen)
        this.pinch = null;
        for (const q of this.pointers.values()) if (q.mode === 'pinch') q.mode = 'pan';
        return;
      }
      if (info.mode === 'pan' && info.vel && !this.pointers.size) {
        const now = performance.now(), recent = info.vel.filter((q) => now - q[0] < 100);
        const span = Math.max(16, now - recent[0][0]);
        if (recent.length > 1) this.fling(recent.reduce((a, q) => a + q[1], 0) / span, recent.reduce((a, q) => a + (q[2] || 0), 0) / span);
      }
      if ((info.mode === 'tap' || info.mode === 'tap-or-pan') && !cancel && this.opts.onTap) {
        this.opts.onTap(this.toUnits(e));
      }
      if (info.mode === 'erase') {
        this.eraserAt = null;
        const g = this.eraseGesture;
        if (g && (g.removed.length || g.added.length)) this.opts.onErase(g.removed, g.added);
        this.eraseGesture = null;
        this.present();
      }
      if (info.mode === 'laser') {
        this.laserTrails = (this.laserTrails || []).concat([{ pts: this.laserLive, end: performance.now() }]);
        this.laserLive = null;
        return;
      }
      if (info.mode === 'ruler-move' || info.mode === 'ruler-rotate' || info.mode === 'none') return;
      if (info.mode === 'snip') {
        const poly = this.lassoPts;
        this.lassoPts = null;
        this.render();
        if (!cancel && poly && this.opts.onSnip) this.opts.onSnip(poly, [e.clientX, e.clientY]);
        return;
      }
      if (info.mode === 'ailasso') {
        const poly = this.lassoPts;
        this.lassoPts = null; this.lassoAi = false;
        this.render();
        if (info.snip) { if (!cancel && poly && poly.length > 3 && this.opts.onSnip) this.opts.onSnip(poly, [e.clientX, e.clientY]); return; }
        if (!cancel && poly && poly.length && this.opts.onAiLasso) this.opts.onAiLasso(poly, [e.clientX, e.clientY]);   // kurzes Tippen: ganze Seite
        return;
      }
      if (info.mode === 'lasso') {
        const poly = this.lassoPts;
        this.lassoPts = null;
        const sel = poly && poly.length > 3 ? this.selectInLasso(poly) : new Set();
        if (sel.size) {
          this.sel = sel;
          this.render();
          const b = this.selBounds();
          this.opts.onSelectionMenu && this.opts.onSelectionMenu(this.toClient(b.x0, b.y1));
        } else {
          this.render();
          // Antippen ohne Auswahl: Einfügen anbieten
          if (this.opts.onLassoTap && Math.hypot(info.start[0] - info.last[0], info.start[1] - info.last[1]) < 4) this.opts.onLassoTap(info.start, [e.clientX, e.clientY]);
        }
        return;
      }
      if (info.mode === 'sel-move' || info.mode === 'sel-scale' || info.mode === 'sel-width') {
        const after = this.strokes.filter((s) => this.sel.has(s.id)).map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
        if (!cancel && this.opts.onReplace) this.opts.onReplace(this.selOrig, after);
        this.selOrig = null;
        const b = this.selBounds();
        this.opts.onSelectionMenu && this.opts.onSelectionMenu(this.toClient(b.x0, b.y1));
        this.render();
        return;
      }
      if (info.mode === 'shape' && this.live) {
        const s = this.live;
        this.live = null;
        if (!cancel && Math.hypot(info.start[0] - this.toUnits(e)[0], info.start[1] - this.toUnits(e)[1]) > 3) {
          s.bounds = Ink.strokeBounds(s);
          this.strokes.push(s);
          this.addToTiles(s);
          this.opts.onStroke(s);
        }
        this.render(true);
        return;
      }
      if (info.mode === 'draw' && this.live) {
        clearTimeout(this.holdTimer);
        const s = this.live;
        this.live = null;
        if (s.straight) { s.sharp = true; delete s.straight; }
        if (s.shaped) { s.sharp = true; delete s.shaped; }
        // Durchkritzeln (Zickzack über Geschriebenem) radiert die getroffenen Striche, wie in GoodNotes/Notewise
        if (!cancel && !s.sharp && !s.alpha && !this.opts.fixedHeight && this.settings.scribbleErase !== false) {
          const hit = scribbleHits(s, this.strokes);
          if (hit.length) {
            this.strokes = this.strokes.filter((q) => !hit.includes(q));
            for (const q of hit) this.dropTiles(q.bounds);
            this.opts.onErase(hit, []);
            this.render(true);
            return;
          }
        }
        if (!cancel) {
          s.bounds = Ink.strokeBounds(s);
          this.strokes.push(s);
          this.addToTiles(s);
          this.opts.onStroke(s);
        }
        this.render(true);
      }
    }

    eraseR() { return this.opts.fixedHeight ? ERASE_R : ERASE_SIZES[this.settings.eraserSize] || ERASE_R; }
    eraseAt(p) {
      this.eraserAt = p;
      const R = this.eraseR(), part = this.settings.eraserMode === 'part' && !this.opts.fixedHeight;
      const hit = [];
      for (const s of this.strokes) {
        if (s.type) continue;
        if (this.settings.eraserMarkerOnly && !s.alpha && !this.opts.fixedHeight) continue;
        const bb = s.bounds || (s.bounds = Ink.strokeBounds(s));
        if (p[0] < bb.x0 - R || p[0] > bb.x1 + R || p[1] < bb.y0 - R || p[1] > bb.y1 + R) continue;
        if (strokeNear(s, p, R)) hit.push(s);
      }
      if (hit.length) {
        const g = this.eraseGesture, added = [];
        for (const s of hit) {
          // ein in diesem Zug entstandenes Stück zählt nicht als gelöscht, es fällt einfach wieder weg
          const i = g.added.indexOf(s);
          if (i >= 0) g.added.splice(i, 1); else g.removed.push(s);
          if (part && !s.tape) added.push(...splitStroke(s, p, R));
        }
        g.added.push(...added);
        const idx = this.strokes.indexOf(hit[0]);
        this.strokes = this.strokes.filter((s) => !hit.includes(s));
        this.strokes.splice(Math.max(0, Math.min(idx, this.strokes.length)), 0, ...added);
        for (const h of hit) this.dropTiles(h.bounds);
        this.render(true);
      } else this.schedulePresent();
    }
  }

  const ERASE_R = 9;
  const ERASE_SIZES = { s: 5, m: 12, l: 26 };

  // Teil-Radieren: Strich an der Radierstelle auftrennen, die Reste werden eigene Striche
  function splitStroke(s, p, r) {
    const dense = [];
    const step = Math.max(0.5, r / 3);
    s.pts.forEach((q, i) => {
      if (i) {
        const a = s.pts[i - 1], n = Math.ceil(Math.hypot(q[0] - a[0], q[1] - a[1]) / step);
        for (let k = 1; k < n; k++) {
          const t = k / n;
          dense.push([a[0] + (q[0] - a[0]) * t, a[1] + (q[1] - a[1]) * t, a[2] + (q[2] - a[2]) * t]);
        }
      }
      dense.push(q.slice());
    });
    const runs = [];
    let cur = [];
    for (const q of dense) {
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < r) { if (cur.length) runs.push(cur); cur = []; } else cur.push(q);
    }
    if (cur.length) runs.push(cur);
    return runs.filter((run) => run.length > 1).map((run) => {
      const n = { ...s, id: uid(), pts: run };
      delete n.bounds; delete n.straight; delete n.shaped;
      n.bounds = Ink.strokeBounds(n);
      return n;
    });
  }

  // ---- Durchkritzeln: Zickzack mit mehreren Richtungswechseln, das über vorhandenen Strichen liegt ----
  function scribbleHits(s, strokes) {
    const pts = s.pts;
    if (pts.length < 12) return [];
    const b = Ink.strokeBounds(s), w = b.x1 - b.x0, hh = b.y1 - b.y0;
    const ax = w >= hh ? 0 : 1, span = Math.max(w, hh);
    if (span < 12) return [];
    // Richtungswechsel entlang der längeren Achse zählen (kleines Zittern zählt nicht)
    let L = 0, turns = 0, dir = 0, ext = pts[0][ax];
    const minRun = Math.max(4, span * 0.18);
    for (let i = 1; i < pts.length; i++) {
      L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const v = pts[i][ax];
      if (dir >= 0 && v > ext) ext = v;
      else if (dir <= 0 && v < ext) ext = v;
      if (dir === 0) { if (Math.abs(v - pts[0][ax]) > minRun) { dir = v > pts[0][ax] ? 1 : -1; ext = v; } }
      else if ((dir > 0 && ext - v > minRun) || (dir < 0 && v - ext > minRun)) { turns++; dir = -dir; ext = v; }
    }
    if (turns < 4 || L < 3.5 * span) return [];
    // getroffen: Strich liegt großteils im Kritzelbereich oder wird vom Kritzel mehrfach gekreuzt
    const pad = 3, hit = [];
    const step = Math.max(1, Math.floor(pts.length / 80));
    for (const q of strokes) {
      if (q.type || q.tape) continue;
      const qb = q.bounds || (q.bounds = Ink.strokeBounds(q));
      if (qb.x1 < b.x0 - pad || qb.x0 > b.x1 + pad || qb.y1 < b.y0 - pad || qb.y0 > b.y1 + pad) continue;
      let inside = 0;
      for (const p of q.pts) if (p[0] >= b.x0 - pad && p[0] <= b.x1 + pad && p[1] >= b.y0 - pad && p[1] <= b.y1 + pad) inside++;
      if (inside >= q.pts.length * 0.5) { hit.push(q); continue; }
      let near = 0;
      const r = Math.max(2.5, (q.width || 2) * 0.8);
      for (let i = 0; i < pts.length && near < 3; i += step) if (strokeNear(q, pts[i], r)) near++;
      if (near >= 3) hit.push(q);
    }
    return hit;
  }

  // ---- Formerkennung beim Halten ----
  function segDist(q, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    return Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]);
  }
  function rdp(pts, eps) {
    if (pts.length < 3) return pts.slice();
    const a = pts[0], b = pts[pts.length - 1];
    let best = -1, bi = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = segDist(pts[i], a, b);
      if (d > best) { best = d; bi = i; }
    }
    if (best <= eps) return [a, b];
    return rdp(pts.slice(0, bi + 1), eps).slice(0, -1).concat(rdp(pts.slice(bi), eps));
  }
  function recognizeShape(pts) {
    const P = (x, y) => [x, y, 0.6];
    let L = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    pts.forEach((q, i) => {
      if (i) L += Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]);
      x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]);
    });
    const a = pts[0], b = pts[pts.length - 1], ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const diag = Math.hypot(x1 - x0, y1 - y0);
    if (L < 10 || diag < 8) return null;
    // fast gerade: Linie (fast waagrecht/senkrecht wird eingerastet)
    if (ab / L > 0.9) {
      const e = [b[0], b[1]];
      const ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI);
      if (ang < 5 || ang > 175) e[1] = a[1];
      else if (Math.abs(ang - 90) < 5) e[0] = a[0];
      return { kind: 'line', pts: [P(a[0], a[1]), P(e[0], e[1])] };
    }
    // geschlossene Form: Anfang und Ende liegen nah beieinander
    if (ab > Math.max(0.3 * diag, 6) || L < 1.9 * diag) return null;
    let poly = rdp(pts.concat([pts[0]]), 0.07 * diag).slice(0, -1);
    // Ecken entfernen, an denen die Richtung kaum wechselt oder die zu dicht an der vorigen liegen
    for (let changed = true; changed && poly.length > 3;) {
      changed = false;
      for (let i = 0; i < poly.length; i++) {
        const pv = poly[(i + poly.length - 1) % poly.length], cu = poly[i], nx = poly[(i + 1) % poly.length];
        let d = Math.abs(Math.atan2(nx[1] - cu[1], nx[0] - cu[0]) - Math.atan2(cu[1] - pv[1], cu[0] - pv[0]));
        if (d > Math.PI) d = 2 * Math.PI - d;
        if (d < 0.35 || Math.hypot(cu[0] - pv[0], cu[1] - pv[1]) < 0.1 * diag) { poly.splice(i, 1); changed = true; break; }
      }
    }
    if (poly.length === 3) return { kind: 'triangle', pts: poly.concat([poly[0]]).map((q) => P(q[0], q[1])) };
    if (poly.length === 4) {
      // fast achsparallel: sauberes Rechteck
      const axis = poly.every((q, i) => {
        const n = poly[(i + 1) % 4], ang = Math.abs(Math.atan2(n[1] - q[1], n[0] - q[0]) * 180 / Math.PI) % 90;
        return ang < 14 || ang > 76;
      });
      if (axis) {
        const xs = poly.map((q) => q[0]).sort((m, n) => m - n), ys = poly.map((q) => q[1]).sort((m, n) => m - n);
        const l = (xs[0] + xs[1]) / 2, r = (xs[2] + xs[3]) / 2, t = (ys[0] + ys[1]) / 2, bo = (ys[2] + ys[3]) / 2;
        return { kind: 'rect', pts: [P(l, t), P(r, t), P(r, bo), P(l, bo), P(l, t)] };
      }
      return { kind: 'quad', pts: poly.concat([poly[0]]).map((q) => P(q[0], q[1])) };
    }
    // sonst Ellipse, wenn die Punkte gut darauf liegen (fast rund: Kreis)
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.max(1, (x1 - x0) / 2), ry = Math.max(1, (y1 - y0) / 2);
    let err = 0;
    for (const q of pts) err += Math.abs(Math.hypot((q[0] - cx) / rx, (q[1] - cy) / ry) - 1);
    if (err / pts.length > 0.16) return null;
    let ex = rx, ey = ry;
    if (Math.abs(rx - ry) / Math.max(rx, ry) < 0.12) ex = ey = (rx + ry) / 2;
    return { kind: 'ellipse', pts: Array.from({ length: 73 }, (_, i) => P(cx + ex * Math.cos((i / 72) * 2 * Math.PI), cy + ey * Math.sin((i / 72) * 2 * Math.PI))) };
  }
  let penSeen = false;
  function c_capture(el, e) { try { el.setPointerCapture(e.pointerId); } catch (_) { /* egal */ } }
  function pressureOf(e) {
    if (e.pointerType === 'pen' && e.pressure > 0) return e.pressure;
    return 0.5;
  }
  function strokeNear(s, p, r) {
    const pts = s.pts;
    if (pts.length === 1) return Math.hypot(pts[0][0] - p[0], pts[0][1] - p[1]) < r;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2));
      if (Math.hypot(ax + t * dx - p[0], ay + t * dy - p[1]) < r) return true;
    }
    return false;
  }

  // ---------------- App-Zustand ----------------
  const state = {
    settings: { paper: 'nwgrid', lineSpacing: GRID, finger: false, style: 'own', check: false, writer: 'glyphs', v: 2 },
    tool: 'ball',
    lastPen: 'ball',
    pens: {
      ball: { color: '#000000', width: 2.1 },
      fountain: { color: '#000000', width: 2.4 },
      marker: { color: '#FEC800', width: 10 },
    },
    shape: 'line',
    clipboard: null,
    color: '#000000',
    width: 2.1,
    notes: [],
    folders: [],
    noteId: null,
    undo: [],
    redo: [],
    samples: [],
  };

  let page, pad, gpad, padStrokes = [];

  function showStatus(msg, ms) {
    const el = $('status');
    el.textContent = msg;
    el.hidden = !msg;
    clearTimeout(showStatus.t);
    if (ms) showStatus.t = setTimeout(() => { el.hidden = true; }, ms);
  }

  // ---------------- Bibliothek: Ordner und Notizen (Aufbau wie in Notewise) ----------------
  // Ordner: {id, name, parent (null = oberste Ebene), color}
  // Notiz:  {id, title, folder, created, updated, opened, pages, thumb}; Striche liegen unter 'note:<id>'
  const FOLDER_COLORS = ['#4a90e2', '#e5534b', '#f2a33a', '#3fb27f', '#9b6bd6', '#7a7f87'];
  // folder: null = Startseite, 'recent' = Zuletzt; filter (nur Startseite): 'all' | 'fav' | 'trash'; select: Set der ausgewählten Notizen
  const lib = { folder: null, search: '', sort: 'opened', filter: 'all', select: null, list: false };

  const noteById = (id) => state.notes.find((n) => n.id === id);
  const folderById = (id) => state.folders.find((f) => f.id === id);
  const currentNote = () => noteById(state.noteId);

  async function loadLibrary() {
    state.notes = (await Store.get('notes')) || [];
    state.folders = (await Store.get('folders')) || [];
    for (const n of state.notes) {   // ältere Notizen ohne Ordner/Seitenzahl
      n.folder = n.folder ?? null;
      n.created = n.created || n.updated || Date.now();
      n.opened = n.opened || n.updated || 0;
      n.pages = n.pages || 1;
    }
    const s = (await Store.get('libView')) || {};
    lib.sort = s.sort || 'opened';
    lib.list = !!s.list;
  }
  const saveLibrary = () => Promise.all([Store.set('notes', state.notes), Store.set('folders', state.folders)]);

  function folderPath(id) {
    const path = [];
    for (let f = folderById(id); f; f = folderById(f.parent)) path.unshift(f);
    return path;
  }
  // alle Unterordner (für Löschen und Verschieben)
  function descendants(id) {
    const out = [];
    for (const f of state.folders) if (f.parent === id) out.push(f.id, ...descendants(f.id));
    return out;
  }

  // zuletzt gesehene Stelle (Scroll und Zoom) je Notiz
  function rememberView() {
    const n = currentNote();
    if (!n || !$('library').hidden) return;
    Store.set('view:' + n.id, { y: Math.round(page.scrollY), x: Math.round(page.scrollX), z: +page.userZoom.toFixed(3) });
  }
  async function restoreView(id) {
    const v = await Store.get('view:' + id);
    if (!v || state.noteId !== id) return;
    page.userZoom = Math.min(5, Math.max(page.minZoom(), v.z || 1));
    page.zoom = page.fit * page.userZoom;
    page.scrollX = page.clampX(v.x || 0);
    page.scrollY = Math.min(Math.max(0, v.y || 0), page.maxScroll());
    page.render();
  }

  async function openNote(id) {
    zoomWin(false);
    if (state.noteId) { rememberView(); await saveNow(); }
    state.noteId = id;
    const n = noteById(id);
    setPageSize(n.size);
    setPageLayout(n.sizes);
    const data = await loadNoteStrokes(id);
    page.strokes = data.strokes.map((s) => ({ ...s, bounds: Ink.strokeBounds(s) }));
    markSaved(id, page.strokes, !data.v2);
    clearBackgrounds();
    claudeHistory = []; $('claudeMsgs').innerHTML = '';   // Gespräch mit Claude gehört zur Notiz
    page.scrollY = 0; page.scrollX = 0;
    page.marker = null;
    page.ghosts = [];
    state.undo = []; state.redo = [];
    n.opened = Date.now();
    $('noteTitle').textContent = n.title;
    await Store.set('notes', state.notes);
    page.userZoom = 1;
    showEditor();
    page.resize();   // Einpassen hängt von den Seitengrößen der Notiz ab
    await restoreView(id);
    if (!$('pageSide').hidden) renderPageThumbs();
  }

  // ---- Notizinhalt seitenweise speichern: nach einem Strich wird nur die geänderte Seite neu geschrieben ----
  // Format: note:<id> = { v: 2, pages: [0, 3, …] } und notep:<id>:<seite> = Striche, die auf dieser Seite beginnen.
  // Ältere Notizen ({ strokes: […] }) werden weiter gelesen und beim ersten Speichern umgestellt.
  const homePage = (s) => { const y = (s.bounds || (s.bounds = Ink.strokeBounds(s))).y0; return Number.isFinite(y) ? pageOf(y) : 0; };
  async function loadNoteStrokes(id) {
    const head = await Store.get('note:' + id);
    if (!head) return { strokes: [], v2: false };
    if (head.v !== 2) return { strokes: head.strokes || [], v2: false };
    const parts = await Store.getMany(head.pages.map((p) => 'notep:' + id + ':' + p));
    return { strokes: [].concat(...parts.map((x) => x || [])), v2: true };
  }
  async function deleteNoteStrokes(id) {
    const head = await Store.get('note:' + id);
    await Store.setMany([], ['note:' + id].concat(head && head.v === 2 ? head.pages.map((p) => 'notep:' + id + ':' + p) : []));
  }
  // zuletzt gespeicherter Stand je Seite, um Geändertes zu erkennen
  let savedPages = null;   // { id, pages: Map(seite → [Merkmale je Strich]) }
  const snap = (s) => ({ s, pts: s.pts, n: s.pts ? s.pts.length : 0, b: s.bounds, color: s.color, revealed: s.revealed, text: s.text });
  const sameSnap = (e, s) => e.s === s && e.pts === s.pts && e.n === (s.pts ? s.pts.length : 0) && e.b === s.bounds
    && e.color === s.color && e.revealed === s.revealed && e.text === s.text;
  function bucketByPage(strokes) {
    const m = new Map();
    for (const s of strokes) { const p = homePage(s); let a = m.get(p); if (!a) m.set(p, (a = [])); a.push(s); }
    return m;
  }
  function markSaved(id, strokes, old) {
    const pages = new Map();
    for (const [p, list] of bucketByPage(strokes)) pages.set(p, list.map(snap));
    savedPages = { id, pages, old };
  }
  // schreibt nur geänderte Seiten; meldet, ob Seite 1 betroffen war (für das Vorschaubild) und ob sich
  // überhaupt etwas geändert hat (nur dann gilt die Notiz als bearbeitet)
  async function saveNoteStrokes(id, strokes) {
    const buckets = bucketByPage(strokes);
    const base = savedPages && savedPages.id === id ? savedPages.pages : null;
    const prev = base && !savedPages.old ? base : null;
    const puts = [], dels = [], snapNew = new Map();
    let first = !prev, changed = !base;
    for (const [p, list] of buckets) {
      const sn = list.map(snap);
      snapNew.set(p, sn);
      const b0 = base && base.get(p);
      if (!(b0 && b0.length === list.length && list.every((q, i) => sameSnap(b0[i], q)))) changed = true;
      const was = prev && prev.get(p);
      if (was && was.length === list.length && list.every((q, i) => sameSnap(was[i], q))) continue;
      if (p === 0) first = true;
      puts.push(['notep:' + id + ':' + p, list.map(({ bounds, hidden, ...q }) => q)]);
    }
    puts.push(['note:' + id, { v: 2, pages: [...buckets.keys()].sort((a, b) => a - b) }]);
    let oldPages;
    if (prev) oldPages = [...prev.keys()];
    else { const head = await Store.get('note:' + id); oldPages = head && head.v === 2 ? head.pages : []; }
    for (const p of oldPages) if (!buckets.has(p)) { dels.push('notep:' + id + ':' + p); if (p === 0) first = true; }
    if (base) for (const p of base.keys()) if (!buckets.has(p)) changed = true;
    await Store.setMany(puts, dels);
    savedPages = { id, pages: snapNew };
    return { first, changed };
  }

  let saveTimer = null, viewTimer = null, placePageNav = () => {};
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 600);
  }
  async function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    const n = currentNote();
    if (!n) return;
    const { first, changed } = await saveNoteStrokes(n.id, page.strokes);
    if (changed) n.updated = Date.now();   // nur Öffnen/Blättern ändert das Datum nicht (wie Notewise)
    n.pages = Math.max(n.pages || 1, pageOf(page.contentBottom()) + 1);
    const bg0 = n.backgrounds && n.backgrounds.find((x) => x.page === 0);
    if ((first || !n.thumb) && (!bg0 || pageBackground(0, false))) n.thumb = makeThumb(page.strokes);
    await Store.set('notes', state.notes);
  }

  // ---- Seiten ----
  const pageCount = () => { const n = currentNote(); return n ? Math.max(n.pages || 1, pageOf(page.contentBottom()) + 1) : 1; };

  // Seite i (ab 0) als kleines Bild: Papier und die Striche, die auf dieser Seite liegen
  // Vorschau mit Hintergrund, ohne große Bilder im Speicher zu halten (Seitenübersicht)
  async function smallThumb(cv, i, w) {
    const n = currentNote();
    const b = n && (n.backgrounds || []).find((x) => x.page === i);
    let img = null;
    if (b && !pageBackground(i, false)) {
      const blob = await Store.get(`bg:${n.id}:${i}`);
      if (blob) img = await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(w * (window.devicePixelRatio || 1) * b.rect[2] / pW(i))), resizeQuality: 'medium' });
    }
    drawPageThumb(cv, page.strokes, i, w, img && { img, rect: b.rect });
    if (img) img.close();
  }

  function drawPageThumb(cv, strokes, i, w, bgOverride) {
    // w = Breite einer A4-Seite; andere Seiten im gleichen Maßstab (schmale Seiten schmaler)
    const sc0 = Math.min(w / PAGE_W, w / pW(i)), pw = pW(i), ph = pH(i), x0 = pX(i), t0 = pTop(i), dpr = window.devicePixelRatio || 1;
    const cw = Math.round(pw * sc0), h = Math.round(ph * sc0);
    cv.width = Math.round(cw * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = cw + 'px'; cv.style.height = h + 'px';
    const c = cv.getContext('2d'), s = sc0 * dpr;
    drawPaper(c, s, 0, 0, cv.width, cv.height, t0, { paper: state.settings.paper, lineSpacing: state.settings.lineSpacing, noBreaks: true, scrollX: x0 });
    const tpl = strokes === page.strokes ? tplOf(currentNote(), i) : null;
    if (tpl) drawTemplate(c, s, x0, 0, cv.height, tpl, i);
    c.setTransform(s, 0, 0, s, -x0 * s, -t0 * s);
    const bg = bgOverride || (strokes === page.strokes ? pageBackground(i, false) : null);
    if (bg) c.drawImage(bg.img, bg.rect[0], t0 + bg.rect[1], bg.rect[2], bg.rect[3]);
    for (const st of strokes) {
      const b = st.bounds || Ink.strokeBounds(st);
      if (b.y1 < t0 || b.y0 > t0 + ph) continue;
      Ink.drawStroke(c, st, 1);
    }
    return cv;
  }

  function makeThumb(strokes) {
    const cv = document.createElement('canvas');
    const save = window.devicePixelRatio;
    drawPageThumb(cv, strokes, 0, 160 / (save || 1));
    return cv.toDataURL('image/jpeg', 0.75);
  }

  let thumbObserver = null;
  function renderPageThumbs() {
    const box = $('pageThumbs');
    box.innerHTML = '';
    if (thumbObserver) thumbObserver.disconnect();
    // erst zeichnen, wenn das Vorschaubild in die Seitenleiste scrollt
    thumbObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const i = +e.target.dataset.page;
        smallThumb(e.target.querySelector('canvas'), i, 120);
        thumbObserver.unobserve(e.target);
      }
    }, { root: box, rootMargin: '300px' });
    const n = pageCount(), cur = pageOf(page.scrollY + page.visibleHeight() / page.zoom / 2);
    for (let i = 0; i < n; i++) {
      const item = document.createElement('button');
      item.className = 'pthumb' + (i === cur ? ' active' : '');
      item.dataset.page = i;
      const k = Math.min(120 / PAGE_W, 120 / pW(i));
      item.innerHTML = `<canvas style="width:${Math.round(k * pW(i))}px;height:${Math.round(k * pH(i))}px"></canvas><span>${i + 1}</span>`;
      item.onclick = () => goToPage(i);
      item.oncontextmenu = (e) => { e.preventDefault(); pageMenu(i, item); };
      const more = document.createElement('span');
      more.className = 'pmore'; more.textContent = '⋯'; more.title = 'Seite einfügen, duplizieren, löschen';
      more.onclick = (e) => { e.stopPropagation(); pageMenu(i, more); };
      item.appendChild(more);
      box.appendChild(item);
      thumbObserver.observe(item);
    }
    const act = box.children[cur];
    if (act) act.scrollIntoView({ block: 'center' });
  }

  function gotoPagePrompt() {
    const t = prompt(`Gehe zu Seite (1–${pageCount()})`, '');
    const i = parseInt(t, 10);
    if (i >= 1 && i <= pageCount()) goToPage(i - 1);
  }

  function goToPage(i) {
    page.scrollY = Math.min(pTop(i), page.maxScroll());
    page.render();
    if (!$('pageSide').hidden) renderPageThumbs();
  }

  const GRID_TPL = () => ({ kind: 'grid', color: '#FFFFFF', density: 5, lineW: 5 });
  async function addPage() {
    const n = currentNote();
    n.pages = pageCount() + 1;
    // neue Seiten sind immer kariert mit weißem Papier, auch in alten Notizen mit anderer Vorlage
    const t = tplOf(n, n.pages - 1);
    if (!t || t.kind !== 'grid' || t.color !== '#FFFFFF') { n.templates = n.templates || {}; n.templates[n.pages - 1] = GRID_TPL(); }
    await saveNow();
    goToPage(n.pages - 1);
    showStatus(`Seite ${n.pages} hinzugefügt`, 1500);
  }

  // Anzeige unten links: Seite x / n und Zoom
  let pillLast = '';
  function updatePill(sf) {
    const n = pageCount();
    const cur = Math.min(n, pageOf(sf.scrollY + sf.visibleHeight() / sf.zoom / 2) + 1);
    const z = Math.round(sf.userZoom * 100), side = !$('pageSide').hidden;
    const key = cur + '/' + n + '/' + z + '/' + side;
    if (key === pillLast) return;   // nur bei Änderung: jedes Anfassen der Seite kostet Zeit
    pillLast = key;
    $('pageNo').textContent = cur; $('pageTot').textContent = n;
    $('zoomNo').textContent = z + '%';
    if (side) document.querySelectorAll('.pthumb').forEach((el, i) => el.classList.toggle('active', i === cur - 1));
  }

  // ---- Ansichten ----
  function showLibrary() {
    if (finishText) finishText();
    zoomWin(false);
    rememberView();
    saveNow();
    document.body.classList.add('in-library');
    $('library').hidden = false;
    closeTextPanel();
    renderLibrary();
    if (navigator.onLine) setTimeout(() => indexHandwriting(3), 1500);
  }
  function showEditor() {
    document.body.classList.remove('in-library');
    $('library').hidden = true;
    page.resize();
    placePenBar();
  }

  const FOLDER_SVG = '<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M4 8a4 4 0 0 1 4-4h16l6 6h26a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z" fill="var(--fc)"/><path d="M4 16h56v24a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z" fill="var(--fc)" opacity=".85"/></svg>';

  function sortNotes(list) {
    const by = {
      opened: (a, b) => (b.opened || 0) - (a.opened || 0),
      updated: (a, b) => (b.updated || 0) - (a.updated || 0),
      created: (a, b) => (b.created || 0) - (a.created || 0),
      name: (a, b) => a.title.localeCompare(b.title, 'de', { numeric: true }),
    }[lib.sort];
    return [...list].sort(by);
  }

  // Zeitangabe wie in Notewise: „Heute, 12:01“, „Gestern, 15:51“, „Donnerstag, 14:54“, „3. Nov., 12:24“
  function fmtWhen(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    const hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((day0(now) - day0(d)) / 864e5);
    if (days === 0) return `Heute, ${hm}`;
    if (days === 1) return `Gestern, ${hm}`;
    if (days > 1 && days < 7) return `${d.toLocaleDateString('de-DE', { weekday: 'long' })}, ${hm}`;
    const opt = d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
    return `${d.toLocaleDateString('de-DE', opt)}, ${hm}`;
  }
  const liveNotes = () => state.notes.filter((n) => !n.trashed);
  const SORT_LABEL = { opened: 'Zuletzt geöffnet', updated: 'Zuletzt geändert', created: 'Erstellt', name: 'Name' };
  const ICON = {
    home: '<svg viewBox="0 0 24 24"><path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-4v-6h-5v6h-4A1.5 1.5 0 0 1 4 19z"/></svg>',
    hand: '<svg viewBox="0 0 24 24"><path d="M4 20c3-1 4-6 6.5-6S12 19 15 19s3.5-5 5-5"/><path d="M14 4l4 4-7 7H7v-4z"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/></svg>',
    all: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  };

  function libGo(folder, filter = 'all') {
    lib.folder = folder; lib.filter = filter; lib.search = ''; lib.select = null;
    const fo = folder && folderById(folder);
    if (fo) { fo.opened = Date.now(); saveLibrary(); }   // wie Notewise: betretener Ordner rückt nach vorn
    $('libSearch').value = ''; $('libSearch').hidden = true;
    renderLibrary();
    $('libScroll').scrollTop = 0;
  }

  function renderLibrary() {
    lib.filter = lib.filter || 'all';
    // Begrüßung
    const h = new Date().getHours();
    const name = (state.settings.userName || '').trim();
    $('libHello').textContent = (h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend') + (name ? ', ' + name : '');

    // Seitenleiste
    const nav = $('libNav');
    nav.innerHTML = '';
    const entry = (label, icon, active, fn) => {
      const b = document.createElement('button');
      b.className = 'side-item' + (active ? ' active' : '');
      b.innerHTML = `<span class="ic">${icon}</span><span class="lbl"></span>`;
      b.querySelector('.lbl').textContent = label;
      b.onclick = fn;
      nav.appendChild(b);
    };
    const home = !lib.search && lib.folder === null && lib.filter === 'all';
    entry('Startseite', ICON.home, home, () => libGo(null));
    entry('Zuletzt geöffnet', ICON.clock, lib.folder === 'recent' && !lib.search, () => libGo('recent'));
    entry('Meine Handschrift', ICON.hand, false, () => $('btnHand').click());
    entry('Stundenplan', '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4M8 13h2M12 13h2M16 13h1M8 16.5h2M12 16.5h2"/></svg>', false, () => Schule.open('plan'));
    entry('Hausaufgaben', '<svg viewBox="0 0 24 24"><path d="M5 4.5h11a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z"/><path d="M9 9h6M9 12.5h6M9 16h3"/></svg>', false, () => Schule.open('ha'));
    nav.insertAdjacentHTML('beforeend', '<div class="side-title">Ordner</div>');
    for (const f of state.folders.filter((x) => x.parent === null).sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }))) {
      entry(f.name, `<svg viewBox="0 0 24 24" style="color:${f.color || FOLDER_COLORS[0]}"><path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.5l2 2H19A1.5 1.5 0 0 1 20.5 9v9A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" fill="currentColor" stroke="none"/></svg>`,
        lib.folder === f.id || folderPath(lib.folder).some((x) => x.id === f.id), () => libGo(f.id));
    }

    // Reiter (nur auf der Startseite) bzw. Pfad
    const chips = $('libChips'), crumbs = $('libCrumbs');
    chips.innerHTML = ''; crumbs.innerHTML = '';
    const atRoot = lib.folder === null && !lib.search;
    chips.hidden = !atRoot; crumbs.hidden = atRoot;
    if (atRoot) {
      for (const [k, label, icon] of [['all', 'Alle', ''], ['fav', 'Favoriten', ICON.star], ['trash', 'Papierkorb', ICON.trash]]) {
        const c = document.createElement('button');
        c.className = 'chip' + (lib.filter === k ? ' active' : '');
        c.innerHTML = icon + '<span></span>';
        c.querySelector('span').textContent = label;
        c.onclick = () => libGo(null, k);
        chips.appendChild(c);
      }
    } else {
      const crumb = (html, key) => {
        const b = document.createElement('button');
        b.className = 'crumb';
        b.innerHTML = html;
        b.onclick = () => libGo(key);
        crumbs.appendChild(b);
      };
      crumb(ICON.home, null);
      const sep = () => crumbs.insertAdjacentHTML('beforeend', '<span class="sep"><svg viewBox="0 0 24 24"><path d="M10 7l5 5-5 5"/></svg></span>');
      if (lib.search) { sep(); crumbs.insertAdjacentHTML('beforeend', '<span class="crumb cur"></span>'); crumbs.lastChild.textContent = `Suche: „${lib.search}“`; }
      else if (lib.folder === 'recent') { sep(); crumb('Zuletzt geöffnet', 'recent'); }
      else for (const f of folderPath(lib.folder)) { sep(); crumb('', f.id); crumbs.lastChild.textContent = f.name; }
    }
    $('libSort').innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M7 14l5 5 5-5"/></svg><span></span>';
    $('libSort').querySelector('span').textContent = SORT_LABEL[lib.sort] || SORT_LABEL.opened;
    $('library').classList.toggle('as-list', !!lib.list);
    $('libSelectBtn').classList.toggle('on', !!lib.select);

    // Inhalt
    let folders, notes;
    const q = lib.search.trim().toLowerCase();
    if (q) {
      folders = state.folders.filter((f) => f.name.toLowerCase().includes(q));
      notes = liveNotes().filter((n) => n.title.toLowerCase().includes(q));
    } else if (lib.folder === 'recent') {
      folders = [];
      notes = liveNotes().filter((n) => n.opened).sort((a, b) => (b.opened || 0) - (a.opened || 0)).slice(0, 30);
    } else if (lib.folder === null && lib.filter === 'fav') {
      folders = []; notes = liveNotes().filter((n) => n.fav);
    } else if (lib.folder === null && lib.filter === 'trash') {
      folders = []; notes = state.notes.filter((n) => n.trashed);
    } else {
      folders = state.folders.filter((f) => f.parent === lib.folder);
      notes = liveNotes().filter((n) => n.folder === lib.folder);
    }
    if (lib.folder !== 'recent' || q) notes = sortNotes(notes);
    const trashView = lib.folder === null && lib.filter === 'trash' && !q;
    // Ordner bekommen Werte wie Notizen (eigene aus Notewise/zuletzt betreten, sonst vom neuesten Inhalt)
    const fval = (f, k) => f[k] || Math.max(0, ...liveNotes().filter((n) => n.folder === f.id).map((n) => n[k] || n.updated || 0));
    const fakes = folders.map((f) => ({ f, title: f.name, opened: fval(f, 'opened'), updated: fval(f, 'updated'), created: f.created || fval(f, 'updated') }));
    // wie in Notewise: Ordner und Notizen in einer gemeinsamen Reihenfolge
    const items = lib.folder === 'recent' && !q ? notes : sortNotes([...fakes, ...notes]);

    const grid = $('libGrid');
    grid.innerHTML = '';
    // Notewise zeigt auf den Karten das Änderungsdatum (auch bei „Zuletzt geöffnet“)
    const when = (x) => fmtWhen(lib.sort === 'created' ? x.created : (x.updated || x.created));
    for (const it of items) {
      if (!it.f) { noteCard(it); continue; }
      const f = it.f;
      const count = liveNotes().filter((n) => n.folder === f.id).length + state.folders.filter((x) => x.parent === f.id).length;
      const card = document.createElement('div');
      card.className = 'card folder';
      card.style.setProperty('--fc', f.color || FOLDER_COLORS[0]);
      card.innerHTML = `<div class="head"><div class="when">${when(it)}</div><div class="name"></div><button class="more" title="Mehr">•••</button></div>
        <div class="flap"></div><div class="count">${count} ${count === 1 ? 'Element' : 'Elemente'}</div>`;
      card.querySelector('.name').textContent = f.name;
      card.onclick = (e) => {
        if (e.target.closest('.more')) return folderMenu(f, e.target.closest('.more'));
        if (lib.select) return;
        libGo(f.id);
      };
      grid.appendChild(card);
    }
    function noteCard(n) {
      const card = document.createElement('div');
      card.className = 'card note' + (lib.select && lib.select.has(n.id) ? ' picked' : '');
      card.innerHTML = `<div class="head"><div class="when"></div><div class="name"></div><button class="more" title="Mehr">•••</button></div>
        <div class="cover">${n.thumb ? `<img alt="" loading="lazy" src="${n.thumb}">` : '<div class="blank"></div>'}</div>${n.fav ? '<span class="favmark">★</span>' : ''}${lib.select ? '<span class="tick"></span>' : ''}`;
      const where = (q || lib.folder === 'recent' || lib.filter !== 'all') && n.folder ? folderPath(n.folder).map((f) => f.name).join(' › ') : '';
      card.querySelector('.when').textContent = trashView ? 'Gelöscht: ' + fmtWhen(n.trashed) : (where ? where + ' · ' : '') + when(n);
      card.querySelector('.name').textContent = n.title;
      card.onclick = (e) => {
        if (lib.select) {
          lib.select.has(n.id) ? lib.select.delete(n.id) : lib.select.add(n.id);
          updateSelBar(); renderLibrary(); return;
        }
        if (e.target.closest('.more') || trashView) return noteMenu(n, e.target.closest('.more') || card);
        openNote(n.id);
      };
      grid.appendChild(card);
    }
    if (!folders.length && !notes.length) {
      grid.innerHTML = `<p class="empty">${q ? 'Keine Notiz mit diesem Titel.' : trashView ? 'Der Papierkorb ist leer.' : lib.filter === 'fav' ? 'Noch keine Favoriten. Im Menü ••• einer Notiz: „Zu Favoriten“.' : 'Noch leer. Unten rechts mit + eine Notiz oder einen Ordner anlegen.'}</p>`;
    }
    if (q) renderTextHits(grid, q);
    $('libFab').hidden = trashView;
    updateSelBar();
  }

  function updateSelBar() {
    const on = !!lib.select;
    $('libSelBar').hidden = !on;
    if (on) $('libSelCount').textContent = `${lib.select.size} ausgewählt`;
  }

  function fabMenu() {
    popMenu($('libFab'), [
      ['Neue Notiz', newNote],
      ['Neuer Ordner', newFolder],
      ['Importieren (Notewise-Import-Datei)', () => $('libImport').click()],
    ], 'up');
  }

  // kleines Menü an einem Knopf
  function popMenu(anchor, items, place) {
    closeMenu();
    const m = document.createElement('div');
    m.id = 'popMenu';
    for (const it of items) {
      if (it === '-') { m.insertAdjacentHTML('beforeend', '<hr>'); continue; }
      const [label, fn, cls] = it;
      const b = document.createElement('button');
      b.textContent = label;
      if (cls) b.className = cls;
      b.onclick = () => { closeMenu(); fn(); };
      m.appendChild(b);
    }
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    if (place === 'up') {
      m.style.left = Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + 'px';
      m.style.top = Math.max(8, r.top - m.offsetHeight - 8) + 'px';
    } else {
      m.style.left = Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.left)) + 'px';
      m.style.top = Math.max(8, Math.min(window.innerHeight - m.offsetHeight - 8, r.bottom + 4)) + 'px';
    }
    setTimeout(() => document.addEventListener('pointerdown', closeMenuOutside, true), 0);
  }
  function closeMenuOutside(e) { if (!e.target.closest('#popMenu')) closeMenu(); }
  function closeMenu() {
    document.removeEventListener('pointerdown', closeMenuOutside, true);
    const m = document.getElementById('popMenu');
    if (m) m.remove();
  }

  // endgültig löschen (aus dem Papierkorb)
  async function purgeNote(n) {
    state.notes = state.notes.filter((x) => x.id !== n.id);
    await deleteNoteStrokes(n.id);
    await Store.del('view:' + n.id);
    for (const b of n.backgrounds || []) await Store.del(`bg:${n.id}:${b.page}`);
    if (state.noteId === n.id) state.noteId = null;
  }
  async function trashNote(n) {
    n.trashed = Date.now();
    if (state.noteId === n.id) state.noteId = null;
  }

  function noteMenu(n, anchor) {
    if (n.trashed) {
      return popMenu(anchor, [
        ['Wiederherstellen', async () => { delete n.trashed; if (n.folder && !folderById(n.folder)) n.folder = null; await saveLibrary(); renderLibrary(); }],
        ['Endgültig löschen', async () => {
          if (!confirm(`„${n.title}“ endgültig löschen? Das lässt sich nicht rückgängig machen.`)) return;
          await purgeNote(n); await saveLibrary(); renderLibrary();
        }, 'danger'],
      ]);
    }
    popMenu(anchor, [
      ['Öffnen', () => openNote(n.id)],
      [n.fav ? 'Aus Favoriten entfernen' : 'Zu Favoriten', async () => { n.fav = !n.fav; await saveLibrary(); renderLibrary(); }],
      ['Umbenennen', async () => {
        const t = prompt('Name der Notiz', n.title);
        if (t && t.trim()) { n.title = t.trim(); await saveLibrary(); renderLibrary(); }
      }],
      ['Verschieben …', () => pickFolder(`„${n.title}“ verschieben nach`, n.folder, [], async (dest) => { n.folder = dest; await saveLibrary(); renderLibrary(); })],
      ['Duplizieren', async () => {
        if (n.id === state.noteId) await saveNow();
        const data = { strokes: (await loadNoteStrokes(n.id)).strokes };
        const copy = { ...n, id: uid(), title: n.title + ' (Kopie)', created: Date.now(), updated: Date.now() };
        await Store.set('note:' + copy.id, data);
        for (const b of n.backgrounds || []) await Store.set(`bg:${copy.id}:${b.page}`, await Store.get(`bg:${n.id}:${b.page}`));
        state.notes.push(copy);
        await saveLibrary(); renderLibrary();
      }],
      ['In den Papierkorb', async () => { await trashNote(n); await saveLibrary(); renderLibrary(); showStatus(`„${n.title}“ liegt im Papierkorb`, 2500); }, 'danger'],
    ]);
  }

  function folderMenu(f, anchor) {
    popMenu(anchor, [
      ['Umbenennen', async () => {
        const t = prompt('Name des Ordners', f.name);
        if (t && t.trim()) { f.name = t.trim(); await saveLibrary(); renderLibrary(); }
      }],
      ['Farbe ändern', () => {
        const i = FOLDER_COLORS.indexOf(f.color);
        f.color = FOLDER_COLORS[(i + 1) % FOLDER_COLORS.length];
        saveLibrary(); renderLibrary();
      }],
      ['Verschieben …', () => pickFolder(`Ordner „${f.name}“ verschieben nach`, f.parent, [f.id, ...descendants(f.id)], async (dest) => { f.parent = dest; await saveLibrary(); renderLibrary(); })],
      ['Löschen', async () => {
        const ids = [f.id, ...descendants(f.id)];
        const notes = liveNotes().filter((n) => ids.includes(n.folder));
        if (!confirm(`Ordner „${f.name}“ löschen?${notes.length ? ` Die ${notes.length} Notiz${notes.length === 1 ? '' : 'en'} darin kommen in den Papierkorb.` : ''}`)) return;
        for (const n of notes) await trashNote(n);
        state.folders = state.folders.filter((x) => !ids.includes(x.id));
        if (ids.includes(lib.folder)) lib.folder = f.parent;
        await saveLibrary(); renderLibrary();
      }, 'danger'],
    ]);
  }

  // Zielordner wählen (exclude: Ordner, die nicht in Frage kommen)
  function pickFolder(title, current, exclude, done) {
    const box = $('pickList');
    box.innerHTML = '';
    $('pickTitle').textContent = title;
    const item = (label, id, depth) => {
      const b = document.createElement('button');
      b.className = 'side-item' + (id === current ? ' active' : '');
      b.style.paddingLeft = 12 + depth * 18 + 'px';
      b.textContent = label;
      b.onclick = () => { $('pickModal').hidden = true; done(id); };
      box.appendChild(b);
    };
    item('Bibliothek (oberste Ebene)', null, 0);
    const tree = (parent, depth) => {
      for (const f of state.folders.filter((x) => x.parent === parent && !exclude.includes(x.id)).sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }))) {
        item('📁 ' + f.name, f.id, depth);
        tree(f.id, depth + 1);
      }
    };
    tree(null, 1);
    $('pickModal').hidden = false;
  }

  async function newNote() {
    const folder = lib.folder === 'recent' ? null : lib.folder;
    const n = { id: uid(), title: 'Notiz ' + new Date().toLocaleDateString('de-DE'), folder, created: Date.now(), updated: Date.now(), opened: Date.now(), pages: 1,
      size: { name: 'A3', landscape: false }, template: GRID_TPL() };
    state.notes.push(n);
    await saveLibrary();
    await openNote(n.id);
  }

  async function newFolder() {
    const name = prompt('Name des neuen Ordners', 'Neuer Ordner');
    if (!name || !name.trim()) return;
    state.folders.push({ id: uid(), name: name.trim(), parent: lib.folder === 'recent' ? null : lib.folder, color: FOLDER_COLORS[state.folders.length % FOLDER_COLORS.length] });
    await saveLibrary();
    renderLibrary();
  }


  // ---------------- Import aus Notewise (Datei von tools/notewise_import.py) ----------------
  // ZIP lesen, ohne die ganze Datei in den Speicher zu laden: Inhaltsverzeichnis am Ende, Einträge einzeln.
  async function openZip(file) {
    // Dateien aus Google Drive & Co. sind bei vielen kleinen Lesezugriffen sehr langsam (jeder Zugriff geht über
    // den Anbieter): bis 400 MB die Datei einmal am Stück in den Speicher lesen, danach nur noch daraus lesen
    if (file.size <= 400e6) file = new Blob([await file.arrayBuffer()]);
    const tailLen = Math.min(file.size, 1 << 20);
    const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Keine gültige ZIP-Datei');
    const count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const entries = new Map();
    const dec = new TextDecoder();
    for (let i = 0, p = 0; i < count; i++) {
      const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true);
      const nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
      const off = cd.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
      entries.set(name, { method, csize, off });
      p += 46 + nlen + xlen + clen;
    }
    async function blob(name) {
      const e = entries.get(name);
      if (!e) return null;
      const h = new DataView(await file.slice(e.off, e.off + 30).arrayBuffer());
      const start = e.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const raw = file.slice(start, start + e.csize);
      if (e.method === 0) return raw;
      return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    }
    return { entries, blob, text: async (n) => (await blob(n)).text() };
  }

  async function importBundle(file) {
    const zip = await openZip(file);
    const manifest = JSON.parse(await zip.text('manifest.json'));
    if (manifest.format !== 'handschrift-import') throw new Error('Das ist keine Importdatei für diese App');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    // Ordner: vorhandene mit gleichem Namen an gleicher Stelle weiterverwenden
    const fmap = new Map();
    const pending = [...manifest.folders];
    while (pending.length) {
      const f = pending.shift();
      if (f.parent && !fmap.has(f.parent)) { pending.push(f); continue; }
      const parent = f.parent ? fmap.get(f.parent) : null;
      let ex = state.folders.find((x) => x.name === f.name && x.parent === parent);
      if (!ex) {
        ex = { id: uid(), name: f.name, parent, color: FOLDER_COLORS[state.folders.length % FOLDER_COLORS.length] };
        state.folders.push(ex);
      }
      if (f.modified) ex.updated = f.modified;
      if (f.rank != null && manifest.stamp) ex.opened = manifest.stamp - f.rank * 60000;
      fmap.set(f.id, ex.id);
    }
    // Gesamtstand aus Notewise (manifest.set): frühere Notewise-Notizen, die in der App nicht weiterbearbeitet
    // wurden, kommen in den Papierkorb und werden durch den neuen Stand ersetzt. In der App bearbeitete oder
    // neu geschriebene Notizen bleiben unangetastet.
    const set = manifest.set || null;
    const edited = (n) => (n.updated || 0) - (n.importedAt || n.created || 0) > 5000;   // Notewise-Datum liegt vor importedAt
    let kept = [], replaced = 0;
    if (set) {
      const old = state.notes.filter((n) => n.imported && !n.trashed && n.importSet !== set);
      const replace = old.filter((n) => !edited(n));
      kept = old.filter(edited);
      if (replace.length) {
        const ok = confirm(`Neuer Gesamtstand aus Notewise.\n\n${replace.length} bisher übernommene Notizen werden durch den neuen Stand ersetzt `
          + `(sie kommen in den Papierkorb).${kept.length ? `\nWeitere ${kept.length} hast du in der App weiterbearbeitet – die bleiben zusätzlich erhalten.` : ''}`
          + '\nIn der App neu geschriebene Notizen bleiben unverändert.\n\nFortfahren?');
        if (!ok) throw new Error('abgebrochen');
        const now = Date.now();
        for (const n of replace) { n.trashed = now; n.trashedBy = set; if (state.noteId === n.id) state.noteId = null; }
        replaced = replace.length;
        await saveLibrary();
      }
    }
    let done = 0, skipped = 0;
    for (const m of manifest.notes) {
      const folder = m.folder ? fmap.get(m.folder) : null;
      // schon einmal importiert (gleicher Name im gleichen Ordner, aus demselben Import) → überspringen
      if (state.notes.some((n) => (m.src && n.importSrc ? n.importSrc === m.src : n.title === m.title) && n.folder === folder
        && n.imported && !n.trashed && (set ? n.importSet === set : true))) { skipped++; continue; }
      const head = `Importiere „${m.title}“ (${done + skipped + 1}/${manifest.notes.length})`;
      showStatus(`${head}: Schrift …`);
      const id = uid();
      const data = JSON.parse(await zip.text(`notes/${m.id}.json`));
      const strokes = data.strokes.map((s) => ({ id: uid(), ...s }));
      await Store.set('note:' + id, { strokes });
      // Hintergründe: erst vollständig lesen (vom Dateizugriff lösen), dann in Gruppen speichern
      let batch = [], i = 0;
      for (const b of m.backgrounds) {
        const raw = await zip.blob(`bg/${m.id}/${b.page}.webp`);
        batch.push([`bg:${id}:${b.page}`, new Blob([await raw.arrayBuffer()], { type: 'image/webp' })]);
        i++;
        if (batch.length >= 12 || i === m.backgrounds.length) {
          await Store.setMany(batch);
          batch = [];
          showStatus(`${head}: Seite ${i}/${m.backgrounds.length}`);
        }
      }
      const now = Date.now();
      // Notewise-Reihenfolge „Zuletzt geöffnet“ über den Rang nachbilden (Bezugszeit der Umwandlung, minutenweise davor)
      const opened = m.rank != null && manifest.stamp ? manifest.stamp - m.rank * 60000 : 0;
      const note = { id, title: m.title, folder, created: m.created || m.modified || now, updated: m.modified || now, importedAt: now, opened,
        pages: m.pages, thumb: m.thumb, backgrounds: m.backgrounds, imported: true };
      if (m.sizes) note.sizes = m.sizes;
      if (set) note.importSet = set;
      if (m.src) note.importSrc = m.src;
      state.notes.push(note);
      await saveLibrary();
      done++;
      if (!$('library').hidden) renderLibrary();
    }
    if (set) {
      // Ordner, die nur ersetzte Notizen enthielten und jetzt leer sind, entfernen (auch leere Oberordner)
      const cand = new Set(state.notes.filter((n) => n.trashedBy === set && n.folder).map((n) => n.folder));
      const live = (fid) => state.notes.some((n) => !n.trashed && n.folder === fid) || state.folders.some((f) => f.parent === fid);
      let changed = true;
      while (changed) {
        changed = false;
        for (const fid of [...cand]) {
          const f = folderById(fid);
          cand.delete(fid);
          if (!f || live(fid)) continue;
          state.folders = state.folders.filter((x) => x.id !== fid);
          if (f.parent) cand.add(f.parent);
          changed = true;
        }
      }
      await saveLibrary();
    }
    const part = manifest.parts > 1 ? ` (Teil ${manifest.part}/${manifest.parts})` : '';
    showStatus(`Import fertig${part}: ${done} Notiz${done === 1 ? '' : 'en'}${skipped ? `, ${skipped} schon vorhanden` : ''}`, 5000);
    if (kept.length && replaced) {
      alert('Diese Notizen hast du in der App weiterbearbeitet, sie bleiben zusätzlich zum neuen Stand erhalten:\n\n'
        + kept.map((n) => `• ${folderPath(n.folder).map((f) => f.name).concat(n.title).join(' / ')}`).join('\n'));
    }
  }

  // Hintergrundbilder der Seiten (Papier, Arbeitsblätter, Fotos aus Notewise): nur sichtbare Seiten laden
  const bgCache = new Map();   // Seite -> ImageBitmap | 'laden'
  function pageBackground(i, load = true) {
    const n = currentNote();
    const b = n && n.backgrounds && n.backgrounds.find((x) => x.page === i);
    if (!b) return null;
    const c = bgCache.get(i);
    if (c && c !== 'laden') return { img: c, rect: b.rect };
    if (!c && load) {
      bgCache.set(i, 'laden');
      const forNote = n.id;
      Store.get(`bg:${n.id}:${i}`).then((blob) => blob && createImageBitmap(blob)).then((bmp) => {
        if (state.noteId !== forNote || !bmp) { bgCache.delete(i); return; }
        bgCache.set(i, bmp);
        // höchstens 8 Seiten im Speicher, die entferntesten zuerst raus
        if (bgCache.size > 8) {
          const cur = pageOf(page.scrollY);
          const far = [...bgCache.keys()].sort((a, b2) => Math.abs(b2 - cur) - Math.abs(a - cur))[0];
          const v = bgCache.get(far);
          if (v && v.close) v.close();
          bgCache.delete(far);
        }
        page.scheduleRender();
        const th = document.querySelector(`.pthumb[data-page="${i}"] canvas`);
        if (th) drawPageThumb(th, page.strokes, i, 120);
      }).catch(() => bgCache.delete(i));
    }
    return null;
  }
  function clearBackgrounds() {
    for (const v of bgCache.values()) if (v && v.close) v.close();
    bgCache.clear();
  }


  // ---------------- Werkzeuge: Stifte, Textmarker, Formen, Lasso (Aufbau wie Notewise) ----------------
  // Jeder Stift merkt sich Farbe und Stärke. Kugelschreiber: gleichmäßige Linie; Füller: Druck;
  // Textmarker: breit und durchscheinend (multipliziert, die Schrift darunter bleibt lesbar).
  const PEN_WIDTHS = {
    ball: [['1.4', 'fein'], ['2.1', 'mittel'], ['3.0', 'dick']],
    fountain: [['1.6', 'fein'], ['2.4', 'mittel'], ['3.4', 'dick']],
    marker: [['7', 'schmal'], ['10', 'mittel'], ['15', 'breit']],
  };
  const PEN_TOOLS = ['ball', 'marker'];
  function penInk() {
    const key = PEN_TOOLS.includes(state.tool) ? state.tool : state.lastPen;
    const p = state.pens[key];
    return { color: p.color, width: p.width, pressure: key === 'fountain' ? 'real' : 'fixed', alpha: key === 'marker' ? 0.38 : 0 };
  }

  function shapePoints(kind, a, b) {
    const P = (x, y) => [x, y, 0.6];
    if (kind === 'rect') return [P(a[0], a[1]), P(b[0], a[1]), P(b[0], b[1]), P(a[0], b[1]), P(a[0], a[1])];
    if (kind === 'ellipse') {
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
      return Array.from({ length: 65 }, (_, i) => P(cx + rx * Math.cos((i / 64) * 2 * Math.PI), cy + ry * Math.sin((i / 64) * 2 * Math.PI)));
    }
    if (kind === 'arrow') {
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), len = Math.min(18, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.35);
      const h1 = P(b[0] - len * Math.cos(ang - 0.45), b[1] - len * Math.sin(ang - 0.45));
      const h2 = P(b[0] - len * Math.cos(ang + 0.45), b[1] - len * Math.sin(ang + 0.45));
      return [P(a[0], a[1]), P(b[0], b[1]), h1, P(b[0], b[1]), h2];
    }
    return [P(a[0], a[1]), P(b[0], b[1])];
  }

  function setTool(tool) {
    if (finishText) finishText();
    if (tool !== state.tool && page.sel) page.clearSelection();
    if (tool !== state.tool) state.penBarOff = false;
    state.tool = tool;
    if (PEN_TOOLS.includes(tool)) state.lastPen = tool;
    document.querySelectorAll('.tool').forEach((x) => x.classList.toggle('active', x.dataset.tool === tool));
    if (tool !== 'text') closeTextPanel();
    else showStatus('Tippe auf die Stelle, an der der Text stehen soll', 2500);
    syncPenUi();
  }
  // Stiftleiste (wie Notewise): drei Stärken, fünf Farben, eigene Farbe, Einstellungen
  const PEN_COLORS = {
    ball: ['#000000', '#D10000', '#0009D1', '#FEC800', '#03D100'],
    marker: ['#FEC800', '#03D100', '#38B6FF', '#FF6FB5', '#F07B1E'],
  };
  const PEN_RANGE = { ball: [0.6, 6], marker: [4, 30] };
  const penKey = () => (PEN_TOOLS.includes(state.tool) ? state.tool : state.lastPen);
  function syncPenUi() {
    const key = penKey();
    const p = state.pens[key];
    state.color = p.color; state.width = p.width;
    const bar = $('penBar');
    const eraser = state.tool === 'eraser';
    const rulerOnly = state.tool === 'ruler';
    bar.hidden = !(PEN_TOOLS.includes(state.tool) || eraser || rulerOnly) || !!state.penBarOff;
    $('pbPen').hidden = eraser || rulerOnly; $('pbEraser').hidden = !eraser; $('pbRuler').hidden = !rulerOnly;
    if (typeof syncRulerUi === 'function' && page) syncRulerUi();
    if (eraser) {
      const st = state.settings, mode = st.eraserMode || 'whole', size = st.eraserSize || 'm';
      $('pbEraser').querySelectorAll('[data-em]').forEach((b) => b.classList.toggle('on', b.dataset.em === mode));
      $('pbEraser').querySelectorAll('[data-es]').forEach((b) => b.classList.toggle('on', b.dataset.es === size));
      $('ebMarker').classList.toggle('on', !!st.eraserMarkerOnly);
    }
    $('btnCollapse').classList.toggle('down', bar.hidden);
    // Stärken: drei Vorgaben; eine eigene (aus den Einstellungen) ersetzt die nächstgelegene
    const ws = PEN_WIDTHS[key].map(([v]) => +v);
    if (!ws.includes(p.width)) ws[ws.reduce((bi, w, i) => (Math.abs(w - p.width) < Math.abs(ws[bi] - p.width) ? i : bi), 0)] = p.width;
    $('pbWidths').innerHTML = ws.map((w, i) => `<button class="pb w${p.width === w ? ' on' : ''}" data-w="${w}" title="Stärke ${w}">
      <svg viewBox="0 0 30 24"><path d="M4 12h22" style="stroke-width:${[1.6, 3, 6][i]}"/></svg></button>`).join('');
    $('pbWidths').querySelectorAll('[data-w]').forEach((b) => { b.onclick = () => { state.pens[key].width = +b.dataset.w; savePens(); syncPenUi(); }; });
    const cols = [...PEN_COLORS[key]];
    if (!cols.some((c) => c.toUpperCase() === p.color.toUpperCase())) cols.push(p.color);
    $('pbColors').innerHTML = cols.map((c) => `<button class="pc${c.toUpperCase() === p.color.toUpperCase() ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('');
    $('pbColors').querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { state.pens[key].color = b.dataset.c; savePens(); syncPenUi(); }; });
    $('pbCustom').value = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color.toLowerCase() : '#000000';
    // Einstellungen
    const [lo, hi] = PEN_RANGE[key];
    const r = $('penWidth');
    r.min = lo; r.max = hi; r.value = p.width;
    $('penWidthVal').textContent = p.width.toFixed(1);
    $('penHold').checked = state.settings.holdShape !== false;
    $('penFinger').checked = !!state.settings.finger;
    if (!$('penSet').hidden) drawPenPreview();
    placePenBar();
  }
  function placePenBar() {
    const bar = $('penBar');
    if (bar.hidden) return;
    const btn = state.tool === 'ruler' ? $('btnRuler') : document.querySelector(`.tool[data-tool="${state.tool === 'eraser' ? 'eraser' : penKey()}"]`);
    const r = btn ? btn.getBoundingClientRect() : { left: 200, bottom: 60 };
    // linke Kante etwas links vom Stift-Knopf, direkt unter der Werkzeugleiste (wie Notewise)
    const pill = $('pillTools').getBoundingClientRect();
    if (!pill.height) return;   // Werkzeugleiste gerade unsichtbar (Bibliothek): später beim Öffnen der Notiz
    // mittig unter der Werkzeugleiste (nicht am Knopf ausgerichtet, sonst klebt sie oft schief am Rand)
    void r;
    const mid = (pill.left + pill.right) / 2;
    bar.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - bar.offsetWidth - 8, mid - bar.offsetWidth / 2))) + 'px';
    bar.style.top = Math.round(pill.bottom + 6) + 'px';
  }
  function drawPenPreview() {
    const cv = $('penPreview'), c = cv.getContext('2d');
    c.clearRect(0, 0, cv.width, cv.height);
    const p = state.pens[penKey()];
    const pts = Array.from({ length: 60 }, (_, i) => { const t = i / 59; return [40 + t * 480, 60 - Math.sin(t * Math.PI * 2) * 30, 0.6]; });
    Ink.drawStroke(c, { pts, color: p.color, width: p.width * 2, alpha: penKey() === 'marker' ? 0.38 : 0 }, 1);
  }
  function savePens() { Store.set('pens', { pens: state.pens, lastPen: state.lastPen }); }

  // ---- Auswahlmenü (Lasso) ----
  function selectionMenu(at) {
    const m = $('selMenu');
    if (!at) { m.hidden = true; return; }
    const audio = selected().find((s) => s.type === 'audio');
    let play = m.querySelector('[data-play]');
    if (audio && !play) {
      play = document.createElement('button'); play.dataset.play = '1'; play.textContent = '▶ Abspielen';
      m.insertBefore(play, m.firstChild);
    }
    if (play) { play.hidden = !audio; play.onclick = () => audio && playAudio(audio); }
    m.querySelector('[data-act="hand"]').hidden = !selected().some((s) => s.type === 'text' && s.text);
    m.querySelector('[data-act="retext"]').hidden = !selected().some((s) => !s.type);
    // nur ein Bild ausgewählt: Zuschneiden statt Farben/Strichstärke
    const sel = selected(), oneImg = sel.length === 1 && sel[0].type === 'image', ink = sel.some((s) => !s.type);
    m.querySelector('[data-act="crop"]').hidden = !oneImg;
    m.querySelectorAll('[data-act="color"], [data-act="thin"], [data-act="thick"]').forEach((b) => { b.hidden = !ink; });
    m.querySelector('[data-act="homework"]').hidden = oneImg;
    m.hidden = false;
    m.style.left = Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, at[0])) + 'px';
    m.style.top = Math.max(60, Math.min(window.innerHeight - m.offsetHeight - 8, at[1] + 14)) + 'px';
  }
  const selected = () => page.strokes.filter((s) => page.sel && page.sel.has(s.id));
  const copyStroke = ({ bounds, hidden, gt, ...s }, dx = 0, dy = 0) => ({ ...s, id: uid(), pts: s.pts.map((q) => [q[0] + dx, q[1] + dy, q[2]]) });

  function selAction(act, color) {
    const sel = selected();
    if (!sel.length) return;
    if (act === 'hand') { page.clearSelection(); textToHand(sel.filter((s) => s.type === 'text' && s.text)); return; }
    if (act === 'retext') { retext(sel); return; }
    if (act === 'crop') { const it = sel.find((s) => s.type === 'image'); if (it) cropImage(it); return; }
    if (act === 'homework') {
      const n = currentNote(), b = page.selBounds();
      const tagged = [...new Set(sel.filter((s) => s.gt).map((s) => s.gt[1]))];
      const typed = sel.filter((s) => s.type === 'text' && s.text).map((s) => s.text);
      const hand = sel.filter((s) => !s.type && !s.gt && !s.alpha);
      // Handschrift lesen: nur die ausgewählten Striche auf Weiß, an Claude (Heimserver) bzw. Google-Texterkennung
      const recognize = !hand.length ? null : (async () => {
        let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
        for (const s of hand) { const q = s.bounds || Ink.strokeBounds(s); bx0 = Math.min(bx0, q.x0); by0 = Math.min(by0, q.y0); bx1 = Math.max(bx1, q.x1); by1 = Math.max(by1, q.y1); }
        const pad = 12, k = Math.min(3, 1400 / Math.max(bx1 - bx0 + 2 * pad, by1 - by0 + 2 * pad));
        const cv = document.createElement('canvas');
        cv.width = Math.round((bx1 - bx0 + 2 * pad) * k); cv.height = Math.round((by1 - by0 + 2 * pad) * k);
        const c = cv.getContext('2d');
        c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
        c.translate((pad - bx0) * k, (pad - by0) * k);
        for (const s of hand) Ink.drawStroke(c, { ...s, color: '#000' }, k);
        const b64 = cv.toDataURL('image/jpeg', 0.92).split(',')[1];
        const bridge = await bridgeConf();
        if (bridge) {
          const r = await bridgeAsk(bridge, { image: b64, prompt: 'Auf dem Bild steht eine handschriftliche Hausaufgabe eines Schülers (deutsch). '
            + 'Schreib genau ab, was dort steht, als eine kurze Zeile, z. B. „S. 208 Nr. 5“ oder „AB fertig bis Freitag“. Seitenzahlen, Nummern, Buchstaben '
            + 'und Wochentage genau übernehmen. Antworte NUR mit diesem Text, ohne Anführungszeichen und ohne Erklärung.' });
          return String(r.text || '').trim().replace(/^[„"']|[“"']$/g, '').split('\n')[0].trim();
        }
        if (Backup.hasToken()) return (await Backup.ocrImage(await (await fetch('data:image/jpeg;base64,' + b64)).blob(), 'ha.jpg')).replace(/\s+/g, ' ').trim();
        throw new Error('Zum Erkennen bitte den Heimserver eintragen (Einstellungen → Claude fragen)');
      })();
      page.clearSelection();
      Schule.fromNote({ text: [...tagged, ...typed].join(' '), recognize, noteId: n.id, page: Math.max(0, pageOf(b.y0)),
        words: [n.title, ...folderPath(n.folder).map((f) => f.name)],
        rect: [Math.round(b.x0), Math.round(b.y0), Math.round(b.x1), Math.round(b.y1)] });
      return;
    }
    if (act === 'delete' || act === 'cut') {
      if (act === 'cut') state.clipboard = sel.map((s) => copyStroke(s));
      const ids = new Set(sel.map((s) => s.id));
      page.strokes = page.strokes.filter((s) => !ids.has(s.id));
      pushAction({ type: 'remove', strokes: sel });
      page.clearSelection();
      showStatus(act === 'cut' ? 'Ausgeschnitten' : 'Gelöscht', 1200);
    } else if (act === 'copy') {
      state.clipboard = sel.map((s) => copyStroke(s));
      showStatus('Kopiert, zum Einfügen mit dem Lasso auf eine leere Stelle tippen', 2500);
    } else if (act === 'dup') {
      const copies = sel.map((s) => ({ ...copyStroke(s, 20, 20) }));
      copies.forEach((s) => { s.bounds = Ink.strokeBounds(s); });
      page.strokes.push(...copies);
      pushAction({ type: 'add', strokes: copies });
      page.sel = new Set(copies.map((s) => s.id));
      page.render();
      const b = page.selBounds();
      selectionMenu(page.toClient(b.x0, b.y1));
    } else if (act === 'color') {
      const before = sel.map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
      sel.forEach((s) => { s.color = color; });
      const after = sel.map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
      pushAction({ type: 'replace', before, after });
      page.render();
    } else if (act === 'thin' || act === 'thick') {
      const ink = sel.filter((s) => !s.type);
      if (!ink.length) return;
      const f = act === 'thick' ? 1.25 : 1 / 1.25;
      const before = ink.map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
      ink.forEach((s) => { s.width = Math.max(0.2, Math.min(30, +(s.width * f).toFixed(3))); s.bounds = Ink.strokeBounds(s); });
      const after = ink.map((s) => ({ ...s, pts: s.pts.map((q) => q.slice()) }));
      pushAction({ type: 'replace', before, after });
      page.render();
    }
  }

  // Lasso antippen: auf gesetztem Text die ganze Antwort auswählen, sonst Einfügen anbieten
  function lassoTap(p, client) {
    const pad = 4;
    const hit = page.strokes.find((s) => s.gt && !s.hidden && s.bounds && p[0] >= s.bounds.x0 - pad && p[0] <= s.bounds.x1 + pad && p[1] >= s.bounds.y0 - pad && p[1] <= s.bounds.y1 + pad);
    if (!hit) return pasteAt(p, client);
    page.sel = new Set(page.strokes.filter((s) => s.gt && s.gt[0] === hit.gt[0]).map((s) => s.id));
    page.render();
    const b = page.selBounds();
    selectionMenu(page.toClient(b.x0, b.y1));
  }

  // Ausgewählte Schrift durch neuen Text in eigener Handschrift ersetzen (an derselben Stelle, gleiche Größe und Farbe)
  async function retext(sel) {
    const ink = sel.filter((s) => !s.type);
    if (!ink.length) return;
    // ganze gesetzte Antworten mitnehmen, auch Striche außerhalb der Auswahl
    const groups = new Set(ink.filter((s) => s.gt).map((s) => s.gt[0]));
    const all = groups.size ? [...new Set([...ink, ...page.strokes.filter((s) => s.gt && groups.has(s.gt[0]))])] : ink;
    const tagged = all.find((s) => s.gt);
    const known = groups.size === 1 && all.every((s) => s.gt) ? tagged.gt[1] : '';
    const text = prompt(known ? 'Text ändern:' : 'Was soll stattdessen dort stehen?', known);
    if (text == null || text.trim() === known.trim()) return;
    if (!(await useGlyphs())) { showStatus('Bitte zuerst die Buchstaben-Datei laden (Einstellungen)', 3000); return; }
    let x, y, xh, right;
    if (tagged && groups.size === 1) [, , x, y, xh, right] = tagged.gt;
    else {   // eigene Schrift: Lage und Größe aus den Strichen schätzen
      const b = boundsOf(all);
      xh = Math.max(4, Math.min(Glyphs.xHeight(state.settings.lineSpacing) * 1.6, (b.y1 - b.y0) / 2.2));
      x = b.x0; y = b.y1 - xh * 0.35;
    }
    const p = Math.max(0, pageOf(y));
    const r = right || (sized(p) ? pX(p) + pW(p) - 8 : rightEdge());
    const added = text.trim() ? glyphStrokes(text.trim(), { x, y }, Math.max(x + xh * 6, r), { color: all[0].color, width: all[0].width }, { xh }) : [];
    const ids = new Set(all.map((s) => s.id));
    page.strokes = page.strokes.filter((s) => !ids.has(s.id));
    page.strokes.push(...added);
    pushAction({ type: 'swap', removed: all, added });
    page.clearSelection();
    if (added.length) afterGlyphs(added); else page.render();
  }

  // Bild aus der System-Zwischenablage (z. B. Ausschnitt oder Bild aus einer anderen App) an der Stelle p einsetzen
  async function pasteSystemImage(p) {
    let blob = null;
    try {
      for (const item of await navigator.clipboard.read()) {
        const t = item.types.find((x) => x.startsWith('image/'));
        if (t) { blob = await item.getType(t); break; }
      }
    } catch (e) { console.warn('Zwischenablage', e); }
    if (!blob) { showStatus('In der Zwischenablage ist kein Bild (oder der Zugriff wurde nicht erlaubt)', 3500); return; }
    const bmp = await createImageBitmap(blob);
    const key = uid();
    await Store.set('img:' + key, blob);
    imgCache.set(key, bmp);
    const visW = page.canvas.clientWidth / page.zoom;
    const w = Math.min(bmp.width / 2, visW * 0.8, 600), h = w * bmp.height / bmp.width;
    const it = { id: uid(), type: 'image', key, width: 1, pts: [[p[0], p[1], 0], [p[0] + w, p[1] + h, 0]] };
    it.bounds = Ink.strokeBounds(it);
    page.strokes.push(it);
    pushAction({ type: 'add', strokes: [it] });
    page.sel = new Set([it.id]);
    page.render();
    selectionMenu(page.toClient(p[0], p[1] + h));
  }
  function pasteAt(p, client, long) {
    const own = state.clipboard && state.clipboard.length;
    const items = [];
    if (own) items.push(['Einfügen', () => pasteOwn(p)]);
    if (long && navigator.clipboard && navigator.clipboard.read) items.push([own ? 'Bild aus der Zwischenablage einfügen' : 'Einfügen (Bild aus der Zwischenablage)', () => pasteSystemImage(p)]);
    if (!items.length) return;
    popMenu({ getBoundingClientRect: () => ({ left: client[0], bottom: client[1] }) }, items);
  }
  // Rahmen mit Griffen verstellen (Bild zuschneiden, Ausschnitt nachbessern). r in Einheiten, full = Grenze oder null.
  // done(r) bei „OK“, done(null) bei „Abbrechen“.
  function rectEditor(r, full, okLabel, done, onReset) {
    const ui = $('cropUi'), box = $('cropBox');
    r = r.slice();
    const place = () => {
      const p0 = page.toClient(r[0], r[1]), p1 = page.toClient(r[2], r[3]);
      Object.assign(box.style, { left: p0[0] + 'px', top: p0[1] + 'px', width: (p1[0] - p0[0]) + 'px', height: (p1[1] - p0[1]) + 'px' });
      // Knöpfe nicht über den Rahmen legen: liegt er unten, kommen sie nach oben
      const low = p1[1] > window.innerHeight - 100;
      Object.assign($('cropBar').style, low ? { top: '80px', bottom: 'auto' } : { top: 'auto', bottom: '24px' });
    };
    $('cropOk').textContent = okLabel;
    $('cropReset').hidden = !onReset;
    ui.hidden = false; place();
    let drag = null;
    const min = 12 / page.zoom;
    const lim = full || [-Infinity, -Infinity, Infinity, Infinity];
    box.onpointerdown = (e) => {
      e.preventDefault(); e.stopPropagation();
      try { box.setPointerCapture(e.pointerId); } catch (_) { /* egal */ }
      drag = { h: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, r0: r.slice() };
    };
    box.onpointermove = (e) => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) / page.zoom, dy = (e.clientY - drag.y) / page.zoom, q = drag.r0.slice(), h = drag.h;
      if (h === 'move') {
        const mx = Math.max(lim[0] - q[0], Math.min(lim[2] - q[2], dx)), my = Math.max(lim[1] - q[1], Math.min(lim[3] - q[3], dy));
        q[0] += mx; q[2] += mx; q[1] += my; q[3] += my;
      } else {
        if (h.includes('w')) q[0] = Math.max(lim[0], Math.min(q[2] - min, q[0] + dx));
        if (h.includes('e')) q[2] = Math.min(lim[2], Math.max(q[0] + min, q[2] + dx));
        if (h.includes('n')) q[1] = Math.max(lim[1], Math.min(q[3] - min, q[1] + dy));
        if (h.includes('s')) q[3] = Math.min(lim[3], Math.max(q[1] + min, q[3] + dy));
      }
      r = q; place();
    };
    box.onpointerup = box.onpointercancel = () => { drag = null; };
    const close = (ok) => {
      ui.hidden = true; box.onpointerdown = box.onpointermove = box.onpointerup = box.onpointercancel = null;
      done(ok ? r : null);
    };
    $('cropOk').onclick = () => close(true);
    $('cropCancel').onclick = () => close(false);
    $('cropReset').onclick = () => { r = onReset(); place(); };
  }

  // Bild zuschneiden: das ganze Original wird gezeigt, der Rahmen wählt den sichtbaren Teil (auch wieder größer möglich)
  function cropImage(it) {
    selectionMenu(null);
    const before = { ...it, pts: it.pts.map((q) => q.slice()) };
    const c0 = it.crop || [0, 0, 1, 1];
    const [a, b] = it.pts, w = b[0] - a[0], h = b[1] - a[1];
    const fw = w / (c0[2] - c0[0]), fh = h / (c0[3] - c0[1]);
    const full = [a[0] - c0[0] * fw, a[1] - c0[1] * fh, a[0] - c0[0] * fw + fw, a[1] - c0[1] * fh + fh];
    // Original komplett zeigen, solange zugeschnitten wird
    it.crop = null; it.pts = [[full[0], full[1], 0], [full[2], full[3], 0]]; it.bounds = Ink.strokeBounds(it);
    page.sel = null; page.dropTiles(); page.render(true);
    rectEditor([a[0], a[1], b[0], b[1]], full, 'Fertig', (r) => {
      if (r) {
        const fwid = full[2] - full[0], fhei = full[3] - full[1];
        const cr = [(r[0] - full[0]) / fwid, (r[1] - full[1]) / fhei, (r[2] - full[0]) / fwid, (r[3] - full[1]) / fhei];
        if (cr[0] < 0.001 && cr[1] < 0.001 && cr[2] > 0.999 && cr[3] > 0.999) delete it.crop; else it.crop = cr;
        it.pts = [[r[0], r[1], 0], [r[2], r[3], 0]];
        it.bounds = Ink.strokeBounds(it);
        pushAction({ type: 'replace', before: [before], after: [{ ...it, pts: it.pts.map((q) => q.slice()) }] });
      } else {
        Object.assign(it, before); if (!before.crop) delete it.crop;
        it.bounds = Ink.strokeBounds(it);
      }
      page.dropTiles();
      page.sel = new Set([it.id]);
      page.render(true);
      const bb = page.selBounds();
      selectionMenu(page.toClient(bb.x0, bb.y1));
    }, () => full.slice());
  }

  function pasteOwn(p) {
    let x0 = Infinity, y0 = Infinity;
    for (const s of state.clipboard) for (const q of s.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); }
    const copies = state.clipboard.map((s) => copyStroke(s, p[0] - x0, p[1] - y0));
    copies.forEach((s) => { s.bounds = Ink.strokeBounds(s); });
    page.strokes.push(...copies);
    pushAction({ type: 'add', strokes: copies });
    page.sel = new Set(copies.map((s) => s.id));
    page.render();
    const b = page.selBounds();
    selectionMenu(page.toClient(b.x0, b.y1));
  }


  // ---------------- Textfelder, Bilder, PDF, Seiten bearbeiten ----------------
  // Textfelder und Bilder liegen als Objekte zwischen den Strichen: {type, pts: [oben links, unten rechts]}.
  // So funktionieren Lasso (verschieben, vergrößern, kopieren), Rückgängig und Speichern wie bei Strichen.
  // Textfeld: width = Schriftgröße, text, color. Bild: key → Blob unter 'img:<key>'.
  const imgCache = new Map();
  Ink.imageHook = (key) => {
    const c = imgCache.get(key);
    if (c && c !== 'laden') return c;
    if (!c) {
      imgCache.set(key, 'laden');
      Store.get('img:' + key).then((b) => b && createImageBitmap(b)).then((bmp) => {
        if (bmp) { imgCache.set(key, bmp); page.scheduleRender(); } else imgCache.delete(key);
      }).catch(() => imgCache.delete(key));
    }
    return null;
  };

  const textMeasure = document.createElement('canvas').getContext('2d');
  // Höhe eines Textfelds aus dem Umbruch bestimmen
  function fitTextItem(it) {
    const lines = Ink.textLines(textMeasure, it);
    it.pts[1][1] = it.pts[0][1] + Math.max(1, lines.length) * it.width * 1.3 + it.width * 0.3;
  }

  // offenes Textfeld abschließen (Antippen woanders, Werkzeugwechsel, Bibliothek)
  let finishText = null;
  const inTextUi = (el) => !!(el && el.closest && el.closest('#tbEditor, #tbBar, .tb-h'));
  let textUiDown = 0;   // gerade Leiste/Griff angetippt: Textfeld nicht schließen
  document.addEventListener('pointerdown', (e) => {
    if (inTextUi(e.target)) { textUiDown = performance.now(); return; }
    if (finishText) finishText();
  }, true);

  function textboxTap(p) {
    const hit = [...page.strokes].reverse().find((s) => s.type === 'text' && p[0] >= s.pts[0][0] && p[0] <= s.pts[1][0] && p[1] >= s.pts[0][1] && p[1] <= s.pts[1][1]);
    if (hit) return editText(hit, false);
    const size = state.settings.textSize || Math.round(state.settings.lineSpacing * 0.55);
    // neues Feld reicht bis zum rechten Rand: die ganze Zeile steht zur Verfügung (schmaler ziehen geht mit dem Griff)
    const it = { id: uid(), type: 'text', text: '', color: state.pens[state.lastPen].color, width: size,
      pts: [[p[0], p[1] - size, 0], [Math.min(PAGE_W - 4, Math.max(p[0] + 120, PAGE_W - 40)), p[1] + size * 0.6, 0]] };
    editText(it, true);
  }

  // Bearbeiten über ein Textfeld genau über dem Objekt, mit Leiste (Schriftgröße, ganze Zeile, Handschrift)
  // und Griffen wie in Notewise: ✥ verschieben, rechter Rand = Breite (Text bricht neu um), Ecke = alles größer/kleiner
  function editText(it, isNew) {
    const ta = $('tbEditor'), bar = $('tbBar');
    const [hMove, hWide, hScale] = ['tbMove', 'tbWide', 'tbScale'].map($);
    const before = isNew ? null : { ...it, pts: it.pts.map((q) => q.slice()) };
    const place = () => {
      const [x, y] = page.toClient(it.pts[0][0], it.pts[0][1]);
      const wpx = (it.pts[1][0] - it.pts[0][0]) * page.zoom;
      ta.style.left = x + 'px'; ta.style.top = y + 'px';
      ta.style.width = wpx + 'px';
      ta.style.fontSize = it.width * page.zoom + 'px';
      ta.style.color = it.color;
      ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
      const hpx = ta.offsetHeight;
      $('tbSize').textContent = Math.round(it.width);
      bar.style.left = Math.max(8, Math.min(window.innerWidth - bar.offsetWidth - 8, x)) + 'px';
      bar.style.top = (y - 52 < 60 ? y + hpx + 14 : y - 52) + 'px';
      hMove.style.left = (x - 36) + 'px'; hMove.style.top = (y - 4) + 'px';
      hWide.style.left = (x + wpx - 7) + 'px'; hWide.style.top = (y + Math.max(0, hpx / 2 - 16)) + 'px';
      hScale.style.left = (x + wpx + 2) + 'px'; hScale.style.top = (y + hpx + 2) + 'px';
    };
    // Griff ziehen: Verschiebung in Seiteneinheiten an onMove
    const drag = (el, onMove) => {
      el.onpointerdown = (e) => {
        e.preventDefault(); e.stopPropagation();
        el.setPointerCapture(e.pointerId);
        const st = { x: e.clientX, y: e.clientY, pts: it.pts.map((q) => q.slice()), w: it.width };
        el.onpointermove = (m) => { onMove((m.clientX - st.x) / page.zoom, (m.clientY - st.y) / page.zoom, st); place(); };
        el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; textUiDown = performance.now(); ta.focus(); };
      };
    };
    drag(hMove, (dx, dy, st) => { it.pts = st.pts.map((q) => [q[0] + dx, q[1] + dy, q[2]]); });
    drag(hWide, (dx, dy, st) => { it.pts[1][0] = Math.min(PAGE_W - 4, Math.max(st.pts[0][0] + it.width * 2, st.pts[1][0] + dx)); });
    drag(hScale, (dx, dy, st) => {
      const w0 = st.pts[1][0] - st.pts[0][0];
      const f = Math.max(0.25, Math.min(6, (w0 + dx) / w0));
      it.width = Math.max(6, +(st.w * f).toFixed(1));
      it.pts[1][0] = Math.min(PAGE_W - 4, st.pts[0][0] + w0 * f);
    });
    const setSize = (v) => { it.width = Math.max(6, Math.min(200, Math.round(v))); state.settings.textSize = it.width; saveSettings(); place(); ta.focus(); };
    bar.querySelector('[data-tb="smaller"]').onclick = () => setSize(Math.min(it.width - 1, it.width / 1.15));
    bar.querySelector('[data-tb="bigger"]').onclick = () => setSize(Math.max(it.width + 1, it.width * 1.15));
    bar.querySelector('[data-tb="full"]').onclick = () => { it.pts[1][0] = PAGE_W - 40 > it.pts[0][0] + 60 ? PAGE_W - 40 : PAGE_W - 4; place(); ta.focus(); };
    if (!isNew) { it.hidden = true; page.render(); }
    ta.value = it.text;
    ta.hidden = false;
    bar.hidden = false; hMove.hidden = hWide.hidden = hScale.hidden = false;
    place();
    // Antippen schließt zuerst das Textfeld (speichert), dann wird umgewandelt
    $('tbHand').onclick = () => { if (finishText) finishText(); if (page.strokes.includes(it) && it.text) textToHand([it]); };
    ta.oninput = place;
    setTimeout(() => ta.focus(), 0);
    let done = false;
    const close = () => {
      if (done) return;
      done = true; finishText = null;
      ta.hidden = true; ta.onblur = null;
      bar.hidden = true; hMove.hidden = hWide.hidden = hScale.hidden = true;
      delete it.hidden;
      const text = ta.value.replace(/\s+$/, '');
      const moved = before && (before.width !== it.width || before.pts.some((q, i) => q[0] !== it.pts[i][0] || q[1] !== it.pts[i][1]));
      if (isNew) {
        if (!text) { page.render(); return; }
        it.text = text; fitTextItem(it); it.bounds = Ink.strokeBounds(it);
        page.strokes.push(it);
        pushAction({ type: 'add', strokes: [it] });
      } else if (!text) {
        page.strokes = page.strokes.filter((q) => q !== it);
        pushAction({ type: 'remove', strokes: [before] });
      } else if (text !== before.text || moved) {
        it.text = text; fitTextItem(it); it.bounds = Ink.strokeBounds(it);
        page.dropTiles(before.bounds || Ink.strokeBounds(before));
        pushAction({ type: 'replace', before: [before], after: [{ ...it, pts: it.pts.map((q) => q.slice()) }] });
      }
      page.render();
    };
    finishText = close;
    // Fokus verloren: schließen, außer es wurde gerade die Leiste oder ein Griff angetippt
    ta.onblur = () => setTimeout(() => { if (!done && performance.now() - textUiDown > 400 && document.activeElement !== ta) close(); }, 0);
  }

  // Bild oder PDF einfügen
  async function insertFile(file) {
    if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) return insertPdf(file);
    const bmp = await createImageBitmap(file);
    const key = uid();
    await Store.set('img:' + key, file);
    imgCache.set(key, bmp);
    const vis = page.visibleHeight() / page.zoom, visW = page.canvas.clientWidth / page.zoom;
    const w = Math.min(500, visW * 0.7), h = w * bmp.height / bmp.width;
    const x = page.scrollX + (visW - w) / 2, y = page.scrollY + Math.max(20, (vis - h) / 2);
    const it = { id: uid(), type: 'image', key, width: 1, pts: [[x, y, 0], [x + w, y + h, 0]] };
    it.bounds = Ink.strokeBounds(it);
    page.strokes.push(it);
    pushAction({ type: 'add', strokes: [it] });
    page.render();
    setTool('lasso');
    page.sel = new Set([it.id]);
    page.render();
    selectionMenu(page.toClient(x, y + h));
    showStatus('Bild eingefügt: mit dem Lasso verschieben oder an der Ecke vergrößern', 3000);
  }

  // PDF: jede Seite wird eine neue Seite am Ende der Notiz, das PDF-Bild als Hintergrund (wie in Notewise)
  let pdfjs = null;
  async function insertPdf(file) {
    if (!pdfjs) {
      pdfjs = await import(new URL('lib/pdfjs/pdf.min.mjs', location.href).href);
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('lib/pdfjs/pdf.worker.min.mjs', location.href).href;
    }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const n = currentNote();
    await saveNow();
    let first = pageCount();
    // ist die letzte Seite leer, dort anfangen
    if (!page.strokes.some((s) => pageOf(s.bounds ? s.bounds.y0 : 0) === first - 1) && !(n.backgrounds || []).some((b) => b.page === first - 1)) first--;
    n.backgrounds = n.backgrounds || [];
    for (let i = 1; i <= doc.numPages; i++) {
      showStatus(`PDF-Seite ${i}/${doc.numPages} wird eingefügt …`);
      const pg = await doc.getPage(i);
      const vp1 = pg.getViewport({ scale: 1 });
      // wie Notewise: Seite in ihrer eigenen Größe, mittig (Notewise-Seite 842 pt = PAGE_W, A4-Blatt also schmaler)
      const sc = PAGE_W / 841.89, pw = +(vp1.width * sc).toFixed(2), ph = +(vp1.height * sc).toFixed(2);
      const vp = pg.getViewport({ scale: (2000 / PAGE_W) * sc });
      const cv = new OffscreenCanvas(Math.round(vp.width), Math.round(vp.height));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await cv.convertToBlob({ type: 'image/webp', quality: 0.75 });
      const pno = first + i - 1;
      await Store.set(`bg:${n.id}:${pno}`, blob);
      n.backgrounds = n.backgrounds.filter((b) => b.page !== pno);
      n.sizes = n.sizes || [];
      while (n.sizes.length < pno) n.sizes.push([PAGE_W, PAGE_H]);
      n.sizes[pno] = [pw, ph];
      setPageLayout(n.sizes);
      n.backgrounds.push({ page: pno, rect: [(PAGE_W - pw) / 2, 0, pw, ph] });
    }
    n.pages = Math.max(pageCount(), first + doc.numPages);
    bgCache.clear();
    page.resize();
    n.updated = Date.now();
    await saveNow();
    goToPage(first);
    showStatus(`${doc.numPages} PDF-Seite${doc.numPages === 1 ? '' : 'n'} eingefügt`, 2500);
  }

  // Seiten einfügen, duplizieren, löschen: Striche und Hintergründe ab einer Seite verschieben
  // size: Größe neu eingefügter Seiten (sonst Standardgröße)
  async function shiftPages(from, delta, size) {
    const n = currentNote();
    const count0 = pageCount();   // vor dem Verschieben zählen (sonst kommt am Ende eine leere Seite zu viel dazu)
    const moving = [];
    for (const s of page.strokes) {
      const p = pageOf((s.bounds || Ink.strokeBounds(s)).y0);
      if (p >= from) moving.push([s, p, pTop(p)]);
    }
    if (n.sizes && from <= n.sizes.length) {   // Seitengrößen mitverschieben
      if (delta > 0) n.sizes.splice(from, 0, ...Array.from({ length: delta }, () => (size || [PAGE_W, PAGE_H]).slice()));
      else n.sizes.splice(from + delta, -delta);
      setPageLayout(n.sizes);
    }
    for (const [s, p, top0] of moving) {
      const dy = pTop(p + delta) - top0;
      s.pts = s.pts.map((q) => [q[0], q[1] + dy, q[2]]); s.bounds = Ink.strokeBounds(s);
    }
    const bgs = (n.backgrounds || []).filter((b) => b.page >= from).sort((a, b) => (delta > 0 ? b.page - a.page : a.page - b.page));
    for (const b of bgs) {
      const blob = await Store.get(`bg:${n.id}:${b.page}`);
      await Store.del(`bg:${n.id}:${b.page}`);
      b.page += delta;
      if (blob) await Store.set(`bg:${n.id}:${b.page}`, blob);
    }
    if (n.templates) {
      const nt = {};
      for (const [k, v] of Object.entries(n.templates)) nt[+k >= from ? +k + delta : +k] = v;
      n.templates = nt;
    }
    n.pages = Math.max(1, count0 + delta);
    clearBackgrounds();
  }
  // nach Seitenänderungen: Rückgängig passt nicht mehr, Ansichten neu
  async function pagesChanged(goto) {
    const cn = currentNote(); if (cn) cn.updated = Date.now();
    await saveNow(); state.undo = []; state.redo = [];
    page.resize();
    if (!$('pageSide').hidden) renderPageThumbs();
    if (!$('gridModal').hidden) openGrid(true);
    if (goto != null) goToPage(goto); else page.render();
  }
  async function insertPageAt(i) {
    await saveNow();
    const n = currentNote();
    if (i < pageCount()) await shiftPages(i, 1); else n.pages = pageCount() + 1;
    const t = tplOf(n, i);
    if (!t || t.kind !== 'grid' || t.color !== '#FFFFFF') { n.templates = n.templates || {}; n.templates[i] = GRID_TPL(); }
    await pagesChanged(Math.min(i, pageCount() - 1));
    showStatus(`Neue Seite ${i + 1}`, 1500);
  }
  async function duplicatePage(i) {
    const n = currentNote();
    await saveNow();
    await shiftPages(i + 1, 1, [pW(i), pH(i)]);
    const off = pTop(i + 1) - pTop(i);
    const copies = page.strokes.filter((s) => pageOf(s.bounds.y0) === i).map((s) => ({ ...s, id: uid(), pts: s.pts.map((q) => [q[0], q[1] + off, q[2]]) }));
    copies.forEach((s) => { s.bounds = Ink.strokeBounds(s); });
    page.strokes.push(...copies);
    const bg = (n.backgrounds || []).find((b) => b.page === i);
    if (bg) { await Store.set(`bg:${n.id}:${i + 1}`, await Store.get(`bg:${n.id}:${i}`)); n.backgrounds.push({ page: i + 1, rect: bg.rect.slice() }); }
    if (n.templates && n.templates[i]) { n.templates[i + 1] = { ...n.templates[i] }; }
  }
  // Seiten löschen (Liste von Seitennummern), mit Nachfrage
  async function deletePages(list) {
    const n = currentNote();
    list = [...new Set(list)].sort((a, b) => b - a);
    if (list.length >= pageCount()) return showStatus('Mindestens eine Seite muss bleiben', 2000), false;
    if (!confirm(list.length === 1 ? `Seite ${list[0] + 1} mit allem darauf löschen? Das lässt sich nicht rückgängig machen.`
      : `${list.length} Seiten mit allem darauf löschen? Das lässt sich nicht rückgängig machen.`)) return false;
    await saveNow();
    for (const i of list) {
      page.strokes = page.strokes.filter((s) => pageOf(s.bounds.y0) !== i);
      const bg = (n.backgrounds || []).find((b) => b.page === i);
      if (bg) { await Store.del(`bg:${n.id}:${i}`); n.backgrounds = n.backgrounds.filter((b) => b !== bg); }
      if (n.templates) delete n.templates[i];
      n.pages = Math.max(1, pageCount());
      await shiftPages(i + 1, -1);
    }
    return true;
  }
  async function pageMenu(i, anchor) {
    popMenu(anchor, [
      ['Neue Seite davor', () => insertPageAt(i)],
      ['Neue Seite danach', () => insertPageAt(i + 1)],
      ['Seite duplizieren', async () => { await duplicatePage(i); await pagesChanged(i + 1); }],
      ['Als Bild exportieren', () => openExport([i])],
      ['Seite löschen', async () => { if (await deletePages([i])) await pagesChanged(); }, 'danger'],
    ]);
  }

  // Menü „Seite hinzufügen“ wie Notewise: was einfügen und wohin
  const ADD_POS = [['after', 'Nach der aktuellen Seite'], ['before', 'Vor der aktuellen Seite'], ['first', 'Erste Seite'], ['last', 'Letzte Seite']];
  const curPage = () => Math.min(pageCount() - 1, pageOf(page.scrollY + page.visibleHeight() / page.zoom / 2));
  function addPageMenu(anchor) {
    const pos = state.settings.addPos || 'after';
    const at = () => ({ after: curPage() + 1, before: curPage(), first: 0, last: pageCount() }[state.settings.addPos || 'after']);
    const pick = (accept) => { const f = $('insertFile'); f.accept = accept; f.click(); };
    popMenu(anchor, [
      ['Neue Seite', () => insertPageAt(at())],
      ['PDF importieren', () => pick('application/pdf,.pdf')],
      ['Bilder importieren', () => pick('image/*')],
      '-',
      ...ADD_POS.map(([k, l]) => [(pos === k ? '✓ ' : ' ') + l, () => { state.settings.addPos = k; saveSettings(); addPageMenu(anchor); }, pos === k ? 'on' : '']),
    ]);
  }


  // ---------------- Claude fragen (Fragen zu deinen Seiten) ----------------
  // Ruft die Claude-API direkt aus dem Browser auf, mit dem eigenen API-Schlüssel (nur auf diesem Gerät gespeichert).
  // Offizielles SDK aus lib/anthropic; die aktuelle Seite geht als Bild mit.
  let claudeHistory = [];
  let claudeBusy = false;

  async function ensureBackground(i) {
    const n = currentNote();
    const b = n && (n.backgrounds || []).find((x) => x.page === i);
    if (!b || pageBackground(i, false)) return;
    const blob = await Store.get(`bg:${n.id}:${i}`);
    if (blob) bgCache.set(i, await createImageBitmap(blob));
  }

  // Seite i als JPEG (Base64, ohne Präfix), 1000 Pixel breit: Hintergrund, Papier, Striche, Textfelder, Bilder
  async function pageJpeg(i) {
    await ensureBackground(i);
    const cv = document.createElement('canvas');
    drawPageThumb(cv, page.strokes, i, 1000 / (window.devicePixelRatio || 1));
    return cv.toDataURL('image/jpeg', 0.85).split(',')[1];
  }

  function claudeBubble(role, text) {
    const d = document.createElement('div');
    d.className = 'cmsg ' + role;
    d.textContent = text;
    $('claudeMsgs').appendChild(d);
    $('claudeMsgs').scrollTop = $('claudeMsgs').scrollHeight;
    return d;
  }

  async function askClaude() {
    const q = $('claudeInput').value.trim();
    if (!q || claudeBusy) return;
    $('claudeInput').value = '';
    const withPage = $('claudeWithPage').checked;
    const cur = Math.min(pageCount() - 1, pageOf(page.scrollY + page.visibleHeight() / page.zoom / 2));
    await claudeSend({ text: q, label: withPage ? `${q}\n(mit Seite ${cur + 1})` : q, image: withPage ? () => pageJpeg(cur) : null });
  }

  // Nachricht an Claude schicken (Text + optional ein Bild als JPEG-Base64 oder Funktion, die es liefert)
  // thumb: kleines Vorschaubild (Data-URL) für die eigene Sprechblase
  function claudeSystem() {
    const n = currentNote();
    return 'Du hilfst einem Schüler bei Fragen zu seinen Notizen (handschriftliche Mitschriften, Arbeitsblätter, '
      + `Schulbuchseiten). Die Notiz heißt „${n ? n.title : ''}“. Wenn ein Bild einer Seite oder ein Ausschnitt dabei ist, `
      + 'beziehe dich darauf. Ist auf einem Ausschnitt eine klare Aufgabe zu sehen und gibt es keine andere Anweisung, '
      + 'dann löse genau diese Aufgabe vollständig mit kurzem, nachvollziehbarem Lösungsweg. '
      + 'Antworte auf Deutsch, klar und eher knapp; ohne Markdown-Tabellen. Schreibe Formeln mit Unicode-Zeichen '
      + '(x², √, π, ·, ≤, →, Brüche als a/b), nicht in LaTeX.';
  }

  // ---- Heimserver (Brücke zu Claude Code, läuft über das eigene Claude-Abo) ----
  async function bridgeConf() {
    const b = await Store.get('bridge');
    return b && b.url && b.key ? b : null;
  }
  // Tailscale-Adressen (100.x) zählen für Chrome als lokales Netzwerk: dafür braucht die Seite die
  // Berechtigung „Lokales Netzwerk“ (Chrome fragt beim ersten Zugriff). Ohne sie schlägt fetch einfach fehl.
  // In der Android-App: Anfragen gehen über die App (der Heimserver erlaubt per CORS nur diese Web-Adresse)
  let nativeHttpId = 0;
  const nativeHttpWait = new Map();
  window.NativeHttpDone = (id, status, text) => { const f = nativeHttpWait.get(id); nativeHttpWait.delete(id); if (f) f(status, text); };
  function nativeFetch(url, opts) {
    return new Promise((res, rej) => {
      const id = ++nativeHttpId;
      nativeHttpWait.set(id, (status, text) => (status ? res(new Response(text, { status })) : rej(new Error(text))));
      window.NativeHttp.fetch(id, url, opts.method || 'GET', JSON.stringify(opts.headers || {}), opts.body == null ? null : String(opts.body), 0);
    });
  }
  async function bridgeFetch(b, path, opts = {}) {
    if (window.NativeHttp) {
      try { return await nativeFetch(b.url.replace(/\/+$/, '') + path, opts); } catch (e) {
        throw new Error('Heimserver nicht erreichbar (Server aus oder Tailscale auf dem Tablet nicht verbunden?).');
      }
    }
    try {
      return await fetch(b.url.replace(/\/+$/, '') + path, { ...opts, targetAddressSpace: 'local' });
    } catch (e) {
      let st = '';
      try { st = (await navigator.permissions.query({ name: 'local-network-access' })).state; } catch {}
      if (st === 'denied') throw new Error('Chrome blockiert den Zugriff aufs lokale Netzwerk. Bitte erlauben: '
        + 'Chrome → Einstellungen → Website-Einstellungen → „Lokales Netzwerk“ (bzw. Schloss-Symbol neben der Adresse) '
        + '→ ' + location.host + ' zulassen, dann App neu laden.');
      throw new Error('Heimserver nicht erreichbar (Server aus, Tailscale auf dem Tablet nicht verbunden, '
        + 'oder Zugriff aufs lokale Netzwerk nicht erlaubt?).');
    }
  }
  async function bridgeAsk(b, payload) {
    const r = await bridgeFetch(b, '/frage', {
      method: 'POST', headers: { Authorization: 'Bearer ' + b.key, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) throw new Error('Der Heimserver kennt den Schlüssel nicht. Bitte in den Einstellungen prüfen.');
    if (!r.ok) throw new Error('Fehler vom Heimserver: ' + (j.error || r.status));
    return j;
  }

  async function claudeSend({ text, label, image, thumb }) {
    if (claudeBusy) return;
    const key = await Store.get('claudeKey'), bridge = await bridgeConf();
    if (!key && !bridge) { claudeBubble('info', 'Bitte zuerst in den Einstellungen unter „Claude fragen“ deinen Heimserver oder einen API-Schlüssel eintragen.'); return; }
    claudeBusy = true;
    $('claudeSend').disabled = true;
    const mine = claudeBubble('user', label || text);
    if (thumb) { const im = document.createElement('img'); im.src = thumb; im.className = 'cthumb'; mine.prepend(im); }
    const out = claudeBubble('assistant', '…');
    if (bridge) {
      try {
        const img = image ? (typeof image === 'function' ? await image() : image) : null;
        // bisheriges Gespräch als Text mitgeben (Claude Code merkt sich nichts zwischen den Anfragen)
        const prev = claudeHistory.map((m) => (m.role === 'user' ? 'Schüler: ' : 'Du: ')
          + (typeof m.content === 'string' ? m.content : m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'))).join('\n\n');
        out.textContent = 'Claude denkt nach (über deinen Heimserver) …';
        const r = await bridgeAsk(bridge, { mode: 'chat', image: img, system: claudeSystem(),
          prompt: (prev ? 'Bisheriges Gespräch:\n' + prev + '\n\nNeue Nachricht des Schülers:\n' : '') + text });
        const txt = (r.text || '').trim();
        out.textContent = txt || '(keine Antwort)';
        if (txt) addInsertButton(out, txt);
        claudeHistory.push({ role: 'user', content: text }, { role: 'assistant', content: txt });
      } catch (e) {
        out.textContent = e.message; out.className = 'cmsg info';
      }
      claudeBusy = false;
      $('claudeSend').disabled = false;
      return;
    }
    try {
      const { default: Anthropic, AuthenticationError, RateLimitError, APIConnectionError, APIError } = await import(new URL('lib/anthropic/sdk.mjs', location.href).href);
      const content = [];
      if (image) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: typeof image === 'function' ? await image() : image } });
      content.push({ type: 'text', text });
      claudeHistory.push({ role: 'user', content });
      const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
      const n = currentNote();
      try {
        const stream = client.beta.messages.stream({
          model: 'claude-opus-5-5',
          max_tokens: 64000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: claudeSystem(),
          messages: claudeHistory,
        });
        let txt = '';
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
            txt += ev.delta.text;
            out.textContent = txt;
            $('claudeMsgs').scrollTop = $('claudeMsgs').scrollHeight;
          }
        }
        const msg = await stream.finalMessage();
        if (msg.stop_reason === 'refusal') out.textContent = (txt ? txt + '\n\n' : '') + '(Claude hat diese Anfrage abgelehnt.)';
        else if (!txt) out.textContent = '(keine Antwort)';
        else addInsertButton(out, txt);
        claudeHistory.push({ role: 'assistant', content: msg.content });
      } catch (e) {
        claudeHistory.pop();   // Frage ohne Antwort nicht im Verlauf lassen
        if (e instanceof AuthenticationError) out.textContent = 'Der API-Schlüssel wurde nicht akzeptiert. Bitte in den Einstellungen prüfen.';
        else if (e instanceof RateLimitError) out.textContent = 'Zu viele Anfragen gerade, bitte kurz warten und nochmal versuchen.';
        else if (e instanceof APIConnectionError) out.textContent = 'Keine Verbindung zu Claude (offline?).';
        else if (e instanceof APIError) out.textContent = `Fehler von Claude (${e.status}): ${e.message}`;
        else throw e;
        out.className = 'cmsg info';
      }
    } catch (e) {
      console.error(e);
      out.textContent = 'Fehler: ' + e.message;
      out.className = 'cmsg info';
    }
    claudeBusy = false;
    $('claudeSend').disabled = false;
  }

  // Antwort in Handschrift auf die Seite: Text kommt ins Schreibfeld, Stelle antippen (oder unter den Ausschnitt)
  let pendingHandText = null;
  function addInsertButton(bubble, text) {
    const b = document.createElement('button');
    b.className = 'btn small cins';
    b.textContent = '✍ In Handschrift einfügen';
    b.onclick = () => {
      pendingHandText = text;
      if (window.innerWidth < 900) toggleClaude(false);
      if (aiArea && aiArea.note === state.noteId) {
        setTool('text');
        openTextPanel([aiArea.x0, aiArea.y1 + state.settings.lineSpacing * 0.6]);
      } else {
        setTool('text');
      }
    };
    bubble.appendChild(document.createElement('br'));
    bubble.appendChild(b);
  }

  // ---------------- KI-Lasso: Bereich umkreisen → Ausschnitt an Claude ----------------
  let aiArea = null;      // letzter Ausschnitt { note, x0, y0, x1, y1, jpeg, thumb }
  // Seitenbereich (Hintergründe + Striche) in eine Leinwand zeichnen; k = Pixel je Einheit
  async function renderRegion(x0, y0, x1, y1, k, poly) {
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round((x1 - x0) * k)); cv.height = Math.max(1, Math.round((y1 - y0) * k));
    const c = cv.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    c.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    for (let i = Math.max(0, pageOf(y0)); i <= Math.min(pageCount() - 1, pageOf(y1)); i++) {
      await ensureBackground(i);
      const bg = pageBackground(i, false);
      if (bg) c.drawImage(bg.img, bg.rect[0], pTop(i) + bg.rect[1], bg.rect[2], bg.rect[3]);
    }
    for (const st of page.strokes) {
      const b = st.bounds || Ink.strokeBounds(st);
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1 || st.hidden) continue;
      Ink.drawStroke(c, st, 1);
    }
    if (poly) {   // nur der umkreiste Bereich: außen weiß
      c.globalCompositeOperation = 'destination-in';
      c.beginPath(); poly.forEach(([x, y], j) => (j ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath();
      c.fillStyle = '#000'; c.fill();
      c.globalCompositeOperation = 'destination-over';
      c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    return cv;
  }

  async function lassoImage(poly) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const pad = 6;
    x0 = Math.max(spanX0(), x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(spanX1(), x1 + pad); y1 += pad;
    const w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 8) return null;
    // Pixel je Einheit: direkt über die API bis 2576 px / 3,6 MP (Koordinaten 1:1); über den Heimserver
    // (Claude Code verkleinert große Bilder selbst) wie bisher höchstens 1568 px
    const viaBridge = !!(await bridgeConf());
    const k = viaBridge ? Math.min(4, 1568 / Math.max(w, h)) : Math.min(4, 2576 / Math.max(w, h), Math.sqrt(3.6e6 / (w * h)));
    const cv = await renderRegion(x0, y0, x1, y1, k, poly);
    const tw = 240, th = Math.round(tw * cv.height / cv.width);
    const t = document.createElement('canvas'); t.width = tw; t.height = Math.min(th, 360);
    t.getContext('2d').drawImage(cv, 0, 0, tw, th);
    return { note: state.noteId, x0, y0, x1, y1, k, pw: cv.width, ph: cv.height, cv, jpeg: cv.toDataURL('image/jpeg', 0.9).split(',')[1], thumb: t.toDataURL('image/jpeg', 0.8) };
  }

  // Ausschnitt: umkreister Bereich mit Hintergrund (Arbeitsblatt, PDF, Bild) und Geschriebenem → Zwischenablage als Bild;
  // in der App mit langem Tippen → „Einfügen“ wieder einsetzbar (z. B. zum Nachzeichnen)
  async function snipDone(poly, client) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (x1 - x0 < 8 || y1 - y0 < 8) return;
    const k = Math.min(3, 2400 / Math.max(x1 - x0, y1 - y0));
    const cv = await renderRegion(x0, y0, x1, y1, k, poly);
    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    let sys = false;
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); sys = true; } catch (e) { console.warn('Zwischenablage', e); }
    // auch in der App: als Bild-Objekt in der eigenen Zwischenablage
    const key = uid();
    await Store.set('img:' + key, blob);
    imgCache.set(key, await createImageBitmap(blob));
    state.clipboard = [{ id: uid(), type: 'image', key, width: 1, pts: [[x0, y0, 0], [x1, y1, 0]] }];
    state.sysClip = sys;
    showStatus(sys ? 'Ausschnitt kopiert – in einer anderen App einfügen oder hier lange tippen → Einfügen' : 'Ausschnitt kopiert – hier lange tippen → Einfügen', 3500);
  }
  async function aiLassoDone(poly, client) {
    // nur getippt statt umkreist → die ganze Seite unter dem Finger
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const [x, y] of poly) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
    if (poly.length <= 3 || (bx1 - bx0 < 12 && by1 - by0 < 12)) {
      const p = pageOf(poly[0][1]);
      if (p < 0 || p >= pageCount()) return;
      const x0 = pX(p), y0 = pTop(p), x1 = pX(p) + pW(p), y1 = pTop(p) + pH(p);
      poly = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      showStatus('Ganze Seite ausgewählt', 1500);
    }
    const area = await lassoImage(poly);
    if (!area) return;
    aiArea = area;
    const box = $('aiBox');
    $('aiThumb').src = area.thumb;
    $('aiInput').value = '';
    $('aiHand').checked = state.settings.aiHand !== false;
    box.hidden = false;
    const r = box.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, client[0] - r.width / 2)) + 'px';
    const below = page.toClient(area.x0, area.y1)[1] + 10;
    box.style.top = Math.max(8, below + r.height < window.innerHeight - 8 ? below : page.toClient(area.x0, area.y0)[1] - r.height - 10) + 'px';
  }

  // KI-Lasso, Standard: Claude löst und sagt, WO jede Antwort hingehört (Pixel im Ausschnitt);
  // die App schreibt sie dort in eigener Handschrift hin (Lücken, hinter „=“, unter die Aufgabe)
  const FILL_TOOL = {
    name: 'antworten_eintragen',
    description: 'Trägt die Antworten handschriftlich auf die Seite ein, jeweils an der Stelle im Bild, wo sie hingehören.',
    input_schema: {
      type: 'object',
      properties: {
        erklaerung: { type: 'string', description: 'Sehr kurze Rückmeldung für den Schüler (1–3 Sätze), z. B. was gelöst wurde.' },
        eintraege: {
          type: 'array',
          description: 'Ein Eintrag je Stelle (jede Lücke, jedes Antwortfeld einzeln), in Lesereihenfolge.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Was dort hingeschrieben wird (nur die Antwort, ohne Wiederholung der Aufgabe).' },
              nr: { type: 'string', description: 'Nummer der Aufgabe, zu der die Antwort gehört (z. B. „1“, „2b“).' },
              feld: { type: 'number', description: 'Nummer des markierten Ziels aus der Liste (Linie, Zelle, Kästchen oder freie Fläche), in das die Antwort gehört. Dann x und y weglassen.' },
              x: { type: 'number', description: 'Nur ohne feld: Pixel von links im Bild, wo der Text beginnt.' },
              y: { type: 'number', description: 'Pixel von oben: Grundlinie, auf der der Text steht (bei einer Lücke: die Unterstrich-Linie bzw. die Grundlinie des umgebenden Textes). Darf größer als die Bildhöhe sein, wenn die Antwort unter die Aufgabe gehört.' },
              breite: { type: 'number', description: 'Verfügbare Breite in Pixeln (z. B. Länge der Lücke). Weglassen, wenn bis zum rechten Rand Platz ist.' },
              schrifthoehe: { type: 'number', description: 'Höhe eines kleinen x im umgebenden gedruckten oder geschriebenen Text, in Pixeln (für passende Größe).' },
            },
            required: ['text'],
          },
        },
      },
      required: ['erklaerung', 'eintraege'],
    },
  };

  async function claudeFill(area, q) {
    if (claudeBusy) return;
    const key = await Store.get('claudeKey'), bridge = await bridgeConf();
    if (!key && !bridge) { claudeBubble('info', 'Bitte zuerst in den Einstellungen unter „Claude fragen“ deinen Heimserver oder einen API-Schlüssel eintragen.'); return; }
    if (!(await useGlyphs())) { claudeBubble('info', 'Zum Eintragen in deiner Handschrift bitte in den Einstellungen deine Buchstaben-Datei laden.'); return; }
    claudeBusy = true;
    $('claudeSend').disabled = true;
    const mine = claudeBubble('user', q || 'Aufgabe lösen und eintragen');
    const im = document.createElement('img'); im.src = area.thumb; im.className = 'cthumb'; mine.prepend(im);
    const out = claudeBubble('assistant', 'Claude löst die Aufgabe …');
    try {
      // Umgebung der Aufgabe (ganze Seitenbreite, Platz darunter), alle möglichen Ziele darin nummeriert, dazu eine Übersicht des Hefts
      const lasso = area;
      area = await fillArea(lasso);
      area.lassoY1 = lasso.y1;
      const fields = findFields(area);
      const image = markFields(area, fields, lasso);
      const bilder = [];
      if ((lasso.x1 - lasso.x0) * (lasso.y1 - lasso.y0) < (area.x1 - area.x0) * (area.y1 - area.y0) * 0.6) bilder.push({ name: 'die umkreiste Aufgabe groß (zum genauen Lesen, ohne Markierungen)', data: lasso.jpeg });
      const heft = await heftUebersicht(Math.max(0, pageOf((lasso.y0 + lasso.y1) / 2)));
      if (heft) bilder.push({ name: 'Übersicht anderer Seiten desselben Hefts (Seitenzahl steht darüber)', data: heft });
      const cw = charWidth() * area.k, xhp = Glyphs.xHeight(state.settings.lineSpacing) * area.k, lsp = state.settings.lineSpacing * area.k;
      const flist = fields.map((g, i) => {
        const z = Math.max(1, Math.floor((g.x1 - g.x0) / cw));
        if (g.art === 'linie') return `${i + 1}: Linie, etwa ${z} Zeichen`;
        if (g.art === 'flaeche') return `${i + 1}: freie Fläche, etwa ${z} Zeichen breit, ${Math.max(1, Math.floor((g.y1 - g.y0) / lsp))} Zeilen`;
        const zl = Math.max(1, Math.floor((g.y1 - g.y0) / (xhp * 3)));
        return `${i + 1}: ${g.tab ? `leere Zelle, Tabelle ${g.tab}, Zeile ${g.zeile} von ${g.zeilen}, Spalte ${g.spalte} von ${g.spalten}` : 'leeres Kästchen'}, etwa ${z} Zeichen breit, ${zl} Zeile${zl > 1 ? 'n' : ''}`;
      }).join('\n');
      const task = (q ? `Aufgabe des Schülers: ${q}\n\n` : 'Löse die Aufgabe(n) im roten Rahmen.\n\n')
        + `Das erste Bild ist ${area.pw} × ${area.ph} Pixel groß (x von links, y von oben) und zeigt die Seite rund um die Aufgabe. Der ROTE Rahmen ist der Bereich, den der Schüler umkreist hat: `
        + 'Beantworte nur, was darin steht (alle Aufgaben und Teilaufgaben, auch die oberen). Der Rest zeigt dir Zusammenhang und freien Platz. '
        + bilder.map((b, i) => `Bild ${i + 2}: ${b.name}. `).join('')
        + (heft ? 'Sieh dir im Heft an, wie der Schüler Aufgaben löst und aufschreibt (Aufbau, Nummerierung, Ausführlichkeit, Schreibweise, was schon behandelt wurde), und mach es genauso. ' : '')
        + (fields.length ? `\n\nDie App hat mögliche Ziele gefunden und im ersten Bild nummeriert (blau: Linien, Zellen und Kästchen; grün: freie Flächen):\n${flist}\n\n`
          + 'Entscheide selbst, wo jede Antwort hingehört, so wie es ein sorgfältiger Schüler täte, und gib im Eintrag feld die Nummer an (dann kein x und y): '
          + 'Lücken und Antwortzeilen → Linie; Tabelle → für jede auszufüllende Zelle ein eigener Eintrag, passend zu Zeilen- und Spaltenkopf; '
          + 'Rechnungen und Sätze → freie Fläche, am besten direkt unter oder neben der Aufgabe und nie dort, wo sie zu einer anderen Aufgabe gerechnet würde. '
          + 'Mehrere Einträge in derselben Fläche werden untereinander geschrieben; stehen dort Antworten zu mehreren Aufgaben, beginne sie mit der Nummer („2b) …“). '
          + 'Nicht jedes markierte Ziel ist ein Antwortfeld (Rahmen, Trennlinien, Zierkästen, absichtlich leere Ecken einer Tabelle): nimm nur die passenden. '
          + 'Halte dich an Zeichenzahl und Zeilen, sonst wird die Schrift winzig; steht vor der Linie schon „α =“ o. Ä., schreibe nur den Wert. ' : '')
        + '\nNur wenn die Antwort direkt hinter etwas gehört, wo kein Ziel markiert ist (z. B. hinter „=“), gib statt feld x und y an: x = Anfang, y = Grundlinie, '
        + `an einer wirklich freien Stelle. Ein Zeichen der Handschrift ist etwa ${Math.round(cw)} px breit. `
        + `Gibt es nirgends passenden Platz, lass feld, x und y weg: Dann schreibt die App alles nummeriert unter die Aufgabe oder auf ein neues Blatt. `
        + 'Schreibe die Aufgabennummer ins Feld nr, falls es eine gibt. Einträge in Lesereihenfolge. Schreibe Formeln mit Unicode (x², √, π, ·, →), nicht LaTeX. '
        + 'Antworte knapp wie ein Schüler im Heft, ohne Lösungsweg-Romane; längere Rechnungen nur, wenn die Aufgabe sie verlangt und Platz da ist.';
      const sys = 'Du hilfst einem Schüler, Aufgaben in seinen Notizen zu lösen (Arbeitsblätter, Schulbuchseiten, eigene Mitschriften). '
        + 'Die Lösungen werden automatisch in seiner Handschrift an die gewählten Stellen geschrieben; die Wahl der Stelle ist deshalb genauso wichtig wie die Lösung. '
        + 'Rahmen und Nummern im ersten Bild hat die App eingezeichnet, sie gehören nicht zum Blatt.';
      let input;
      if (bridge) {
        out.textContent = 'Claude löst die Aufgabe (über deinen Heimserver) …';
        try {
          input = await bridgeAsk(bridge, { mode: 'fill', image, bilder, system: sys,
            prompt: task + '\nGib als Ergebnis erklaerung (1–3 Sätze) und eintraege zurück (text, nr, feld = Nummer des Ziels; nur ohne feld: '
              + 'x, y in Pixeln des ersten Bildes, y = Grundlinie, optional breite und schrifthoehe = Höhe eines kleinen x in Pixeln).' });
        } catch (e) { out.textContent = e.message; out.className = 'cmsg info'; return; }
      } else {
      const { default: Anthropic, AuthenticationError, RateLimitError, APIConnectionError, APIError } = await import(new URL('lib/anthropic/sdk.mjs', location.href).href);
      const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
      let msg;
      try {
        const stream = client.beta.messages.stream({
          model: 'claude-opus-5-5',
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: sys,
          tools: [FILL_TOOL],
          tool_choice: { type: 'auto' },   // erzwungene Werkzeugwahl lehnt das Modell ab; der Auftrag verlangt das Werkzeug
          output_config: { effort: 'high' },
          messages: [{ role: 'user', content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            ...bilder.map((b) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b.data } })),
            { type: 'text', text: task + '\n\nTrage die Antworten mit dem Werkzeug antworten_eintragen ein (genau ein Aufruf).' },
          ] }],
        });
        msg = await stream.finalMessage();
      } catch (e) {
        if (e instanceof AuthenticationError) out.textContent = 'Der API-Schlüssel wurde nicht akzeptiert. Bitte in den Einstellungen prüfen.';
        else if (e instanceof RateLimitError) out.textContent = 'Zu viele Anfragen gerade, bitte kurz warten und nochmal versuchen.';
        else if (e instanceof APIConnectionError) out.textContent = 'Keine Verbindung zu Claude (offline?).';
        else if (e instanceof APIError) out.textContent = `Fehler von Claude (${e.status}): ${e.message}`;
        else throw e;
        out.className = 'cmsg info';
        return;
      }
      const use = msg.content.find((b) => b.type === 'tool_use');
      if (msg.stop_reason === 'refusal' || !use) {
        const txt = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        out.textContent = txt || '(Claude hat keine Antwort zum Eintragen geliefert.)'; out.className = 'cmsg info'; return;
      }
      input = use.input;
      }
      const items = Array.isArray(input.eintraege) ? input.eintraege : [];
      const placed = await placeAnswers(area, items, fields);
      const { strokes: added, skipped } = placed;
      const list = items.map((it) => '• ' + it.text).join('\n');
      out.textContent = (input.erklaerung || '') + (list ? '\n\n' + list : '')
        + (skipped.length ? '\n\nKein freier Platz auf der Seite für:\n' + skipped.map((t) => '• ' + t).join('\n') : '')
        + (placed.block != null ? `\n\nNicht genug Platz an den Aufgaben: alle Antworten stehen nummeriert untereinander auf Seite ${placed.block + 1}.` : '');
      if (added.length) showStatus('In deiner Handschrift eingetragen (Rückgängig entfernt es)', 2500);
    } catch (e) {
      console.error(e);
      out.textContent = 'Fehler: ' + e.message;
      out.className = 'cmsg info';
    } finally {
      claudeBusy = false;
      $('claudeSend').disabled = false;
    }
  }

  // Umgebung eines Ausschnitts: ganze Seitenbreite, etwas darüber und viel Platz darunter
  async function fillArea(a) {
    const ls = state.settings.lineSpacing, p = Math.max(0, pageOf((a.y0 + a.y1) / 2));
    const top = pTop(p), bottom = top + pH(p);
    const x0 = Math.min(a.x0, pX(p)), x1 = Math.max(a.x1, pX(p) + pW(p));
    const y0 = Math.min(a.y0, Math.max(top, a.y0 - ls * 3)), y1 = Math.max(a.y1, Math.min(bottom, a.y1 + Math.max(ls * 12, pH(p) * 0.45)));
    const w = x1 - x0, h = y1 - y0;
    const k = (await bridgeConf()) ? Math.min(4, 1568 / Math.max(w, h)) : Math.min(4, 2576 / Math.max(w, h), Math.sqrt(3.6e6 / (w * h)));
    const cv = await renderRegion(x0, y0, x1, y1, k);
    return { note: a.note, x0, y0, x1, y1, k, pw: cv.width, ph: cv.height, cv, page: p };
  }
  // bis zu 6 andere Seiten (die nächstgelegenen) als ein Bild, damit die KI das Heft kennt
  async function heftUebersicht(p0) {
    const n = pageCount();
    if (n < 2) return null;
    try {
      const list = [...Array(n).keys()].filter((i) => i !== p0).sort((a, b) => Math.abs(a - p0) - Math.abs(b - p0) || a - b).slice(0, 6).sort((a, b) => a - b);
      const cols = Math.min(3, list.length), W = 520, gap = 4, cap = 24, cvs = [];
      for (const i of list) cvs.push(await renderRegion(pX(i), pTop(i), pX(i) + pW(i), pTop(i) + pH(i), Math.min(W / pW(i), 760 / pH(i))));
      const rows = Math.ceil(list.length / cols), rowH = Array.from({ length: rows }, (_, r) => Math.max(...cvs.slice(r * cols, r * cols + cols).map((c) => c.height)) + cap + gap);
      const cv = document.createElement('canvas'); cv.width = cols * (W + gap); cv.height = rowH.reduce((a, b) => a + b, 0);
      const c = cv.getContext('2d'); c.fillStyle = '#888'; c.fillRect(0, 0, cv.width, cv.height);
      c.font = 'bold 18px sans-serif'; c.textBaseline = 'top';
      cvs.forEach((im, i) => {
        const x = (i % cols) * (W + gap), y = rowH.slice(0, Math.floor(i / cols)).reduce((a, b) => a + b, 0);
        c.fillStyle = '#fff'; c.fillText('Seite ' + (list[i] + 1), x + 4, y + 3); c.drawImage(im, x, y + cap); im.width = im.height = 0;
      });
      return cv.toDataURL('image/jpeg', 0.8).split(',')[1];
    } catch (e) { console.warn('Heftübersicht', e); return null; }
  }
  // mögliche Ziele im Ausschnitt (Pixel): Antwortlinien, leere Tabellenzellen und Kästchen, freie Flächen
  function findFields(area) {
    try {
      const img = area.cv.getContext('2d').getImageData(0, 0, area.cv.width, area.cv.height);
      const mask = Fill.inkMask(img), light = Fill.inkMask(img, 195), S = Fill.integral(mask), SL = Fill.integral(light);
      const ls = state.settings.lineSpacing, xh = Glyphs.xHeight(ls) * area.k;
      // sehr viele gleiche Kästchen = Karopapier (z. B. im PDF): dann nur dunkle Linien ansehen
      let cells = Fill.findCells(light, S, xh);
      if (cells.length > 120) cells = Fill.findCells(mask, S, xh);
      if (cells.length > 120) cells = [];
      const free = cells.filter((c) => c.frei).slice(0, 80);
      const edge = (l, c) => Math.min(l.x1, c.x1) > Math.max(l.x0, c.x0) && (Math.abs(l.y - c.y1) < xh * 0.7 || Math.abs(l.y - c.y0) < xh * 0.7);
      const lines = Fill.findLines(light, S, SL, xh).filter((l) => !cells.some((c) => edge(l, c))).slice(0, 60);
      const p = area.page ?? Math.max(0, pageOf(area.y0));
      const areas = Fill.findAreas(S, [...cells, ...lines.map((l) => ({ x0: l.x0, x1: l.x1, y0: l.y - xh * 2.2, y1: l.y + 2 }))], xh, {
        left: (pX(p) + 8 - area.x0) * area.k, right: (pX(p) + pW(p) - 8 - area.x0) * area.k,
        top: (pTop(p) + 4 - area.y0) * area.k, bottom: (pTop(p) + pH(p) - 8 - area.y0) * area.k, minH: ls * area.k * 1.3,
      });
      // linker Rand des Geschriebenen bzw. Gedruckten: dort beginnen auch Antworten in freien Flächen
      let rand = 0;
      const px0 = (pX(p) + 4 - area.x0) * area.k, px1 = px0 + pW(p) * area.k * 0.4;
      for (let x = Math.max(0, px0); x < px1; x += 2) if (Fill.inkRatio(S, x, 0, x + 2, S.h) > 0.002) { rand = x; break; }
      for (const a of areas) if (rand > a.x0 && a.x1 - rand > xh * 9) a.x0 = rand - xh * 0.6;
      return [...lines.map((l) => ({ ...l, art: 'linie' })), ...free.map((c) => ({ ...c, y: c.y1, art: 'zelle' })), ...areas.map((a) => ({ ...a, y: a.y0, art: 'flaeche' }))];
    } catch (e) { console.warn('Felder', e); return []; }
  }
  // Kopie des Ausschnitts mit Rahmen und Nummern über den Zielen, roter Rahmen um die umkreiste Aufgabe (nur für Claude)
  function markFields(area, fields, lasso) {
    const cv = document.createElement('canvas'); cv.width = area.cv.width; cv.height = area.cv.height;
    const c = cv.getContext('2d');
    c.drawImage(area.cv, 0, 0);
    const xh = Glyphs.xHeight(state.settings.lineSpacing) * area.k, fs = Math.max(11, Math.round(xh * 1.1));
    c.lineWidth = Math.max(1.5, xh * 0.12); c.font = `bold ${fs}px sans-serif`; c.textBaseline = 'top';
    fields.forEach((f, i) => {
      const y0 = f.art === 'linie' ? f.y - xh * 2 : f.y0, y1 = f.art === 'linie' ? f.y : f.y1, col = f.art === 'flaeche' ? 'rgba(20,150,70,' : 'rgba(30,100,255,';
      c.setLineDash(f.art === 'flaeche' ? [8, 6] : []);
      c.strokeStyle = col + '0.9)'; c.strokeRect(f.x0 + 1, y0 + 1, f.x1 - f.x0 - 2, y1 - y0 - 2);
      const label = String(i + 1), tw = c.measureText(label).width + 6;
      c.fillStyle = col + '0.95)'; c.fillRect(f.x0, y0, tw, fs + 4);
      c.fillStyle = '#fff'; c.fillText(label, f.x0 + 3, y0 + 2);
    });
    c.setLineDash([]);
    if (lasso) { c.strokeStyle = 'rgba(230,20,20,0.95)'; c.lineWidth = 3; c.strokeRect((lasso.x0 - area.x0) * area.k, (lasso.y0 - area.y0) * area.k, (lasso.x1 - lasso.x0) * area.k, (lasso.y1 - lasso.y0) * area.k); }
    return cv.toDataURL('image/jpeg', 0.9).split(',')[1];
  }

  // Einträge (Pixel im Ausschnitt) → Seite, in eigener Handschrift, nur auf freie Stellen; ein Schritt zum Rückgängigmachen
  async function placeAnswers(area, items, fields = []) {
    const ls = state.settings.lineSpacing, baseXh = Glyphs.xHeight(ls);
    const ink = { color: state.pens.ball.color, width: state.pens.ball.width };
    // Tintenkarte der Umgebung (ganze Seitenbreite, Ausschnitt plus Platz darunter), um Überschreiben zu vermeiden
    const KM = 1.5, mx0 = spanX0(), mx1 = spanX1(), my0 = Math.max(0, area.y0 - ls), my1 = area.y1 + Math.max(ls * 8, (area.y1 - area.y0) * 0.6);
    let S = null;
    try {
      const cv = await renderRegion(mx0, my0, mx1, my1, KM);
      S = Fill.integral(Fill.inkMask(cv.getContext('2d').getImageData(0, 0, cv.width, cv.height)));
    } catch (e) { console.warn('Tintenkarte', e); }
    const toM = (b) => ({ x0: (b.x0 - mx0) * KM, y0: (b.y0 - my0) * KM, x1: (b.x1 - mx0) * KM, y1: (b.y1 - my0) * KM });
    const taken = [];   // schon gesetzte Antworten (Kartenpixel)
    // Antwortfelder bleiben für ihre Antworten frei: andere Einträge weichen ihnen aus
    const rect = (g) => ({ x0: area.x0 + g.x0 / area.k, y0: area.y0 + g.y0 / area.k, x1: area.x0 + g.x1 / area.k, y1: area.y0 + g.y1 / area.k });
    const reserved = fields.filter((g) => g.art !== 'flaeche').map((g) => g.art === 'zelle' ? toM(rect(g)) : toM({ x0: area.x0 + g.x0 / area.k, y0: area.y0 + g.y / area.k - baseXh * 2.2, x1: area.x0 + g.x1 / area.k, y1: area.y0 + g.y / area.k }));
    const all = [];
    const used = new Set();
    // Zelle bzw. Kästchen: so groß wie möglich, höchstens normale Schriftgröße, mittig in der Höhe
    const putCell = (g, text) => {
      const r = rect(g), w = r.x1 - r.x0, h = r.y1 - r.y0;
      for (let sz = Math.min(baseXh * 1.1, h / 2.4); sz >= Math.min(baseXh * 0.45, h / 2.4); sz *= 0.9) {
        const pad = Math.min(sz * 0.6, w * 0.08), st = glyphStrokes(text, { x: 0, y: 0 }, w - 2 * pad, ink, { xh: sz, next: (yy) => yy + sz * 3 });
        if (!st.length) return null;
        const b = boundsOf(st);
        if (b.x1 > w - pad || b.y1 - b.y0 > h * 0.94) continue;
        // eine Zeile: gleiche Grundlinie in der ganzen Tabellenzeile; mehrere: mittig
        let dy = b.y1 < sz * 2 ? r.y0 + h / 2 + sz * 0.55 : r.y0 + (h - (b.y1 - b.y0)) / 2 - b.y0;
        dy = Math.min(Math.max(dy, r.y0 + 1 - b.y0), r.y1 - 1 - b.y1);
        const dx = r.x0 + (b.x1 < w * 0.6 ? (w - b.x1) / 2 : pad);   // kurze Werte mittig
        for (const s of st) { s.pts = s.pts.map((q) => [q[0] + dx, q[1] + dy, ...q.slice(2)]); s.bounds = Ink.strokeBounds(s); }
        return st;
      }
      return null;
    };
    // freie Fläche: auf den Zeilen des Papiers, mehrere Einträge untereinander
    const putArea = (g, text) => {
      const r = rect(g), p = Math.max(0, pageOf(r.y0)), t0 = pTop(p) + firstLine();
      const line = (yy) => t0 + Math.max(0, Math.ceil((yy - t0) / ls - 0.02)) * ls;
      for (const s of [1, 0.85, 0.7]) {
        const sz = baseXh * s, at = { x: r.x0 + sz * 0.6, y: line(Math.max(r.y0 + sz * 2, g.next || 0)) };
        const st = glyphStrokes(text, at, r.x1 - sz * 0.5, ink, { xh: sz, next: (yy) => yy + ls });
        if (!st.length) return null;
        const b = boundsOf(st);
        if (b.y1 > r.y1 + sz * 0.4 || b.x1 > r.x1 + sz) continue;
        g.next = b.y1 + sz * 0.6;
        return st;
      }
      return null;
    };
    const areaFor = (y, text) => {   // kein Ziel gewählt bzw. dort kein Platz: nächste freie Fläche darunter
      for (const g of fields.filter((q) => q.art === 'flaeche' && rect(q).y1 > y + ls && rect(q).y0 < y + ls * 6).sort((a, b) => Math.abs(rect(a).y0 - y) - Math.abs(rect(b).y0 - y))) {
        const st = putArea(g, text); if (st) return st;
      }
      return null;
    };
    // mehrere Einträge für dieselbe Zelle zusammenfassen
    const inCell = new Map();
    items = items.map((it) => Object.fromEntries(Object.entries(it).filter(([, v]) => v !== null))).filter((it) => {
      if (!it.x && !it.y) { delete it.x; delete it.y; }   // ChatGPT muss alle Felder füllen: 0/0 heißt „nicht angegeben“
      const g = Number.isInteger(it.feld) && fields[it.feld - 1];
      if (!g || g.art !== 'zelle') return true;
      const o = inCell.get(g);
      if (o) { o.text = `${o.text}\n${it.text || ''}`; return false; }
      inCell.set(g, it); return true;
    });
    // Antworten auf erkannten Linien zuerst (die sichersten), dann der Rest in Lesereihenfolge
    const order = items.map((it, i) => ({ it, i, f: fieldOf(it) })).sort((a, b) => (a.f ? 0 : 1) - (b.f ? 0 : 1) || a.i - b.i);
    function fieldOf(it) {
      let f = Number.isInteger(it.feld) && fields[it.feld - 1];
      if (!f && isFinite(it.x) && isFinite(it.y)) {   // Koordinaten nahe einer Linie → auf die Linie
        const xhp = baseXh * area.k;
        f = fields.find((g) => g.art === 'zelle' && it.x >= g.x0 && it.x < g.x1 && it.y >= g.y0 && it.y <= g.y1 + xhp * 0.3)
          || fields.find((g) => g.art === 'linie' && Math.abs(g.y - it.y) < xhp * 1.6 && it.x >= g.x0 - xhp * 2 && it.x < g.x1 - xhp);
      }
      return f || null;
    }
    const skipped = [];
    for (const { it, f } of order) {
      const text = String(it.text || '').trim();
      if (!text) continue;
      if (f && f.art !== 'linie') {
        const st = f.art === 'zelle' ? putCell(f, text) : putArea(f, text) || areaFor(rect(f).y0, text);
        if (!st) { skipped.push(text); continue; }
        const nb = boundsOf(st);
        taken.push(toM({ x0: nb.x0 - baseXh * 0.3, y0: nb.y0 - baseXh * 0.3, x1: nb.x1 + baseXh * 0.3, y1: nb.y1 + baseXh * 0.3 }));
        all.push(...st);
        continue;
      }
      let x, y, gap = 0;
      let xh = isFinite(it.schrifthoehe) && it.schrifthoehe > 0 ? it.schrifthoehe / area.k : baseXh;
      xh = Math.min(baseXh * 1.4, Math.max(baseXh * 0.6, xh));
      if (f && !used.has(f)) {
        used.add(f);
        x = area.x0 + f.x0 / area.k + xh * 0.3; y = area.y0 + f.y / area.k - xh * 0.25;
        gap = (f.x1 - f.x0) / area.k - xh * 0.5;
      } else {
        if (!isFinite(it.x) || !isFinite(it.y)) { skipped.push(text); continue; }
        x = area.x0 + it.x / area.k; y = area.y0 + it.y / area.k;
        if (isFinite(it.breite) && it.breite > 0) gap = it.breite / area.k;
      }
      const p = Math.max(0, pageOf(y));
      const pageRight = sized(p) ? pX(p) + pW(p) - 8 : rightEdge();
      const left = pX(p) + 8;
      x = Math.min(Math.max(x, left), pageRight - xh * 4);   // nie links neben oder rechts hinter die Seite
      const right = Math.min(pageRight, gap ? x + gap : Infinity);
      const oneLine = !text.includes('\n');
      // Größe: in eine Lücke auf eine Zeile verkleinern; sonst lieber etwas kleiner als über den Rand
      const width = (sz) => { const t = glyphStrokes(text, { x: 0, y: 0 }, 1e6, ink, { xh: sz }); return t.reduce((m, st) => Math.max(m, st.bounds.x1), 0); };
      if (oneLine) {
        const room = right - x, wTxt = width(xh);
        if (wTxt > room) xh = Math.max(baseXh * (gap ? 0.5 : 0.75), xh * room / wTxt);
      }
      const step = Math.max(ls, xh * 3.6);
      const layout = (at) => glyphStrokes(text, at, oneLine && gap ? 1e6 : Math.max(at.x + xh * 6, right), ink, { xh, next: (yy) => yy + step });
      let st = layout({ x, y });
      // Buchstabenvarianten sind zufällig verschieden breit: nachmessen und notfalls weiter verkleinern
      for (let i = 0; i < 3 && oneLine && st.length; i++) {
        const over = boundsOf(st).x1 - right;
        if (over <= 0 || xh <= baseXh * 0.45) break;
        xh = Math.max(baseXh * 0.45, xh * (right - x) / (right - x + over) * 0.97);
        st = layout({ x, y });
      }
      // frei? sonst nächste freie Stelle suchen (gleiche Zeile nach rechts, dann Zeilen darunter)
      if (S) {
        const bb = boundsOf(st), asc = y - bb.y0 + xh * 0.2, desc = bb.y1 - y + xh * 0.1, bw = bb.x1 - x + xh * 0.2;
        // auf einer Linie: nur über der Linie prüfen (die Linie selbst ist Tinte)
        const box = toM({ x0: x - xh * 0.1, y0: y - asc, x1: x + bw, y1: f ? area.y0 + f.y / area.k - 1 : y + desc });
        const block = f ? taken : taken.concat(reserved);
        if (x + bw > pageRight + xh * 0.5 || !Fill.isFree(S, block, box, f ? 0.02 : 0.003)) {
          const spot = Fill.findSpot(S, block, {
            x: (x - mx0) * KM, y: (y - my0) * KM, bw: (bw + xh * 0.7) * KM, asc: asc * KM, desc: desc * KM,
            left: (x - mx0) * KM, right: (Math.min(pageRight, x + bw + ls * 3) - mx0) * KM,   // nur knapp daneben, sonst landet die Antwort bei einer anderen Aufgabe
            step: Math.max(ls, xh * 3) * KM * 0.5, maxY: Math.min((my1 - my0) * KM - desc * KM, (y - my0 + ls * 1.1) * KM), dx: xh * KM,
          });
          if (spot) { x = spot.x / KM + mx0 + (spot.x === (x - mx0) * KM ? 0 : xh * 0.7); y = spot.y / KM + my0; st = layout({ x, y }); }
          else {
            const t = areaFor(y, text);
            if (!t) { skipped.push(text); continue; }
            st = t;
          }
        }
        const nb = boundsOf(st);
        taken.push(toM({ x0: nb.x0 - xh * 0.3, y0: nb.y0 - xh * 0.3, x1: nb.x1 + xh * 0.3, y1: nb.y1 + xh * 0.3 }));
      }
      all.push(...st);
    }
    // nicht alles passte an seine Stelle: dann alle Antworten nummeriert untereinander unter die Aufgabe,
    // reicht die Seite nicht, auf ein neues Blatt direkt dahinter
    if (skipped.length) {
      const block = await writeAnswerBlock({ ...area, y1: area.lassoY1 ?? area.y1 }, items, ink, baseXh);
      if (block) return { strokes: block.strokes, skipped: [], block: block.page };
    }
    if (all.length) {
      page.strokes.push(...all);
      pushAction({ type: 'add', strokes: all });
      afterGlyphs(all);
    }
    return { strokes: all, skipped };
  }
  async function writeAnswerBlock(area, items, ink, xh) {
    const ls = state.settings.lineSpacing;
    const list = items.map((it, i) => ({ nr: String(it.nr || i + 1).trim().replace(/[).:]+$/, ''), text: String(it.text || '').trim() })).filter((e) => e.text);
    if (!list.length) return null;
    const base = (pg, y) => { const t = pTop(pg) + firstLine(); return t + Math.max(0, Math.ceil((y - t) / ls)) * ls; };
    const lay = (pg, y0) => {
      const left = pX(pg) + leftEdge(), right = pX(pg) + pW(pg) - (PAGE_W - rightEdge());
      const out = []; let y = y0;
      for (const e of list) {
        const st = glyphStrokes(e.nr + ') ' + e.text, { x: left, y }, right, ink, { xh, next: (yy) => yy + ls });
        if (!st.length) continue;
        out.push(...st);
        y = base(pg, boundsOf(st).y1 + xh * 0.6) + (st.length ? 0 : ls);
        if (y <= boundsOf(st).y1) y += ls;
      }
      return { st: out, left, right };
    };
    // erst unter der Aufgabe auf derselben Seite versuchen
    let p = Math.max(0, pageOf(area.y0));
    const low = page.strokes.filter((s) => s.bounds && pageOf(s.bounds.y0) === p).reduce((m, s) => Math.max(m, s.bounds.y1), area.y1);
    let y0 = base(p, low + ls * 0.8);
    let r = lay(p, y0);
    let ok = r.st.length && boundsOf(r.st).y1 <= pTop(p) + pH(p) - BOTTOM * 0.5;
    if (ok) {   // ist der Bereich frei (auch kein gedrucktes Arbeitsblatt darunter)?
      try {
        const b = boundsOf(r.st), K = 1;
        const cv = await renderRegion(r.left, b.y0 - xh, r.right, b.y1 + xh * 0.5, K);
        const M = Fill.integral(Fill.inkMask(cv.getContext('2d').getImageData(0, 0, cv.width, cv.height)));
        ok = Fill.isFree(M, [], { x0: 0, y0: 0, x1: cv.width - 1, y1: cv.height - 1 }, 0.003);
      } catch (e) { console.warn('Antwortblock', e); }
    }
    if (!ok) {
      await insertPageAt(p + 1);
      p += 1;
      r = lay(p, pTop(p) + firstLine());
    }
    if (!r.st.length) return null;
    page.strokes.push(...r.st);
    pushAction({ type: 'add', strokes: r.st });
    afterGlyphs(r.st);
    return { strokes: r.st, page: p };
  }
  // mittlere Zeichenbreite der eigenen Handschrift (Einheiten) bei normaler Größe
  function charWidth() {
    const sample = 'Winkel 0,35 (2|-3) ≈ x² + 14';
    const t = glyphStrokes(sample, { x: 0, y: 0 }, 1e6, { color: '#000', width: 1 }, { xh: Glyphs.xHeight(state.settings.lineSpacing) });
    return t.length ? boundsOf(t).x1 / sample.length : Glyphs.xHeight(state.settings.lineSpacing) * 0.9;
  }
  function boundsOf(strokes) {
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const st of strokes) { b.x0 = Math.min(b.x0, st.bounds.x0); b.y0 = Math.min(b.y0, st.bounds.y0); b.x1 = Math.max(b.x1, st.bounds.x1); b.y1 = Math.max(b.y1, st.bounds.y1); }
    return b;
  }

  function aiSend() {
    if (!aiArea) return;
    const q = $('aiInput').value.trim();
    $('aiBox').hidden = true;
    toggleClaude(true);
    const hand = $('aiHand').checked;
    if (hand !== (state.settings.aiHand !== false)) { state.settings.aiHand = hand; saveSettings(); }
    if (hand) { claudeFill(aiArea, q); return; }
    claudeSend({
      text: q || 'Löse die Aufgabe auf diesem Ausschnitt. Ist keine klare Aufgabe zu sehen, erkläre kurz, was zu sehen ist.',
      label: q || 'Aufgabe auf dem Ausschnitt lösen',
      image: aiArea.jpeg, thumb: aiArea.thumb,
    });
  }

  function toggleClaude(show) {
    const on = show ?? $('claudePanel').hidden;
    $('claudePanel').hidden = !on;
    $('btnClaudeTop').classList.toggle('active', on);
    if (on) setTimeout(() => $('claudeInput').focus(), 0);
  }


  // ---------------- Leiste wie Notewise: Seiten, Suche, Modi, Haftnotiz, Tabelle, Lineal, Aufnahme ----------------
  // zweites Tippen auf Stift/Textmarker: Stiftleiste ein-/ausblenden
  function penPopup() {
    state.penBarOff = !state.penBarOff;
    syncPenUi();
  }
  // kleines dunkles Fenster an einem Knopf (Stift-Einstellungen u. Ä.)
  function openPop(id, anchor) {
    const m = $(id);
    if (!m.hidden) { m.hidden = true; return; }
    m.hidden = false;
    const r = anchor.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth / 2)) + 'px';
    m.style.top = r.bottom + 10 + 'px';
    setTimeout(() => document.addEventListener('pointerdown', function close(e) {
      if (e.target.closest('#' + id) || e.target.closest('[data-pop-anchor]') === anchor) return;
      m.hidden = true; document.removeEventListener('pointerdown', close, true);
    }, true), 0);
  }

  // „Alle Seiten“ (wie Notewise): Raster, Antippen springt hin, Auswahlmodus mit Löschen/Duplizieren/Exportieren
  let gridSel = null, gridIO = null;
  function openGrid(keepScroll) {
    const box = $('gridPages');
    const top = keepScroll ? box.scrollTop : 0;
    box.innerHTML = '';
    if (gridIO) gridIO.disconnect();
    gridIO = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) {
        const i = +e.target.dataset.page;
        smallThumb(e.target.querySelector('canvas'), i, 150);
        gridIO.unobserve(e.target);
      }
    }, { root: box, rootMargin: '300px' });
    const n = pageCount(), cur = curPage();
    $('gridInfo').textContent = `${n} Seite${n === 1 ? '' : 'n'}`;
    $('gridBar').hidden = !gridSel;
    $('gridSelect').classList.toggle('on', !!gridSel);
    for (let i = 0; i < n; i++) {
      const b = document.createElement('div');
      b.className = 'gthumb' + (i === cur ? ' active' : '') + (gridSel && gridSel.has(i) ? ' picked' : '');
      b.dataset.page = i;
      b.innerHTML = `<div class="gimg"><canvas></canvas>${gridSel ? '<span class="tick"></span>' : ''}</div><button class="gno">${i + 1} <svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg></button>`;
      b.querySelector('.gimg').onclick = () => {
        if (gridSel) { gridSel.has(i) ? gridSel.delete(i) : gridSel.add(i); b.classList.toggle('picked', gridSel.has(i)); return; }
        $('gridModal').hidden = true; goToPage(i);
      };
      b.querySelector('.gno').onclick = (e) => { e.stopPropagation(); pageMenu(i, e.currentTarget); };
      box.appendChild(b);
      gridIO.observe(b);
    }
    $('gridModal').hidden = false;
    if (keepScroll) box.scrollTop = top;
    else {
      // zur aktuellen Seite springen (erst nach dem Layout, sonst stimmen die Höhen noch nicht)
      const jump = () => { const a = box.children[cur]; if (a) box.scrollTop = Math.max(0, a.offsetTop - box.offsetTop - (box.clientHeight - a.offsetHeight) / 2); };
      jump(); requestAnimationFrame(jump);
    }
  }
  async function gridAction(act) {
    const list = gridSel ? [...gridSel].sort((a, b) => a - b) : [];
    if (act === 'cancel') { gridSel = null; return openGrid(true); }
    if (!list.length) return showStatus('Erst Seiten antippen, um sie auszuwählen', 2000);
    if (act === 'del') { if (await deletePages(list)) { gridSel = null; await pagesChanged(); } }
    if (act === 'dup') {
      for (const i of [...list].reverse()) await duplicatePage(i);
      gridSel = null; await pagesChanged();
    }
    if (act === 'exp') { const l = list; gridSel = null; $('gridModal').hidden = true; openExport(l); }
  }

  function stickyTap(p) {
    const size = Math.round(state.settings.lineSpacing * 0.5);
    const it = { id: uid(), type: 'text', text: '', color: '#222', width: size, bg: '#fff3a3',
      pts: [[p[0], p[1], 0], [Math.min(PAGE_W - 10, p[0] + 220), p[1] + 160, 0]] };
    editText(it, true);
  }

  // Tabelle: 3 × 3 Felder als gerade Linien (einzeln mit dem Lasso verschiebbar)
  function insertTable(p) {
    const w = 360, h = 150, cols = 3, rows = 3, ink = penInk();
    const L = (x1, y1, x2, y2) => ({ id: uid(), pts: [[x1, y1, 0.6], [x2, y2, 0.6]], color: ink.color, width: 1.6, sharp: true });
    const lines = [L(p[0], p[1], p[0] + w, p[1]), L(p[0] + w, p[1], p[0] + w, p[1] + h), L(p[0] + w, p[1] + h, p[0], p[1] + h), L(p[0], p[1] + h, p[0], p[1])];
    for (let i = 1; i < cols; i++) lines.push(L(p[0] + (w * i) / cols, p[1], p[0] + (w * i) / cols, p[1] + h));
    for (let j = 1; j < rows; j++) lines.push(L(p[0], p[1] + (h * j) / rows, p[0] + w, p[1] + (h * j) / rows));
    lines.forEach((s) => { s.bounds = Ink.strokeBounds(s); });
    page.strokes.push(...lines);
    pushAction({ type: 'add', strokes: lines });
    page.render();
  }


  // ---------------- Zoom-Fenster (wie GoodNotes) ----------------
  // Oben die normale Seite mit einem Rahmen, unten derselbe Bereich stark vergrößert zum Schreiben.
  // Schreibt man in den blauen Rand rechts, springt der Rahmen kurz danach weiter, am Zeilenende in die nächste Zeile.
  const ZW = { on: false, x: 0, y: 0, w: 260, margin: 0.22 };
  let zp = null, zwTimer = 0;
  const zwH = () => (zp && zp.zoom ? zp.canvas.clientHeight / zp.zoom : 70);
  const zwBox = {
    get: () => (ZW.on ? { x: ZW.x, y: ZW.y, w: ZW.w, h: zwH(), margin: ZW.margin } : null),
    hit: (p) => ZW.on && p[0] >= ZW.x && p[0] <= ZW.x + ZW.w && p[1] >= ZW.y && p[1] <= ZW.y + zwH(),
    move: (dx, dy) => { ZW.x += dx; ZW.y += dy; zwApply(false); },
    end: () => { zwSnap(); zwApply(true); },
  };
  // ganz rechts: der Schreibbereich (ohne blauen Rand) endet am rechten Seitenrand
  const zwMaxX = () => rightEdge() + 6 - ZW.w * (1 - ZW.margin);
  function zwClamp() {
    ZW.w = Math.min(600, Math.max(120, ZW.w));
    ZW.x = Math.min(zwMaxX(), Math.max(-10, ZW.x));
    ZW.y = Math.min(pTop(pageCount()) - zwH(), Math.max(0, ZW.y));
  }
  // eine Linie auf drei Viertel der Rahmenhöhe (dort schreibt man)
  function zwSnap() {
    const h = zwH(), base = snapToLine([ZW.x, ZW.y + 0.75 * h]).y;
    ZW.y = base - 0.75 * h;
  }
  function zwApply(full) {
    if (!zp) return;
    zwClamp();
    zp.userZoom = PAGE_W / ZW.w;
    zp.zoom = zp.fit * zp.userZoom;
    zp.scrollX = ZW.x; zp.scrollY = ZW.y;
    zp.scheduleRender();
    // Rahmen oben immer sichtbar halten
    const vis = page.visibleHeight() / page.zoom, visW = page.canvas.clientWidth / page.zoom, h = zwH();
    if (full) {
      let dy = 0, dx = 0;
      if (ZW.y < page.scrollY + 10) dy = ZW.y - page.scrollY - vis * 0.25;
      else if (ZW.y + h > page.scrollY + vis - 10) dy = ZW.y + h - page.scrollY - vis * 0.6;
      if (visW < PAGE_W) {
        if (ZW.x < page.scrollX) dx = ZW.x - page.scrollX - 20;
        else if (ZW.x + ZW.w > page.scrollX + visW) dx = ZW.x + ZW.w - page.scrollX - visW + 20;
      }
      if (dx || dy) page.scrollBy(dy, dx, false);
    }
    page.scheduleRender(true);
  }
  function zwNextLine() {
    const h = zwH(), base = snapToLine([ZW.x, ZW.y + 0.75 * h]).y;
    ZW.x = leftEdge() - 8;
    ZW.y = nextLineY(base) - 0.75 * h;
    zwApply(true);
  }
  function zwShift(f) {
    if (f > 0 && ZW.x >= zwMaxX() - 2) return zwNextLine();   // schon am Zeilenende
    ZW.x = Math.min(zwMaxX(), ZW.x + ZW.w * f);
    zwApply(true);
  }
  // nach einem Strich im blauen Rand: kurz warten (Wort fertig schreiben), dann weiterspringen
  function zwAfterStroke(st) {
    clearTimeout(zwTimer);
    const b = st.bounds;
    if (!b || b.x1 < ZW.x + ZW.w * (1 - ZW.margin)) return;
    zwTimer = setTimeout(() => {
      if (ZW.x >= zwMaxX() - 2) zwNextLine();   // am Zeilenende: nächste Zeile
      else { ZW.x = Math.min(zwMaxX(), b.x1 - ZW.w * 0.12); zwApply(true); }
    }, 650);
  }
  function zoomWin(on) {
    on = on ?? !ZW.on;
    if (on === ZW.on) return;
    ZW.on = on;
    clearTimeout(zwTimer);
    document.body.classList.toggle('zoomwin', on);
    $('zoomWin').hidden = !on;
    $('btnZoomWin').classList.toggle('active', on);
    if (!on) { page.scheduleRender(true); return; }
    if (!zp) {
      zp = new Surface($('zoomCanvas'), {
        settings: () => state.settings,
        tool: () => (state.tool === 'eraser' ? 'eraser' : PEN_TOOLS.includes(state.tool) ? state.tool : state.lastPen),
        ink: () => penInk(),
        shape: () => state.shape,
        locked: true,
        marginZone: () => ZW.margin,
        pages: () => pageCount(),
        background: (i) => pageBackground(i),
        template: (i) => tplOf(currentNote(), i),
        btnErases: (code) => penBtnAct(code) === 'eraser',
        onPenButton: (code) => penButton(code),
        onStroke: (st) => {
          pushAction({ type: 'add', strokes: [st] });
          page.addToTiles(st); page.sIdxDirty = true; page.scheduleRender(true);
          zwAfterStroke(st);
        },
        onErase: (removed, added) => {
          pushAction(added && added.length ? { type: 'swap', removed, added } : { type: 'remove', strokes: removed });
          for (const q of [...removed, ...(added || [])]) page.dropTiles(q.bounds || Ink.strokeBounds(q));
          page.scheduleRender(true);
        },
      });
      // dieselben Striche wie die Seite (auch wenn die Liste dort neu zugewiesen wird)
      Object.defineProperty(zp, 'strokes', { get: () => page.strokes, set: (v) => { page.strokes = v; }, configurable: true });
      $('zoomCanvas').addEventListener('pointerdown', () => clearTimeout(zwTimer));
    }
    // Start: aktuelle Ansicht, erste Zeile im oberen Drittel, am linken Rand
    zp.resize();
    ZW.x = leftEdge() - 8;
    ZW.y = page.scrollY + page.visibleHeight() / page.zoom * 0.3;
    zwSnap();
    zwApply(true);
  }

  // Lineal-Knopf: an → Lineal erscheint und ist allein gewählt (nichts zeichnet, der Pfeil zeigt die Formen);
  // ein Stift dazu wählen → am Lineal entlang zeichnen; nochmal auf den Knopf → Lineal allein wählen bzw. weg
  function toggleRuler() {
    if (page.ruler && state.tool === 'ruler') {
      page.ruler = null;
      setTool(state.lastPen || 'ball');
    } else {
      if (!page.ruler) {
        const vis = page.visibleHeight() / page.zoom, visW = page.canvas.clientWidth / page.zoom;
        page.ruler = { x: page.scrollX + visW * 0.15, y: page.scrollY + vis * 0.45, a: 0, len: Math.min(700, visW * 0.7), w: 60, kind: state.settings.rulerKind || 'lineal' };
      }
      setTool('ruler');
    }
    syncRulerUi();
    page.present();
  }
  function syncRulerUi() {
    $('btnRuler').classList.toggle('active', !!page.ruler);
    $('btnRuler').classList.toggle('tool-on', state.tool === 'ruler');
    const k = (page.ruler && page.ruler.kind) || state.settings.rulerKind || 'lineal';
    document.querySelectorAll('#pbRuler [data-rk]').forEach((b) => b.classList.toggle('on', b.dataset.rk === k));
  }
  function setRulerKind(k) {
    state.settings.rulerKind = k;
    saveSettings && saveSettings();
    if (page.ruler) { page.ruler.kind = k; page._rs = null; }
    syncRulerUi();
    page.present();
  }

  // Sprachaufnahme: Knopf startet/stoppt; die Aufnahme liegt als kleines Feld auf der Seite (Lasso → Abspielen)
  let recorder = null;
  async function toggleMic() {
    if (recorder) { recorder.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { showStatus('Kein Zugriff aufs Mikrofon', 3000); return; }
    const chunks = [], t0 = Date.now();
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      recorder = null;
      $('btnMic').classList.remove('rec');
      const blob = new Blob(chunks, { type: chunks[0] ? chunks[0].type : 'audio/webm' });
      const key = uid();
      await Store.set('img:' + key, blob);
      const x = page.scrollX + 20, y = page.scrollY + 90 / page.zoom;
      const secs = Math.round((Date.now() - t0) / 1000);
      const it = { id: uid(), type: 'audio', key, width: 1, label: `Aufnahme ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`,
        pts: [[x, y, 0], [x + 150, y + 36, 0]] };
      it.bounds = Ink.strokeBounds(it);
      page.strokes.push(it);
      pushAction({ type: 'add', strokes: [it] });
      page.render();
      showStatus('Aufnahme gespeichert: mit dem Lasso antippen → Abspielen', 3500);
    };
    recorder.start();
    $('btnMic').classList.add('rec');
    showStatus('Aufnahme läuft … nochmal tippen zum Beenden', 3000);
  }
  async function playAudio(it) {
    const blob = await Store.get('img:' + it.key);
    if (!blob) return;
    const a = new Audio(URL.createObjectURL(blob));
    a.play();
  }

  // „Mehr“ (•••) wie Notewise: Kopf mit Vorschau, drei Kacheln, Liste
  function moreMenu(anchor) {
    const n = currentNote();
    if (!n) return;
    const m = $('moreSheet');
    if (!m.hidden) { m.hidden = true; return; }
    $('msTitle').textContent = n.title;
    const path = folderPath(n.folder).map((f) => f.name).join(' › ');
    $('msSub').textContent = `${pageCount()} Seite${pageCount() === 1 ? '' : 'n'}${path ? ' · ' + path : ''}`;
    $('msFav').textContent = n.fav ? 'Favorit ✓' : 'Favoriten';
    const th = $('msThumb'), c = th.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, th.width, th.height);
    if (n.thumb) { const im = new Image(); im.onload = () => c.drawImage(im, 0, 0, th.width, th.width * im.height / im.width); im.src = n.thumb; }
    m.hidden = false;
    const r = anchor.getBoundingClientRect();
    m.style.left = Math.max(8, window.innerWidth - m.offsetWidth - 12) + 'px';
    m.style.top = r.bottom + 10 + 'px';
    setTimeout(() => document.addEventListener('pointerdown', function close(e) {
      if (e.target.closest('#moreSheet') || e.target.closest('#btnMore')) return;
      m.hidden = true; document.removeEventListener('pointerdown', close, true);
    }, true), 0);
  }
  async function moreAction(k) {
    $('moreSheet').hidden = true;
    const n = currentNote();
    if (!n) return;
    if (k === 'export') openExport();
    if (k === 'rename') $('noteTitle').onclick();
    if (k === 'fav') { n.fav = !n.fav; await saveLibrary(); showStatus(n.fav ? 'Zu Favoriten hinzugefügt' : 'Aus Favoriten entfernt', 1500); }
    if (k === 'move') pickFolder(`„${n.title}“ verschieben nach`, n.folder, [], async (dest) => { n.folder = dest; await saveLibrary(); showStatus('Verschoben', 1500); });
    if (k === 'goto') gotoPagePrompt();
    if (k === 'template') openTemplate();
    if (k === 'stylus') openStylus();
    if (k === 'claude') $('btnClaude').click();
    if (k === 'hand') $('btnHand').click();
    if (k === 'settings') $('btnSettings').click();
    if (k === 'details') {
      const path = folderPath(n.folder).map((f) => f.name).join(' › ') || 'Startseite';
      alert(`${n.title}\n\nOrdner: ${path}\nSeiten: ${pageCount()}\nErstellt: ${new Date(n.created).toLocaleString('de-DE')}\nGeändert: ${new Date(n.updated || n.created).toLocaleString('de-DE')}${n.imported ? '\nAus Notewise übernommen' : ''}`);
    }
    if (k === 'delete') {
      if (!confirm(`„${n.title}“ in den Papierkorb legen?`)) return;
      await saveNow(); await trashNote(n); await saveLibrary(); state.noteId = null; showLibrary();
      showStatus(`„${n.title}“ liegt im Papierkorb`, 2500);
    }
  }

  // Schnell wechseln: Liste der Notizen links, zuletzt geöffnete zuerst
  function renderQuick() {
    const q = $('qpSearch').value.trim().toLowerCase();
    const list = liveNotes().filter((n) => !q || n.title.toLowerCase().includes(q)).sort((a, b) => (b.opened || 0) - (a.opened || 0));
    const box = $('qpList');
    box.innerHTML = '';
    for (const n of list.slice(0, 80)) {
      const b = document.createElement('button');
      b.className = 'qp-item' + (n.id === state.noteId ? ' on' : '');
      b.innerHTML = `<span class="qt">${n.thumb ? `<img alt="" loading="lazy" src="${n.thumb}">` : ''}</span><span class="qn"><span></span><small></small></span>`;
      b.querySelector('.qn span').textContent = n.title;
      b.querySelector('.qn small').textContent = folderPath(n.folder).map((f) => f.name).join(' › ') || fmtWhen(n.opened || n.updated);
      b.onclick = () => { toggleQuick(false); if (n.id !== state.noteId) openNote(n.id); };
      box.appendChild(b);
    }
  }
  function toggleQuick(show) {
    const on = show ?? $('quickPanel').hidden;
    $('quickPanel').hidden = !on;
    if (on) { $('qpSearch').value = ''; renderQuick(); }
  }

  // Vorlage (Papier) je Seite oder für die ganze Notiz
  const TPL_COLORS = ['#FFFFFF', '#FBF6E9', '#E9D7B5', '#E3EDF6', '#3A3B3E', '#111214'];
  const TPL_KINDS = [['plain', 'Blanko'], ['lined', 'Liniert'], ['grid', 'Kariert'], ['dots', 'Punktiert']];
  const defaultTpl = () => ({ kind: { plain: 'plain', lined: 'lined', grid: 'grid', nwgrid: 'grid' }[state.settings.paper] || 'grid', color: '#FFFFFF', density: 5, lineW: 5 });
  const tplOf = (n, p) => (n && ((n.templates && n.templates[p]) || n.template)) || null;
  let tplEdit = null, tplSize = { name: 'A4', landscape: false };
  // Format der ganzen Notiz ändern: Inhalte bleiben auf ihrer Seite an derselben Stelle (von oben gemessen)
  async function changePageSize(z) {
    const n = currentNote(), oldH = PAGE_H, newH = sizeHeight(z);
    n.size = { name: z.name, landscape: !!z.landscape };
    setPageSize(n.size);
    if (newH !== oldH) {
      // Seiten mit eigener Größe (aus Notewise) bleiben; nur die Standardseiten danach ändern sich
      const fixed = LAYOUT ? LAYOUT.top.length : 0, end = LAYOUT ? LAYOUT.end : 0;
      for (const st of page.strokes) {
        const b = st.bounds || Ink.strokeBounds(st);
        const dy = Math.max(0, Math.floor((b.y0 - end) / oldH)) * (newH - oldH) * (b.y0 >= end ? 1 : 0);
        if (dy) for (const q of st.pts) q[1] += dy;
        st.bounds = Ink.strokeBounds(st);
      }
      state.undo = []; state.redo = [];
    }
    page.scrollY = Math.min(page.scrollY, page.maxScroll());
    page.resize();
  }
  function openTemplate() {
    const n = currentNote();
    tplEdit = { ...(tplOf(n, curPage()) || defaultTpl()) };
    tplSize = { name: (n.size && n.size.name) || 'A4', landscape: !!(n.size && n.size.landscape) };
    renderTemplate();
    $('tplModal').hidden = false;
  }
  function renderTemplate() {
    const t = tplEdit;
    $('tplColors').innerHTML = TPL_COLORS.map((c) => `<button class="tc${c === t.color ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('');
    $('tplColors').querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { t.color = b.dataset.c; renderTemplate(); }; });
    $('tplSizes').innerHTML = Object.keys(PAGE_SIZES).map((k) => `<button class="${tplSize.name === k ? 'on' : ''}" data-z="${k}">${k}</button>`).join('');
    $('tplSizes').querySelectorAll('[data-z]').forEach((b) => { b.onclick = () => { tplSize.name = b.dataset.z; renderTemplate(); }; });
    $('tplOrient').querySelectorAll('[data-o]').forEach((b) => {
      b.classList.toggle('on', (b.dataset.o === 'quer') === tplSize.landscape);
      b.onclick = () => { tplSize.landscape = b.dataset.o === 'quer'; renderTemplate(); };
    });
    $('tplDensity').value = t.density; $('tplDensityV').textContent = t.density;
    $('tplLineW').value = t.lineW; $('tplLineWV').textContent = t.lineW;
    const box = $('tplKinds');
    box.innerHTML = '';
    for (const [k, l] of TPL_KINDS) {
      const d = document.createElement('button');
      d.className = 'tk' + (t.kind === k ? ' on' : '');
      d.innerHTML = `<canvas width="120" height="170"></canvas><span>${l}</span>`;
      const cv = d.querySelector('canvas'), c = cv.getContext('2d');
      drawTemplate(c, 120 / PAGE_W, 0, 0, 170, { ...t, kind: k }, -1);
      d.onclick = () => { t.kind = k; renderTemplate(); };
      box.appendChild(d);
    }
  }
  async function applyTemplate(all) {
    const n = currentNote();
    if (all) { n.template = { ...tplEdit }; delete n.templates; }
    else { n.templates = n.templates || {}; n.templates[curPage()] = { ...tplEdit }; }
    $('tplModal').hidden = true;
    const cur = n.size || { name: 'A4', landscape: false };
    if (cur.name !== tplSize.name || !!cur.landscape !== tplSize.landscape) await changePageSize(tplSize);
    n.updated = Date.now();
    await saveLibrary();
    await saveNow();
    page.render();
  }
  // eine Seite (ab Bildschirm-y top, s = Maßstab) mit Vorlage zeichnen; sx = waagerechter Versatz in Einheiten
  function drawTemplate(ctx, s, sx, top, hPx, t, p) {
    const PW = pW(p), PH = pH(p);
    const x0 = (pX(p) - sx) * s, w = PW * s;
    const y0 = top, y1 = top + PH * s;
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, Math.max(0, y0), w, Math.min(hPx, y1) - Math.max(0, y0)); ctx.clip();
    ctx.fillStyle = t.color; ctx.fillRect(x0, y0, w, PH * s);
    const dark = ['#3A3B3E', '#111214'].includes(t.color);
    const step = GRID * Math.pow(1.17, 5 - t.density) * 210 / PAGE_MM;
    const lw = Math.max(0.6, s * (0.35 + t.lineW * 0.16));
    ctx.strokeStyle = dark ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.16)';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = lw;
    const off = GRID_OFF % step;
    if (t.kind === 'lined' || t.kind === 'grid') {
      ctx.beginPath();
      for (let y = (t.kind === 'lined' ? TOP : off); y < PH; y += step) {
        const Y = y0 + y * s; if (Y < -2 || Y > hPx + 2) continue;
        ctx.moveTo(x0, Y); ctx.lineTo(x0 + w, Y);
      }
      if (t.kind === 'grid') for (let x = off; x <= PW; x += step) { ctx.moveTo(x0 + x * s, Math.max(0, y0)); ctx.lineTo(x0 + x * s, Math.min(hPx, y1)); }
      ctx.stroke();
    } else if (t.kind === 'dots') {
      const r = Math.max(0.8, lw * 1.1);
      for (let y = off; y < PH; y += step) {
        const Y = y0 + y * s; if (Y < -2 || Y > hPx + 2) continue;
        ctx.beginPath();
        for (let x = off; x <= PW; x += step) { ctx.moveTo(x0 + x * s + r, Y); ctx.arc(x0 + x * s, Y, r, 0, 7); }
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function openStylus() {
    document.querySelectorAll('#stylusModal input[name=finger]').forEach((r) => { r.checked = r.value === (state.settings.finger ? 'draw' : 'scroll'); });
    $('stHold').checked = state.settings.holdShape !== false;
    $('stScribble').checked = state.settings.scribbleErase !== false;
    renderPenBtns();
    $('stylusModal').hidden = false;
  }

  // ---- Stiftknöpfe (Xiaomi Smart Pen u. a.): Knopf 1 und Knopf 2 mit eigener Aktion ----
  const PEN_BTN_ACTS = [
    ['ball', 'Stift'], ['eraser', 'Radierer'], ['marker', 'Textmarker'], ['lasso', 'Lasso'],
    ['undo', 'Rückgängig'], ['redo', 'Wiederholen'], ['none', 'Nichts'],
  ];
  const PEN_BTN_TOOLS = ['ball', 'eraser', 'marker', 'lasso'];
  // Standard: Knopf 1 = Seitenknopf (meldet sich als rechte Maustaste), Knopf 2 = Radiererknopf
  function penBtns() {
    const st = state.settings;
    // Standard: Knopf 1 → Stift, Knopf 2 → Radierer (jeder Knopf wählt immer genau ein Werkzeug)
    if (!Array.isArray(st.penBtns)) {
      st.penBtns = [{ code: 'pointer:2', act: 'ball' }, { code: 'pointer:5', act: 'eraser' }];
      (st.penKeys || []).slice(0, 2).forEach((k, i) => { st.penBtns[i].code = k; });   // früher angelernte Tasten übernehmen
    }
    // alte Wechsel-Belegung (Stift ↔ …) auf feste Werkzeuge umstellen
    if (st.penBtns.some((b) => !PEN_BTN_ACTS.some(([v]) => v === b.act))) { st.penBtns[0].act = 'ball'; st.penBtns[1].act = 'eraser'; }
    return st.penBtns;
  }
  const penBtnAct = (code) => { const b = penBtns().find((q) => q.code === code); return b ? b.act : null; };
  const codeName = (code) => code === 'pointer:2' ? 'Seitenknopf' : code === 'pointer:5' ? 'Radiererknopf'
    : code.startsWith('pointer:') ? 'Stiftknopf ' + code.slice(8) : 'Taste ' + code.replace('key:', '');
  function renderPenBtns() {
    penBtns().forEach((b, i) => {
      const sel = $('stBtn' + i);
      sel.innerHTML = PEN_BTN_ACTS.map(([v, t]) => `<option value="${v}"${v === b.act ? ' selected' : ''}>${t}</option>`).join('');
      $('stBtnInfo' + i).textContent = 'Erkannt als: ' + codeName(b.code);
    });
  }
  let penBtnLast = 0, learnPenBtn = null;
  function penButton(code) {
    if (learnPenBtn) { learnPenBtn(code); return true; }
    const act = penBtnAct(code);
    if (!act || act === 'none' || $('library').hidden === false) return false;
    const now = performance.now();
    if (now - penBtnLast < 250) return true;   // manche Stifte melden einen Druck doppelt
    penBtnLast = now;
    const names = { eraser: 'Radierer', marker: 'Textmarker', lasso: 'Lasso', ball: 'Stift' };
    if (PEN_BTN_TOOLS.includes(act)) { if (state.tool !== act) setTool(act); }
    else if (act === 'undo') { $('btnUndo').click(); showStatus('Rückgängig', 700); return true; }
    else if (act === 'redo') { $('btnRedo').click(); showStatus('Wiederholt', 700); return true; }
    showStatus(names[state.tool] || 'Stift', 700);
    return true;
  }
  function startLearnPenBtn(i) {
    const info = $('stBtnInfo' + i);
    info.textContent = 'Jetzt Knopf ' + (i + 1) + ' am Stift drücken …';
    if (learnPenBtn) learnPenBtn.cancel();
    const finish = (code) => {
      learnPenBtn = null; clearTimeout(finish.t);
      window.removeEventListener('pointerdown', onPtr, true);
      if (!code) { info.textContent = 'Nichts erkannt. Der Knopf sendet nichts an den Browser.'; return; }
      const list = penBtns();
      const other = list[1 - i];
      if (other.code === code) other.code = list[i].code;   // Knöpfe getauscht
      list[i].code = code;
      saveSettings();
      renderPenBtns();
      $('stBtnInfo' + i).textContent = 'Erkannt als: ' + codeName(code) + '. Funktioniert jetzt.';
    };
    finish.cancel = () => { clearTimeout(finish.t); window.removeEventListener('pointerdown', onPtr, true); learnPenBtn = null; renderPenBtns(); };
    const onPtr = (e) => {
      if (e.pointerType === 'pen' && e.button > 0) { e.preventDefault(); e.stopPropagation(); finish('pointer:' + e.button); }
    };
    window.addEventListener('pointerdown', onPtr, true);
    learnPenBtn = finish;
    finish.t = setTimeout(() => finish(null), 10000);
  }
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && !learnPenBtn) return;
    const code = 'key:' + (e.code || e.key || e.keyCode);
    if (learnPenBtn) {
      if (['key:Escape'].includes(code)) return;
      e.preventDefault(); learnPenBtn(code); return;
    }
    if (penBtnAct(code) && penButton(code)) e.preventDefault();
  }, true);

  // ---------------- Rückgängig ----------------
  function pushAction(a) { state.undo.push(a); state.redo = []; scheduleSave(); }
  function applyAction(a, reverse) {
    if (page.sel) page.clearSelection();   // Auswahl passt nach Rückgängig/Wiederholen nicht mehr
    if (a.type === 'replace') {
      const use = new Map((reverse ? a.before : a.after).map((s) => [s.id, s]));
      page.strokes = page.strokes.map((s) => (use.has(s.id) ? { ...use.get(s.id), pts: use.get(s.id).pts.map((q) => q.slice()), bounds: Ink.strokeBounds(use.get(s.id)) } : s));
      page.render();
      scheduleSave();
      return;
    }
    if (a.type === 'swap') {
      const out = new Set((reverse ? a.added : a.removed).map((s) => s.id));
      page.strokes = page.strokes.filter((s) => !out.has(s.id));
      page.strokes.push(...(reverse ? a.removed : a.added));
      page.render();
      scheduleSave();
      return;
    }
    const add = (a.type === 'add') !== reverse;
    if (add) page.strokes.push(...a.strokes);
    else { const ids = new Set(a.strokes.map((s) => s.id)); page.strokes = page.strokes.filter((s) => !ids.has(s.id)); }
    page.render();
    scheduleSave();
  }

  // ---------------- Handschrift-Stil ----------------
  function activeSamples() {
    if (state.settings.style === 'own') {
      // Eigenes Modell: mit echten Zeilen aus den Trainingsdaten starten (gleicher Schreiber)
      if (engine.custom && engine.custom.primes.length) {
        return engine.custom.primes.map((p, i) => {
          const smp = Ink.presetSample(p, state.settings.lineSpacing);
          smp.id = 'custom-' + i + '-' + state.settings.lineSpacing;
          return smp;
        });
      }
      const own = state.samples.filter((s) => s.enabled !== false);
      if (own.length) return own;
    }
    const idx = state.settings.style === 'own' ? 9 : +state.settings.style;
    const ps = engine.presets[idx];
    const smp = Ink.presetSample(ps, state.settings.lineSpacing);
    smp.id = 'preset-' + idx + '-' + state.settings.lineSpacing;
    return [smp];
  }

  // Text in Zeilen umbrechen; Zeichenbreite aus der Schriftprobe geschätzt
  function layoutText(text, at, samples, right = rightEdge()) {
    const charW = samples.reduce((a, s) => a + (s.charW || 11), 0) / samples.length;
    // bis zum Zeilenende füllen (zu lange Zeilen staucht writeLines auf die verfügbare Breite)
    const maxChars = Math.max(6, Math.min(140, Math.floor((right - at.x) / (charW * 1.02))));
    const lines = [];
    for (const para of text.replace(/\r/g, '').split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) { lines.push(''); continue; }
      let cur = '';
      for (let w of words) {
        while (w.length > maxChars) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, maxChars)); w = w.slice(maxChars); }
        if (!w) continue;
        if (!cur) cur = w;
        else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
        else { lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
    }
    const out = [];
    let y = at.y;
    for (const t of lines) {
      out.push({ text: t, x: at.x, y });
      y = nextLineY(y);
    }
    return out;
  }

  // nächste Linie; reicht sie über den unteren Rand der Seite, die erste Linie der nächsten Seite
  function nextLineY(y) {
    const ny = y + state.settings.lineSpacing, p = pageOf(y);
    return ny > pTop(p + 1) - BOTTOM ? pTop(p + 1) + firstLine() : ny;
  }

  // Das Modell verliert bei langen Zeilen den Faden; daher in Stücke an Wortgrenzen teilen
  const MAX_SEGMENT = 22;
  // Ein Stück, das mit einem Großbuchstaben beginnt, bekommt diesen oft schief (Übergang vom vorigen
  // Stück); daher dann ein kleines Wort früher anfangen („in Geschichte …“ statt „Geschichte …“).
  function segments(text) {
    const out = [];
    let cur = '';
    for (const w of text.split(' ')) {
      if (cur && (cur + ' ' + w).length > MAX_SEGMENT) {
        const words = cur.split(' ');
        const last = words[words.length - 1];
        if (/^\p{Lu}/u.test(w) && words.length > 1 && !/^\p{Lu}/u.test(last) && (last + ' ' + w).length <= MAX_SEGMENT) {
          out.push(words.slice(0, -1).join(' '));
          cur = last + ' ' + w;
        } else { out.push(cur); cur = w; }
      } else cur = cur ? cur + ' ' + w : w;
    }
    if (cur) out.push(cur);
    return out;
  }

  async function writeLines(lines, samples, bias, ink, onLine, right = rightEdge(), check = false) {
    const jobs = lines.map((ln, i) => {
      if (!ln.text.trim()) return Promise.resolve(null);
      const sample = samples[(i + Math.floor(Math.random() * samples.length)) % samples.length];
      // ganze Zeile in Modell-Zeichen; Stücke daraus, damit die Zeichenindizes zu dots passen
      const mt = Ink.toModelText(ln.text);
      return engine.generate(mt.text, sample, bias, segments(mt.text), check).then((points) => {
        const res = Ink.pointsToStrokes(points, sample, mt.dots, { x: ln.x, y: ln.y }, Math.random, mt.text.length);
        const avail = right - ln.x;
        if (res.width > avail) {
          const f = avail / res.width;
          for (const s of res.strokes) for (const p of s.pts) p[0] = ln.x + (p[0] - ln.x) * f;
        }
        const strokes = res.strokes.map((s) => ({ id: uid(), pts: s.pts.map((p) => [+p[0].toFixed(2), +p[1].toFixed(2), +p[2].toFixed(2)]), color: ink.color, width: ink.width }));
        onLine(ln, strokes);
        return strokes;
      });
    });
    return (await Promise.all(jobs)).filter(Boolean).flat();
  }

  // ---------------- Buchstaben-Baukasten (Standard) ----------------
  let glyphsTried = false;
  async function loadGlyphs() {
    if (Glyphs.ready() || glyphsTried) return;
    glyphsTried = true;
    const data = await Store.get('glyphLib');
    if (data) try { Glyphs.use(data); } catch (e) { console.warn(e); }
  }
  async function useGlyphs() {
    if (state.settings.writer === 'ai') return false;
    await loadGlyphs();
    if (!Glyphs.ready()) showStatus('Keine Buchstaben-Datei geladen (Einstellungen), schreibe mit KI', 3500);
    else try { await Glyphs.loadSkeleton(); } catch (e) { console.warn('Ersatzschrift', e); }
    return Glyphs.ready();
  }

  // eigener Schreibdruck: Median der letzten 300 Striche dieser Notiz (mind. 50, sonst 0,5)
  function ownPressure() {
    const vals = [];
    for (let i = page.strokes.length - 1; i >= 0 && vals.length < 300; i--) {
      const s = page.strokes[i];
      if (s.type || !s.pts || s.pts.length < 2) continue;
      vals.push(s.pts.reduce((a, q) => a + (q[2] ?? 0.5), 0) / s.pts.length);
    }
    if (vals.length < 50) return 0.5;
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1];
  }

  const MAX_TEXT = 20000, MAX_PAGES = 40;
  // Text sofort aus eigenen Buchstaben setzen; gibt die neuen Striche zurück
  function glyphStrokes(text, at, right, ink, o = {}) {
    text = TextPrep.prepare(text);
    if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); showStatus(`Nur die ersten ${MAX_TEXT} Zeichen`, 3000); }
    const ls = state.settings.lineSpacing, lastPage = pageOf(at.y) + MAX_PAGES - 1;
    const xh = o.xh || Glyphs.xHeight(ls);
    const lines = Glyphs.layout(text, { x: at.x, y: at.y, right, lineSpacing: ls, xh, pressure: ownPressure(), next: o.next || nextLineY });
    const out = [];
    // gt = [Gruppe, Text, x, Grundlinie, x-Höhe, rechter Rand]: damit lässt sich der Text später antippen und ändern
    const gt = [uid(), text, +at.x.toFixed(2), +at.y.toFixed(2), +xh.toFixed(3), isFinite(right) && right < 1e5 ? +right.toFixed(1) : null];
    for (const ln of lines) {
      if (pageOf(ln.y) > lastPage) { showStatus(`Text nach ${MAX_PAGES} Seiten abgeschnitten`, 3000); break; }
      for (const pts of ln.strokes) {
        if (!pts.length) continue;
        const st = { id: uid(), pts: pts.map((p) => [+p[0].toFixed(2), +p[1].toFixed(2), +p[2].toFixed(2)]), color: ink.color, width: ink.width, gt };
        st.bounds = Ink.strokeBounds(st);
        out.push(st);
      }
    }
    return out;
  }
  // nach dem Setzen: neue Seiten kariert anlegen (ohne den Rückgängig-Verlauf zu leeren) und Ergebnis als Lasso-Auswahl zeigen
  function afterGlyphs(strokes) {
    const n = currentNote();
    const before = n.pages || 1, now = pageCount();
    if (now > before) {
      for (let i = before; i < now; i++) {
        const t = tplOf(n, i);
        if (!t || t.kind !== 'grid' || t.color !== '#FFFFFF') { n.templates = n.templates || {}; n.templates[i] = GRID_TPL(); }
      }
      // n.pages bleibt: die Seitenzahl folgt dem Inhalt, nach Rückgängig verschwinden die leeren Seiten wieder
    }
    if (!strokes.length) { page.render(); return; }
    setTool('lasso');
    page.sel = new Set(strokes.map((s) => s.id));
    page.render();
    const b = page.selBounds();
    if (b) selectionMenu(page.toClient(b.x0, b.y1));
  }

  async function writeText(text, at) {
    if (await useGlyphs()) {
      const t0 = performance.now();
      const all = glyphStrokes(text, at, rightEdge(), { color: state.color, width: state.width });
      page.marker = null;
      page.strokes.push(...all);
      if (all.length) pushAction({ type: 'add', strokes: all });
      afterGlyphs(all);
      showStatus(`Fertig (${Math.max(1, Math.round(performance.now() - t0))} ms)`, 1500);
      return;
    }
    const bias = +$('bias').value;
    await withEngine();
    const check = state.settings.check && await loadOCR();
    const samples = activeSamples();
    const lines = layoutText(text, at, samples);
    page.ghosts = lines.filter((l) => l.text).map((l) => ({ ...l }));
    page.marker = null;
    page.render();
    const t0 = performance.now();
    let done = 0;
    const total = page.ghosts.length;
    showStatus(`KI schreibt … 0/${total} Zeilen`);
    try {
      const all = await writeLines(lines, samples, bias, { color: state.color, width: state.width }, (ln, strokes) => {
        page.ghosts = page.ghosts.filter((g) => !(g.y === ln.y && g.x === ln.x));
        strokes.forEach((s) => { s.bounds = Ink.strokeBounds(s); });
        page.strokes.push(...strokes);
        page.render();
        done++;
        showStatus(`KI schreibt … ${done}/${total} Zeilen`);
      }, rightEdge(), check);
      if (all.length) pushAction({ type: 'add', strokes: all });
      showStatus(`Fertig (${((performance.now() - t0) / 1000).toFixed(1)} s)`, 2000);
    } catch (e) {
      console.error(e);
      page.ghosts = [];
      page.render();
      showStatus('Fehler: ' + e.message, 5000);
    }
  }

  // Textfelder in Handschrift umwandeln (ein Schritt zum Rückgängigmachen)
  let handBusy = false;
  async function textToHand(items) {
    if (!items.length || handBusy) return;
    handBusy = true;
    if (await useGlyphs()) {
      const removed = [], added = [];
      for (const it of items) {
        const x = it.pts[0][0], right = Math.min(PAGE_W - 10, Math.max(it.pts[1][0], x + 260));
        const st = glyphStrokes(it.text, { x, y: it.pts[0][1] + it.width * 1.1 }, right, { color: it.color, width: state.pens.ball.width });
        page.strokes = page.strokes.filter((q) => q !== it);
        page.strokes.push(...st);
        removed.push(it); added.push(...st);
      }
      pushAction({ type: 'swap', removed, added });
      afterGlyphs(added);
      scheduleSave();
      showStatus('In Handschrift umgewandelt', 1500);
      handBusy = false;
      return;
    }
    try {
      await withEngine();
      const check = state.settings.check && await loadOCR();
      const bias = +$('bias').value, samples = activeSamples();
      const removed = [], added = [];
      for (const it of items) {
        const x = it.pts[0][0], right = Math.min(PAGE_W - 10, Math.max(it.pts[1][0], x + 260));
        const lines = layoutText(it.text, { x, y: it.pts[0][1] + it.width * 1.1 }, samples, right);
        page.ghosts = lines.filter((l) => l.text).map((l) => ({ ...l }));
        it.hidden = true; page.render();
        let done = 0;
        showStatus(`KI schreibt … 0/${page.ghosts.length} Zeilen`);
        const strokes = await writeLines(lines, samples, bias, { color: it.color, width: state.pens.ball.width }, (ln, st) => {
          page.ghosts = page.ghosts.filter((g) => !(g.y === ln.y && g.x === ln.x));
          st.forEach((q) => { q.bounds = Ink.strokeBounds(q); });
          page.strokes.push(...st);
          page.render();
          showStatus(`KI schreibt … ${++done} Zeilen`);
        }, right, check);
        delete it.hidden;
        page.strokes = page.strokes.filter((q) => q !== it);
        removed.push(it); added.push(...strokes);
      }
      page.ghosts = [];
      pushAction({ type: 'swap', removed, added });
      page.render();
      showStatus('In Handschrift umgewandelt', 1800);
    } catch (e) {
      console.error(e);
      items.forEach((it) => { delete it.hidden; });
      page.ghosts = []; page.render();
      showStatus('Fehler: ' + e.message, 5000);
    } finally { handBusy = false; }
  }

  async function withEngine() {
    if (!engine.presets) showStatus('KI wird geladen …');
    await engine.init();
  }

  // Texterkennung für „Gründlich prüfen“ (beim ersten Mal ca. 65 MB, danach aus dem Cache)
  async function loadOCR() {
    showStatus('Texterkennung wird geladen …');
    try {
      await OCR.load();
      return true;
    } catch (e) {
      console.warn('Texterkennung nicht verfügbar', e);
      showStatus('Texterkennung nicht verfügbar, schreibe ohne Prüfung', 3000);
      return false;
    }
  }

  // ---------------- Text-Werkzeug ----------------
  function snapToLine(p) {
    const ls = state.settings.lineSpacing, pg = pageOf(p[1]), top = firstLine();
    const maxK = Math.floor((pH(pg) - BOTTOM - top) / ls);
    const k = Math.min(maxK, Math.max(0, Math.round((p[1] - pTop(pg) - top) / ls + 0.35)));
    return { x: Math.min(Math.max(p[0], leftEdge()), rightEdge() - 120), y: pTop(pg) + top + k * ls };
  }

  function openTextPanel(p) {
    page.marker = snapToLine(p);
    page.render();
    $('textPanel').hidden = false;
    if (pendingHandText != null) { $('textInput').value = pendingHandText; pendingHandText = null; }
    $('textInput').focus();
    updateTextWarn();
  }
  function closeTextPanel() {
    $('textPanel').hidden = true;
    page.marker = null;
    page.render();
  }
  function updateTextWarn() {
    const glyphMode = state.settings.writer !== 'ai' && Glyphs.ready();
    $('bias').parentElement.hidden = glyphMode;          // „Sorgfalt“ gibt es nur bei der KI
    if (glyphMode) { $('textWarn').textContent = ''; return; }
    const t = $('textInput').value;
    const r = Ink.toModelText(t);
    const notes = [];
    if (r.unknown.length) notes.push('nicht unterstützt: ' + r.unknown.join(' '));
    if (/[QXZ]/.test(t)) notes.push('Q/X/Z werden klein geschrieben');
    if (/ß/.test(t)) notes.push('ß wird als „ss“ geschrieben');
    if (state.settings.style === 'own' && !state.samples.length) notes.push('Noch keine eigene Schriftprobe – es wird eine Vorlage benutzt');
    $('textWarn').textContent = notes.join(' · ');
  }

  // ---------------- Schriftproben ----------------
  let sentenceIdx = 0;
  function nextSentence() {
    const used = new Set(state.samples.map((s) => s.text));
    for (let i = 0; i < SAMPLE_SENTENCES.length; i++) {
      sentenceIdx = (sentenceIdx + 1) % SAMPLE_SENTENCES.length;
      if (!used.has(SAMPLE_SENTENCES[sentenceIdx])) break;
    }
    $('sampleText').value = SAMPLE_SENTENCES[sentenceIdx];
  }

  async function saveSample() {
    const text = Ink.toModelText($('sampleText').value.trim()).text.trim();
    const strokes = pad.strokes.map((s) => s.pts.map((p) => [p[0], p[1]]));
    if (!text) { alert('Bitte eintragen, welchen Text du geschrieben hast.'); return; }
    if (strokes.length < 3) { alert('Bitte den Satz zuerst auf die Linie schreiben.'); return; }
    const prep = Ink.prepareSample(strokes, text, PAD_LINE);
    const smp = { id: 'own-' + uid(), enabled: true, raw: pad.strokes.map((s) => ({ pts: s.pts })), ...prep };
    state.samples.push(smp);
    await Store.set('samples', state.samples);
    pad.strokes = [];
    pad.render();
    nextSentence();
    renderSamples();
  }

  function renderSamples() {
    const box = $('sampleList');
    box.innerHTML = '';
    $('sampleCount').textContent = `(${state.samples.length}${state.samples.length < 3 ? ' – empfohlen: 3 bis 5' : ''})`;
    if (!state.samples.length) { box.innerHTML = '<p class="empty">Noch keine Proben. Schreib oben den ersten Satz.</p>'; return; }
    for (const smp of state.samples) {
      const div = document.createElement('div');
      div.className = 'sample' + (smp.enabled === false ? ' off' : '');
      const cv = document.createElement('canvas');
      div.appendChild(cv);
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.innerHTML = `<span></span><span><button data-a="tog" title="Verwenden an/aus">${smp.enabled === false ? '☐' : '☑'}</button><button data-a="del" title="Löschen">🗑</button></span>`;
      meta.querySelector('span').textContent = smp.text;
      div.appendChild(meta);
      meta.onclick = async (e) => {
        const a = e.target.dataset.a;
        if (a === 'del') { if (!confirm('Diese Probe löschen?')) return; state.samples = state.samples.filter((s) => s !== smp); }
        else if (a === 'tog') smp.enabled = smp.enabled === false;
        else return;
        await Store.set('samples', state.samples);
        renderSamples();
      };
      box.appendChild(div);
      requestAnimationFrame(() => drawThumb(cv, smp.raw));
    }
  }

  function drawThumb(cv, raw) {
    const dpr = window.devicePixelRatio || 1;
    cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr;
    const ctx = cv.getContext('2d');
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    raw.forEach((s) => { const b = Ink.strokeBounds(s); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); });
    const sc = Math.min(cv.width / (x1 - x0 + 10), cv.height / (y1 - y0 + 10));
    ctx.setTransform(sc, 0, 0, sc, -x0 * sc + 5 * sc, -y0 * sc + 5 * sc);
    raw.forEach((s) => Ink.drawStroke(ctx, { pts: s.pts, width: 2, color: '#1b2a4a' }));
  }

  async function runTest() {
    const btn = $('testGo');
    btn.disabled = true;
    const cv = $('testCanvas');
    try {
      await withEngine();
      const samples = activeSamples();
      const ls = state.settings.lineSpacing;
      const lines = layoutText($('testText').value, { x: 20, y: TOP }, samples, PAGE_W - 20);
      const H = TOP + (lines.length - 1) * ls + 40;
      const dpr = window.devicePixelRatio || 1;
      const zoom = cv.clientWidth / PAGE_W;
      cv.style.height = H * zoom + 'px';
      cv.width = cv.clientWidth * dpr; cv.height = H * zoom * dpr;
      const ctx = cv.getContext('2d');
      const s = zoom * dpr;
      drawPaper(ctx, s, 0, 0, cv.width, cv.height, 0, { paper: 'lined', lineSpacing: ls, single: null, noBreaks: true });
      ctx.fillStyle = '#7a7466'; ctx.font = `${13 * dpr}px system-ui`;
      ctx.fillText('KI schreibt …', 10 * dpr, 20 * dpr);
      ctx.setTransform(s, 0, 0, s, 0, 0);
      const t0 = performance.now();
      await writeLines(lines, samples, +$('bias').value, { color: state.color, width: state.width }, (ln, strokes) => {
        strokes.forEach((st) => Ink.drawStroke(ctx, st, 1));
      }, PAGE_W - 20);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#fffdf7'; ctx.fillRect(0, 0, 300 * dpr, 28 * dpr);
      ctx.fillStyle = '#7a7466';
      ctx.fillText(`${((performance.now() - t0) / 1000).toFixed(1)} s · Stil: ${state.settings.style === 'own' && state.samples.length ? 'deine Handschrift' : 'Vorlage'}`, 10 * dpr, 20 * dpr);
    } catch (e) {
      console.error(e);
      alert('Fehler: ' + e.message);
    }
    btn.disabled = false;
  }

  // ---------------- Export ----------------
  async function exportPNG() {
    if (!page.strokes.length) { showStatus('Die Notiz ist leer', 1500); return; }
    let y1 = 0;
    page.strokes.forEach((s) => { y1 = Math.max(y1, (s.bounds || Ink.strokeBounds(s)).y1); });
    const H = Math.ceil(y1 + 60), sc = 2;
    const cv = document.createElement('canvas');
    cv.width = PAGE_W * sc; cv.height = H * sc;
    const ctx = cv.getContext('2d');
    drawPaper(ctx, sc, 0, 0, cv.width, cv.height, 0, { paper: state.settings.paper, lineSpacing: state.settings.lineSpacing });
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    page.strokes.forEach((s) => Ink.drawStroke(ctx, s, 1));
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const n = state.notes.find((x) => x.id === state.noteId);
    const name = ((n && n.title) || 'Notiz').replace(/[^\wäöüÄÖÜß -]/g, '') + '.png';
    await shareFile(new File([blob], name, { type: 'image/png' }));
  }

  // Notewise: Seite 3508 × 4960 Einheiten (A4); die App-Seite ist PAGE_W breit, also gleicher Maßstab für
  // x und y. Damit ist die Schrift so groß wie eigene Notewise-Schrift. Lange Notizen → mehrere Seiten.
  const NW_W = 3508, NW_H = 4960;
  async function exportNotewise(only) {
    if (!page.strokes.length) { showStatus('Die Notiz ist leer', 1500); return; }
    const k = NW_W / PAGE_W;
    const pages = [];
    const keep = only ? new Set(only) : null;
    for (const s of page.strokes) {
      if (s.type) continue;   // Textfelder und Bilder kennt der Notewise-Export (noch) nicht
      // Seite nach der Mitte des Strichs (eigene Striche können über einen Seitenwechsel reichen)
      const bb = s.bounds || Ink.strokeBounds(s);
      let i = pageOf((bb.y0 + bb.y1) / 2);
      if (keep && !keep.has(i)) continue;
      const shift = keep ? i - [...keep].sort((a, b) => a - b).indexOf(i) : 0;   // ausgewählte Seiten lückenlos
      const ox = pX(i), oy = pTop(i);
      if (shift) { i -= shift; }
      while (pages.length <= i) pages.push([]);
      const width = Math.max(1, Math.round((s.width || 2.1) * k * 0.7));
      pages[i].push({
        pts: s.pts.map((p) => [(p[0] - ox) * k, (p[1] - oy) * k, p[2] ?? 0.7]),
        color: s.color || '#000000',
        widths: (p) => +(width * (0.7 + 0.45 * p[2])).toFixed(2),
      });
    }
    const n = state.notes.find((x) => x.id === state.noteId);
    const title = (n && n.title) || 'Notiz';
    const blob = Notewise.build(title, pages.map((p) => p));
    await shareFile(new File([blob], title.replace(/[^\wäöüÄÖÜß .-]/g, '') + '.notewise', { type: 'application/octet-stream' }));
  }

  // ---- Exportieren wie in Notewise: ganze Notiz oder bestimmte Seiten, als PDF, Bild oder Notewise ----
  const exp = { mode: 'all', pages: new Set(), as: 'pdf' };
  function openExport(only) {
    const n = currentNote();
    if (!n) return;
    exp.mode = only ? 'some' : 'all';
    exp.pages = new Set(only || []);
    if (!only && exp.as === 'png' && pageCount() > 1) exp.as = 'pdf';
    $('expTitle').textContent = n.title;
    $('expCount').textContent = `${pageCount()} Seite${pageCount() === 1 ? '' : 'n'}`;
    renderExport();
    $('exportModal').hidden = false;
  }
  function parseRange(t, max) {
    const out = new Set();
    for (const part of t.split(/[,;\s]+/)) {
      const m = part.match(/^(\d+)(?:-(\d+))?$/);
      if (!m) continue;
      const a = +m[1], b = m[2] ? +m[2] : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= max) out.add(i - 1);
    }
    return out;
  }
  function rangeText(set) {
    const l = [...set].sort((a, b) => a - b), parts = [];
    for (let i = 0; i < l.length; i++) {
      let j = i; while (j + 1 < l.length && l[j + 1] === l[j] + 1) j++;
      parts.push(j > i ? `${l[i] + 1}-${l[j] + 1}` : `${l[i] + 1}`); i = j;
    }
    return parts.join(', ');
  }
  let expIO = null;
  function renderExport() {
    const some = exp.mode === 'some', n = pageCount();
    document.querySelectorAll('#expMode button').forEach((b) => b.classList.toggle('on', b.dataset.m === exp.mode));
    $('expSome').hidden = !some;
    $('expAsPng').hidden = !some;
    if (!some && exp.as === 'png') exp.as = 'pdf';
    document.querySelectorAll('#expAs button').forEach((b) => b.classList.toggle('on', b.dataset.as === exp.as));
    if (some) {
      const strip = $('expStrip');
      if (strip.dataset.n !== String(n) || strip.dataset.note !== state.noteId) {
        strip.innerHTML = '';
        strip.dataset.n = n; strip.dataset.note = state.noteId;
        if (expIO) expIO.disconnect();
        expIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { smallThumb(e.target.querySelector('canvas'), +e.target.dataset.page, 70); expIO.unobserve(e.target); } }, { root: strip, rootMargin: '200px' });
        for (let i = 0; i < n; i++) {
          const d = document.createElement('div');
          d.className = 'ething'; d.dataset.page = i;
          d.innerHTML = `<canvas></canvas><span class="tick"></span><small>${i + 1}</small>`;
          d.onclick = () => { exp.pages.has(i) ? exp.pages.delete(i) : exp.pages.add(i); renderExport(); };
          strip.appendChild(d); expIO.observe(d);
        }
        const a = strip.children[[...exp.pages][0] ?? curPage()];
        if (a) setTimeout(() => a.scrollIntoView({ inline: 'center', block: 'nearest' }), 0);
      }
      [...strip.children].forEach((d, i) => d.classList.toggle('picked', exp.pages.has(i)));
      if (document.activeElement !== $('expRange')) $('expRange').value = rangeText(exp.pages);
      $('expAll').checked = exp.pages.size === n;
    }
    $('expGo').disabled = some && !exp.pages.size;
  }

  // eine Seite als großes Bild (Papier, Hintergrund in voller Auflösung, Striche)
  async function pageCanvas(i, px) {
    const n = currentNote(), dpr = window.devicePixelRatio || 1;
    const b = (n.backgrounds || []).find((x) => x.page === i);
    let img = null;
    if (b) { const blob = await Store.get(`bg:${n.id}:${i}`); if (blob) img = await createImageBitmap(blob); }
    const cv = document.createElement('canvas');
    for (const it of page.strokes) if (it.type === 'image' && !imgCache.has(it.key) && pageOf(it.bounds.y0) === i) {
      const bl = await Store.get('img:' + it.key); if (bl) imgCache.set(it.key, await createImageBitmap(bl));
    }
    drawPageThumb(cv, page.strokes, i, px / dpr, img && { img, rect: b.rect });
    if (img) img.close();
    return cv;
  }
  // kleines PDF aus JPEG-Seiten (A4)
  function buildPdf(pages) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (id, body, stream) => {
      offs[id] = len;
      put(`${id} 0 obj\n${body}\n`);
      if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
      put('endobj\n');
    };
    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const N = pages.length, kids = pages.map((_, k) => `${3 + k * 3} 0 R`).join(' ');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${N} >>`);
    pages.forEach((p, k) => {
      const id = 3 + k * 3, W = +(PAGE_MM / 25.4 * 72 * (p.uw || PAGE_W) / PAGE_W).toFixed(2), H = +(W * (p.uh || PAGE_H) / (p.uw || PAGE_W)).toFixed(2);
      const content = enc.encode(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`);
      obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
      obj(id + 1, `<< /Length ${content.length} >>`, content);
      obj(id + 2, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>`, p.bytes);
    });
    const xref = len, total = 3 + N * 3;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let id = 1; id < total; id++) x += String(offs[id]).padStart(10, '0') + ' 00000 n \n';
    put(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  async function runExport() {
    const n = currentNote();
    const list = exp.mode === 'all' ? [...Array(pageCount()).keys()] : [...exp.pages].sort((a, b) => a - b);
    if (!list.length) return;
    $('exportModal').hidden = true;
    await saveNow();
    const base = n.title.replace(/[^\wäöüÄÖÜß .-]/g, '') || 'Notiz';
    try {
      if (exp.as === 'nw') return await exportNotewise(exp.mode === 'all' ? null : list);
      if (exp.as === 'png') {
        for (const [k, i] of list.entries()) {
          showStatus(`Bild ${k + 1}/${list.length} …`);
          const cv = await pageCanvas(i, 1654);
          const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
          await shareFile(new File([blob], `${base} - Seite ${i + 1}.png`, { type: 'image/png' }));
        }
        showStatus('Exportiert', 1500);
        return;
      }
      const pages = [];
      for (const [k, i] of list.entries()) {
        showStatus(`PDF: Seite ${k + 1}/${list.length} …`);
        const cv = await pageCanvas(i, 1654);
        const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
        pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: cv.width, h: cv.height, uw: pW(i), uh: pH(i) });
        cv.width = cv.height = 0;
      }
      showStatus('PDF fertig', 1500);
      await shareFile(new File([buildPdf(pages)], base + '.pdf', { type: 'application/pdf' }));
    } catch (e) { console.error(e); showStatus('Export fehlgeschlagen: ' + e.message, 5000); }
  }

  async function shareFile(file) {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------------- Einstellungen ----------------
  function fillStyleSelect() {
    const sel = $('setStyle');
    sel.innerHTML = '<option value="own">Meine Handschrift</option>' +
      Array.from({ length: 13 }, (_, i) => `<option value="${i}">Vorlage ${i + 1}</option>`).join('');
    sel.value = state.settings.style;
  }
  // ---------------- Suche in der Handschrift ----------------
  // Jede Seite (Hintergrund + Striche) wird als Bild gerendert und über Google Drive in Text umgewandelt.
  // Gespeichert je Notiz unter 'ocr:<id>' = { pages: { seite: { sig, text } } }; sig erkennt geänderte Seiten.
  let textIdx = null, indexing = false, indexInfo = '';
  async function loadTextIndex() {
    if (textIdx) return textIdx;
    const ids = state.notes.map((n) => n.id);
    const vals = await Store.getMany(ids.map((id) => 'ocr:' + id));
    textIdx = new Map();
    ids.forEach((id, i) => { if (vals[i]) textIdx.set(id, vals[i]); });
    return textIdx;
  }
  const fold = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
  function hashStr(t) { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  // Seitenlage einer beliebigen Notiz (ohne sie zu öffnen), wie setPageLayout/pTop
  function noteGeo(n) {
    const PH = sizeHeight(n.size), sizes = n.sizes || [], tops = [];
    let y = 0;
    for (const [, h] of sizes) { tops.push(y); y += h; }
    const w = (p) => (p < sizes.length ? sizes[p][0] : PAGE_W), h = (p) => (p < sizes.length ? sizes[p][1] : PH);
    const top = (p) => (sizes.length ? (p < sizes.length ? tops[p] : y + (p - sizes.length) * PH) : p * PH);
    return { w, h, top, x: (p) => (PAGE_W - w(p)) / 2 };
  }
  async function renderNotePageJpeg(n, p, strokes, bg) {
    const geo = noteGeo(n), w = geo.w(p), h = geo.h(p), x0 = geo.x(p), y0 = geo.top(p);
    const k = Math.min(2.5, 2000 / Math.max(w, h));
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    const c = cv.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    c.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    if (bg) {
      const blob = await Store.get(`bg:${n.id}:${p}`);
      if (blob) { const bmp = await createImageBitmap(blob); c.drawImage(bmp, bg.rect[0], y0 + bg.rect[1], bg.rect[2], bg.rect[3]); if (bmp.close) bmp.close(); }
    }
    for (const st of strokes) {
      if (st.hidden || st.type === 'audio') continue;
      try { if (!st.bounds) st.bounds = Ink.strokeBounds(st); Ink.drawStroke(c, st, 1); } catch (e) { /* einzelne Objekte (z. B. Bilder) dürfen fehlen */ }
    }
    const out = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    cv.width = cv.height = 0;
    return out;
  }
  // liest neue und geänderte Seiten ein, solange die Google-Anmeldung gilt (läuft nach jeder Sicherung)
  // Hausaufgaben in der Notiz: Rahmen um die Stelle (oder Schild oben rechts auf der Seite), rot = offen, grün = erledigt
  function drawHomeworkMarks(c, top, bottom) {
    const n = currentNote();
    if (!n || typeof Schule === 'undefined') return;
    const ls = state.settings.lineSpacing;
    for (const m of Schule.marksFor(n.id)) {
      const col = m.done ? '#2e9d5b' : '#d9534f';
      let x, y;
      if (m.rect) {
        const [x0, y0, x1, y1] = m.rect, pad = ls * 0.25;
        if (y1 + pad < top || y0 - pad > bottom) continue;
        c.strokeStyle = col; c.lineWidth = 2.2; c.setLineDash([7, 5]);
        c.beginPath(); c.roundRect(x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad, 8); c.stroke(); c.setLineDash([]);
        x = x0 - pad; y = y0 - pad - ls * 0.62;
      } else {
        const p = m.seite || 0;
        x = pX(p) + pW(p) - ls * 3.4; y = pTop(p) + ls * 0.35;
        if (y > bottom || y + ls < top) continue;
      }
      const fs = ls * 0.4, label = m.done ? 'HA ✓' : 'HA';
      c.font = `bold ${fs}px system-ui, sans-serif`;
      const w = c.measureText(label).width + fs * 1.9, hgt = fs * 1.5;
      c.fillStyle = col; c.beginPath(); c.roundRect(x, y, w, hgt, hgt / 2); c.fill();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(x + fs * 0.75, y + hgt / 2, fs * 0.28, 0, Math.PI * 2); c.fill();
      c.fillText(label, x + fs * 1.35, y + hgt * 0.72);
    }
  }
  // Hausaufgaben in eingelesenem Text finden: Zeilen wie „HA: S. 56 Nr. 4“, „Hausaufgabe – AB fertig bis Freitag“
  const HA_RX = /^\s*(?:h\s?a|hü|hausaufgaben?|hausi)\s*(?:[:\-–=>.)]|bis\b)\s*(.*)$|^\s*hausaufgaben?\b\s*(.*)$/i;
  async function detectHomework(n, p, text) {
    if (typeof Schule === 'undefined' || !text) return;
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const seen = new Set((await Store.get('haErkannt')) || []);
    let added = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = HA_RX.exec(lines[i]);
      if (!m) continue;
      let t = (m[1] ?? m[2] ?? '').trim();
      if (t.length < 3 && lines[i + 1]) t = lines[i + 1];
      if (/^bis\b/i.test(lines[i].replace(/^\s*\S+\s*/, ''))) t = 'bis ' + t;
      if (t.length < 3) continue;
      const key = hashStr(n.id + ':' + fold(t).replace(/[^a-z0-9]/g, ''));
      if (seen.has(key)) continue;
      seen.add(key);
      await Schule.addDetected({ text: t, noteId: n.id, page: +p, words: [n.title, ...folderPath(n.folder).map((f) => f.name)] });
      added++;
    }
    if (added) { await Store.set('haErkannt', [...seen].slice(-500)); showStatus(`Hausaufgabe in „${n.title}“ erkannt und eingetragen`, 4000); }
  }
  // Klausurenplan: wird in einer Notiz mit „Klausur“ im Titel/Ordner mit dem Textmarker markiert, liest die App
  // die Seite 15 s nach dem letzten Strich ein und trägt die markierten Klausuren in den Kalender ein
  let examTimer = null, examPage = -1;
  function examMarkerStroke(s) {
    if (state.tool !== 'marker' && !(s && s.alpha)) return;
    const n = currentNote();
    if (!n || !/klausur|arbeit|prüfung|test/i.test([n.title, ...folderPath(n.folder).map((f) => f.name)].join(' '))) return;
    const b = s.bounds || Ink.strokeBounds(s);
    examPage = Math.max(0, pageOf((b.y0 + b.y1) / 2));
    clearTimeout(examTimer);
    showStatus('Klausurenplan: Markierung erkannt – wird gleich eingelesen …', 2500);
    examTimer = setTimeout(async () => {
      const cur = currentNote();
      if (!cur || cur.id !== n.id) return;
      const p = examPage, x0 = pX(p), y0 = pTop(p), x1 = pX(p) + pW(p), y1 = pTop(p) + pH(p);
      const area = await lassoImage([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      if (area) Schule.recognizeExams({ image: area.jpeg, noteId: n.id, page: p, auto: true, words: [n.title, ...folderPath(n.folder).map((f) => f.name)] });
    }, 15000);
  }
  async function indexHandwriting(maxMin = 50) {
    if (indexing || !Backup.hasToken || !Backup.hasToken()) return;
    indexing = true;
    const t0 = Date.now();
    let done = 0, total = 0, fresh = 0, err = null;
    try {
      const idx = await loadTextIndex();
      const todo = [];
      for (const n of liveNotes()) {
        const head = await Store.get('note:' + n.id);
        const sp = head && head.v === 2 ? head.pages : [];
        const pages = [...new Set([...sp, ...(n.backgrounds || []).map((b) => b.page)])].sort((a, b) => a - b);
        for (const p of pages) todo.push({ n, p, hasStrokes: sp.includes(p) });
      }
      total = todo.length;
      for (const t of todo) {
        if (Date.now() - t0 > maxMin * 60000 || !Backup.hasToken()) break;
        const strokes = t.hasStrokes ? (await Store.get(`notep:${t.n.id}:${t.p}`)) || [] : [];
        const bg = (t.n.backgrounds || []).find((b) => b.page === t.p);
        const sig = hashStr(strokes.length + ':' + strokes.map((s) => s.id).join(',') + ':' + (bg ? bg.rect.join(',') : ''));
        const cur = idx.get(t.n.id) || { pages: {} };
        if (cur.pages[t.p] && cur.pages[t.p].sig === sig) { fresh++; continue; }
        if (!strokes.length && !bg) { fresh++; continue; }
        if (done % 5 === 0) showStatus(`Suche: Seiten werden eingelesen (${fresh + done + 1} von ${total}) …`, 4000);
        const blob = await renderNotePageJpeg(t.n, t.p, strokes, bg);
        const text = await Backup.ocrImage(blob, `lesen-${t.n.id}-${t.p}.jpg`);
        cur.pages[t.p] = { sig, text: text.replace(/﻿/g, '').replace(/\r/g, '').trim() };
        idx.set(t.n.id, cur);
        await Store.set('ocr:' + t.n.id, cur);
        try { await detectHomework(t.n, t.p, cur.pages[t.p].text); } catch (e) { console.warn('HA erkennen', e); }
        done++;
      }
    } catch (e) { err = e; console.warn('Einlesen für die Suche', e); }
    finally {
      indexing = false;
      indexInfo = total ? `Durchsuchbar: ${Math.min(total, fresh + done)} von ${total} Seiten` : '';
      if (done || err) showStatus(err ? 'Suche: Einlesen unterbrochen (' + err.message + ')' : `Suche: ${done} Seiten eingelesen`, 3000);
      if (!$('settingsModal') || !$('settingsModal').hidden) renderBackupInfo();
    }
  }
  // Treffer im eingelesenen Text: Notiz, Seite, Ausschnitt mit Markierung
  function renderTextHits(grid, q) {
    if (!textIdx) { loadTextIndex().then(() => { if (lib.search.trim().toLowerCase() === q) renderLibrary(); }); return; }
    const fq = fold(q), hits = [];
    for (const n of liveNotes()) {
      const e = textIdx.get(n.id);
      if (!e) continue;
      for (const [p, v] of Object.entries(e.pages)) {
        const ft = fold(v.text || '');
        const i = ft.indexOf(fq);
        if (i < 0) continue;
        // fold() ändert die Länge nur bei ß → ss; für den Ausschnitt reicht die ungefähre Stelle
        const raw = v.text.replace(/\s+/g, ' '), j = Math.max(0, Math.min(raw.length, i));
        hits.push({ n, p: +p, before: raw.slice(Math.max(0, j - 40), j), match: raw.slice(j, j + q.length), after: raw.slice(j + q.length, j + q.length + 60) });
        if (hits.length >= 80) break;
      }
    }
    const box = document.createElement('div');
    box.className = 'text-hits';
    box.innerHTML = `<h3>In deiner Handschrift ${hits.length ? `(${hits.length}${hits.length >= 80 ? '+' : ''})` : ''}</h3>`;
    if (!hits.length) {
      const p = document.createElement('p'); p.className = 'hint small';
      p.textContent = textIdx.size ? 'Keine Treffer in den eingelesenen Seiten.' : 'Noch keine Seiten eingelesen. Das passiert automatisch nach der nächsten Google-Drive-Sicherung (Einstellungen → Jetzt sichern).';
      box.appendChild(p);
    }
    for (const h of hits) {
      const row = document.createElement('button');
      row.className = 'text-hit';
      row.innerHTML = '<b></b> <span class="pg"></span><div class="snip"><span></span><mark></mark><span></span></div>';
      row.querySelector('b').textContent = h.n.title || 'Notiz';
      row.querySelector('.pg').textContent = 'Seite ' + (h.p + 1);
      const sp = row.querySelectorAll('.snip > *');
      sp[0].textContent = (h.before.length >= 40 ? '…' : '') + h.before; sp[1].textContent = h.match; sp[2].textContent = h.after + '…';
      row.onclick = async () => { await openNote(h.n.id); goToPage(h.p); };
      box.appendChild(row);
    }
    grid.appendChild(box);
  }

  function renderBackupInfo() {
    const b = Backup.state();
    $('bkAuto').checked = b.auto !== false;
    $('bkClient').value = b.clientId || '';
    const ready = Backup.hasClient();
    $('bkNow').disabled = $('bkRestore').disabled = !ready;
    $('bkInfo').textContent = (!ready ? 'Noch nicht eingerichtet: Es fehlt die Google-Client-ID (unten eintragen).'
      : b.last ? 'Letzte Sicherung: ' + fmtWhen(b.last) : 'Noch nie gesichert. Einmal „Jetzt sichern“ tippen, danach läuft es automatisch.')
      + (indexInfo ? ' · ' + indexInfo : '');
  }
  async function saveSettings() {
    await Store.set('settings', state.settings);
    page.render();
  }

  // Eigenes Modell: Datei "*.hwm" = "HWM1" + uint32 Länge + meta.json + float16-Gewichte
  async function importModel(file) {
    const ab = await file.arrayBuffer();
    const head = new TextDecoder().decode(new Uint8Array(ab, 0, 4));
    if (head !== 'HWM1') throw new Error('Keine Handschrift-Modelldatei (.hwm)');
    const n = new DataView(ab).getUint32(4, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 8, n)));
    await Store.set('customModel', { name: file.name, meta, buffer: ab.slice(8 + n) });
    engine.reset();
    await withEngine();
  }

  async function updateGlyphInfo() {
    await loadGlyphs();
    const st = Glyphs.stats();
    $('glyphReset').hidden = !st;
    $('glyphPractice').hidden = !st;
    $('glyphInfo').textContent = !st ? 'Noch keine Buchstaben-Datei geladen – bis dahin schreibt die KI.'
      : `Geladen: ${st.chars} Zeichen, ${st.pieces} verbundene Stücke, ${st.words} ganze Wörter aus deinen Notizen.`
        + (state.settings.writer === 'ai' ? ' (Zurzeit ist aber die KI eingestellt.)' : '');
  }

  // ---------------- Zeichen üben (fehlende Zeichen für die Buchstaben-Datei) ----------------
  // Ziffern zuerst: aus ihrer Höhe ergibt sich der Maßstab (Pixel je x-Höhe) und die Lage der Grundlinie
  const PRACTICE = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '+', '-', '=', '·', ':', '/', '%', '°', '√', '(', ')', '<', '>', '|', '!', '?', '[', ']', '{', '}', '*', '^', ';'];
  const DIGIT_H = 1.55;   // Ziffernhöhe in x-Höhen, falls die Datei noch keine Ziffern hat
  let practiceList = [], practiceIdx = 0, practiceCal = null;
  function openPractice() {
    // erst die fehlenden und selten vorhandenen Zeichen, Ziffern immer zuerst
    const few = PRACTICE.filter((c) => Glyphs.count(c) < 3);
    practiceList = few.length ? few : PRACTICE.slice();
    if (!/\d/.test(practiceList[0])) practiceList.unshift('2');   // eine Ziffer zum Einmessen
    practiceIdx = 0;
    practiceCal = { scales: [], bases: [] };
    $('practiceModal').hidden = false;
    gpad.resize();
    practiceGo(0);
  }
  function practiceGo(d) {
    practiceIdx += d;
    gpad.strokes = []; gpad.render();
    if (practiceIdx >= practiceList.length) {
      $('practiceChar').textContent = '✓';
      $('practiceStep').textContent = '';
      $('practiceInfo').textContent = 'Alle Zeichen geschafft. Jetzt am besten die Buchstaben-Datei speichern.';
      return;
    }
    const ch = practiceList[practiceIdx];
    $('practiceChar').textContent = ch;
    $('practiceStep').textContent = `(${practiceIdx + 1} von ${practiceList.length})`;
    $('practiceInfo').textContent = Glyphs.count(ch) ? `Schon ${Glyphs.count(ch)} Probe(n) von „${ch}“ vorhanden.` : `„${ch}“ fehlt bisher ganz.`;
  }
  // Striche in Zeichen aufteilen: Striche, die sich waagerecht überdecken oder fast berühren, gehören zusammen
  function practiceClusters(strokes) {
    const items = strokes.filter((s) => s.pts && s.pts.length).map((s) => {
      const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]);
      return { pts: s.pts, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    }).sort((a, b) => a.x0 - b.x0);
    const out = [];
    for (const it of items) {
      const c = out[out.length - 1];
      const slack = c ? Math.max(1.5, 0.12 * Math.max(c.x1 - c.x0, c.y1 - c.y0)) : 0;
      if (c && it.x0 <= c.x1 + slack) { c.strokes.push(it.pts); c.x0 = Math.min(c.x0, it.x0); c.x1 = Math.max(c.x1, it.x1); c.y0 = Math.min(c.y0, it.y0); c.y1 = Math.max(c.y1, it.y1); }
      else out.push({ strokes: [it.pts], x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1 });
    }
    return out;
  }
  const median = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? (b.length % 2 ? b[b.length >> 1] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2) : NaN; };
  function digitHeight() {   // Höhe der eigenen Ziffern laut Datei (x-Höhen)
    const hs = [];
    for (const d of '0123456789') for (const v of (Glyphs.data().glyphs[d] || [])) {
      const ys = v.s.flat().map((p) => p[1]);
      hs.push(Math.max(...ys) - Math.min(...ys));
    }
    return hs.length ? median(hs) : DIGIT_H;
  }
  async function practiceSave() {
    const ch = practiceList[practiceIdx];
    if (ch == null) return;
    const cl = practiceClusters(gpad.strokes);
    if (cl.length < 2) { alert('Bitte das Zeichen mehrmals nebeneinander schreiben (mit etwas Abstand).'); return; }
    const isDigit = /\d/.test(ch);
    if (isDigit) {   // Maßstab und Grundlinie aus den Ziffern
      const H = digitHeight();
      practiceCal.scales.push(median(cl.map((c) => c.y1 - c.y0)) / H);
      practiceCal.bases.push(median(cl.map((c) => c.y1)));
    }
    if (!practiceCal.scales.length) { alert('Bitte zuerst eine Ziffer üben (daraus wird die Größe bestimmt).'); return; }
    const s = median(practiceCal.scales), base = median(practiceCal.bases);
    const pr = (Glyphs.data().meta.pressure) || 1.2;
    // Ausreißer weglassen (versehentliche Punkte, zusammengeklebte Zeichen)
    const mw = median(cl.map((c) => c.x1 - c.x0)), mh = median(cl.map((c) => c.y1 - c.y0));
    const good = cl.filter((c) => (c.x1 - c.x0) <= mw * 1.8 + 2 && (c.y1 - c.y0) <= mh * 1.8 + 2 && (c.x1 - c.x0) + (c.y1 - c.y0) >= (mw + mh) * 0.4);
    const vs = good.map((c) => ({
      s: c.strokes.map((st) => st.map((p) => [+((p[0] - c.x0) / s).toFixed(3), +((p[1] - base) / s).toFixed(3), +(typeof p[2] === 'number' && p[2] > 0 ? Math.min(2, p[2] * 2) : pr).toFixed(2)])),
      w: +((c.x1 - c.x0) / s).toFixed(3),
    }));
    const n = Glyphs.addSamples(ch, vs);
    await Store.set('glyphLib', Glyphs.data());
    showStatus(`${vs.length}× „${ch}“ übernommen (jetzt ${n} Proben)`, 2000);
    practiceGo(1);
  }

  async function updateModelInfo() {
    await engine.init().catch(() => {});
    $('modelInfo').textContent = engine.custom
      ? `Eigenes Modell aktiv: ${engine.custom.name} – ${engine.custom.lines ? `nachtrainiert auf ${engine.custom.lines} Zeilen deiner Handschrift`
        : `Standardmodell mit ${engine.custom.primes.length} echten Zeilen aus deinen Notizen als Vorlage`}`
      : 'Standardmodell (fremde Handschriften, nutzt deine Schriftproben als Vorlage)';
    $('modelReset').hidden = !engine.custom;
    $('appVersion').textContent = 'App-Version: ' + APP_VERSION;
    $('speedInfo').textContent = `Geschwindigkeit: Schreib-KI ${engine.kernel === 'wasm' ? 'mit schnellem Kern (WebAssembly)' : 'mit langsamem Kern (JavaScript)'}, `
      + `Texterkennung ${self.crossOriginIsolated ? 'auf mehreren Prozessorkernen' : 'auf einem Prozessorkern'}`;
  }

  // ---------------- Start ----------------
  async function init() {
    const saved = (await Store.get('settings')) || {};
    // einmalig auf Notewise-Karo umstellen (vorher: liniert, Zeilenabstand 40)
    if ((saved.v || 1) < 2) Object.assign(saved, { paper: 'nwgrid', lineSpacing: GRID, v: 2 });
    Object.assign(state.settings, saved);
    if (nwGrid()) state.settings.lineSpacing = GRID;
    state.samples = (await Store.get('samples')) || [];
    const ink = await Store.get('ink');
    if (ink) { state.color = COLORS.includes(ink.color) ? ink.color : '#000000'; state.width = ink.width; }

    page = new Surface($('page'), {
      settings: () => state.settings,
      tool: () => state.tool,
      ink: () => penInk(),
      shape: () => state.shape,
      onReplace: (before, after) => pushAction({ type: 'replace', before, after }),
      onSelectionMenu: (at) => selectionMenu(at),
      onLassoTap: (p, client) => lassoTap(p, client),
      // Finger: immer (malt nicht); Stift: nur wenn etwas zum Einfügen da ist (sonst stört es beim Punkte-Setzen)
      canLongPress: (type) => type !== 'pen' || !!(state.clipboard && state.clipboard.length) || !!state.sysClip,
      onLongPress: (p, client) => pasteAt(p, client, true),
      onAiLasso: (poly, client) => aiLassoDone(poly, client),
      // Ausschnitt: nach dem Loslassen bleibt der Rahmen verstellbar, erst „Kopieren“ kopiert
      onSnip: (poly) => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        if (x1 - x0 < 8 || y1 - y0 < 8) return;
        rectEditor([x0, y0, x1, y1], null, 'Kopieren', (r) => { if (r) snipDone([[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]]); });
      },
      onStroke: (s) => { pushAction({ type: 'add', strokes: [s] }); examMarkerStroke(s); },
      onPenButton: (code) => penButton(code),
      onPullPage: () => addPage(),
      fitText: (it) => fitTextItem(it),
      onMoved: () => { placePageNav(); clearTimeout(viewTimer); viewTimer = setTimeout(rememberView, 800); },
      btnErases: (code) => penBtnAct(code) === 'eraser',
      onErase: (removed, added) => pushAction(added && added.length ? { type: 'swap', removed, added } : { type: 'remove', strokes: removed }),
      onTap: (p) => (state.tool === 'textbox' ? textboxTap(p) : state.tool === 'sticky' ? stickyTap(p) : state.tool === 'table' ? insertTable(p) : openTextPanel(p)),
      readOnly: () => state.readOnly,
      pages: () => pageCount(),
      onView: (sf) => { updatePill(sf); if (ZW.on && zp) zp.scheduleRender(); },
      background: (i) => pageBackground(i),
      template: (i) => tplOf(currentNote(), i),
      overlay: (c, top, bottom) => drawHomeworkMarks(c, top, bottom),
      zoomBox: zwBox,
    });
    gpad = new Surface($('gpad'), {
      settings: () => state.settings,
      paper: () => 'lined',
      singleLine: PAD_LINE,
      fixedHeight: PAD_H,
      tool: () => 'pen',
      shape: () => 'line',
      ink: () => ({ color: '#1b2a4a', width: 2.1 }),
      onStroke: () => {},
      onErase: () => {},
    });
    pad = new Surface($('pad'), {
      settings: () => state.settings,
      paper: () => 'lined',
      singleLine: PAD_LINE,
      fixedHeight: PAD_H,
      tool: () => (state.tool === 'eraser' ? 'eraser' : 'pen'),
      shape: () => 'line',
      ink: () => ({ color: '#1b2a4a', width: 2.1 }),
      onStroke: () => {},
      onErase: () => {},
    });

    const savedPens = await Store.get('pens');
    if (savedPens) { Object.assign(state.pens, savedPens.pens); state.lastPen = PEN_TOOLS.includes(savedPens.lastPen) ? savedPens.lastPen : 'ball'; }
    document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
      // Formen-Knopf ein zweites Mal: Form wählen
      if (b.dataset.tool === 'shape' && state.tool === 'shape') {
        popMenu(b, [['Linie', 'line'], ['Pfeil', 'arrow'], ['Rechteck', 'rect'], ['Ellipse', 'ellipse']].map(([l, k]) => [
          (state.shape === k ? '✓ ' : '') + l, () => { state.shape = k; b.title = 'Formen: ' + l; }]));
        return;
      }
      if ((PEN_TOOLS.includes(b.dataset.tool) || b.dataset.tool === 'eraser') && state.tool === b.dataset.tool) return penPopup(b);
      setTool(b.dataset.tool);
    }));
    $('btnGrid').onclick = () => openGrid(false);
    $('gridClose').onclick = () => { $('gridModal').hidden = true; };
    $('btnAddPage').onclick = () => addPageMenu($('btnAddPage'));
    $('btnSearch').onclick = () => { showLibrary(); setTimeout(() => $('libSearchBtn').click(), 50); };
    $('btnRecent').onclick = () => toggleQuick();
    $('qpClose').onclick = () => toggleQuick(false);
    $('qpSearch').oninput = renderQuick;
    document.querySelectorAll('#moreSheet [data-m]').forEach((b) => { b.onclick = () => moreAction(b.dataset.m); });
    $('tplDensity').oninput = () => { tplEdit.density = +$('tplDensity').value; renderTemplate(); };
    $('tplLineW').oninput = () => { tplEdit.lineW = +$('tplLineW').value; renderTemplate(); };
    $('tplApply').onclick = () => applyTemplate(false);
    $('tplAll').onclick = () => applyTemplate(true);
    document.querySelectorAll('#stylusModal input[name=finger]').forEach((r) => { r.onchange = () => {
      if ((r.value === 'draw') !== !!state.settings.finger) $('btnFinger').click();
    }; });
    $('stHold').onchange = () => { state.settings.holdShape = $('stHold').checked; saveSettings(); };
    [0, 1].forEach((i) => {
      $('stBtn' + i).onchange = () => { penBtns()[i].act = $('stBtn' + i).value; saveSettings(); };
    });
    document.querySelectorAll('#stylusModal [data-learn]').forEach((b) => { b.onclick = () => startLearnPenBtn(+b.dataset.learn); });
    $('stScribble').onchange = () => { state.settings.scribbleErase = $('stScribble').checked; saveSettings(); };
    $('btnClaudeTop').onclick = () => toggleClaude();
    $('btnFinger').classList.toggle('active', !!state.settings.finger);
    $('btnFinger').onclick = () => {
      state.settings.finger = !state.settings.finger;
      $('btnFinger').classList.toggle('active', state.settings.finger);
      saveSettings();
      showStatus(state.settings.finger ? 'Finger schreibt (Scrollen mit zwei Fingern)' : 'Finger scrollt, nur der Stift schreibt', 2000);
    };
    $('btnRead').onclick = () => {
      state.readOnly = !state.readOnly;
      $('btnRead').classList.toggle('active', state.readOnly);
      showStatus(state.readOnly ? 'Lesemodus: nur ansehen' : 'Bearbeiten', 1500);
    };
    document.querySelectorAll('#pbRuler [data-rk]').forEach((b) => { b.onclick = () => setRulerKind(b.dataset.rk); });
    $('btnCollapse').onclick = () => {
      if (!PEN_TOOLS.includes(state.tool) && state.tool !== 'eraser' && state.tool !== 'ruler') { showStatus('Die Leiste gibt es bei Stift, Textmarker, Radierer und Lineal', 2000); return; }
      state.penBarOff = !state.penBarOff; syncPenUi();
    };
    $('btnMore').onclick = () => moreMenu($('btnMore'));
    $('btnRuler').onclick = toggleRuler;
    $('btnZoomWin').onclick = () => zoomWin();
    $('zwClose').onclick = () => zoomWin(false);
    $('zwLeft').onclick = () => zwShift(-0.5);
    $('zwRight').onclick = () => zwShift(0.5);
    $('zwLine').onclick = () => zwNextLine();
    $('zwBigger').onclick = () => { ZW.w /= 1.2; zwApply(true); };
    $('zwSmaller').onclick = () => { ZW.w *= 1.2; zwApply(true); };
    $('pagePillPg').onclick = gotoPagePrompt;
    $('zoomNo').onclick = () => { const r = page.canvas.getBoundingClientRect(); page.zoomAt(1, r.left + r.width / 2, r.top + r.height / 2); };
    $('btnMic').onclick = toggleMic;
    // Pfeil-Leiste als Schieber (wie in Notewise): steht oben, wenn du oben in der Notiz bist, unten am Ende.
    // Festhalten und ziehen scrollt schnell durch die ganze Notiz.
    (() => {
      const nav = $('pageNav');
      const TOP = 70, BOTTOM = 100;   // oben Werkzeugleiste, unten Seitenzahl/Zoom frei lassen
      let navH = 0, lastTop = '';
      const track = () => { if (!navH) navH = nav.offsetHeight; return { y0: TOP, len: Math.max(1, window.innerHeight - BOTTOM - TOP - (navH || 64)) }; };
      const setTop = (v) => { v = Math.round(v) + 'px'; if (v !== lastTop) { nav.style.top = v; lastTop = v; } };
      let drag = null, suppress = false;
      placePageNav = () => {
        if (drag && drag.on) return;
        const t = track(), max = page.maxScroll();
        const f = max > 0 ? Math.min(1, Math.max(0, page.scrollY / max)) : 0;
        setTop(t.y0 + f * t.len);
      };
      window.addEventListener('resize', () => { navH = 0; placePageNav(); });
      nav.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        drag = { id: e.pointerId, y0: e.clientY, off: e.clientY - nav.getBoundingClientRect().top, on: false };
        nav.setPointerCapture(e.pointerId);
      });
      nav.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.on && Math.abs(e.clientY - drag.y0) < 6) return;
        if (!drag.on) { drag.on = true; nav.classList.add('drag'); }
        const t = track();
        const top = Math.min(t.y0 + t.len, Math.max(t.y0, e.clientY - drag.off));
        setTop(top);
        page.scrollY = (top - t.y0) / t.len * page.maxScroll();
        page.showBar = performance.now();
        page.render(true);
        const n = pageCount(), cur = Math.min(n, pageOf(page.scrollY + page.visibleHeight() / page.zoom / 2) + 1);
        nav.dataset.page = cur + ' / ' + n;
      });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        if (drag.on) { suppress = true; setTimeout(() => { suppress = false; }, 50); }
        drag = null;
        nav.classList.remove('drag');
        page.render(true);
        if (!$('pageSide').hidden) renderPageThumbs();
      };
      nav.addEventListener('pointerup', end);
      nav.addEventListener('pointercancel', end);
      nav.addEventListener('click', (e) => { if (suppress) { e.stopPropagation(); e.preventDefault(); } }, true);
    })();
    $('pagePrev').onclick = () => goToPage(Math.max(0, pageOf(page.scrollY + 5) - (page.scrollY - pTop(pageOf(page.scrollY + 5)) < 5 ? 1 : 0)));
    $('pageNext').onclick = () => goToPage(Math.min(pageCount() - 1, pageOf(page.scrollY + 5) + 1));
    $('pbEraser').querySelectorAll('[data-em]').forEach((b) => { b.onclick = () => { state.settings.eraserMode = b.dataset.em; saveSettings(); syncPenUi(); }; });
    $('pbEraser').querySelectorAll('[data-es]').forEach((b) => { b.onclick = () => { state.settings.eraserSize = b.dataset.es; saveSettings(); syncPenUi(); }; });
    $('ebMarker').onclick = () => { state.settings.eraserMarkerOnly = !state.settings.eraserMarkerOnly; saveSettings(); syncPenUi(); };
    $('pbCustom').onchange = () => { state.pens[penKey()].color = $('pbCustom').value.toUpperCase(); savePens(); syncPenUi(); };
    $('pbSettings').dataset.popAnchor = '1';
    $('pbSettings').onclick = () => { openPop('penSet', $('pbSettings')); drawPenPreview(); };
    $('pbLine').onclick = () => showStatus('Gerade Linie: am Ende des Strichs den Stift kurz stillhalten', 2500);
    const setW = (w) => {
      const [lo, hi] = PEN_RANGE[penKey()];
      state.pens[penKey()].width = Math.round(Math.min(hi, Math.max(lo, w)) * 10) / 10;
      savePens(); syncPenUi();
    };
    $('penWidth').oninput = () => setW(+$('penWidth').value);
    $('penMinus').onclick = () => setW(state.pens[penKey()].width - (penKey() === 'marker' ? 1 : 0.1));
    $('penPlus').onclick = () => setW(state.pens[penKey()].width + (penKey() === 'marker' ? 1 : 0.1));
    $('penHold').onchange = () => { state.settings.holdShape = $('penHold').checked; saveSettings(); };
    $('penFinger').onchange = () => { $('btnFinger').click(); };
    document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => { b.closest('.dpop, .modal, .dmodal').hidden = true; }; });
    // dunkle Fenster: Tippen neben das Fenster schließt es ebenfalls (wie in Notewise)
    document.querySelectorAll('.dmodal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; }));
    window.addEventListener('resize', placePenBar);
    document.querySelectorAll('#selMenu [data-act]').forEach((b) => { b.onclick = () => selAction(b.dataset.act, b.dataset.color); });
    setTool('ball');

    $('btnUndo').onclick = () => { const a = state.undo.pop(); if (a) { applyAction(a, true); state.redo.push(a); } };
    $('btnRedo').onclick = () => { const a = state.redo.pop(); if (a) { applyAction(a, false); state.undo.push(a); } };
    // Bibliothek und Seiten
    $('btnNotes').onclick = showLibrary;
    $('noteTitle').onclick = async () => {
      const n = currentNote();
      const t = n && prompt('Name der Notiz', n.title);
      if (t && t.trim()) { n.title = t.trim(); $('noteTitle').textContent = n.title; await saveLibrary(); }
    };
    $('btnPages').onclick = () => {
      $('pageSide').hidden = !$('pageSide').hidden;
      document.body.classList.toggle('with-pages', !$('pageSide').hidden);
      page.resize();
      if (!$('pageSide').hidden) renderPageThumbs();
    };
    $('addPage').onclick = addPage;
    $('btnClaude').onclick = () => toggleClaude();
    $('claudeClose').onclick = () => toggleClaude(false);
    $('claudeNew').onclick = () => { claudeHistory = []; $('claudeMsgs').innerHTML = ''; };
    $('claudeSend').onclick = askClaude;
    $('aiGo').onclick = aiSend;
    $('aiExams').onclick = () => {
      $('aiBox').hidden = true;
      const n = currentNote(), a = aiArea;
      if (!a) return;
      Schule.recognizeExams({ image: a.jpeg, noteId: n.id, page: Math.max(0, pageOf(a.y0)), words: [n.title, ...folderPath(n.folder).map((f) => f.name)] });
    };
    $('aiCancel').onclick = () => { $('aiBox').hidden = true; };
    $('aiInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSend(); } });
    $('claudeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askClaude(); } });
    const saveBridge = async () => {
      const url = $('setBridgeUrl').value.trim(), k = $('setBridgeKey').value.trim();
      const old = (await Store.get('bridge')) || {};
      const b = { url: url || '', key: k || old.key || '' };
      if (!b.url) { await Store.del('bridge'); $('setBridgeKey').placeholder = 'Schlüssel vom Server'; return; }
      await Store.set('bridge', b);
      $('setBridgeKey').value = '';
      $('setBridgeKey').placeholder = b.key ? 'gespeichert (zum Ändern neu eingeben)' : 'Schlüssel vom Server';
    };
    $('setBridgeUrl').onchange = saveBridge;
    $('setBridgeKey').onchange = saveBridge;
    Schule.init({
      bridge: bridgeConf, fetchB: bridgeFetch, store: Store, status: showStatus,
      setBridge: async (b) => { await Store.set('bridge', b); },
      onChange: () => { if (page && state.noteId) page.render(); },
      askBridge: async (payload) => { const b = await bridgeConf(); if (!b) throw new Error('Für das Einlesen des Klausurenplans bitte den Heimserver eintragen (Einstellungen → Claude fragen).'); return bridgeAsk(b, payload); },
      calendar: (m, p, b) => Backup.calendar(m, p, b),
      hasGoogle: () => Backup.hasClient(),
      openAt: async (id, p) => { await openNote(id); goToPage(p || 0); },
    });
    $('bridgeTest').onclick = async () => {
      await saveBridge();
      const b = await bridgeConf();
      if (!b) { $('bridgeInfo').textContent = 'Bitte Adresse und Schlüssel eintragen.'; return; }
      $('bridgeInfo').textContent = 'Prüfe …';
      try {
        const r = await bridgeFetch(b, '/ping', { headers: { Authorization: 'Bearer ' + b.key } });
        $('bridgeInfo').textContent = r.ok ? 'Verbunden ✓ – Claude läuft jetzt über dein Abo.' : r.status === 401 ? 'Schlüssel falsch.' : 'Fehler ' + r.status;
      } catch (e) { $('bridgeInfo').textContent = e.message; }
    };
    $('setClaudeKey').onchange = async () => {
      const k = $('setClaudeKey').value.trim();
      if (k) await Store.set('claudeKey', k); else await Store.del('claudeKey');
      $('setClaudeKey').value = '';
      $('setClaudeKey').placeholder = k ? 'gespeichert (zum Ändern neu eingeben)' : 'sk-ant-…';
    };
    $('insertFile').onchange = async () => {
      const f = $('insertFile').files[0];
      $('insertFile').value = '';
      if (!f) return;
      try { await insertFile(f); } catch (e) { console.error(e); showStatus('Einfügen fehlgeschlagen: ' + e.message, 5000); }
    };
    $('libNewNote').onclick = newNote;
    $('libImport').onchange = async () => {
      const files = [...$('libImport').files];
      $('libImport').value = '';
      if (!files.length) { showStatus('Keine Datei ausgewählt', 3000); return; }
      // mehrere Importdateien nacheinander (eine je Notiz geht auf dem Tablet zuverlässiger als eine große)
      for (const [i, f] of files.entries()) {
        showStatus(`Lese ${files.length > 1 ? `Datei ${i + 1}/${files.length}: ` : ''}${f.name} (${Math.round(f.size / 1e6)} MB) …`);
        try { await importBundle(f); } catch (e) { console.error(e); alert(`Import von „${f.name}“ fehlgeschlagen: ${e.message}`); }
      }
      renderLibrary();
    };
    // Fehler sichtbar machen statt still zu scheitern
    window.addEventListener('unhandledrejection', (e) => showStatus('Fehler: ' + (e.reason && e.reason.message || e.reason), 6000));
    $('libNewFolder').onclick = newFolder;
    $('libSettings').onclick = () => $('btnSettings').click();
    $('libSearch').oninput = () => { lib.search = $('libSearch').value; renderLibrary(); };
    $('libSearchBtn').onclick = () => {
      const s = $('libSearch');
      if (s.hidden) { s.hidden = false; s.focus(); }
      else { s.hidden = true; s.value = ''; lib.search = ''; renderLibrary(); }
    };
    $('libSort').onclick = () => popMenu($('libSort'), Object.entries(SORT_LABEL).map(([k, l]) => [(lib.sort === k ? '✓ ' : '') + l, () => {
      lib.sort = k; Store.set('libView', { sort: lib.sort, list: lib.list }); renderLibrary();
    }]));
    $('libViewBtn').onclick = () => { lib.list = !lib.list; Store.set('libView', { sort: lib.sort, list: lib.list }); renderLibrary(); };
    $('libSelectBtn').onclick = () => { lib.select = lib.select ? null : new Set(); renderLibrary(); };
    $('libSelCancel').onclick = () => { lib.select = null; renderLibrary(); };
    const picked = () => state.notes.filter((n) => lib.select && lib.select.has(n.id));
    $('libSelDel').onclick = async () => {
      const ns = picked(); if (!ns.length) return;
      if (ns.every((n) => n.trashed)) {
        if (!confirm(`${ns.length} Notiz${ns.length === 1 ? '' : 'en'} endgültig löschen? Das lässt sich nicht rückgängig machen.`)) return;
        for (const n of ns) await purgeNote(n);
      } else for (const n of ns) await trashNote(n);
      lib.select = null; await saveLibrary(); renderLibrary();
    };
    $('libSelFav').onclick = async () => {
      const ns = picked(); const to = !ns.every((n) => n.fav);
      ns.forEach((n) => { n.fav = to; }); lib.select = null; await saveLibrary(); renderLibrary();
    };
    $('libSelMove').onclick = () => {
      const ns = picked(); if (!ns.length) return;
      pickFolder(`${ns.length} Notiz${ns.length === 1 ? '' : 'en'} verschieben nach`, null, [], async (dest) => {
        ns.forEach((n) => { n.folder = dest; delete n.trashed; }); lib.select = null; await saveLibrary(); renderLibrary();
      });
    };
    $('libFab').onclick = fabMenu;
    const toggleSide = () => { $('library').classList.toggle('side-off'); };
    $('libSideToggle').onclick = toggleSide;
    $('libSideOpen').onclick = toggleSide;
    $('pickClose').onclick = () => { $('pickModal').hidden = true; };
    $('btnExport').onclick = () => openExport();
    document.querySelectorAll('#expMode button').forEach((b) => { b.onclick = () => {
      exp.mode = b.dataset.m;
      if (exp.mode === 'some' && !exp.pages.size) exp.pages.add(curPage());
      renderExport();
    }; });
    document.querySelectorAll('#expAs button').forEach((b) => { b.onclick = () => { exp.as = b.dataset.as; renderExport(); }; });
    $('expRange').oninput = () => { exp.pages = parseRange($('expRange').value, pageCount()); renderExport(); };
    $('expAll').onchange = () => { exp.pages = $('expAll').checked ? new Set(Array.from({ length: pageCount() }, (_, i) => i)) : new Set(); renderExport(); };
    $('expGo').onclick = runExport;
    $('gridClose').onclick = () => { gridSel = null; $('gridModal').hidden = true; };
    $('gridSelect').onclick = () => { gridSel = gridSel ? null : new Set(); openGrid(true); };
    $('gridAdd').onclick = () => insertPageAt(pageCount());
    document.querySelectorAll('#gridBar [data-g]').forEach((b) => { b.onclick = () => gridAction(b.dataset.g); });
    $('exportClose').onclick = () => { $('exportModal').hidden = true; };
    $('exportPng').onclick = () => { $('exportModal').hidden = true; exportPNG(); };
    $('exportNotewise').onclick = () => { $('exportModal').hidden = true; exportNotewise(); };

    $('textInput').addEventListener('input', updateTextWarn);
    $('textCancel').onclick = closeTextPanel;
    $('textGo').onclick = () => {
      const t = $('textInput').value.trim();
      if (!t || !page.marker) return;
      const at = page.marker;
      $('textPanel').hidden = true;
      $('textInput').value = '';
      writeText(t, at);
    };

    $('btnHand').onclick = () => {
      $('handModal').hidden = false;
      if (!$('sampleText').value) nextSentence();
      pad.resize();
      renderSamples();
      engine.init();
    };
    $('handClose').onclick = () => { $('handModal').hidden = true; };
    $('sampleNext').onclick = nextSentence;
    $('padClear').onclick = () => { pad.strokes = []; pad.render(); };
    $('padUndo').onclick = () => { pad.strokes.pop(); pad.render(); };
    $('padSave').onclick = saveSample;
    $('testGo').onclick = runTest;

    $('btnSettings').onclick = () => {
      $('setPaper').value = state.settings.paper;
      $('setLine').value = String(state.settings.lineSpacing);
      $('setLine').disabled = nwGrid();
      $('setFinger').checked = state.settings.finger;
      $('setCheck').checked = state.settings.check;
      $('setWriter').value = state.settings.writer === 'ai' ? 'ai' : 'glyphs';
      updateGlyphInfo();
      $('setName').value = state.settings.userName || '';
      renderBackupInfo();
      Store.get('claudeKey').then((k) => { $('setClaudeKey').placeholder = k ? 'gespeichert (zum Ändern neu eingeben)' : 'sk-ant-…'; });
      Store.get('bridge').then((b) => { $('setBridgeUrl').value = (b && b.url) || ''; $('setBridgeKey').placeholder = b && b.key ? 'gespeichert (zum Ändern neu eingeben)' : 'Schlüssel vom Server'; });
      fillStyleSelect();
      updateModelInfo();
      $('settingsModal').hidden = false;
      Schule.renderSettings();
    };
    $('settingsClose').onclick = () => { $('settingsModal').hidden = true; };
    $('setPaper').onchange = () => {
      state.settings.paper = $('setPaper').value;
      // Notewise-Karo: Zeilenabstand = ein Kästchen; sonst zurück auf „normal“
      state.settings.lineSpacing = nwGrid() ? GRID : 40;
      $('setLine').value = String(state.settings.lineSpacing);
      $('setLine').disabled = nwGrid();
      saveSettings();
    };
    $('setLine').onchange = () => { state.settings.lineSpacing = +$('setLine').value; saveSettings(); };
    $('setFinger').onchange = () => { state.settings.finger = $('setFinger').checked; saveSettings(); };
    // Sicherung in Google Drive
    Backup.init({ kalender: () => Schule.syncCalendar(true), status: showStatus,
      bridgeToken: async () => { const b = await bridgeConf(); if (!b) return null; const r = await bridgeFetch(b, '/google/token', { headers: { Authorization: 'Bearer ' + b.key } }); return r.ok ? r.json() : null; }, flush: async () => { if (state.noteId && saveTimer) await saveNow(); }, idle: () => !state.noteId, done: () => { renderBackupInfo(); if (typeof renderLibrary === 'function') renderLibrary(); indexHandwriting(); } }).then(renderBackupInfo);
    $('bkNow').onclick = async () => {
      try { await Backup.run(true); } catch (e) { console.error(e); showStatus('Sicherung fehlgeschlagen: ' + e.message, 6000); }
      renderBackupInfo();
    };
    $('bkRestore').onclick = async () => {
      try {
        const r = await Backup.restore();
        if (r && r.restored) { await loadLibrary(); if (!$('library').hidden) renderLibrary(); }
      } catch (e) { console.error(e); showStatus('Wiederherstellen fehlgeschlagen: ' + e.message, 6000); }
      renderBackupInfo();
    };
    $('bkExportAll').onclick = async () => {
      try {
        showStatus('Export für die Android-App wird erstellt …');
        await saveNow();
        const blob = await Backup.exportAll();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'handschrift-umzug-' + new Date().toISOString().slice(0, 10) + '.hsa';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 20000);
        showStatus(`Export fertig (${(blob.size / 1048576).toFixed(1)} MB) – liegt in „Downloads“. In der Android-App „Aus Web-App übernehmen“ wählen.`, 8000);
      } catch (e) { console.error(e); showStatus('Export fehlgeschlagen: ' + e.message, 6000); }
    };
    $('bkAuto').onchange = () => Backup.configure({ auto: $('bkAuto').checked });
    $('bkClient').onchange = () => Backup.configure({ clientId: $('bkClient').value.trim() }).then(renderBackupInfo);
    $('setName').onchange = () => { state.settings.userName = $('setName').value.trim(); saveSettings(); if (!$('library').hidden) renderLibrary(); };
    $('setCheck').onchange = async () => {
      state.settings.check = $('setCheck').checked;
      saveSettings();
      if (state.settings.check && await loadOCR()) showStatus('Texterkennung bereit', 1500);
    };
    $('setStyle').onchange = () => { state.settings.style = $('setStyle').value; saveSettings(); };
    $('setWriter').onchange = () => { state.settings.writer = $('setWriter').value; saveSettings(); updateGlyphInfo(); };
    $('glyphFile').onchange = async () => {
      const f = $('glyphFile').files[0];
      if (!f) return;
      $('glyphInfo').textContent = 'Buchstaben werden geladen …';
      try {
        const data = JSON.parse(await f.text());
        Glyphs.use(data);
        await Store.set('glyphLib', data);
        glyphsTried = true;
        showStatus('Eigene Buchstaben geladen', 2000);
      } catch (e) { alert('Fehler: ' + e.message); }
      $('glyphFile').value = '';
      updateGlyphInfo();
    };
    $('glyphPractice').onclick = openPractice;
    $('practiceClose').onclick = () => { $('practiceModal').hidden = true; updateGlyphInfo(); };
    $('gpadClear').onclick = () => { gpad.strokes = []; gpad.render(); };
    $('gpadUndo').onclick = () => { gpad.strokes.pop(); gpad.render(); };
    $('practiceSkip').onclick = () => practiceGo(1);
    $('practiceSave').onclick = practiceSave;
    $('practiceExport').onclick = () => shareFile(new File([JSON.stringify(Glyphs.data())], 'meine-buchstaben.hwb', { type: 'application/json' }));
    $('glyphReset').onclick = async () => {
      if (!confirm('Buchstaben-Datei von diesem Gerät entfernen?')) return;
      await Store.del('glyphLib');
      location.reload();
    };
    $('modelFile').onchange = async () => {
      const f = $('modelFile').files[0];
      if (!f) return;
      $('modelInfo').textContent = 'Modell wird geladen …';
      try { await importModel(f); showStatus('Eigenes Modell geladen', 2500); } catch (e) { alert('Fehler: ' + e.message); }
      $('modelFile').value = '';
      updateModelInfo();
    };
    $('modelReset').onclick = async () => {
      if (!confirm('Eigenes Modell entfernen und zum Standardmodell zurück?')) return;
      await Store.del('customModel');
      engine.reset();
      updateModelInfo();
    };

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && document.activeElement.tagName !== 'TEXTAREA' && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        (e.shiftKey ? $('btnRedo') : $('btnUndo')).click();
      }
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { rememberView(); saveNow(); } });
    window.addEventListener('pagehide', rememberView);

    await loadLibrary();
    $('libSort').value = lib.sort;
    showLibrary();
    await loadGlyphs();
    if (state.settings.writer === 'ai' || !Glyphs.ready()) {
      if (!Glyphs.ready()) showStatus('Tipp: In den Einstellungen deine Buchstaben-Datei (.hwb) laden', 5000);
      // KI-Modell im Hintergrund vorladen (nur nötig, wenn die KI schreibt)
      setTimeout(() => engine.init().catch((e) => console.error(e && e.stack || e)), 500);
    }

    if (window.NativeMode) { await nativeStart(); return; }
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
      // Die Kopfzeilen für mehrere Kerne (siehe sw.js) gelten erst, wenn der Offline-Speicher die Seite
      // ausliefert: beim ersten Mal bzw. nach einem Update einmal neu laden
      if (!self.crossOriginIsolated) {
        const reloadOnce = () => {
          if (sessionStorage.getItem('coiReload')) return;
          sessionStorage.setItem('coiReload', '1');
          location.reload();
        };
        if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
        else navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller ? reloadOnce() : navigator.serviceWorker.addEventListener('controllerchange', reloadOnce));
      }
    }
    window.__app = { state, page, pad, engine, fill: { lassoImage, fillArea, heftUebersicht, claudeFill, findFields, placeAnswers, markFields, importBundle, openNote, cur: () => page, gpad: () => gpad, lassoTap, selAction, aiLassoDone, indexHandwriting, renderNotePageJpeg, renderRegion, geo: (p) => ({ pX: pX(p), pW: pW(p), pTop: pTop(p), s0: spanX0(), s1: spanX1() }) } };
  }

  // ---------------- eingebettet in die Android-App ----------------
  // panel: einen Bereich öffnen (plan, ha, kal, hand, practice, settings); zu → zurück zur App
  // note: Notiz im Web-Editor öffnen (alle Funktionen der Web-App); zurück in die Bibliothek → zurück zur App
  // service: unsichtbar, für Aufträge der App (Text in Handschrift schreiben)
  async function nativeStart() {
    document.body.classList.add('native');
    const mode = window.NativeMode, arg = window.NativeArg;
    const watch = (closed) => {
      let gone = 0;
      const t = setInterval(() => {
        if (closed()) { if (++gone >= 2) { clearInterval(t); saveNow(); setTimeout(() => window.NativeDone({ closed: true }), 150); } } else gone = 0;
      }, 300);
    };
    if (mode === 'panel') {
      for (let i = 0; i < 40 && !window.innerHeight; i++) await new Promise((r) => setTimeout(r, 50));   // WebView noch ohne Größe
      $('library').style.visibility = 'hidden';
      document.body.classList.add('native-panel');
      if (arg === 'plan' || arg === 'ha' || arg === 'kal' || arg === 'abs') Schule.open(arg);
      else if (arg === 'hand') $('btnHand').click();
      else if (arg === 'practice') openPractice();
      else if (arg === 'hafrom' || arg === 'exams') {
        // Auftrag aus der App (Auswahl → Hausaufgabe, KI-Lasso → Klausuren); Daten liegen unter „nativeArg“
        const d = (await Store.get('nativeArg')) || {};
        await Store.del('nativeArg');
        if (arg === 'hafrom') {
          const recognize = !d.image ? null : (async () => {
            const b = await bridgeConf();
            if (!b) throw new Error('Zum Erkennen bitte den Heimserver eintragen (Einstellungen → Claude fragen)');
            const r = await bridgeAsk(b, { image: d.image, prompt: 'Auf dem Bild steht eine handschriftliche Hausaufgabe eines Schülers (deutsch). '
              + 'Schreib genau ab, was dort steht, als eine kurze Zeile, z. B. „S. 208 Nr. 5“ oder „AB fertig bis Freitag“. Seitenzahlen, Nummern, Buchstaben '
              + 'und Wochentage genau übernehmen. Antworte NUR mit diesem Text, ohne Anführungszeichen und ohne Erklärung.' });
            return String(r.text || '').trim().replace(/^[„"']|[“"']$/g, '').split('\n')[0].trim();
          })();
          await Schule.fromNote({ text: d.text || '', recognize, noteId: d.noteId, page: d.page || 0, words: d.words || [], rect: d.rect });
        } else {
          Schule.open('kal');
          Schule.recognizeExams({ image: d.image, noteId: d.noteId, page: d.page || 0, words: d.words || [] });
        }
      }
      else $('btnSettings').click();
      setTimeout(() => watch(() => !document.querySelector('.modal:not([hidden])')), 600);
    } else if (mode === 'note') {
      await openNote(arg);
      setTimeout(() => watch(() => !$('library').hidden), 600);
    }
    window.NativeAPI = {
      // Sicherung, angestoßen von der App (stündlich): erst immer ein Stand auf dem Gerät (ohne Netz),
      // dann im WLAN nach Google Drive – samt allen Ständen, die seitdem nur auf dem Gerät lagen. Anmeldung über den Heimserver.
      async backup(force, wifi) {
        try {
          const local = await Backup.snapshot();
          const st = Backup.state();
          if (!force && st.last && Date.now() - st.last < 50 * 60e3) return window.NativeDone({ ok: true, local, skipped: 'gerade erst gesichert' });
          if (!force && (wifi === false || (wifi == null && !Backup.onWifi()))) return window.NativeDone({ ok: true, local, skipped: 'kein WLAN' });
          const b = await bridgeConf();
          if (!b) return window.NativeDone({ ok: false, error: 'Kein Heimserver eingetragen' });
          const r = await bridgeFetch(b, '/google/token', { headers: { Authorization: 'Bearer ' + b.key } });
          if (!r.ok) return window.NativeDone({ ok: false, error: 'Google ist auf dem Heimserver nicht verbunden (Einstellungen → Sicherung)' });
          if (!st.auto) await Backup.configure({ auto: true });
          const res = await Backup.run(false);
          if (res && res.failed && res.failed.length) return window.NativeDone({ ok: false, error: 'nicht gesichert, Notiz nicht lesbar: ' + res.failed.join(', ') });
          window.NativeDone({ ok: true, local, history: (res && res.history) || 0, last: Backup.state().last || 0 });
        } catch (e) { window.NativeDone({ ok: false, error: String(e && e.message || e) }); }
      },
      async versions(id) { try { window.NativeDone({ ok: true, ...(await Backup.versions(id)) }); } catch (e) { window.NativeDone({ ok: false, error: String(e && e.message || e) }); } },
      async restoreVersion(id, src, ref, newId) { try { window.NativeDone(await Backup.restoreVersion(id, src, ref, newId)); } catch (e) { window.NativeDone({ ok: false, error: String(e && e.message || e) }); } },
      async save() { try { if (state.noteId) await saveNow(); } catch (e) { /* egal */ } window.NativeDone({ closed: true }); },
      // Text in Handschrift an Stelle (x, y) der Notiz schreiben, speichern; Antwort: Anzahl neuer Striche
      async write(noteId, text, x, y) {
        try {
          await loadLibrary();   // die App hat inzwischen evtl. Notizen geändert: immer frisch lesen
          state.noteId = null;   // alten Stand hier nicht zurückspeichern
          await openNote(noteId);
          const before = page.strokes.length;
          await writeText(text, snapToLine([x, y]));
          await saveNow();
          window.NativeDone({ ok: true, added: page.strokes.length - before });
        } catch (e) { console.error(e && e.stack || e); window.NativeDone({ ok: false, error: String(e && e.message || e) }); }
      },
      // KI-Lasso „Beantworten“: Claude löst den Bereich und die Antworten kommen in eigener Handschrift an die richtigen Stellen
      async fill(noteId, poly, q) {
        try {
          await loadLibrary(); state.noteId = null; await openNote(noteId);
          const before = page.strokes.length;
          const area = await lassoImage(poly);
          if (!area) throw new Error('Im Bereich ist nichts zu sehen');
          $('claudeMsgs').innerHTML = '';
          await claudeFill(area, q || '');
          await saveNow();
          const msgs = document.querySelectorAll('#claudeMsgs .cmsg');
          window.NativeDone({ ok: true, added: page.strokes.length - before, text: [...msgs].slice(1).map((m) => m.textContent).join('\n') });
        } catch (e) { console.error(e && e.stack || e); window.NativeDone({ ok: false, error: String(e && e.message || e) }); }
      },
    };
    window.NativeDone({ ready: true });
  }

  init();
})();
