// Anbindung an die native Android-App (nur aktiv, wenn die Seite dort eingebettet läuft).
// Die Android-App stellt window.NativeStore bereit; hier wird daraus derselbe Speicher wie IndexedDB „kv“:
// JSON-Werte, Blobs (Bilder) und ArrayBuffer in JSON-Werten ({__ab: n} → eigener Eintrag <key>#ab<n>).
(function (global) {
  'use strict';
  const NS = global.NativeStore;
  if (!NS) return;
  global.addEventListener('error', (e) => console.error('Fehler: ' + (e.error && e.error.stack || e.message)));
  global.addEventListener('unhandledrejection', (e) => console.error('Fehler (async): ' + (e.reason && e.reason.stack || e.reason)));

  const b64ToBuf = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };
  const bufToB64 = (buf) => {
    const u = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };

  function decode(raw) {
    if (!raw) return undefined;
    const e = JSON.parse(raw);
    // beschädigte Notizseite: abbrechen statt „leer“ weiterarbeiten (sonst würde die Seite beim Speichern verloren gehen)
    if (e.err) throw new Error('Notizseite nicht lesbar: ' + e.err);
    if (e.b64 != null) return new Blob([b64ToBuf(e.b64)], { type: e.type || 'application/octet-stream' });
    const abs = (e.ab || []).map(b64ToBuf);
    if (!abs.length) return e.j;
    const walk = (v) => {
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') {
        if (typeof v.__ab === 'number' && Object.keys(v).length === 1) return abs[v.__ab];
        const o = {}; for (const k in v) o[k] = walk(v[k]); return o;
      }
      return v;
    };
    return walk(e.j);
  }

  async function encode(k, v) {
    if (v instanceof Blob) { NS.setBlob(k, bufToB64(await v.arrayBuffer()), v.type || ''); return; }
    const side = [];
    const walk = (x) => {
      if (x instanceof ArrayBuffer || ArrayBuffer.isView(x)) {
        side.push(x instanceof ArrayBuffer ? x : x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength));
        return { __ab: side.length - 1 };
      }
      if (Array.isArray(x)) return x.map(walk);
      if (x && typeof x === 'object' && !(x instanceof Date)) { const o = {}; for (const key in x) { if (x[key] !== undefined) o[key] = walk(x[key]); } return o; }
      return x;
    };
    const j = JSON.stringify(walk(v));
    NS.setJson(k, j === undefined ? 'null' : j, JSON.stringify(side.map(bufToB64)));
  }

  global.NativeKV = {
    get: async (k) => decode(NS.get(k)),
    set: async (k, v) => encode(k, v),
    del: async (k) => NS.del(k),
    keys: async (prefix) => JSON.parse(NS.keys(prefix || '')),
    setMany: async (entries, dels = []) => { for (const [k, v] of entries) await encode(k, v); for (const k of dels) NS.del(k); },
    getMany: async (keys) => keys.map((k) => decode(NS.get(k))),
  };

  // Was die native App von hier verlangt (Seite öffnen, Text in Handschrift schreiben …)
  const params = new URLSearchParams(location.search);
  global.NativeMode = params.get('native') || '';
  global.NativeArg = params.get('arg') || '';
  global.NativeDone = (msg) => { try { (global.NativeBridge || {}).done && global.NativeBridge.done(JSON.stringify(msg || {})); } catch (e) { /* egal */ } };
})(window);
