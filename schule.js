// Schule: Stundenplan und Abwesenheiten aus WebUntis (über den Heimserver), Hausaufgaben mit automatischem
// Abgabedatum (nächste Stunde des Fachs) und Erinnerungen als Push-Nachricht auf Tablet und Handy.
// Der Heimserver (bruecke/schule.mjs) spricht mit WebUntis und verschickt die Erinnerungen; die App zeigt an.
(function (global) {
  'use strict';
  let H = null;   // Hilfsfunktionen aus app.js: bridge(), fetchB(), store, status(), openAt(noteId, page)
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const monday = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const fmtDay = (s) => { const d = new Date(s + 'T12:00'); return `${DAYS[(d.getDay() + 6) % 7]} ${d.getDate()}.${d.getMonth() + 1}.`; };
  const toMin = (t) => { const m = /(\d{1,2}):?(\d{2})/.exec(String(t)); return m ? +m[1] * 60 + +m[2] : 0; };
  const hhmm = (v) => { // 745 → "07:45", "T07:45" → "07:45"
    if (typeof v === 'number') return pad(Math.floor(v / 100)) + ':' + pad(v % 100);
    const m = /(\d{1,2}):(\d{2})/.exec(String(v || '')); return m ? pad(m[1]) + ':' + m[2] : '';
  };
  const dateOf = (v) => { // 20261209 → "2026-12-09"
    if (typeof v === 'number') { const s = String(v); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; }
    return String(v || '').slice(0, 10);
  };

  // ---------------- Abgabedatum aus dem Text ----------------
  // „bis Freitag“, „Do.“, „zum Mo“, „morgen“, „übermorgen“, „12.12.“ → festes Datum (nächster solcher Tag nach heute)
  const WD = { montag: 1, dienstag: 2, mittwoch: 3, donnerstag: 4, freitag: 5, samstag: 6, sonntag: 0 };
  const WD_SHORT = { mo: 1, di: 2, mi: 3, do: 4, fr: 5 };
  function parseDue(text, now = new Date()) {
    const t = ' ' + String(text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
    const today = new Date(now); today.setHours(12, 0, 0, 0);
    const m = /(?:^|[^\d.])(\d{1,2})\.(\d{1,2})\.(\d{2,4})?(?=[^\d]|$)/.exec(t);
    if (m) {
      const dd = +m[1], mm = +m[2];
      if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
        let y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : today.getFullYear();
        let d = new Date(y, mm - 1, dd, 12);
        if (!m[3] && d < today) d = new Date(y + 1, mm - 1, dd, 12);
        if (d >= today) return { tag: ymd(d), wort: m[0].trim() };
      }
    }
    if (/(?:^|[\s(,.;:])übermorgen(?=[\s.,;:!?)]|$)/.test(t)) return { tag: ymd(addDays(today, 2)), wort: 'übermorgen' };
    if (/\bmorgen\b/.test(t.replace(/übermorgen/g, ' '))) return { tag: ymd(addDays(today, 1)), wort: 'morgen' };
    let wd = null, wort = '';
    const full = /\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s?\b/.exec(t);
    if (full) { wd = WD[full[1]]; wort = full[1]; }
    else {
      const sh = /(?:^|\s)(?:bis|zum|zu|am|für|fuer|auf|nächsten|nächste|naechsten)\s+(mo|di|mi|do|fr)\b\.?/.exec(t) || /\b(mo|di|mi|do|fr)\.(?=\s|$)/.exec(t);
      if (sh) { wd = WD_SHORT[sh[1]]; wort = sh[1]; }
    }
    if (wd === null) return null;
    let n = (wd - today.getDay() + 7) % 7; if (n === 0) n = 7;
    return { tag: ymd(addDays(today, n)), wort };
  }

  // ---------------- Heimserver ----------------
  async function api(path, opts = {}) {
    const b = await H.bridge();
    if (!b) throw new Error('Kein Heimserver eingerichtet (Einstellungen → Claude fragen)');
    const r = await H.fetchB(b, path, { ...opts, headers: { Authorization: 'Bearer ' + b.key, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Heimserver: Fehler ' + r.status);
    return j;
  }
  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

  // ---------------- Zustand ----------------
  let tab = 'plan', week = monday(new Date()), planData = null, planErr = '', homework = [], absences = null, absErr = '';
  async function loadHomework() {
    homework = (await H.store.get('hausaufgaben')) || [];
    try {
      const r = await api('/schule/hausaufgaben');
      // Server ist maßgeblich für Fälligkeit/Erinnert; lokale, noch nicht übertragene Einträge bleiben
      const map = new Map(r.liste.map((h) => [h.id, h]));
      for (const h of homework) if (!map.has(h.id) && h.offen) map.set(h.id, h);
      // lokale Markierung (Rechteck in der Notiz) behalten, falls der Server sie noch nicht kennt
      for (const h of homework) { const sv = map.get(h.id); if (sv && h.rect && !sv.rect) sv.rect = h.rect; }
      homework = [...map.values()];
      await H.store.set('hausaufgaben', homework);
      changed();
      for (const h of homework.filter((x) => x.offen)) syncHomework(h);
    } catch (e) { /* offline: lokale Liste */ }
    return homework;
  }
  function changed() { if (H.onChange) H.onChange(); }
  async function syncHomework(h) {
    try {
      // Datum und Erinnerung verwaltet der Server; nur Inhalt und Status schicken
      const { offen, faellig, zeit, festesDatum, erinnert, ...send } = h;
      const r = await post('/schule/hausaufgabe', send);
      Object.assign(h, r.hausaufgabe); delete h.offen;
    } catch (e) { h.offen = true; }
    await H.store.set('hausaufgaben', homework);
    changed();
  }

  // Fächer aus dem Stundenplan (für Auswahl und Farben)
  let subjects = [];
  async function ensureSubjects() {
    if (subjects.length) return subjects;
    subjects = (await H.store.get('untisFaecher')) || [];
    try {
      const d = await loadPlan(monday(new Date()));
      if (d && d.faecher && d.faecher.length) { subjects = d.faecher; await H.store.set('untisFaecher', subjects); }
    } catch (e) { /* offline */ }
    return subjects;
  }
  // Fach aus Notiz-Titel/Ordner raten: „Mathe“ → Mathematik, „Englisch“ → E, „Bio“ → Biologie …
  function guessSubject(words) {
    const ws = words.filter(Boolean).map((w) => w.toLowerCase());
    let best = null, score = 0;
    for (const s of subjects) {
      const names = [s.longName, s.name].filter(Boolean).map((x) => x.toLowerCase());
      for (const w of ws) for (const n of names) {
        const sc = n === w ? 3 : (n.startsWith(w) || w.startsWith(n)) && Math.min(n.length, w.length) >= 3 ? 2 : 0;
        if (sc > score) { score = sc; best = s; }
      }
    }
    return best;
  }

  // ---------------- Stundenplan laden ----------------
  const planCache = new Map();
  async function loadPlan(mon, fresh) {
    const von = ymd(mon), bis = ymd(addDays(mon, 6)), key = von;
    if (!fresh && planCache.has(key)) return planCache.get(key);
    const stored = await H.store.get('untisWoche:' + key);
    try {
      const d = await api(`/schule/plan?von=${von}&bis=${bis}${fresh ? '&frisch=1' : ''}`);
      planCache.set(key, d);
      H.store.set('untisWoche:' + key, d);
      return d;
    } catch (e) {
      if (stored) { stored.offline = e.message; return stored; }
      throw e;
    }
  }

  // ---------------- Fenster ----------------
  function open(which) {
    tab = which || tab;
    $('schoolModal').hidden = false;
    render();
    if (tab === 'plan') showWeek(week);
    if (tab === 'ha') loadHomework().then(render);
    if (tab === 'abs') loadAbsences();
    if (tab === 'kal') { loadHomework(); loadExams().then(() => { if (tab === 'kal') render(); }); }
  }
  function render() {
    document.querySelectorAll('#schoolTabs [data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    $('schoolBody').innerHTML = '';
    if (tab === 'plan') renderPlan();
    else if (tab === 'ha') renderHomework();
    else if (tab === 'kal') renderCalendar();
    else renderAbsences();
  }
  async function showWeek(mon, fresh) {
    week = mon; planErr = ''; planData = null;
    if (tab === 'plan') render();
    try { planData = await loadPlan(mon, fresh); }
    catch (e) { planErr = e.message; }
    if (tab === 'plan' && +week === +mon) render();
  }

  // ---- Wochenplan (Aufbau wie in Untis: Tage als Spalten, Stunden als Zeilen, farbige Kacheln je Fach) ----
  function lookup(list, id) { return (list || []).find((x) => x.id === id); }
  function periodInfo(p, d) {
    const els = p.elements || [];
    const get = (type, list, nameOf) => els.filter((e) => e.type === type).map((e) => {
      const chg = e.orgId && e.orgId !== e.id;
      const cur = lookup(list, e.id), org = chg ? lookup(list, e.orgId) : null;
      return { name: cur ? nameOf(cur) : (e.id ? '?' : '–'), full: cur && (cur.longName || [cur.firstName, cur.lastName].filter(Boolean).join(' ')), old: org ? nameOf(org) : '', missing: !!e.missing, id: e.id, state: e.state };
    });
    const is = (p.is || []).map((x) => String(x).toUpperCase());
    const subj = get('SUBJECT', d.faecher, (x) => x.name);
    const fach = lookup(d.faecher, (els.find((e) => e.type === 'SUBJECT') || {}).id);
    return {
      day: String(p.startDateTime).slice(0, 10), from: hhmm(String(p.startDateTime).slice(11)), to: hhmm(String(p.endDateTime).slice(11)),
      subj, teach: get('TEACHER', d.lehrer, (x) => x.name || x.lastName || ''), room: get('ROOM', d.raeume, (x) => x.name), klasse: get('CLASS', d.klassen, (x) => x.name),
      fach, cancelled: is.some((x) => x.includes('CANCEL')), exam: is.some((x) => x.includes('EXAM')) || !!p.exam,
      subst: is.some((x) => x.includes('SUBST')) || els.some((e) => e.orgId && e.orgId !== e.id), roomChange: els.some((e) => e.type === 'ROOM' && e.orgId && e.orgId !== e.id),
      additional: is.some((x) => x.includes('ADDITIONAL')), event: is.some((x) => x.includes('EVENT')),
      text: [p.text && p.text.lesson, p.text && p.text.substitution, p.text && p.text.info].filter(Boolean),
      color: p.backColor || (fach && fach.backColor) || '', is, raw: p,
    };
  }
  function timeRows(d) {
    // Zeitraster aus WebUntis (sonst aus den Stunden der Woche)
    const tg = d && d.zeitraster && d.zeitraster.days && d.zeitraster.days[0] && d.zeitraster.days[0].units;
    if (tg && tg.length) return tg.map((u, i) => ({ label: u.label || String(i + 1), from: hhmm(u.startTime), to: hhmm(u.endTime) }));
    const set = new Map();
    for (const p of (d && d.perioden) || []) { const f = hhmm(String(p.startDateTime).slice(11)); set.set(f, hhmm(String(p.endDateTime).slice(11))); }
    return [...set.entries()].sort().map(([from, to], i) => ({ label: String(i + 1), from, to }));
  }
  function renderPlan() {
    const body = $('schoolBody');
    const head = document.createElement('div');
    head.className = 'sp-head';
    head.innerHTML = `<button class="btn" data-w="-1">‹</button><button class="btn" data-w="0">Heute</button><button class="btn" data-w="1">›</button>
      <b class="sp-title">${fmtDay(ymd(week))} – ${fmtDay(ymd(addDays(week, 4)))}</b><span class="hint small sp-state"></span><button class="btn" data-w="r" title="Neu laden">↻</button>`;
    head.onclick = (e) => {
      const w = e.target.dataset.w;
      if (w === undefined) return;
      if (w === 'r') return showWeek(week, true);
      showWeek(w === '0' ? monday(new Date()) : addDays(week, +w * 7));
    };
    body.appendChild(head);
    const state = head.querySelector('.sp-state');
    if (planErr) { body.insertAdjacentHTML('beforeend', `<p class="hint">${esc(planErr)}</p>`); return; }
    if (!planData) { state.textContent = 'lädt …'; return; }
    if (planData.offline) state.textContent = 'offline – zuletzt geladener Stand';
    const d = planData, rows = timeRows(d);
    if (!rows.length) { body.insertAdjacentHTML('beforeend', '<p class="hint">In dieser Woche ist kein Unterricht eingetragen.</p>'); return; }
    const days = [0, 1, 2, 3, 4].map((i) => ymd(addDays(week, i)));
    const per = d.perioden.map((p) => periodInfo(p, d)).filter((x) => days.includes(x.day));
    assignHomework(per);
    assignExams(per);
    // Vertretungen färbt Untis rot – hier wie normale Stunden, mit eigenem Zeichen „Vertretung“ (kein Entfall, keine Prüfung)
    const cnt = new Map();
    for (const x of per) if (!x.cancelled && !x.subst && !x.exam && x.color) cnt.set(x.color, (cnt.get(x.color) || 0) + 1);
    const regColor = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0])[0] || '';
    for (const x of per) if (x.subst && !x.cancelled && !x.exam) x.color = (x.fach && x.fach.backColor) || regColor || x.color;
    const t0 = toMin(rows[0].from), t1 = Math.max(...rows.map((r) => toMin(r.to)), ...per.map((x) => toMin(x.to)));
    const PX = 1.25;   // Pixel je Minute
    const grid = document.createElement('div');
    grid.className = 'sp-grid';
    grid.style.setProperty('--h', Math.round((t1 - t0) * PX) + 'px');
    let html = '<div class="sp-col sp-times"><div class="sp-dayhead"></div><div class="sp-cells">';
    for (const r of rows) html += `<div class="sp-unit" style="top:${(toMin(r.from) - t0) * PX}px;height:${(toMin(r.to) - toMin(r.from)) * PX}px"><b>${esc(r.label)}</b><span>${r.from}</span><span>${r.to}</span></div>`;
    html += '</div></div>';
    const today = ymd(new Date());
    for (const day of days) {
      html += `<div class="sp-col${day === today ? ' today' : ''}"><div class="sp-dayhead">${fmtDay(day)}</div><div class="sp-cells">`;
      for (const r of rows) html += `<div class="sp-line" style="top:${(toMin(r.from) - t0) * PX}px"></div>`;
      if (day === today) html += '<div class="sp-now" hidden></div>';
      // gleichzeitige Stunden nebeneinander
      const list = per.filter((x) => x.day === day).sort((a, b) => toMin(a.from) - toMin(b.from) || (a.cancelled - b.cancelled));
      const lanes = [];
      for (const x of list) {
        let li = lanes.findIndex((end) => end <= toMin(x.from));
        if (li < 0) { li = lanes.length; lanes.push(0); }
        lanes[li] = toMin(x.to); x.lane = li;
      }
      for (const x of list) {
        const same = list.filter((y) => toMin(y.from) < toMin(x.to) && toMin(y.to) > toMin(x.from));
        const n = Math.max(...same.map((y) => y.lane)) + 1;
        const hw = x.hw || [];
        const dot = !hw.length ? '' : hw.some((h) => !h.erledigt)
          ? '<span class="sp-dot open" title="Hausaufgabe noch offen"></span>' : '<span class="sp-dot done" title="Hausaufgabe erledigt"></span>';
        const cls = ['sp-card', x.cancelled && 'cancel', (x.exam || x.klausur) && 'exam', x.subst && !x.cancelled && 'subst', x.additional && 'extra', x.event && 'event'].filter(Boolean).join(' ');
        const onlyRoom = x.roomChange && !x.teach.some((v) => v.old);
        const tag = x.cancelled ? '<div class="sp-tag">Entfall</div>'
          : x.klausur ? `<div class="sp-tag">${esc(x.klausur.art || 'Klausur')}</div>`
          : x.exam ? '<div class="sp-tag">Prüfung</div>'
          : x.subst ? `<div class="sp-tag subst">${onlyRoom ? 'Raumänderung' : 'Vertretung'}</div>`
          : x.text.length ? `<div class="sp-info">${esc(x.text[0])}</div>` : '';
        const show = (arr, chg) => arr.map((v) => (v.old ? `<s>${esc(v.old)}</s> <em${chg ? ' class="chg"' : ''}>${esc(v.name)}</em>` : v.missing ? `<s>${esc(v.name)}</s>` : esc(v.name))).join(', ');
        html += `<div class="${cls}" data-i="${per.indexOf(x)}" style="top:${(toMin(x.from) - t0) * PX + 1}px;height:${Math.max(18, (toMin(x.to) - toMin(x.from)) * PX - 2)}px;left:${(x.lane / n) * 100}%;width:calc(${100 / n}% - 3px);--c:${esc(x.color || '#dfe6ee')}">
          ${dot}<div class="sp-subj">${show(x.subj)}</div>
          <div class="sp-meta">${show(x.teach, true)}${x.room.length ? ' · ' + show(x.room, true) : ''}</div>
          ${tag}
        </div>`;
      }
      html += '</div></div>';
    }
    grid.innerHTML = html;
    grid.dataset.t0 = t0; grid.dataset.t1 = t1; grid.dataset.px = PX;
    placeNow(grid);
    grid.onclick = (e) => { const c = e.target.closest('.sp-card'); if (c) lessonSheet(per[+c.dataset.i]); };
    body.appendChild(grid);
    const legend = document.createElement('p');
    legend.className = 'hint small sp-legend';
    legend.innerHTML = '<span class="lg cancel">Entfall</span> <span class="lg subst">Vertretung / Raumänderung</span> <span class="lg exam">Prüfung / Klausur</span> <span><span class="sp-nowlg"></span> jetzt</span> <span><span class="sp-dot open"></span> Hausaufgabe offen</span> <span><span class="sp-dot done"></span> Hausaufgabe erledigt</span>';
    body.appendChild(legend);
  }
  // roter Pfeil mit Linie: aktuelle Uhrzeit am heutigen Tag (wie in Untis), läuft jede halbe Minute mit
  function placeNow(grid) {
    const el = grid && grid.querySelector('.sp-now');
    if (!el) return;
    const t0 = +grid.dataset.t0, t1 = +grid.dataset.t1, px = +grid.dataset.px, d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    // immer sichtbar: vor bzw. nach dem Unterricht am oberen/unteren Rand, mit der Uhrzeit daneben
    el.hidden = false;
    el.style.top = ((Math.min(t1, Math.max(t0, m)) - t0) * px) + 'px';
    el.title = el.dataset.t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  setInterval(() => { if ($('schoolModal') && !$('schoolModal').hidden && tab === 'plan') placeNow(document.querySelector('#schoolBody .sp-grid')); }, 30000);
  // Klausuren an die passenden Stunden hängen (gleiches Fach am Tag; mit Uhrzeit nur die Stunden in dieser Zeit)
  function examMatches(k, x) {
    if (k.geloescht || k.datum !== x.day) return false;
    const names = x.subj.map((s) => s.name.toLowerCase());
    const hit = (k.fachId && x.subj.some((s) => s.id === k.fachId)) || (k.kurs && names.includes(k.kurs.toLowerCase()));
    if (!hit) return false;
    if (k.von) { const a = toMin(k.von), b = k.bis ? toMin(k.bis) : a + 90; return toMin(x.from) < b && toMin(x.to) > a; }
    return true;
  }
  function assignExams(per) { for (const x of per) x.klausur = exams.find((k) => examMatches(k, x)) || null; }
  // jede Hausaufgabe genau einer Stunde zuordnen: gleiche Uhrzeit, sonst die erste stattfindende Stunde des Fachs an dem Tag
  function assignHomework(per) {
    for (const x of per) x.hw = [];
    for (const h of homework) {
      if (h.geloescht || !h.faellig || !h.fachId) continue;
      const cand = per.filter((x) => x.day === h.faellig && x.subj.some((s) => s.id === h.fachId)).sort((a, b) => toMin(a.from) - toMin(b.from));
      if (!cand.length) continue;
      const hit = (h.zeit && cand.find((x) => x.from === h.zeit)) || cand.find((x) => !x.cancelled) || cand[0];
      hit.hw.push(h);
    }
  }
  function lessonSheet(x) {
    const names = (arr) => arr.map((v) => (v.old ? `${esc(v.full || v.name)} <span class="hint">(statt ${esc(v.old)})</span>` : esc(v.full || v.name) + (v.missing ? ' <span class="hint">(fehlt)</span>' : ''))).join(', ') || '–';
    const hw = x.hw || [];
    sheet(`<h3>${esc((x.fach && x.fach.longName) || x.subj.map((s) => s.name).join(', '))}</h3>
      <p>${fmtDay(x.day)}, ${x.from}–${x.to}${x.cancelled ? ' · <b class="red">Entfall</b>' : ''}${x.exam ? ' · <b>Prüfung</b>' : ''}${x.subst && !x.cancelled ? ' · <b class="orange">Vertretung/Änderung</b>' : ''}</p>
      <table class="sp-detail"><tr><td>Lehrkraft</td><td>${names(x.teach)}</td></tr><tr><td>Raum</td><td>${names(x.room)}</td></tr><tr><td>Klasse</td><td>${names(x.klasse)}</td></tr></table>
      ${x.text.map((t) => `<p class="sp-note">${esc(t)}</p>`).join('')}
      ${hw.length ? '<h4>Hausaufgaben bis zu dieser Stunde</h4>' + hw.map((h) => `<p><span class="sp-dot ${h.erledigt ? 'done' : 'open'}"></span> ${h.erledigt ? '<s>' + esc(h.text) + '</s> (erledigt)' : esc(h.text)}</p>`).join('') : ''}
      <div class="row"><button class="btn primary" data-a="ha">+ Hausaufgabe für ${esc(x.subj.map((s) => s.name).join(', ') || 'diese Stunde')}</button></div>`,
    (a) => { if (a === 'ha') editHomework({ fachId: x.subj[0] && x.subj[0].id }); });
  }

  // ---- kleines Blatt über dem Fenster ----
  function sheet(html, onAct) {
    let s = $('schoolSheet');
    if (!s) { s = document.createElement('div'); s.id = 'schoolSheet'; document.body.appendChild(s); }
    s.innerHTML = `<div class="ss-box"><button class="x ss-close">✕</button>${html}</div>`;
    s.hidden = false;
    s.onclick = (e) => {
      if (e.target === s || e.target.closest('.ss-close')) { s.hidden = true; return; }
      const a = e.target.closest('[data-a]');
      if (a && onAct) onAct(a.dataset.a, a, s);
    };
    return s;
  }

  // ---------------- Hausaufgaben ----------------
  function subjName(id) { const s = subjects.find((x) => x.id === id); return s ? s.name : ''; }
  function subjColor(id) { const s = subjects.find((x) => x.id === id); return (s && s.backColor) || '#dfe6ee'; }
  function renderHomework() {
    const body = $('schoolBody');
    const open = homework.filter((h) => !h.erledigt).sort((a, b) => String(a.faellig || '9').localeCompare(String(b.faellig || '9')) || (a.erstellt || 0) - (b.erstellt || 0));
    const done = homework.filter((h) => h.erledigt).sort((a, b) => (b.geaendert || 0) - (a.geaendert || 0)).slice(0, 20);
    const today = ymd(new Date()), tomorrow = ymd(addDays(new Date(), 1));
    const when = (h) => !h.faellig ? (h.offen ? 'wird übertragen …' : 'Datum folgt') : h.faellig < today ? `überfällig (${fmtDay(h.faellig)})` : h.faellig === today ? 'heute' : h.faellig === tomorrow ? 'morgen' : 'bis ' + fmtDay(h.faellig);
    let html = '<div class="row"><button class="btn primary" data-a="neu">+ Neue Hausaufgabe</button><div class="spacer"></div><span class="hint small">Erinnerung per Mail am Tag vorher um 16 Uhr</span></div>';
    if (!open.length) html += '<p class="hint">Keine offenen Hausaufgaben. 🎉</p>';
    for (const h of open) {
      html += `<div class="ha-item${h.faellig && h.faellig <= tomorrow ? ' soon' : ''}" data-id="${esc(h.id)}">
        <button class="ha-check" data-a="done" title="Erledigt"></button>
        <span class="ha-subj" style="--c:${esc(subjColor(h.fachId))}">${esc(h.fach || subjName(h.fachId) || '–')}</span>
        <div class="ha-text"><div>${esc(h.text || '(ohne Text)')}</div><div class="hint small">${when(h)}${h.zeit ? ', ' + h.zeit : ''}${h.quelle === 'erkannt' ? ' · automatisch erkannt' : ''}${h.notiz ? ' · <a data-a="notiz">zur Notiz</a>' : ''}</div></div>
        <button class="btn" data-a="edit">✎</button></div>`;
    }
    if (done.length) html += '<details class="ha-done"><summary>Erledigt</summary>' + done.map((h) => `<div class="ha-item done" data-id="${esc(h.id)}"><button class="ha-check on" data-a="undo"></button><span class="ha-subj" style="--c:${esc(subjColor(h.fachId))}">${esc(h.fach || '–')}</span><div class="ha-text">${esc(h.text)}</div></div>`).join('') + '</details>';
    body.innerHTML = html;
    body.onclick = async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a || tab !== 'ha') return;
      const it = a.closest('.ha-item'), h = it && homework.find((x) => x.id === it.dataset.id);
      if (a.dataset.a === 'neu') return editHomework({});
      if (!h) return;
      if (a.dataset.a === 'done' || a.dataset.a === 'undo') { h.erledigt = a.dataset.a === 'done'; h.geaendert = Date.now(); render(); await syncHomework(h); render(); }
      if (a.dataset.a === 'edit') editHomework(h);
      if (a.dataset.a === 'notiz' && h.notiz) { $('schoolModal').hidden = true; H.openAt(h.notiz, h.seite || 0); }
    };
  }
  // Dialog: neue oder bestehende Hausaufgabe (from = Vorgaben, z. B. aus einer Notiz)
  async function editHomework(from, recognize) {
    await ensureSubjects();
    const isNew = !from.id;
    const h = isNew ? { id: 'ha-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), erstellt: Date.now(), ...from } : from;
    if (isNew && !h.fachId && from.raten) { const g = guessSubject(from.raten); if (g) h.fachId = g.id; }
    const opts = subjects.slice().sort((a, b) => (a.longName || a.name).localeCompare(b.longName || b.name, 'de'))
      .map((s) => `<option value="${s.id}"${s.id === h.fachId ? ' selected' : ''}>${esc(s.longName || s.name)} (${esc(s.name)})</option>`).join('');
    const s = sheet(`<h3>${isNew ? 'Neue Hausaufgabe' : 'Hausaufgabe'}</h3>
      <label>Was?<textarea id="haText" rows="3" placeholder="z. B. S. 56 Nr. 4 a–c">${esc(h.text || '')}</textarea></label>
      <label>Fach<select id="haFach"><option value="">– Fach wählen –</option>${opts}</select></label>
      <label>Bis wann?<select id="haWann"><option value="auto"${h.festesDatum ? '' : ' selected'}>Nächste Stunde des Fachs (automatisch)</option><option value="fix"${h.festesDatum ? ' selected' : ''}>Bestimmtes Datum</option></select></label>
      <input id="haDate" type="date" value="${esc(h.faellig || '')}"${h.festesDatum ? '' : ' hidden'}>
      <p id="haDue" class="hint small"></p>
      ${subjects.length ? '' : '<p class="hint small">Fächer kommen aus WebUntis; dafür den Heimserver mit WebUntis verbinden (Einstellungen → Schule).</p>'}
      <div class="row">${isNew ? '' : '<button class="btn danger" data-a="del">Löschen</button>'}<div class="spacer"></div><button class="btn primary" data-a="save">Speichern</button></div>`,
    async (a) => {
      if (a === 'del') { if (!confirm('Hausaufgabe löschen?')) return; h.geloescht = true; homework = homework.filter((x) => x !== h); s.hidden = true; render(); await syncHomework(h); return; }
      if (a !== 'save') return;
      h.text = $('haText').value.trim();
      h.fachId = +$('haFach').value || null;
      h.fach = subjName(h.fachId);
      if (!h.text) { alert('Bitte eintragen, was zu tun ist.'); return; }
      const fix = $('haWann').value === 'fix';
      if (fix && !$('haDate').value) { alert('Bitte ein Datum wählen.'); return; }
      h.festesDatum = fix;
      h.faellig = fix ? $('haDate').value : null;
      if (isNew) homework.push(h);
      h.offen = true;
      s.hidden = true;
      if (tab === 'ha' && !$('schoolModal').hidden) render();
      // an den Heimserver: der rechnet das Datum aus (nächste Stunde des Fachs) und erinnert
      const { offen, festesDatum, zeit, erinnert, ...send } = h;
      try {
        const r = await post('/schule/hausaufgabe', send);
        Object.assign(h, r.hausaufgabe); delete h.offen;
        H.status(h.faellig ? `Hausaufgabe gespeichert: bis ${fmtDay(h.faellig)}` : 'Hausaufgabe gespeichert', 2500);
      } catch (e) { H.status('Gespeichert (wird übertragen, sobald der Heimserver erreichbar ist)', 3000); }
      await H.store.set('hausaufgaben', homework);
      changed();
      if (!$('schoolModal').hidden) render();
    });
    let manual = false;
    s.querySelector('#haWann').onchange = (e) => { manual = true; s.querySelector('#haDate').hidden = e.target.value !== 'fix'; };
    s.querySelector('#haDate').onchange = () => { manual = true; };
    const autoDate = () => {
      const r = parseDue(s.querySelector('#haText').value);
      s.querySelector('#haDue').textContent = r ? `Erkannt: „${r.wort}“ → fällig ${fmtDay(r.tag)}` : '';
      if (!r || manual) return;
      s.querySelector('#haWann').value = 'fix'; s.querySelector('#haDate').value = r.tag; s.querySelector('#haDate').hidden = false;
    };
    s.querySelector('#haText').oninput = autoDate;
    if (isNew) autoDate();
    if (recognize) {   // Handschrift wird gelesen: Feld füllt sich, sobald der Text da ist
      const ta = s.querySelector('#haText'), due = s.querySelector('#haDue');
      ta.placeholder = 'Handschrift wird gelesen …'; due.textContent = 'Handschrift wird gelesen …';
      recognize.then((t) => {
        if (!t) { due.textContent = 'Nichts erkannt – bitte eintippen.'; return; }
        if (!ta.value.trim()) ta.value = t;
        autoDate();
        if (!due.textContent) due.textContent = 'Erkannt – bitte kurz prüfen.';
      }, (e) => { due.textContent = 'Konnte die Handschrift nicht lesen: ' + e.message; ta.placeholder = 'z. B. S. 56 Nr. 4 a–c'; });
    }
    setTimeout(() => s.querySelector('#haText').focus(), 50);
  }

  // ---------------- Klausuren ----------------
  let exams = [], calMonth = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })();
  async function loadExams() {
    exams = (await H.store.get('klausuren')) || [];
    try {
      const r = await api('/schule/klausuren');
      const map = new Map(r.liste.map((k) => [k.id, k]));
      for (const k of exams) if (k.offen) map.set(k.id, k);
      exams = [...map.values()];
      await H.store.set('klausuren', exams);
    } catch (e) { /* offline */ }
    return exams;
  }
  async function saveExam(k) {
    k.offen = true;
    if (!exams.includes(k)) exams.push(k);
    await H.store.set('klausuren', exams);
    try { const { offen, ...send } = k; const r = await post('/schule/klausur', send); Object.assign(k, r.klausur); delete k.offen; }
    catch (e) { /* später */ }
    await H.store.set('klausuren', exams);
  }
  const examSig = (k) => [k.datum, k.von, k.bis, k.fach, k.kurs, k.art, k.raum, k.notiz].join('|');
  const examTitle = (k) => `${k.art || 'Klausur'} ${k.fach || k.kurs || ''}`.trim();
  // Uhrzeit aus den Stunden („3-4“) oder aus dem Stundenplan des Tages (Stunden des Kurses)
  async function examTime(k) {
    if (k.von) return;
    let d = null;
    try { d = await loadPlan(monday(new Date(k.datum + 'T12:00'))); } catch (e) { d = planData; }
    const rows = timeRows(d || {});
    const m = /(\d{1,2})\s*(?:[-–.]+\s*(\d{1,2}))?/.exec(k.stunden || '');
    if (m && rows.length) {
      const a = rows[+m[1] - 1], b = rows[(+(m[2] || m[1])) - 1];
      if (a && b) { k.von = a.from; k.bis = b.to; return; }
    }
    if (!d || !k.kurs) return;
    const ls = (d.perioden || []).map((p) => periodInfo(p, d)).filter((x) => x.day === k.datum && x.subj.some((s) => s.name.toLowerCase() === k.kurs.toLowerCase()))
      .sort((a, b) => toMin(a.from) - toMin(b.from));
    if (ls.length) { k.von = ls[0].from; k.bis = ls[ls.length - 1].to; k.fachId = k.fachId || (ls[0].subj[0] && ls[0].subj[0].id); }
  }
  // eigene Kurse aus dem Stundenplan (Code, Fach, Lehrkraft) – damit Claude im Plan die richtigen findet
  async function myCourses() {
    let d = planData;
    try { d = await loadPlan(monday(new Date())); } catch (e) { /* offline */ }
    const m = new Map();
    for (const p of (d && d.perioden) || []) {
      const x = periodInfo(p, d);
      for (const s of x.subj) if (!m.has(s.name)) m.set(s.name, { kurs: s.name, fach: s.full || '', lehrer: x.teach.map((t) => t.old || t.name).join(', ') });
    }
    return [...m.values()];
  }
  function schoolYearText() { const d = new Date(), y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1; return `${y}/${String(y + 1).slice(2)} (August–Dezember = ${y}, Januar–Juli = ${y + 1})`; }

  let recognizing = false;
  async function recognizeExams({ image, noteId, page, words, auto }) {
    if (recognizing) return;
    recognizing = true;
    H.status('Klausurenplan wird gelesen …', 60000);
    try {
      await loadExams();
      await ensureSubjects();
      const courses = await myCourses();
      const prompt = `Das Bild ist ein Ausschnitt aus meinem Klausurenplan (Schule, Oberstufe). Heute ist ${ymd(new Date())}, Schuljahr ${schoolYearText()}.

Welche Klausuren betreffen mich?
1. Wenn Einträge mit Textmarker farbig markiert (hinterlegt) sind: NUR die markierten Einträge (markiert = true).
2. Sonst: nur Einträge, die zu meinen Kursen passen (Kurs-Code, Fach oder Lehrkraft), Liste unten.
3. Wenn nichts davon passt: gib eine leere Liste zurück und erkläre in „hinweis“ warum.

Meine Kurse (Kurs-Code · Fach · Lehrkraft):
${courses.map((c) => `- ${c.kurs} · ${c.fach || '?'} · ${c.lehrer || '?'}`).join('\n') || '(Stundenplan nicht verfügbar)'}

Für jede Klausur: datum als JJJJ-MM-TT, fach (wie im Plan, ausgeschrieben wenn möglich), kurs (passender Kurs-Code aus meiner Liste, sonst leer), art (Klausur, Test, Arbeit, GFS, Nachschreibtermin …), stunden (z. B. "3-4", wenn angegeben), von/bis (HH:MM, nur wenn im Plan steht), raum, notiz (Sonstiges, kurz).`;
      const r = await H.askBridge({ mode: 'klausuren', image, prompt });
      const found = (r.klausuren || []).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k.datum || ''));
      const added = [], same = [];
      for (const f of found) {
        const dup = exams.find((k) => !k.geloescht && k.datum === f.datum && ((f.kurs && k.kurs === f.kurs) || (k.fach || '').toLowerCase() === (f.fach || '').toLowerCase()));
        if (dup) { same.push(dup); continue; }
        const k = { id: 'kl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), datum: f.datum, fach: f.fach || f.kurs || '', kurs: f.kurs || '',
          art: f.art || 'Klausur', stunden: f.stunden || '', von: f.von || '', bis: f.bis || '', raum: f.raum || '', notiz: f.notiz || '',
          notizId: noteId, seite: page, quelle: auto ? 'markiert' : 'plan' };
        const s = subjects.find((x) => k.kurs && x.name.toLowerCase() === k.kurs.toLowerCase());
        if (s) k.fachId = s.id;
        await examTime(k);
        await saveExam(k);
        added.push(k);
      }
      H.status(added.length ? `${added.length} Klausur${added.length === 1 ? '' : 'en'} eingetragen` : 'Keine neuen Klausuren gefunden', 4000);
      sheet(`<h3>Klausurenplan</h3>
        ${added.length ? `<p>Neu eingetragen:</p>${added.map((k) => `<p class="kl-row"><b>${fmtDay(k.datum)}</b> ${k.von ? k.von + '–' + (k.bis || '') + ' · ' : ''}${esc(examTitle(k))}${k.kurs ? ' (' + esc(k.kurs) + ')' : ''}${k.raum ? ' · ' + esc(k.raum) : ''}</p>`).join('')}` : '<p>Keine neuen Klausuren.</p>'}
        ${same.length ? `<p class="hint small">Schon im Kalender: ${same.map((k) => fmtDay(k.datum) + ' ' + esc(k.fach)).join(', ')}</p>` : ''}
        ${r.hinweis ? `<p class="hint small">${esc(r.hinweis)}</p>` : ''}
        <p class="hint small">Erinnerung im Google Kalender: 1 Woche, 2 Tage und 1 Tag vorher.</p>
        <div class="row"><button class="btn" data-a="kal">Kalender öffnen</button><div class="spacer"></div><button class="btn primary" data-a="ok">OK</button></div>`,
      (a, el, s) => { s.hidden = true; if (a === 'kal') open('kal'); });
      changed();
      if (added.length) syncCalendar(true);
    } catch (e) { H.status('Klausurenplan: ' + e.message, 6000); }
    finally { recognizing = false; }
  }

  // gleiche Klausur = gleicher Tag, gleiches Fach, gleiche Art (unabhängig davon, wie oft sie erkannt wurde)
  const examKey = (k) => [k.datum, String(k.fach || '').toLowerCase().replace(/[^a-z0-9äöüß]/g, ''), String(k.art || 'Klausur').toLowerCase()].join('|');
  // ---- Google Kalender: Klausuren mit Erinnerungen 1 Woche, 2 Tage, 1 Tag vorher ----
  function gEvent(k) {
    const timed = !!k.von;
    const rem = [7, 2, 1].map((d) => ({ method: 'popup', minutes: timed ? d * 1440 : d * 1440 - 540 }));   // ganztägig: am Vortag 9 Uhr usw.
    const ev = {
      summary: examTitle(k) + (k.kurs && k.kurs !== k.fach ? ` (${k.kurs})` : ''),
      location: k.raum || undefined,
      description: [k.stunden && `${k.stunden}. Stunde`, k.notiz, 'Eingetragen von der Handschrift-App'].filter(Boolean).join('\n'),
      colorId: '11',
      reminders: { useDefault: false, overrides: rem },
      extendedProperties: { private: { hsApp: '1', hsKey: examKey(k) } },
    };
    if (timed) {
      const end = k.bis || (() => { const m = toMin(k.von) + 90; return pad(Math.floor(m / 60)) + ':' + pad(m % 60); })();
      ev.start = { dateTime: `${k.datum}T${k.von}:00`, timeZone: 'Europe/Berlin' };
      ev.end = { dateTime: `${k.datum}T${end}:00`, timeZone: 'Europe/Berlin' };
    } else {
      ev.start = { date: k.datum };
      ev.end = { date: ymd(addDays(new Date(k.datum + 'T12:00'), 1)) };
    }
    return ev;
  }
  let syncing = false, calErr = '';
  async function syncCalendar(interactive) {
    if (syncing || !H.hasGoogle()) return;
    syncing = true; calErr = '';
    try {
      await loadExams();
      let n = 0;
      // doppelte Klausuren in der App: nur eine behalten
      const seen = new Map();
      for (const k of exams) {
        if (k.geloescht) continue;
        const key = examKey(k), first = seen.get(key);
        if (!first) { seen.set(key, k); continue; }
        if (!first.gcalId && k.gcalId) { first.gcalId = k.gcalId; first.gcalSig = ''; }
        k.geloescht = true; k.gcalId = ''; await saveExam(k); await saveExam(first);
      }
      // alle Termine der App im Kalender holen (neue mit Kennung, ältere am Beschreibungstext erkennen)
      const evs = new Map();
      for (const q of ['?privateExtendedProperty=' + encodeURIComponent('hsApp=1'), '?q=' + encodeURIComponent('Eingetragen von der Handschrift-App')]) {
        try {
          const r = await H.calendar('GET', q + '&maxResults=2500&singleEvents=true&timeMin=' + encodeURIComponent(new Date(Date.now() - 400 * 864e5).toISOString()));
          for (const ev of (r && r.items) || []) if (ev.status !== 'cancelled') evs.set(ev.id, ev);
        } catch (e) { /* ohne Liste wie bisher weiter */ }
      }
      const evDay = (ev) => (ev.start && (ev.start.date || String(ev.start.dateTime || '').slice(0, 10))) || '';
      const evKey = (ev) => (ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.hsKey) || '';
      const used = new Set();
      for (const k of exams) {
        if (k.geloescht) continue;
        const key = examKey(k), title = examTitle(k);
        const mine = [...evs.values()].filter((ev) => !used.has(ev.id) && (evKey(ev) === key || (!evKey(ev) && evDay(ev) === k.datum && String(ev.summary || '').startsWith(title))));
        if (!mine.length) continue;
        const keep = mine.find((ev) => ev.id === k.gcalId) || mine[0];
        used.add(keep.id);
        if (k.gcalId !== keep.id) { k.gcalId = keep.id; k.gcalSig = ''; await saveExam(k); }
        for (const ev of mine) if (ev !== keep) { await H.calendar('DELETE', '/' + encodeURIComponent(ev.id)); evs.delete(ev.id); n++; }
      }
      for (const k of exams) {
        if (k.geloescht) {
          if (k.gcalId) { await H.calendar('DELETE', '/' + encodeURIComponent(k.gcalId)); k.gcalId = ''; await saveExam(k); n++; }
          continue;
        }
        const sig = examSig(k);
        if (k.gcalId && k.gcalSig === sig) continue;
        const ev = gEvent(k);
        let r = null;
        if (k.gcalId) { try { r = await H.calendar('PATCH', '/' + encodeURIComponent(k.gcalId), ev); } catch (e) { if (!/404|410/.test(e.message)) throw e; } }
        if (!r) r = await H.calendar('POST', '', ev);
        k.gcalId = r.id; k.gcalSig = sig;
        await saveExam(k); n++;
      }
      if (n) H.status(`Google Kalender: ${n} Termin${n === 1 ? '' : 'e'} aktualisiert`, 3000);
    } catch (e) { calErr = e.message; if (interactive) H.status(e.message, 7000); }
    finally { syncing = false; if (tab === 'kal' && !$('schoolModal').hidden) render(); }
  }

  // ---- Kalender (Monat): Klausuren und Hausaufgaben ----
  function renderCalendar() {
    const body = $('schoolBody');
    const m0 = calMonth, first = monday(m0), today = ymd(new Date());
    const months = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    let html = `<div class="sp-head"><button class="btn" data-m="-1">‹</button><button class="btn" data-m="0">Heute</button><button class="btn" data-m="1">›</button>
      <b class="sp-title">${months[m0.getMonth()]} ${m0.getFullYear()}</b><span class="spacer"></span>
      <button class="btn" data-m="neu">+ Klausur</button><button class="btn" data-m="g" title="Klausuren mit Google Kalender abgleichen">Google Kalender ↻</button></div>`;
    if (calErr) html += `<p class="hint small red">${esc(calErr)}</p>`;
    html += '<div class="kal-grid">' + DAYS.map((d) => `<div class="kal-dh">${d}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = addDays(first, i), ds = ymd(d);
      if (i >= 35 && d.getMonth() !== m0.getMonth()) break;
      const ex = exams.filter((k) => !k.geloescht && k.datum === ds);
      const hw = homework.filter((h) => !h.geloescht && h.faellig === ds);
      html += `<div class="kal-day${d.getMonth() !== m0.getMonth() ? ' other' : ''}${ds === today ? ' today' : ''}"><div class="kal-n">${d.getDate()}</div>
        ${ex.map((k) => `<div class="kal-ex" data-k="${esc(k.id)}" title="${esc(examTitle(k))}">${k.von ? k.von + ' ' : ''}${esc(k.art === 'Klausur' ? (k.kurs || k.fach) : examTitle(k))}${k.gcalId ? '' : ' <span title="noch nicht im Google Kalender">⏳</span>'}</div>`).join('')}
        ${hw.map((h) => `<div class="kal-hw${h.erledigt ? ' done' : ''}"><span class="sp-dot ${h.erledigt ? 'done' : 'open'}"></span> ${esc(h.fach || subjName(h.fachId) || 'HA')}</div>`).join('')}
      </div>`;
    }
    html += '</div><p class="hint small sp-legend"><span class="kal-ex lg">Klausur</span> <span><span class="sp-dot open"></span> Hausaufgabe offen</span> <span><span class="sp-dot done"></span> erledigt</span> <span>⏳ noch nicht im Google Kalender</span></p>';
    html += '<p class="hint small">Klausuren eintragen: Klausurenplan als Notiz (Titel mit „Klausur“) öffnen und deine Klausuren mit dem Textmarker markieren – die App liest sie nach 15 Sekunden ein. Oder mit dem KI-Lasso umkreisen → „📅 Klausuren“.</p>';
    body.innerHTML = html;
    body.onclick = (e) => {
      if (tab !== 'kal') return;
      const b = e.target.closest('[data-m]');
      if (b) {
        const v = b.dataset.m;
        if (v === 'g') return syncCalendar(true);
        if (v === 'neu') return editExam({});
        calMonth = v === '0' ? new Date(new Date().getFullYear(), new Date().getMonth(), 1) : new Date(m0.getFullYear(), m0.getMonth() + +v, 1);
        return render();
      }
      const k = e.target.closest('[data-k]');
      if (k) editExam(exams.find((x) => x.id === k.dataset.k));
    };
  }
  function editExam(k0) {
    const isNew = !k0.id;
    const k = isNew ? { id: 'kl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), art: 'Klausur', quelle: 'hand', datum: ymd(new Date()) } : k0;
    const s = sheet(`<h3>${isNew ? 'Neue Klausur' : esc(examTitle(k))}</h3>
      <label>Fach / Kurs<input id="klFach" type="text" value="${esc(k.fach || '')}" placeholder="z. B. Mathematik"></label>
      <label>Kurs-Code (wie im Stundenplan)<input id="klKurs" type="text" value="${esc(k.kurs || '')}" placeholder="z. B. 3m2"></label>
      <label>Art<input id="klArt" type="text" value="${esc(k.art || 'Klausur')}"></label>
      <label>Datum<input id="klDatum" type="date" value="${esc(k.datum || '')}"></label>
      <div class="row"><label>von<input id="klVon" type="time" value="${esc(k.von || '')}"></label><label>bis<input id="klBis" type="time" value="${esc(k.bis || '')}"></label></div>
      <label>Raum<input id="klRaum" type="text" value="${esc(k.raum || '')}"></label>
      <label>Notiz<input id="klNotiz" type="text" value="${esc(k.notiz || '')}"></label>
      <p class="hint small">${k.gcalId ? 'Im Google Kalender eingetragen (Erinnerung 1 Woche, 2 Tage, 1 Tag vorher).' : 'Wird in den Google Kalender eingetragen.'}</p>
      <div class="row">${isNew ? '' : '<button class="btn danger" data-a="del">Löschen</button>'}<div class="spacer"></div><button class="btn primary" data-a="save">Speichern</button></div>`,
    async (a) => {
      if (a === 'del') {
        if (!confirm('Klausur löschen? (auch aus dem Google Kalender)')) return;
        k.geloescht = true; s.hidden = true; await saveExam(k); render(); syncCalendar(true); return;
      }
      if (a !== 'save') return;
      const v = (id) => s.querySelector('#' + id).value.trim();
      if (!v('klFach') && !v('klKurs')) { alert('Bitte Fach oder Kurs eintragen.'); return; }
      if (!v('klDatum')) { alert('Bitte ein Datum wählen.'); return; }
      Object.assign(k, { fach: v('klFach') || v('klKurs'), kurs: v('klKurs'), art: v('klArt') || 'Klausur', datum: v('klDatum'), von: v('klVon'), bis: v('klBis'), raum: v('klRaum'), notiz: v('klNotiz') });
      const sub = subjects.find((x) => k.kurs && x.name.toLowerCase() === k.kurs.toLowerCase());
      if (sub) k.fachId = sub.id;
      s.hidden = true;
      await saveExam(k); render(); syncCalendar(true);
    });
  }

  // ---------------- Abwesenheiten ----------------
  function schoolYearStart() { const d = new Date(); const y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1; return `${y}-08-01`; }
  async function loadAbsences() {
    absences = null; absErr = ''; render();
    try { absences = await api(`/schule/fehlzeiten?von=${schoolYearStart()}&bis=${ymd(new Date())}`); H.store.set('untisFehlzeiten', absences); }
    catch (e) { absErr = e.message; const st = await H.store.get('untisFehlzeiten'); if (st) { absences = st; absErr = 'offline – zuletzt geladener Stand'; } }
    if (tab === 'abs') render();
  }
  function renderAbsences() {
    const body = $('schoolBody');
    if (!absences) { body.innerHTML = absErr ? `<p class="hint">${esc(absErr)}</p>` : '<p class="hint">lädt …</p>'; return; }
    const reasons = (planData && planData.absenzgruende) || [];
    const startOf = (a) => a.startDateTime || (dateOf(a.startDate || a.date) + 'T' + hhmm(a.startTime));
    const endOf = (a) => a.endDateTime || (dateOf(a.endDate || a.startDate || a.date) + 'T' + hhmm(a.endTime));
    const list = (absences.abwesenheiten || []).slice().sort((a, b) => String(startOf(b)).localeCompare(String(startOf(a))));
    const STATUS = { 1: 'entschuldigt', 2: 'nicht entschuldigt', 3: 'nicht akzeptiert' };
    const stName = (a) => { const id = a.excuse && a.excuse.excuseStatusId; const st = lookup((planData && planData.entschuldigung) || [], id); return st ? st.longName || st.name : STATUS[id] || (a.excused ? 'entschuldigt' : 'noch nicht entschuldigt'); };
    const isExcused = (a) => a.excused === true;
    const offen = list.filter((a) => !isExcused(a)).length;
    let html = `<p>${list.length} Abwesenheit${list.length === 1 ? '' : 'en'} seit ${fmtDay(schoolYearStart())} · <b>${list.length - offen}</b> entschuldigt · <b class="${offen ? 'red' : ''}">${offen}</b> nicht entschuldigt</p>`;
    if (absErr) html += `<p class="hint small">${esc(absErr)}</p>`;
    html += '<div class="abs-list">';
    for (const a of list) {
      const s0 = String(startOf(a)), s1 = String(endOf(a));
      const d0 = s0.slice(0, 10), d1 = s1.slice(0, 10), t0 = hhmm(s0.slice(11)), t1 = hhmm(s1.slice(11));
      const reason = a.absenceReason || (lookup(reasons, a.absenceReasonId || a.reasonId) || {}).name || a.reason || '';
      const ex = isExcused(a);
      html += `<div class="abs-item ${ex ? 'ok' : 'open'}"><div><b>${fmtDay(d0)}${d1 !== d0 ? ' – ' + fmtDay(d1) : ''}</b> ${t0 ? `${t0}–${t1}` : ''}</div>
        <div class="hint small">${esc(reason)}${a.text ? ' · ' + esc(a.text) : ''}${a.excuse && a.excuse.text ? ' · ' + esc(a.excuse.text) : ''}</div>
        <span class="abs-state">${esc(stName(a))}</span></div>`;
    }
    html += '</div>';
    if (!list.length) html += '<p class="hint">Keine Abwesenheiten in diesem Schuljahr.</p>';
    body.innerHTML = html;
  }

  // ---------------- Push-Erinnerungen auf diesem Gerät ----------------
  async function enablePush(name) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Dieser Browser kann keine Push-Nachrichten');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/push/schluessel');
    const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (sub) {   // anderer Server-Schlüssel? dann neu abonnieren
      const k = sub.options && sub.options.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
      if (k && (k.length !== raw.length || k.some((v, i) => v !== raw[i]))) { await sub.unsubscribe(); sub = null; }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
    await post('/push/abo', { sub: sub.toJSON(), geraet: name });
    await H.store.set('pushGeraet', name);
  }

  // ---------------- Einstellungen ----------------
  async function renderSettings() {
    const box = $('schoolSettings');
    if (!box) return;
    const b = await H.bridge();
    const info = $('untisInfo'), pinfo = $('pushInfo');
    if (!b) { info.textContent = 'Zuerst den Heimserver eintragen (oben bei „Claude fragen“), darüber läuft WebUntis.'; return; }
    info.textContent = 'Prüfe Verbindung …';
    try {
      const s = await api('/schule/status');
      info.textContent = !s.untis ? 'Noch nicht mit WebUntis verbunden.' : s.fehler ? 'WebUntis: ' + s.fehler : `Verbunden: ${s.name} (${s.schule})`;
      $('untisForm').hidden = !!(s.untis && !s.fehler);
      $('untisDisconnect').hidden = !s.untis;
    } catch (e) { info.textContent = e.message; }
    try {
      const m = await api('/schule/mail');
      $('mailInfo').textContent = m.eingerichtet ? `Erinnerungen gehen per Mail an ${m.adresse}.` : 'Noch keine Mail-Erinnerung eingerichtet.';
      $('mailOff').hidden = !m.eingerichtet;
      if (m.adresse && !$('mailAddr').value) $('mailAddr').value = m.adresse;
    } catch (e) { $('mailInfo').textContent = ''; }
    try {
      const g = await api('/push/geraete');
      const mine = await H.store.get('pushGeraet');
      const sub = 'serviceWorker' in navigator && (await (await navigator.serviceWorker.ready).pushManager.getSubscription());
      pinfo.textContent = (g.geraete.length ? 'Erinnerungen gehen an: ' + g.geraete.map((x) => x.geraet).join(', ') : 'Noch kein Gerät für Erinnerungen eingerichtet.')
        + (sub && mine ? ` (dieses Gerät: ${mine})` : '');
    } catch (e) { pinfo.textContent = ''; }
  }
  function bindSettings() {
    $('untisConnect').onclick = async () => {
      const user = $('untisUser').value.trim(), secret = $('untisSecret').value.trim();
      if (!user || !secret) { alert('Bitte Benutzername und Schlüssel aus der Untis-Freigabe eintragen.'); return; }
      $('untisInfo').textContent = 'Verbinde mit WebUntis …';
      try { const r = await post('/schule/untis', { user, secret }); $('untisSecret').value = ''; H.status('WebUntis verbunden: ' + r.name, 2500); subjects = []; ensureSubjects(); }
      catch (e) { alert(e.message); }
      renderSettings();
    };
    $('untisDisconnect').onclick = async () => { if (!confirm('WebUntis-Verbindung auf dem Heimserver löschen?')) return; await post('/schule/untis', { loeschen: true }).catch((e) => alert(e.message)); renderSettings(); };
    $('mailSave').onclick = async () => {
      const adresse = $('mailAddr').value.trim(), passwort = $('mailPass').value.trim();
      if (!adresse || !passwort) { alert('Bitte Gmail-Adresse und App-Passwort eintragen.'); return; }
      $('mailInfo').textContent = 'Prüfe bei Gmail und schicke eine Bestätigungs-Mail …';
      try { await post('/schule/mail', { adresse, passwort }); $('mailPass').value = ''; H.status('Mail-Erinnerung eingerichtet – schau in dein Postfach', 3500); }
      catch (e) { alert(e.message); }
      renderSettings();
    };
    $('mailTest').onclick = async () => {
      try { await post('/schule/mail-test', {}); H.status('Test-Mail verschickt', 2500); } catch (e) { alert(e.message); }
    };
    $('mailOff').onclick = async () => {
      if (!confirm('Mail-Erinnerungen ausschalten? (Adresse und App-Passwort werden vom Heimserver gelöscht)')) return;
      await post('/schule/mail', { loeschen: true }).catch((e) => alert(e.message));
      renderSettings();
    };
    $('pushEnable').onclick = async () => {
      const def = /Mobile/.test(navigator.userAgent) && Math.min(screen.width, screen.height) < 600 ? 'Handy' : 'Tablet';
      const name = prompt('Name für dieses Gerät:', def);
      if (!name) return;
      try { await enablePush(name); H.status('Erinnerungen auf diesem Gerät eingeschaltet', 2500); } catch (e) { alert(e.message); }
      renderSettings();
    };
    $('pushTest').onclick = async () => {
      try { const r = await post('/push/test', {}); H.status(`Test gesendet an ${r.gesendet} von ${r.geraete} Gerät(en)`, 3000); } catch (e) { alert(e.message); }
    };
    $('pairMake').onclick = async () => {
      try {
        const b = await H.bridge();
        const r = await post('/push/kopplung', {});
        $('pairInfo').innerHTML = `Auf dem Handy die App öffnen → Einstellungen → Schule → „Mit Tablet koppeln“ und eingeben:<br>Adresse: <b>${esc(b.url)}</b><br>Code: <b class="pair-code">${esc(r.code)}</b> (10 Minuten gültig)`;
      } catch (e) { alert(e.message); }
    };
    $('pairJoin').onclick = async () => {
      const url = prompt('Adresse des Heimservers (steht auf dem Tablet):', 'https://');
      if (!url) return;
      const code = prompt('6-stelliger Code vom Tablet:');
      if (!code) return;
      try {
        const r = await H.fetchB({ url }, '/koppeln', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.key) throw new Error(j.error || 'Koppeln fehlgeschlagen');
        await H.setBridge({ url: url.replace(/\/+$/, ''), key: j.key });
        await enablePush('Handy');
        H.status('Gekoppelt: Erinnerungen kommen jetzt auch auf dieses Gerät', 3500);
      } catch (e) { alert(e.message); }
      renderSettings();
    };
  }

  // Hausaufgabe aus der Notiz heraus (Auswahlmenü): Text vorschlagen, Fach aus Titel/Ordner raten
  async function fromNote({ text, noteId, page, words, rect, recognize }) {
    await ensureSubjects();
    editHomework({ text: text || '', notiz: noteId, seite: page, raten: words, rect, quelle: 'notiz' }, text ? null : recognize);
  }
  // vom System in der Handschrift gefunden (Texterkennung): ohne Rückfrage eintragen, in der Notiz markieren
  async function addDetected({ text, noteId, page, words }) {
    await ensureSubjects();
    const g = guessSubject(words || []);
    const due = parseDue(text);
    const h = { id: 'ha-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), erstellt: Date.now(), text,
      fachId: g ? g.id : null, fach: g ? g.name : '', notiz: noteId, seite: page, quelle: 'erkannt',
      faellig: due ? due.tag : null, festesDatum: !!due, offen: true };
    homework.push(h);
    await H.store.set('hausaufgaben', homework);
    const { offen, festesDatum, zeit, erinnert, raten, ...send } = h;
    try { const r = await post('/schule/hausaufgabe', send); Object.assign(h, r.hausaufgabe); delete h.offen; } catch (e) { /* später */ }
    await H.store.set('hausaufgaben', homework);
    changed();
    return h;
  }
  // Markierungen für eine Notiz (für die Zeichenfläche)
  function marksFor(noteId) {
    return homework.filter((h) => h.notiz === noteId && !h.geloescht).map((h) => ({ rect: h.rect, seite: h.seite || 0, done: !!h.erledigt, text: h.text }));
  }

  function init(hooks) {
    H = hooks;
    document.querySelectorAll('#schoolTabs [data-t]').forEach((b) => { b.onclick = () => { tab = b.dataset.t; open(tab); }; });
    $('schoolClose').onclick = () => { $('schoolModal').hidden = true; };
    bindSettings();
    H.store.get('hausaufgaben').then((l) => { homework = l || []; changed(); });
    H.store.get('klausuren').then((l) => { if (l && !exams.length) exams = l; });
    H.store.get('untisFaecher').then((l) => { if (l && !subjects.length) subjects = l; });
    // aus einer Benachrichtigung geöffnet
    if (location.hash === '#hausaufgaben') { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => open('ha'), 300); }
    if (location.hash === '#stundenplan') { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => open('plan'), 300); }
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.open === 'hausaufgaben') open('ha'); });
  }

  global.Schule = { init, open, renderSettings, fromNote, addDetected, marksFor, guessSubject, parseDue, recognizeExams, syncCalendar, _test: { periodInfo, timeRows, assignHomework } };
})(typeof self !== 'undefined' ? self : this);
