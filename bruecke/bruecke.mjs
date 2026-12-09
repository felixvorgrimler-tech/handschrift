#!/usr/bin/env node
// Brücke für die Handschrift-App: nimmt Ausschnitte/Fragen der App an und gibt sie an Claude Code weiter,
// damit alles über das eigene Claude-Abo läuft (kein API-Schlüssel nötig).
//
// Läuft auf dem Heimserver (Linux), hört nur auf 127.0.0.1; von außen erreichbar über `tailscale serve` (HTTPS).
// Jede Anfrage braucht den geheimen Schlüssel aus ~/.config/handschrift-bruecke/schluessel.
// Claude Code bekommt nur das Lese-Werkzeug (für das Bild) und keinen Zugriff auf Befehle, Internet oder andere Dateien.
//
// Umgebung (optional): BRUECKE_PORT (8787), CLAUDE_BIN (claude), CLAUDE_MODEL (Standard von Claude Code),
//                      BRUECKE_ORIGINS (erlaubte Herkunft der App, durch Komma getrennt)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const PORT = +(process.env.BRUECKE_PORT || 8787);
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const MODEL = process.env.CLAUDE_MODEL || '';
const ORIGINS = (process.env.BRUECKE_ORIGINS || 'https://felixvorgrimler-tech.github.io,http://localhost:8766,http://localhost:8767')
  .split(',').map((s) => s.trim()).filter(Boolean);
const CONF = join(homedir(), '.config', 'handschrift-bruecke');
const TIMEOUT_MS = 240_000;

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
          breite: { type: 'number' }, schrifthoehe: { type: 'number' }, feld: { type: 'integer' },
        },
        required: ['text', 'x', 'y'],
      },
    },
  },
  required: ['erklaerung', 'eintraege'],
};

// Claude Code im Druckmodus ausführen → { result, structured }
function runClaude(prompt, { cwd, schema, system }) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--restricted', '--strict-mcp-config',
      '--tools', 'Read', '--allowedTools', 'Read', '--max-turns', '4'];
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

// JSON aus einer Textantwort holen (falls kein structured_output kam)
function jsonFrom(text) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const s = m ? m[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try { return JSON.parse(s); } catch { return null; }
}

let queue = Promise.resolve();   // eine Anfrage nach der anderen
async function handle(req) {
  const dir = await mkdtemp(join(tmpdir(), 'hsb-'));
  try {
    let img = '';
    if (req.image) {
      img = join(dir, 'ausschnitt.jpg');
      await writeFile(img, Buffer.from(req.image, 'base64'));
    }
    const see = img ? `Lies zuerst mit dem Read-Werkzeug das Bild ${img} (das ist der Ausschnitt bzw. die Seite).\n\n` : '';
    if (req.mode === 'fill') {
      const { result, structured } = await runClaude(see + req.prompt, { cwd: dir, schema: FILL_SCHEMA, system: req.system });
      const data = structured || jsonFrom(result);
      if (!data || !Array.isArray(data.eintraege)) return { erklaerung: result || '(keine Antwort)', eintraege: [] };
      return data;
    }
    const { result } = await runClaude(see + req.prompt, { cwd: dir, system: req.system });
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
  if (!okKey(req.headers.authorization)) return send(401, { error: 'Falscher Schlüssel' });
  if (req.method === 'GET' && req.url === '/ping') return send(200, { ok: true });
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
    console.log(new Date().toISOString(), data.mode || 'chat', `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    send(200, out);
  } catch (e) {
    console.error(new Date().toISOString(), e.message);
    send(502, { error: e.message });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Handschrift-Brücke läuft auf http://127.0.0.1:${PORT}`));
