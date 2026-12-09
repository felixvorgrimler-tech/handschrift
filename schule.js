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
  }
  function render() {
    document.querySelectorAll('#schoolTabs [data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    $('schoolBody').innerHTML = '';
    if (tab === 'plan') renderPlan();
    else if (tab === 'ha') renderHomework();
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
        const cls = ['sp-card', x.cancelled && 'cancel', x.exam && 'exam', x.subst && 'subst', x.additional && 'extra', x.event && 'event'].filter(Boolean).join(' ');
        const show = (arr, chg) => arr.map((v) => (v.old ? `<s>${esc(v.old)}</s> <em${chg ? ' class="chg"' : ''}>${esc(v.name)}</em>` : v.missing ? `<s>${esc(v.name)}</s>` : esc(v.name))).join(', ');
        html += `<div class="${cls}" data-i="${per.indexOf(x)}" style="top:${(toMin(x.from) - t0) * PX + 1}px;height:${Math.max(18, (toMin(x.to) - toMin(x.from)) * PX - 2)}px;left:${(x.lane / n) * 100}%;width:calc(${100 / n}% - 3px);--c:${esc(x.color || '#dfe6ee')}">
          ${dot}<div class="sp-subj">${show(x.subj)}</div>
          <div class="sp-meta">${show(x.teach, true)}${x.room.length ? ' · ' + show(x.room, true) : ''}</div>
          ${x.cancelled ? '<div class="sp-tag">Entfall</div>' : x.exam ? '<div class="sp-tag">Prüfung</div>' : x.text.length ? `<div class="sp-info">${esc(x.text[0])}</div>` : ''}
        </div>`;
      }
      html += '</div></div>';
    }
    grid.innerHTML = html;
    grid.onclick = (e) => { const c = e.target.closest('.sp-card'); if (c) lessonSheet(per[+c.dataset.i]); };
    body.appendChild(grid);
    const legend = document.createElement('p');
    legend.className = 'hint small sp-legend';
    legend.innerHTML = '<span class="lg cancel">Entfall</span> <span class="lg subst">Vertretung / Raumänderung</span> <span class="lg exam">Prüfung</span> <span><span class="sp-dot open"></span> Hausaufgabe offen</span> <span><span class="sp-dot done"></span> Hausaufgabe erledigt</span>';
    body.appendChild(legend);
  }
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
  async function editHomework(from) {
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
    setTimeout(() => s.querySelector('#haText').focus(), 50);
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
  async function fromNote({ text, noteId, page, words, rect }) {
    await ensureSubjects();
    editHomework({ text: text || '', notiz: noteId, seite: page, raten: words, rect, quelle: 'notiz' });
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
    H.store.get('untisFaecher').then((l) => { if (l && !subjects.length) subjects = l; });
    // aus einer Benachrichtigung geöffnet
    if (location.hash === '#hausaufgaben') { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => open('ha'), 300); }
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.open === 'hausaufgaben') open('ha'); });
  }

  global.Schule = { init, open, renderSettings, fromNote, addDetected, marksFor, guessSubject, parseDue, _test: { periodInfo, timeRows, assignHomework } };
})(typeof self !== 'undefined' ? self : this);
