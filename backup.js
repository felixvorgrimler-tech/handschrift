// Sicherung in Google Drive: je Notiz eine Datei im Ordner „Handschrift-Backup“ (nur Geändertes wird neu hochgeladen),
// dazu bibliothek.json mit Notizliste, Ordnern, Einstellungen, Stiften und Schriftproben sowie die eigene Buchstaben-Datei.
// Zugriff nur auf Dateien, die diese App selbst angelegt hat (Berechtigung drive.file).
(function (global) {
  'use strict';
  const DEFAULT_CLIENT_ID = '745193282893-umard5hsiik77civ65mo8vsmo4d0rnjd.apps.googleusercontent.com';   // Google-OAuth-Client-ID (öffentlich, kein Geheimnis); sonst die aus den Einstellungen
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';   // nur Termine anlegen/ändern, erst wenn der Kalender genutzt wird
  const scopes = () => (st.calendar ? SCOPE + ' ' + CAL_SCOPE : SCOPE);
  const FOLDER = 'Handschrift-Backup';
  const DAY = 20 * 3600 * 1000;   // „täglich“: frühestens nach 20 Stunden wieder
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';

  // ---- eigener Zugriff auf den App-Speicher (gleiche Datenbank wie app.js) ----
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('handschrift', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const req = (q) => new Promise((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const NKV = global.NativeKV;   // in der Android-App: deren Speicher statt IndexedDB
  const kvGet = async (k) => (NKV ? NKV.get(k) : req((await db()).transaction('kv').objectStore('kv').get(k)));
  const kvKeys = async (prefix) => (NKV ? NKV.keys(prefix) : req((await db()).transaction('kv').objectStore('kv').getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿'))));
  async function kvSetMany(entries) {
    if (NKV) return NKV.setMany(entries);
    const d = await db();
    await new Promise((res, rej) => {
      const tx = d.transaction('kv', 'readwrite'), os = tx.objectStore('kv');
      for (const [k, v] of entries) os.put(v, k);
      tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error || new Error('Speichern abgebrochen (Speicher voll?)'));
    });
  }

  async function kvDel(keys) {
    if (NKV) return NKV.setMany([], keys);
    const d = await db();
    await new Promise((res, rej) => { const tx = d.transaction('kv', 'readwrite'), os = tx.objectStore('kv'); for (const k of keys) os.delete(k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  }

  let ui = { status: () => {}, flush: async () => {} };
  let st = { clientId: '', auto: true, last: 0, notes: {}, files: {}, folderId: '' };
  let token = null, tokenUntil = 0, busy = false, granted = '';
  const hasCal = () => granted.includes(CAL_SCOPE);
  const saveState = () => kvSetMany([['backup', st]]);
  const clientId = () => (st.clientId || DEFAULT_CLIENT_ID).trim();

  // ---- Anmeldung (Google Identity Services, Fenster von Google; die App sieht nie ein Passwort) ----
  function loadGis() {
    if (global.google && global.google.accounts && global.google.accounts.oauth2) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = res; s.onerror = () => rej(new Error('Google-Anmeldung nicht erreichbar (kein Internet?)'));
      document.head.appendChild(s);
    });
  }
  // Als installierte App (Android) kommt die Antwort aus Googles Anmeldefenster nie zurück („popup_closed“).
  // Dort deshalb ohne Fenster: zu Google weiterleiten, Google leitet mit dem Zugriffsschlüssel zurück zur App.
  const standalone = () => !!((global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) || (global.navigator && global.navigator.standalone));
  const PENDING = 'handschrift-backup-pending';
  function redirectForToken(action, interactive) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(PENDING, JSON.stringify({ state, action, at: Date.now() }));
    const q = new URLSearchParams({ client_id: clientId(), redirect_uri: location.origin + location.pathname, response_type: 'token',
      scope: scopes(), include_granted_scopes: 'true', state });
    if (interactive && (!st.last || (st.calendar && !hasCal()))) q.set('prompt', 'consent');
    ui.status('Sicherung: Weiter zur Google-Anmeldung …');
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
    return new Promise(() => {});   // die Seite wird verlassen
  }
  // nach der Rückkehr von Google: Schlüssel aus der Adresse holen und die angefangene Aktion fortsetzen
  function takeRedirectToken() {
    const h = location.hash || '';
    if (!/[#&](access_token|error)=/.test(h)) return null;
    const p = new URLSearchParams(h.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    let pend = null;
    try { pend = JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch (e) { /* egal */ }
    sessionStorage.removeItem(PENDING);
    if (!pend || pend.state !== p.get('state')) return { error: 'Antwort von Google passt nicht zur Anfrage' };
    if (p.get('error')) return { error: p.get('error'), action: pend.action };
    token = p.get('access_token'); tokenUntil = Date.now() + (+p.get('expires_in') || 3600) * 1000;
    granted = p.get('scope') || '';
    return { action: pend.action };
  }

  async function getToken(interactive, action) {
    if (token && Date.now() < tokenUntil - 60000) return token;
    // dauerhafte Anmeldung über den Heimserver (dort liegt der Refresh-Token): kein Google-Fenster mehr
    if (typeof ui.bridgeToken === 'function') {
      try {
        const r = await ui.bridgeToken();
        if (r && r.access_token) { token = r.access_token; tokenUntil = Date.now() + (+r.expires_in || 3600) * 1000; granted = r.scope || granted; return token; }
      } catch (e) { /* Heimserver nicht erreichbar: wie bisher bei Google anmelden */ }
    }
    if (!clientId()) throw new Error('Noch keine Google-Client-ID eingetragen');
    if (standalone()) return redirectForToken(action || 'run', interactive);
    await loadGis();
    return new Promise((res, rej) => {
      const tc = global.google.accounts.oauth2.initTokenClient({
        client_id: clientId(), scope: scopes(), include_granted_scopes: true,
        callback: (r) => {
          if (r.error) return rej(new Error('Google-Anmeldung: ' + (r.error_description || r.error)));
          token = r.access_token; tokenUntil = Date.now() + (+r.expires_in || 3600) * 1000; granted = r.scope || ''; res(token);
        },
        error_callback: (e) => rej(new Error('Google-Anmeldung abgebrochen' + (e && e.type ? ' (' + e.type + ')' : ''))),
      });
      tc.requestAccessToken({ prompt: interactive && (!st.last || (st.calendar && !hasCal())) ? 'consent' : '' });
    });
  }
  async function g(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error(`Google Drive: ${r.status} ${(await r.text()).slice(0, 160)}`);
    return r;
  }

  // ---- Drive ----
  async function ensureFolder() {
    if (st.folderId) {
      const r = await fetch(`${API}/files/${st.folderId}?fields=id,trashed`, { headers: { Authorization: 'Bearer ' + token } });
      if (r.ok && !(await r.json()).trashed) return st.folderId;
    }
    const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = (await (await g(`${API}/files?q=${q}&fields=files(id)`)).json()).files;
    if (found.length) st.folderId = found[0].id;
    else st.folderId = (await (await g(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json()).id;
    st.files = {};
    return st.folderId;
  }
  async function listFiles(folderId = st.folderId) {
    const out = {};
    let pageToken = '';
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      const j = await (await g(`${API}/files?q=${q}&fields=nextPageToken,files(id,name,size,modifiedTime)&pageSize=1000${pageToken ? '&pageToken=' + pageToken : ''}`)).json();
      for (const f of j.files) out[f.name] = f;
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  // ---- Verlauf: vor dem Überschreiben die bisherige Fassung in „Verlauf“ kopieren; dazu die stündlichen Stände vom Gerät ----
  // Aufbewahrung je Datei: alles aus den letzten 3 Tagen, danach je Tag eine Fassung (die letzte des Tages) bis 90 Tage zurück
  const KEEP_ALL = 3 * 24 * 3600e3, KEEP_DAYS = 90;
  const stampOf = (name) => { const m = /__(\d{4}-\d\d-\d\dT\d\d)-(\d\d)\./.exec(name); return m ? Date.parse(m[1] + ':' + m[2] + ':00Z') : 0; };
  async function pruneHist(hist, base) {
    const mine = Object.values(hist.files).filter((f) => f.id && f.name.startsWith(base)).sort((a, b) => (a.name < b.name ? 1 : -1));   // neueste zuerst
    const now = Date.now(), days = new Set();
    for (const f of mine) {
      const t = stampOf(f.name);
      if (!t || now - t < KEEP_ALL) continue;
      const day = new Date(t).toISOString().slice(0, 10) + (f.name.endsWith('.striche.hsb') ? 's' : 'v');   // je Tag ein Stand und eine Vollkopie
      if (!days.has(day) && now - t < KEEP_DAYS * 86400e3) { days.add(day); continue; }
      await g(`${API}/files/${f.id}`, { method: 'DELETE' }); delete hist.files[f.name];
    }
  }
  async function historyFolder() {
    const q = encodeURIComponent(`name='Verlauf' and '${st.folderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = (await (await g(`${API}/files?q=${q}&fields=files(id)`)).json()).files;
    if (found.length) return found[0].id;
    return (await (await g(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Verlauf', mimeType: 'application/vnd.google-apps.folder', parents: [st.folderId] }) })).json()).id;
  }
  /** hist = { id, files } ; prev = bisherige Datei in Drive (mit modifiedTime). Name der Kopie: Stand der alten Fassung. */
  async function keepOld(hist, name, prev) {
    try {
      const dot = name.lastIndexOf('.'), base = name.slice(0, dot) + '__';
      const v = base + String(prev.modifiedTime || new Date().toISOString()).slice(0, 16).replace(':', '-') + name.slice(dot);
      if (hist.files[v]) return;
      const c = await (await g(`${API}/files/${prev.id}/copy?fields=id,name`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: v, parents: [hist.id] }) })).json();
      hist.files[v] = c;
      await pruneHist(hist, base);
    } catch (e) { console.warn('Sicherung: Verlauf', name, e); }   // Verlauf darf die eigentliche Sicherung nie aufhalten
  }
  // Hochladen in einem Stück über eine „resumable“-Sitzung (auch für große Dateien)
  async function upload(name, blob, existingId, parent) {
    const meta = existingId ? { name } : { name, parents: [parent || st.folderId] };
    const start = await g(`${UP}/files${existingId ? '/' + existingId : ''}?uploadType=resumable&fields=id`, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify(meta),
    });
    const loc = start.headers.get('Location');
    if (!loc) throw new Error('Google Drive: Upload-Adresse fehlt');
    const r = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
    if (!r.ok) throw new Error(`Google Drive: Upload ${r.status}`);
    return (await r.json()).id;
  }

  // ---- Notiz-Datei: „HSB1“ + Länge + JSON-Kopf (Striche, Liste der Anhänge) + Anhänge hintereinander ----
  async function noteData(id) {
    let data = (await kvGet('note:' + id)) || { strokes: [] };
    if (data.v === 2) {   // seitenweise gespeichert: wieder zu einer Liste zusammensetzen
      const parts = await Promise.all(data.pages.map((p) => kvGet('notep:' + id + ':' + p)));
      data = { strokes: [].concat(...parts.map((x) => x || [])) };
    }
    return data;
  }
  /** lite: nur die Striche (stündliche Stände im Verlauf); Bilder/PDF-Seiten liegen in der Hauptdatei und den täglichen Vollkopien */
  async function packNote(id, data0, lite) {
    const data = data0 || await noteData(id);
    const keys = lite ? [] : await kvKeys(`bg:${id}:`);
    if (!lite) for (const s of data.strokes) if (s.type === 'image' && s.key && !keys.includes('img:' + s.key)) keys.push('img:' + s.key);
    const parts = [], blobs = [];
    for (const k of keys) {
      const b = await kvGet(k);
      if (!(b instanceof Blob)) continue;
      parts.push({ key: k, type: b.type, size: b.size }); blobs.push(b);
    }
    const head = new TextEncoder().encode(JSON.stringify({ v: 1, id, data, parts, ...(lite ? { lite: true } : {}) }));
    const len = new Uint8Array(8); new DataView(len.buffer).setUint32(4, head.length);
    len.set([72, 83, 66, 49]);   // „HSB1“
    const out = new Blob([len, head, ...blobs], { type: 'application/octet-stream' });
    out.strokes = data.strokes.length;   // für die Schutzregel beim Hochladen
    return out;
  }
  async function unpackNote(blob) {
    const pre = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    if (String.fromCharCode(...pre.slice(0, 4)) !== 'HSB1') throw new Error('keine Sicherungsdatei');
    const n = new DataView(pre.buffer).getUint32(4);
    const head = JSON.parse(await blob.slice(8, 8 + n).text());
    const entries = [['note:' + head.id, head.data]];
    let off = 8 + n;
    for (const p of head.parts) { entries.push([p.key, blob.slice(off, off + p.size, p.type)]); off += p.size; }
    return { id: head.id, entries };
  }

  const onWifi = () => {
    const c = navigator.connection;
    if (!navigator.onLine) return false;
    if (!c) return true;                       // Browser verrät es nicht: annehmen
    if (c.saveData) return false;
    return !c.type || c.type === 'wifi' || c.type === 'ethernet';
  };

  // ---- stündlich auf dem Gerät (ohne Netz): Stand jeder geänderten Notiz als „snap:<id>:<Zeit>“ ----
  // Nur die Striche (klein); Bilder/PDF-Seiten ändern sich nie unter ihrem Schlüssel und kommen beim Hochladen dazu.
  // Im WLAN wandern alle noch nicht hochgeladenen Stände in den Drive-Verlauf.
  const LOCAL_KEEP = 24;   // je Notiz so viele Stände auf dem Gerät (noch nicht hochgeladene werden nie gelöscht, außer über 200)
  async function snapshot() {
    const notes = (await kvGet('notes')) || [];
    if (!st.local) {   // erstes Mal: heutigen Stand als Ausgangspunkt nehmen (liegt schon in Drive)
      st.local = {};
      for (const n of notes) st.local[n.id] = n.updated || n.created || 1;
      await saveState();
      return 0;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(':', '-');
    let made = 0;
    for (const n of notes) {
      const upd = n.updated || n.created || 1;
      if (n.trashed || (st.local[n.id] || 0) >= upd) continue;
      let data;
      try { data = await noteData(n.id); } catch (e) { console.warn('Stand: nicht lesbar', n.id, e); continue; }   // übrige Notizen trotzdem sichern
      await kvSetMany([[`snap:${n.id}:${stamp}`, { id: n.id, title: n.title || '', stamp, strokes: data.strokes.length, data, sent: false }]]);
      st.local[n.id] = upd; made++;
      st.pending = (st.pending || 0) + 1;
      await saveState();
      const keys = (await kvKeys(`snap:${n.id}:`)).sort().reverse();
      const drop = [];
      for (const [i, k] of keys.entries()) {
        if (i < LOCAL_KEEP) continue;
        if (i >= 200) { drop.push(k); continue; }
        const v = await kvGet(k);
        if (!v || v.sent) drop.push(k);
      }
      if (drop.length) await kvDel(drop);
    }
    st.lastSnap = Date.now();
    await saveState();
    return made;
  }
  async function pendingSnaps() {
    const out = [];
    for (const k of (await kvKeys('snap:')).sort()) { const v = await kvGet(k); if (v && !v.sent) out.push([k, v]); }
    return out;
  }
  async function localInfo() {
    const keys = await kvKeys('snap:');
    return { total: keys.length, pending: (await pendingSnaps()).length };
  }

  // ---- ältere Fassungen einer Notiz: Stände auf dem Gerät, Verlauf und „aufbewahrt-…“ in Drive ----
  const stampMs = (stamp) => Date.parse(String(stamp).replace(/T(\d\d)-(\d\d).*$/, 'T$1:$2:00Z')) || 0;
  async function versions(id) {
    const out = [], seen = new Set();
    for (const k of await kvKeys(`snap:${id}:`)) {
      const v = await kvGet(k);
      if (!v) continue;
      out.push({ src: 'local', ref: k, at: stampMs(v.stamp), kind: 'stand', strokes: v.strokes, sent: !!v.sent });
      seen.add(v.stamp);
    }
    let driveError = '';
    try {
      await getToken(false, 'run');
      await ensureFolder();
      const remote = await listFiles(), hf = await listFiles(await historyFolder());
      for (const f of Object.values(hf)) {
        if (!f.name.startsWith(`notiz-${id}__`)) continue;
        const stamp = f.name.slice(`notiz-${id}__`.length).replace(/\..*$/, ''), lite = f.name.endsWith('.striche.hsb');
        if (lite && seen.has(stamp)) continue;   // liegt auch noch auf dem Gerät
        out.push({ src: 'drive', ref: f.id, at: stampMs(stamp), kind: lite ? 'stand' : 'voll', size: +f.size || 0 });
      }
      for (const f of Object.values(remote)) if (f.name.startsWith(`aufbewahrt-${id}-`)) out.push({ src: 'drive', ref: f.id, at: Date.parse(f.modifiedTime) || 0, kind: 'aufbewahrt', size: +f.size || 0 });
    } catch (e) { driveError = String(e && e.message || e); }
    out.sort((a, b) => b.at - a.at);
    return { list: out, driveError };
  }
  /** eine Fassung als neue Notiz newId anlegen (Striche + Hintergründe); die Notizliste ergänzt die App selbst */
  async function restoreVersion(id, src, ref, newId) {
    let data, extra = [];
    if (src === 'local') {
      const v = await kvGet(ref);
      if (!v || !v.data) throw new Error('Stand nicht mehr auf dem Gerät');
      data = v.data;
    } else {
      await getToken(false, 'run');
      const u = await unpackNote(await (await g(`${API}/files/${ref}?alt=media`)).blob());
      data = u.entries[0][1];
      extra = u.entries.slice(1);
    }
    const ent = [['note:' + newId, { strokes: data.strokes || [] }]];
    const have = new Set();
    for (const [k, v] of extra) {
      if (k.startsWith(`bg:${id}:`)) { ent.push([`bg:${newId}:` + k.slice(`bg:${id}:`.length), v]); have.add(k); }
      else if (k.startsWith('img:') && !(await kvGet(k))) ent.push([k, v]);
    }
    for (const k of await kvKeys(`bg:${id}:`)) if (!have.has(k)) { const b = await kvGet(k); if (b) ent.push([`bg:${newId}:` + k.slice(`bg:${id}:`.length), b]); }
    await kvSetMany(ent);
    return { ok: true, strokes: (data.strokes || []).length };
  }

  // ---- Sichern ----
  // kurzer Prüfwert (FNV-1a), um Änderungen an der Buchstaben-Datei zu erkennen
  function hashText(t) {
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16) + ':' + t.length;
  }
  /** Schutzregel: Ist die Notiz seit der letzten Sicherung auf weniger als die Hälfte geschrumpft?
   *  Mit bekannter Strichzahl danach (ab 200 Strichen), sonst nach Dateigröße (ab 200 KB). */
  function shrunk(id, blob, prev) {
    const before = st.counts && st.counts[id];
    if (before != null) return before >= 200 && blob.strokes < before * 0.5;
    const size = Number(prev.size) || 0;
    return size >= 200e3 && blob.size < size * 0.5;
  }
  async function run(interactive) {
    if (busy) return;
    busy = true;
    try {
      await ui.flush();
      await getToken(interactive, 'run');
      ui.status('Sicherung: Verbinde mit Google Drive …');
      await ensureFolder();
      const remote = await listFiles();
      const hist = { id: await historyFolder() };
      hist.files = await listFiles(hist.id);
      const notes = (await kvGet('notes')) || [];
      const todo = notes.filter((n) => !n.trashed && ((st.notes[n.id] || 0) < (n.updated || n.created || 1) || !remote[`notiz-${n.id}.hsb`]));   // Papierkorb nicht sichern
      // stündliche Stände vom Gerät, die noch nicht in Drive sind, in den Verlauf hochladen (älteste zuerst)
      const pend = await pendingSnaps();
      let j = 0;
      for (const [k, v] of pend) {
        ui.status(`Sicherung: Stand ${++j}/${pend.length} vom Gerät …`);
        const name = `notiz-${v.id}__${v.stamp}.striche.hsb`;
        if (!hist.files[name]) hist.files[name] = { id: await upload(name, await packNote(v.id, v.data, true), null, hist.id), name };
        v.sent = true;
        await kvSetMany([[k, v]]);
      }
      for (const id of new Set(pend.map(([, v]) => v.id))) await pruneHist(hist, `notiz-${id}__`);
      st.pending = 0;
      let i = 0;
      const shrinkKept = [], failed = [];
      for (const n of todo) {
        ui.status(`Sicherung: ${++i}/${todo.length} „${n.title || 'Notiz'}“ …`);
        const name = `notiz-${n.id}.hsb`, stamp = n.updated || n.created || 1;
        // eine nicht lesbare Notiz (beschädigte Seite) überspringen: die bisherige Sicherung bleibt, die übrigen Notizen werden gesichert
        let blob;
        try { blob = await packNote(n.id); } catch (e) { console.warn('Sicherung: nicht lesbar', n.id, e); failed.push(n.title || 'Notiz'); continue; }
        if (remote[name] && shrunk(n.id, blob, remote[name])) {
          // Notiz plötzlich viel kleiner (z. B. versehentlich geleert): die bisherige Sicherung vorher als eigene Datei aufheben
          const keep = `aufbewahrt-${n.id}-${new Date().toISOString().slice(0, 10)}.hsb`;
          if (!remote[keep]) {
            ui.status(`Sicherung: „${n.title || 'Notiz'}“ ist viel kleiner geworden – bewahre die alte Fassung auf …`);
            await g(`${API}/files/${remote[name].id}/copy?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: keep, parents: [st.folderId] }) });
            remote[keep] = { name: keep };
            shrinkKept.push(n.title || 'Notiz');
          }
        }
        // Vollkopie der bisherigen Fassung (mit Bildern/PDF) höchstens einmal am Tag – stündliche Stände kommen oben als „.striche“
        const prevDay = String(remote[name] && remote[name].modifiedTime || '').slice(0, 10);
        if (remote[name] && !Object.keys(hist.files).some((k) => k.startsWith(`notiz-${n.id}__${prevDay}`) && !k.endsWith('.striche.hsb'))) await keepOld(hist, name, remote[name]);
        await upload(name, blob, remote[name] && remote[name].id);
        st.notes[n.id] = stamp;
        (st.counts = st.counts || {})[n.id] = blob.strokes;
        await saveState();   // nach jeder Notiz merken: ein Abbruch kostet nur die laufende Datei
      }
      // eigene Buchstaben (inklusive geübter Zeichen): nur bei Änderung hochladen
      const glyphs = await kvGet('glyphLib');
      if (glyphs) {
        const txt = JSON.stringify(glyphs), h = hashText(txt);
        if (st.glyphs !== h || !remote['meine-buchstaben.hwb']) {
          ui.status('Sicherung: Buchstaben-Datei …');
          if (remote['meine-buchstaben.hwb']) await keepOld(hist, 'meine-buchstaben.hwb', remote['meine-buchstaben.hwb']);
          await upload('meine-buchstaben.hwb', new Blob([txt], { type: 'application/json' }), remote['meine-buchstaben.hwb'] && remote['meine-buchstaben.hwb'].id);
          st.glyphs = h;
          await saveState();
        }
      }
      // (der Claude-API-Schlüssel liegt getrennt und wird bewusst nicht gesichert)
      const lib = { v: 1, notes, folders: (await kvGet('folders')) || [], settings: (await kvGet('settings')) || {},
        pens: await kvGet('pens'), samples: (await kvGet('samples')) || [], libView: await kvGet('libView') };
      const libTxt = JSON.stringify(lib), libHash = hashText(libTxt);
      if (st.lib !== libHash || !remote['bibliothek.json']) {   // stündlich: nur hochladen, wenn sich etwas geändert hat
        if (remote['bibliothek.json']) await keepOld(hist, 'bibliothek.json', remote['bibliothek.json']);
        await upload('bibliothek.json', new Blob([JSON.stringify({ ...lib, saved: Date.now() })], { type: 'application/json' }), remote['bibliothek.json'] && remote['bibliothek.json'].id);
        st.lib = libHash;
      }
      st.last = Date.now();
      await saveState();
      if (shrinkKept.length) ui.status(`Sicherung fertig. Achtung: ${shrinkKept.map((t) => `„${t}“`).join(', ')} ist viel kleiner als vorher – die alte Fassung liegt zusätzlich in Google Drive („aufbewahrt-…“).`, 9000);
      else ui.status(todo.length ? `Sicherung fertig: ${todo.length} Notiz${todo.length === 1 ? '' : 'en'} hochgeladen` : 'Sicherung fertig: alles war schon aktuell', 3500);
      if (failed.length) ui.status(`Sicherung: ${failed.map((t) => `„${t}“`).join(', ')} nicht lesbar – dort bleibt die letzte Sicherung.`, 9000);
      return { uploaded: todo.length - failed.length, total: notes.length, history: pend.length, failed };
    } finally { busy = false; }
  }

  // ---- Wiederherstellen: holt Notizen aus Drive, die es hier nicht gibt (Vorhandenes bleibt unverändert) ----
  async function restore() {
    if (busy) return;
    busy = true;
    try {
      await getToken(true, 'restore');
      ui.status('Wiederherstellen: Verbinde mit Google Drive …');
      await ensureFolder();
      const remote = await listFiles();
      if (!remote['bibliothek.json']) throw new Error('In Google Drive liegt noch keine Sicherung');
      const lib = await (await g(`${API}/files/${remote['bibliothek.json'].id}?alt=media`)).json();
      const notes = (await kvGet('notes')) || [], folders = (await kvGet('folders')) || [];
      const have = new Set(notes.map((n) => n.id)), haveF = new Set(folders.map((f) => f.id));
      const missing = lib.notes.filter((n) => !have.has(n.id) && remote[`notiz-${n.id}.hsb`]);
      let i = 0;
      for (const n of missing) {
        ui.status(`Wiederherstellen: ${++i}/${missing.length} „${n.title || 'Notiz'}“ …`);
        const blob = await (await g(`${API}/files/${remote[`notiz-${n.id}.hsb`].id}?alt=media`)).blob();
        await kvSetMany((await unpackNote(blob)).entries);
        notes.push(n); st.notes[n.id] = n.updated || n.created || 1;
        await kvSetMany([['notes', notes]]);
      }
      for (const f of lib.folders || []) if (!haveF.has(f.id)) folders.push(f);
      const more = [['folders', folders]];
      if (!notes.length || missing.length === notes.length) {   // leeres Gerät: auch Stifte, Schriftproben, Einstellungen holen
        if (lib.pens) more.push(['pens', lib.pens]);
        if (lib.samples && lib.samples.length && !((await kvGet('samples')) || []).length) more.push(['samples', lib.samples]);
        if (lib.settings) more.push(['settings', { ...lib.settings, ...((await kvGet('settings')) || {}) }]);
      }
      // Buchstaben-Datei zurückholen, wenn auf diesem Gerät keine geladen ist
      if (remote['meine-buchstaben.hwb'] && !(await kvGet('glyphLib'))) {
        const gl = await (await g(`${API}/files/${remote['meine-buchstaben.hwb'].id}?alt=media`)).json();
        if (gl && gl.meta && gl.meta.kind === 'glyphs') more.push(['glyphLib', gl]);
      }
      await kvSetMany(more);
      await saveState();
      ui.status(`Wiederhergestellt: ${missing.length} Notiz${missing.length === 1 ? '' : 'en'}`, 3000);
      return { restored: missing.length };
    } finally { busy = false; }
  }

  // ---- automatisch: einmal am Tag im WLAN; Google verlangt für das Anmeldefenster eine Berührung, daher beim nächsten Tippen ----
  let armed = false, bridgeFail = 0;
  function maybeAuto() {
    if (global.NativeStore) return;   // in der Android-App stößt die App die Sicherung selbst an (NativeAPI.backup)
    if (armed || busy || !st.auto || !st.last) return;   // erst nach der ersten Sicherung von Hand
    if (Date.now() - st.last < DAY || !onWifi()) return;
    // dauerhaft über den Heimserver verbunden: ohne Google-Fenster und ohne Berührung sichern
    if (typeof ui.bridgeToken === 'function' && Date.now() - bridgeFail > 3600e3) {
      armed = true;
      const fail = () => { armed = false; bridgeFail = Date.now(); maybeAuto(); };
      Promise.resolve().then(() => ui.bridgeToken()).then((r) => {
        if (!r || !r.access_token) return fail();
        token = r.access_token; tokenUntil = Date.now() + (+r.expires_in || 3600) * 1000; granted = r.scope || granted; armed = false;
        run(false).catch((e) => { console.warn('Sicherung', e); ui.status('Sicherung heute nicht möglich: ' + e.message, 4000); st.last = Date.now() - DAY + 3600e3; saveState(); });
      }, fail);
      return;
    }
    if (!clientId()) return;
    if (standalone()) {   // installierte App: kurz zu Google und zurück, nur wenn gerade keine Notiz offen ist
      if (token && Date.now() < tokenUntil - 60000) { run(false).catch(() => {}); return; }
      if (!ui.idle || ui.idle()) { busy = true; ui.flush().then(() => redirectForToken('auto', false)); }
      return;
    }
    armed = true;
    const go = () => {
      document.removeEventListener('pointerup', go, true);
      armed = false;
      if (!onWifi()) return;
      run(false).catch((e) => { console.warn('Sicherung', e); ui.status('Sicherung heute nicht möglich: ' + e.message, 4000); st.last = Date.now() - DAY + 3600e3; saveState(); });
    };
    document.addEventListener('pointerup', go, true);
  }

  async function init(hooks) {
    ui = { ...ui, ...hooks };
    st = { ...st, ...((await kvGet('backup')) || {}) };
    const back = takeRedirectToken();
    if (back && back.error) {
      ui.status('Sicherung: Google-Anmeldung fehlgeschlagen (' + back.error + ')', 6000);
      if (back.action === 'auto') { st.last = Date.now() - DAY + 3600e3; await saveState(); }   // in einer Stunde wieder versuchen
    } else if (back && back.action === 'kalender') {
      setTimeout(() => ui.kalender && ui.kalender(), 500);
      return st;
    } else if (back) {
      const job = back.action === 'restore' ? restore() : run(back.action !== 'auto');
      Promise.resolve(job).then(() => ui.done && ui.done(), (e) => { console.error(e); ui.status('Sicherung fehlgeschlagen: ' + e.message, 6000); });
      return st;
    }
    maybeAuto();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeAuto(); });
    setInterval(maybeAuto, 30 * 60 * 1000);
    return st;
  }
  const configure = async (patch) => { Object.assign(st, patch); if ('clientId' in patch) { token = null; } await saveState(); maybeAuto(); };

  // ---- Texterkennung über Google Drive: Bild als Google-Dokument hochladen (Drive liest dabei den Text), ----
  // ---- Text abholen, Dokument sofort wieder löschen. Nur mit gültiger Anmeldung (läuft nach einer Sicherung). ----
  const hasToken = () => !!token && Date.now() < tokenUntil - 120000;
  let folderChecked = false;
  async function ocrImage(blob, name) {
    if (!hasToken()) throw new Error('Keine Google-Anmeldung');
    if (!folderChecked || !st.folderId) { await ensureFolder(); folderChecked = true; }
    const meta = { name, mimeType: 'application/vnd.google-apps.document', parents: [st.folderId] };
    const b = 'hsb' + Math.random().toString(36).slice(2);
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${blob.type || 'image/jpeg'}\r\n\r\n`, blob, `\r\n--${b}--`]);
    const f = await (await g(`${UP}/files?uploadType=multipart&ocrLanguage=de&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body })).json();
    try { return await (await g(`${API}/files/${f.id}/export?mimeType=text/plain`)).text(); }
    finally { fetch(`${API}/files/${f.id}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } }).catch(() => {}); }
  }

  // ---- Google Kalender: Termine im Hauptkalender anlegen, ändern, löschen ----
  async function calendar(method, path, body) {
    if (!st.calendar) { st.calendar = true; await saveState(); }
    if (token && !hasCal()) token = null;          // bisherige Anmeldung ohne Kalender-Berechtigung: neu fragen
    await getToken(true, 'kalender');
    const r = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events' + (path || ''), {
      method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 204 || (method === 'DELETE' && (r.status === 404 || r.status === 410))) return null;
    const t = await r.text();
    if (!r.ok) {
      if (/accessNotConfigured|has not been used|is disabled/i.test(t)) throw new Error('Google Kalender ist für die App noch nicht freigeschaltet: im Google-Cloud-Projekt die „Google Calendar API“ aktivieren.');
      if (r.status === 401 || r.status === 403) { token = null; throw new Error('Google Kalender: keine Berechtigung (' + r.status + '). Bitte noch einmal versuchen und den Kalender-Zugriff erlauben.'); }
      throw new Error(`Google Kalender: ${r.status} ${t.slice(0, 160)}`);
    }
    return t ? JSON.parse(t) : null;
  }


  // ---- Umzug in die Android-App: kompletter Speicher in eine Datei ----
  // Format „HSA1“: 4 Byte Kennung, 4 Byte Kopflänge, JSON-Kopf {v, entries: [{key, kind, type, size}]}, dann die Inhalte.
  // kind 'json': JSON-Text; 'blob': Datei/Bild; ArrayBuffer in JSON-Werten werden als eigene Einträge ausgelagert ({"__ab": n}).
  async function exportAll() {
    const keys = await kvKeys('');
    const entries = [], parts = [], enc = new TextEncoder();
    const side = [];
    const repl = (k, v) => {
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) { side.push(v instanceof ArrayBuffer ? v : v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)); return { __ab: side.length - 1 }; }
      return v;
    };
    for (const k of keys) {
      if (k === 'backup') continue;   // Sicherungs-Zustand gehört zu diesem Gerät
      const v = await kvGet(k);
      if (v === undefined) continue;
      if (v instanceof Blob) { entries.push({ key: k, kind: 'blob', type: v.type || '', size: v.size }); parts.push(v); continue; }
      side.length = 0;
      const b = enc.encode(JSON.stringify(v, repl));
      entries.push({ key: k, kind: 'json', size: b.length, ab: side.map((x) => x.byteLength) });
      parts.push(b, ...side.map((x) => new Uint8Array(x)));
    }
    const head = enc.encode(JSON.stringify({ v: 1, made: Date.now(), entries }));
    const pre = new Uint8Array(8); new DataView(pre.buffer).setUint32(4, head.length); pre.set([72, 83, 65, 49]);
    return new Blob([pre, head, ...parts], { type: 'application/octet-stream' });
  }

  global.Backup = { exportAll, init, run, restore, configure, state: () => st, onWifi, snapshot, localInfo, versions, restoreVersion, packNote, unpackNote, hasClient: () => !!clientId(), hasToken, ocrImage, calendar, hasCal };
})(typeof self !== 'undefined' ? self : this);
