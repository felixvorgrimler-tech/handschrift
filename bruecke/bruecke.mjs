#!/usr/bin/env node
// Brücke für die Handschrift-App: nimmt Ausschnitte/Fragen der App an und gibt sie an Claude Code weiter,
// damit alles über das eigene Claude-Abo läuft (kein API-Schlüssel nötig).
//
// Läuft auf dem Heimserver (Linux), hört nur auf 127.0.0.1; von außen erreichbar über `tailscale serve` (HTTPS).
// Jede Anfrage braucht den geheimen Schlüssel aus ~/.config/handschrift-bruecke/schluessel.
// Claude Code bekommt nur das Lese-Werkzeug (für das Bild) und keinen Zugriff auf Befehle, Internet oder andere Dateien.
//
// Umgebung (optional): BRUECKE_PORT (8787), CLAUDE_BIN (claude), CLAUDE_MODEL (Standard von Claude Code),
//                      BRUECKE_ORIGINS (erlaubte Herkunft der App, durch Komma getrennt),
//                      CODEX_BIN, CODEX_MODEL – Notlösung ChatGPT (Codex CLI, angemeldet mit dem ChatGPT-Konto),
//                      wenn Claude sein Limit erreicht hat oder ausfällt
//                      Gemini als dritte Notlösung und für das Diktat: API-Schlüssel (Google AI Studio, kostenlos) in
//                      ~/.config/handschrift-bruecke/gemini (eine Zeile), Modell über GEMINI_MODEL (gemini-2.5-flash)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as Schule from './schule.mjs';
import * as Extra from './extra.mjs';
import * as Abgleich from './abgleich.mjs';

const PORT = +(process.env.BRUECKE_PORT || 8787);
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const MODEL = process.env.CLAUDE_MODEL || '';
const ORIGINS = (process.env.BRUECKE_ORIGINS || 'https://felixvorgrimler-tech.github.io,https://appassets.androidplatform.net,http://localhost:8766,http://localhost:8767')
  .split(',').map((s) => s.trim()).filter(Boolean);
const CONF = join(homedir(), '.config', 'handschrift-bruecke');
const TIMEOUT_MS = 240_000;
const CODEX = process.env.CODEX_BIN || join(homedir(), '.local', 'bin', 'codex');
const CODEX_MODEL = process.env.CODEX_MODEL || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
let claudeBlockedUntil = 0;   // nach einem Limit-Fehler eine Weile gleich ChatGPT nehmen
let lastVia = 'claude';       // wer die letzte Anfrage beantwortet hat (Anfragen laufen nacheinander)

async function secret() {
  const f = join(CONF, 'schluessel');
  try { return (await readFile(f, 'utf8')).trim(); } catch {}
  await mkdir(CONF, { recursive: true, mode: 0o700 });
  const s = randomBytes(24).toString('base64url');
  await writeFile(f, s + '\n', { mode: 0o600 });
  console.log('Neuer Schlüssel angelegt:', f);
  return s;
}
const KEY = await secret();
let queue = Promise.resolve();   // eine Anfrage nach der anderen
// Fehlersuche, wenn die Drive-Sicherung hängt: Claude sucht, Codex prüft nach (fällt einer aus, zählt der andere)
Schule.start(CONF, KEY, {
  googleNeu: () => Extra.googleCheck(true),
  zustand: async () => ({
    google: await Extra.googleCheck(true),
    log: await new Promise((ok) => {
      const p = spawn('journalctl', ['--user', '-u', 'handschrift-bruecke', '-n', '60', '--no-pager', '-o', 'short-iso'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('error', () => ok('(nicht lesbar)')); p.on('close', () => ok(o.slice(-8000)));
    }),
  }),
  ki: (prompt, schema) => {
    const job = queue.then(async () => {
      const dir = await mkdtemp(join(tmpdir(), 'hsb-'));
      const lauf = async (f, p) => { const r = await f(p, { cwd: dir, schema }); const d = r.structured || jsonFrom(r.result); if (!d) throw new Error('keine verwertbare Antwort'); return d; };
      try {
        const a = await lauf(runClaude, prompt).catch((e) => { console.error('Sicherungshilfe Claude:', e.message); return null; });
        const b = await lauf(runCodex, prompt + (a ? `\n\nEin Kollege meint: ${JSON.stringify(a)}\nPrüfe das kritisch und gib den endgültigen Befund.` : ''))
          .catch((e) => { console.error('Sicherungshilfe Codex:', e.message); return null; });
        if (!a && !b) throw new Error('weder Claude noch Codex haben geantwortet');
        return { ...(b || a), von: a && b ? 'claude+codex' : a ? 'claude' : 'codex' };
      } finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
    });
    queue = job.catch(() => {});
    return job;
  },
});
Extra.start(CONF);
Abgleich.start(CONF);

const FILL_SCHEMA = {
  type: 'object',
  properties: {
    erklaerung: { type: 'string' },
    eintraege: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
          breite: { type: 'number' }, schrifthoehe: { type: 'number' }, feld: { type: 'integer' }, nr: { type: 'string' },
        },
        required: ['text'],
      },
    },
  },
  required: ['erklaerung', 'eintraege'],
};

const KLAUSUR_SCHEMA = {
  type: 'object',
  properties: {
    hinweis: { type: 'string' },
    klausuren: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          datum: { type: 'string' }, fach: { type: 'string' }, kurs: { type: 'string' }, art: { type: 'string' },
          stunden: { type: 'string' }, von: { type: 'string' }, bis: { type: 'string' }, raum: { type: 'string' },
          notiz: { type: 'string' }, markiert: { type: 'boolean' },
        },
        required: ['datum', 'fach'],
      },
    },
  },
  required: ['klausuren'],
};

const SKIZZE_SCHEMA = {
  type: 'object',
  properties: {
    linien: { type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'number' } } } },
    texte: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['text', 'x', 'y'] } },
  },
  required: ['linien'],
};
const FOTO_SCHEMA = {
  type: 'object',
  properties: { bild: { type: 'string' }, quelle: { type: 'string' }, titel: { type: 'string' } },
  required: ['bild'],
};

// Claude Code im Druckmodus ausführen → { result, structured }
function runClaude(prompt, { cwd, schema, system, tools = 'Read', turns = 4 }) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--restricted', '--strict-mcp-config',
      '--tools', tools, '--allowedTools', tools, '--max-turns', String(turns)];
    if (MODEL) args.push('--model', MODEL);
    if (schema) args.push('--json-schema', JSON.stringify(schema));
    if (system) args.push('--append-system-prompt', system);
    const p = spawn(CLAUDE, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Claude Code hat zu lange gebraucht')); }, TIMEOUT_MS);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(new Error('Claude Code nicht gefunden (' + e.message + ')')); });
    p.on('close', (code) => {
      clearTimeout(timer);
      let j = null;
      try { j = JSON.parse(out.trim().split('\n').filter(Boolean).pop()); } catch {}
      if (!j) return reject(new Error(`Claude Code ohne Ergebnis (Code ${code}): ${(err || out).slice(0, 400)}`));
      if (j.is_error) return reject(new Error('Claude Code: ' + String(j.result || j.subtype || 'Fehler').slice(0, 400)));
      resolve({ result: j.result || '', structured: j.structured_output ?? null });
    });
    p.stdin.end(prompt);
  });
}

// Notlösung: dieselbe Anfrage an ChatGPT über die Codex CLI (Sandbox nur lesen, ohne Netz)
function runCodex(prompt, { cwd, schema, system, image, mehr }) {
  return new Promise((resolve, reject) => {
    const outFile = join(cwd, 'antwort.txt');
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '-C', cwd, '-o', outFile];
    if (CODEX_MODEL) args.push('-m', CODEX_MODEL);
    for (const b of [image, ...(mehr || [])]) if (b) args.push('-i', b);
    const go = () => {
      args.push('-');
      const p = spawn(CODEX, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
      let err = '';
      const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('ChatGPT hat zu lange gebraucht')); }, TIMEOUT_MS);
      p.stdout.on('data', () => {});
      p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      p.on('error', (e) => { clearTimeout(timer); reject(new Error('ChatGPT (Codex) ist nicht eingerichtet (' + e.message + ')')); });
      p.on('close', async (code) => {
        clearTimeout(timer);
        let text = '';
        try { text = (await readFile(outFile, 'utf8')).trim(); } catch {}
        if (!text) return reject(new Error(`ChatGPT ohne Antwort (Code ${code}): ${err.slice(-300)}`));
        resolve({ result: text, structured: schema ? jsonFrom(text) : null, via: 'chatgpt' });
      });
      p.stdin.end((system ? system + '\n\n' : '') + prompt);
    };
    if (!schema) return go();
    const f = join(cwd, 'schema.json');
    writeFile(f, JSON.stringify(strictSchema(schema))).then(() => { args.push('--output-schema', f); go(); }, reject);
  });
}

// Gemini (Google AI Studio): Schlüssel aus der Datei, bei jeder Anfrage frisch gelesen (Eintragen ohne Neustart)
async function geminiKey() { try { return (await readFile(join(CONF, 'gemini'), 'utf8')).trim(); } catch { return ''; } }
async function gemini(parts, { system, json } = {}) {
  const key = await geminiKey();
  if (!key) throw new Error('Gemini ist nicht eingerichtet (Schlüssel fehlt)');
  const body = { contents: [{ role: 'user', parts }] };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (json) body.generationConfig = { responseMimeType: 'application/json' };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Gemini: ' + (j.error?.message || r.status));
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini ohne Antwort');
  return text;
}
async function runGemini(prompt, { system, schema, image, mehr }) {
  const parts = [{ text: (schema ? prompt + '\n\nAntworte NUR mit JSON nach diesem Schema:\n' + JSON.stringify(schema) : prompt) }];
  for (const b of [image, ...(mehr || [])]) if (b) parts.push({ inline_data: { mime_type: 'image/jpeg', data: (await readFile(b)).toString('base64') } });
  const text = await gemini(parts, { system, json: !!schema });
  return { result: text, structured: schema ? jsonFrom(text) : null, via: 'gemini' };
}
/** Diktat: Audio (Base64) → Text, so genau wie möglich, mit Satzzeichen */
export async function transcribe(audio, mime) {
  if (!audio) throw new Error('Kein Ton erhalten');
  const text = await gemini([
    { text: 'Schreibe genau auf, was in dieser Aufnahme gesagt wird (meist Deutsch, manchmal Englisch). Mit richtiger Groß-/Kleinschreibung und Satzzeichen, ohne Zusätze, ohne Anführungszeichen. Ist nichts zu verstehen, antworte mit einem leeren Text.' },
    { inline_data: { mime_type: mime || 'audio/mp4', data: audio } },
  ]);
  return text;
}

// OpenAI verlangt bei festen Antwortformaten: alle Felder in „required“ und keine Zusatzfelder
function strictSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const o = { ...s };
  if (o.type === 'object' && o.properties) {
    o.properties = Object.fromEntries(Object.entries(o.properties).map(([k, v]) => [k, strictSchema(v)]));
    o.required = Object.keys(o.properties);
    o.additionalProperties = false;
  }
  if (o.items) o.items = strictSchema(o.items);
  return o;
}

// Claude zuerst; hat Claude sein Limit erreicht (oder fällt aus), dieselbe Anfrage an ChatGPT
// auch bei abgelaufenem Abo / Abmeldung: dann sollen ChatGPT bzw. Gemini einspringen
const FALLBACK_RE = /limit|usage|quota|overloaded|zu lange|ohne Ergebnis|nicht gefunden|login|log in|auth|api key|credit|balance|subscription|abo|plan|billing|access|unauthori|forbidden|401|403|expired|organization|not available/i;
async function runAI(prompt, opts) {
  const codex = () => runCodex(opts.codexPrompt ?? prompt, opts);
  if (!opts.noCodex && Date.now() < claudeBlockedUntil) {
    try { return await codex(); } catch (e) {
      console.error(new Date().toISOString(), 'ChatGPT:', e.message);
      try { return await runGemini(opts.codexPrompt ?? prompt, opts); } catch (e3) { console.error(new Date().toISOString(), 'Gemini:', e3.message); }
    }
  }
  try { return { ...(await runClaude(prompt, opts)), via: 'claude' }; } catch (e) {
    if (opts.noCodex || !FALLBACK_RE.test(e.message)) throw e;
    if (/limit|login|auth|api key|credit|subscription|expired|plan|access/i.test(e.message)) claudeBlockedUntil = Date.now() + 20 * 60_000;
    console.error(new Date().toISOString(), e.message, '→ ChatGPT');
    try { return await codex(); } catch (e2) {
      // dritte Wahl: Gemini (wenn eingerichtet)
      console.error(new Date().toISOString(), 'ChatGPT:', e2.message, '→ Gemini');
      try { return await runGemini(opts.codexPrompt ?? prompt, opts); } catch (e3) { throw new Error(e.message + ' – Ersatz ChatGPT: ' + e2.message + ' – Ersatz Gemini: ' + e3.message); }
    }
  }
}

// JSON aus einer Textantwort holen (falls kein structured_output kam)
function jsonFrom(text) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const s = m ? m[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try { return JSON.parse(s); } catch { return null; }
}

async function handle(req) {
  const dir = await mkdtemp(join(tmpdir(), 'hsb-'));
  try {
    let img = '';
    if (req.image) {
      img = join(dir, 'ausschnitt.jpg');
      await writeFile(img, Buffer.from(req.image, 'base64'));
    }
    // weitere Bilder (z. B. Aufgabe groß, Heftübersicht) – Bild 2, 3, … im Auftrag
    const mehr = [];
    for (const [i, b] of (Array.isArray(req.bilder) ? req.bilder.slice(0, 4) : []).entries()) {
      const f = join(dir, `bild${i + 2}.jpg`);
      await writeFile(f, Buffer.from(String(b.data || ''), 'base64')); mehr.push(f);
    }
    const see = img && mehr.length ? `Lies zuerst mit dem Read-Werkzeug alle Bilder in einem Schritt: Bild 1 ${img}, ${mehr.map((f, i) => `Bild ${i + 2} ${f}`).join(', ')}.\n\n` : img ? `Lies zuerst mit dem Read-Werkzeug das Bild ${img} (das ist der Ausschnitt bzw. die Seite).\n\n` : '';
    lastVia = 'claude';
    const ai = async (prompt, opts) => {
      const r = await runAI(see + prompt, { ...opts, turns: 4 + mehr.length * 2, image: img || undefined, mehr, codexPrompt: (mehr.length ? 'Die Bilder 1, 2, … sind in dieser Reihenfolge angehängt.\n\n' : img ? 'Das angehängte Bild ist der Ausschnitt bzw. die Seite.\n\n' : '') + prompt });
      lastVia = r.via; return r;
    };
    if (req.mode === 'klausuren') {
      const { result, structured } = await ai(req.prompt, { cwd: dir, schema: KLAUSUR_SCHEMA, system: req.system });
      const data = structured || jsonFrom(result);
      if (!data || !Array.isArray(data.klausuren)) return { hinweis: result || '(keine Antwort)', klausuren: [] };
      return data;
    }
    if (req.mode === 'fill') {
      const { result, structured } = await ai(req.prompt, { cwd: dir, schema: FILL_SCHEMA, system: req.system });
      const data = structured || jsonFrom(result);
      if (!data || !Array.isArray(data.eintraege)) return { erklaerung: result || '(keine Antwort)', eintraege: [] };
      return data;
    }
    if (req.mode === 'grafik') {   // saubere Grafik als SVG (die App macht daraus ein Bild)
      const { result } = await ai(req.prompt + '\n\nZeichne dazu eine klare, beschriftete Grafik/Skizze als SVG (viewBox, weißer Hintergrund, schwarze bzw. wenige Farben, Schrift sans-serif, '
        + 'Beschriftungen auf Deutsch). Antworte NUR mit dem SVG-Code, ohne Erklärung.', { cwd: dir, system: req.system });
      const m = /<svg[\s\S]*<\/svg>/i.exec(result);
      return m ? { svg: m[0] } : { text: result, error: 'Keine Grafik erhalten' };
    }
    if (req.mode === 'skizze') {   // Skizze als Striche (in der App als Handschrift veränderbar)
      const { result, structured } = await ai(req.prompt + '\n\nZeichne dazu eine einfache Skizze als Linienzüge in einem Feld 0..1000 × 0..1000 (y nach unten). '
        + 'Jeder Linienzug ist eine Liste von Punkten [x,y]; Kurven mit vielen Punkten. Beschriftungen als eigene Texte mit Position.', { cwd: dir, system: req.system, schema: SKIZZE_SCHEMA });
      const data = structured || jsonFrom(result);
      return data && Array.isArray(data.linien) ? data : { linien: [], texte: [], error: 'Keine Skizze erhalten' };
    }
    if (req.mode === 'foto') {   // echtes Foto aus dem Netz (frei nutzbar, z. B. Wikimedia Commons)
      const { result, structured } = await runAI(req.prompt + '\n\nSuche im Internet ein passendes, echtes Foto (am liebsten von Wikimedia Commons, frei nutzbar). '
        + 'Gib die direkte Bild-Adresse (endet meist auf .jpg/.png) und die Quelle an.', { cwd: dir, system: req.system, schema: FOTO_SCHEMA, tools: 'WebSearch,WebFetch', turns: 10, noCodex: true });
      const data = structured || jsonFrom(result) || {};
      if (!data.bild) return { error: 'Kein Foto gefunden', text: result };
      const r = await fetch(data.bild, { headers: { 'User-Agent': 'Handschrift-Bruecke/1.0' }, redirect: 'follow' });
      const type = r.headers.get('content-type') || '';
      if (!r.ok || !type.startsWith('image/')) return { error: 'Foto ließ sich nicht laden (' + r.status + ')', quelle: data.quelle };
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 12e6) return { error: 'Foto zu groß' };
      return { image: buf.toString('base64'), type, quelle: data.quelle || data.bild, titel: data.titel || '' };
    }
    const { result } = await ai(req.prompt, { cwd: dir, system: req.system });
    return { text: result };
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function okKey(h) {
  const got = Buffer.from(String(h || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(KEY);
  return got.length === want.length && timingSafeEqual(got, want);
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'POST' && req.url === '/koppeln') {   // Handy koppeln mit Code vom Tablet (ohne Schlüssel)
    let b = ''; for await (const c of req) { b += c; if (b.length > 1000) return send(413, { error: 'Zu groß' }); }
    let d = {}; try { d = JSON.parse(b || '{}'); } catch {}
    const out = await Schule.pair(d);
    const { code, ...rest } = out;
    return send(code || 200, code ? rest : out);
  }
  if (req.method === 'GET' && req.url.startsWith('/google/callback')) {   // Rückkehr von Google (geprüft über state)
    const msg = await Extra.googleCallback(new URL(req.url, 'http://x')).catch((e) => e.message);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font:18px sans-serif;padding:24px">${msg ? 'Fehler: ' + msg.replace(/</g, '&lt;') : '✓ Google ist jetzt dauerhaft verbunden. Du kannst zur Handschrift-App zurück.'}</body>`);
  }
  if (!okKey(req.headers.authorization)) return send(401, { error: 'Falscher Schlüssel' });
  {
    const readJson = async () => { let b = ''; for await (const c of req) { b += c; if (b.length > 1e5) throw new Error('Zu groß'); } return b ? JSON.parse(b) : {}; };
    const reply = (out) => { const { code, ...rest } = out; return send(code || (out.error ? 400 : 200), rest); };
    try {
      if (req.method === 'POST' && req.url === '/youtube') return reply(await Extra.youtube((await readJson()).url));
      if (req.method === 'POST' && req.url === '/google/start') return reply(await Extra.googleStart(await readJson()));
      if (req.method === 'GET' && req.url === '/google/token') return reply(await Extra.googleToken());
      if (req.method === 'POST' && req.url === '/diktat') {   // Sprachaufnahme → Text (Gemini)
        let b = ''; for await (const c of req) { b += c; if (b.length > 20e6) throw new Error('Aufnahme zu lang'); }
        const d = b ? JSON.parse(b) : {};
        return reply({ text: await transcribe(d.audio, d.mime) });
      }
      if (req.method === 'GET' && req.url === '/gemini') return reply({ eingerichtet: !!(await geminiKey()) });
    } catch (e) { console.error(new Date().toISOString(), req.url, e.message); return send(502, { error: e.message }); }
  }
  if (req.method === 'GET' && req.url === '/ping') return send(200, { ok: true, schule: true, youtube: true, google: true, grafik: true, chatgpt: true, gemini: !!(await geminiKey()), diktat: true, abgleich: true });
  // Stundenplan, Hausaufgaben, Push (schule.mjs)
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/abgleich/')) {   // Notizen Tablet ↔ Handy (abgleich.mjs), Inhalt ist verschlüsselt
    try { const out = await Abgleich.route(req, res, url); if (out === true) return; const { code, ...rest } = out; return send(code || (out.error ? 400 : 200), rest); }
    catch (e) { console.error(new Date().toISOString(), 'abgleich', e.message); if (res.headersSent) return res.destroy(); return send(502, { error: e.message }); }
  }
  if (url.pathname.startsWith('/schule/') || url.pathname.startsWith('/push/')) {
    const readBody = async () => { let b = ''; for await (const c of req) { b += c; if (b.length > 1e6) throw new Error('Zu groß'); } return b ? JSON.parse(b) : {}; };
    try {
      const out = await Schule.route(req, url, readBody);
      if (!out) return send(404, { error: 'Unbekannt' });
      const { code, ...rest } = out;
      return send(code || (out.error ? 400 : 200), code ? rest : out);
    } catch (e) { console.error(new Date().toISOString(), url.pathname, e.message); return send(502, { error: e.message }); }
  }
  if (req.method !== 'POST' || req.url !== '/frage') return send(404, { error: 'Unbekannt' });
  let body = '';
  for await (const c of req) { body += c; if (body.length > 25e6) return send(413, { error: 'Zu groß' }); }
  let data;
  try { data = JSON.parse(body); } catch { return send(400, { error: 'Kein JSON' }); }
  if (typeof data.prompt !== 'string' || !data.prompt) return send(400, { error: 'Frage fehlt' });
  const job = queue.then(() => handle(data));
  queue = job.catch(() => {});
  try {
    const t0 = Date.now();
    const out = await job;
    console.log(new Date().toISOString(), data.mode || 'chat', lastVia, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    send(200, out && typeof out === 'object' ? { ...out, via: lastVia } : out);
  } catch (e) {
    console.error(new Date().toISOString(), e.message);
    send(502, { error: e.message });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Handschrift-Brücke läuft auf http://127.0.0.1:${PORT}`));
