// Zusätze für die Brücke: YouTube-Untertitel (yt-dlp) und dauerhafte Google-Anmeldung (Refresh-Token bleibt hier).
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

let CONF = '';
export function start(conf) { CONF = conf; }

// ---------- YouTube ----------
const YT = /^https:\/\/(www\.|m\.)?(youtube\.com\/(watch\?|shorts\/|live\/)|youtu\.be\/)[\w\-?=&%.\/]+$/;

function run(bin, args, cwd, ms = 120000) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(bin + ' hat zu lange gebraucht')); }, ms);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(new Error(bin + ' nicht gefunden – bitte installieren (' + e.message + ')')); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${bin}: ${(err || out).trim().split('\n').pop()}`)); });
  });
}

// WebVTT → reiner Text (automatische Untertitel wiederholen Zeilen: doppelte weglassen)
export function vttToText(vtt) {
  const out = [];
  for (let line of vtt.split(/\r?\n/)) {
    if (!line.trim() || /^WEBVTT|^Kind:|^Language:|^NOTE|-->/.test(line) || /^\d+$/.test(line.trim())) continue;
    line = line.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&nbsp;/g, ' ').trim();
    if (line && line !== out[out.length - 1]) out.push(line);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

export async function youtube(url) {
  if (!YT.test(String(url || ''))) return { code: 400, error: 'Bitte eine YouTube-Adresse angeben' };
  const dir = await mkdtemp(join(tmpdir(), 'hsyt-'));
  try {
    const bin = process.env.YTDLP_BIN || 'yt-dlp';
    const title = (await run(bin, ['--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'de.*,de,en.*,en', '--sub-format', 'vtt',
      '--no-playlist', '--print', '%(title)s', '--no-simulate', '-o', 'v.%(ext)s', url], dir)).trim().split('\n')[0];
    const files = (await readdir(dir)).filter((f) => f.endsWith('.vtt'));
    const pick = files.find((f) => /\.de/.test(f)) || files[0];
    if (!pick) return { code: 404, error: 'Dieses Video hat keine Untertitel', titel: title };
    const text = vttToText(await readFile(join(dir, pick), 'utf8'));
    return { titel: title, sprache: (/\.(\w[\w-]*)\.vtt$/.exec(pick) || [])[1] || '', text };
  } finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

// ---------- Google: einmal anmelden, danach holt die App hier immer einen frischen Zugriffsschlüssel ----------
const GFILE = () => join(CONF, 'google.json');
const pending = new Map();   // state → {client_id, client_secret, redirect, scope, at}
let cache = null;

async function gconf() { try { return JSON.parse(await readFile(GFILE(), 'utf8')); } catch { return null; } }

export async function googleStart(d) {
  // neu verbinden ohne Abtippen: das Geheimnis derselben Client-ID liegt schon hier
  if (!d.client_secret) { const c = await gconf(); if (c && (!d.client_id || d.client_id === c.client_id)) d = { ...d, client_id: c.client_id, client_secret: c.client_secret }; }
  if (!d.client_id || !d.client_secret || !/^https:\/\//.test(d.base || '')) return { code: 400, error: 'Client-ID, Client-Geheimnis und HTTPS-Adresse des Servers nötig' };
  const state = randomBytes(18).toString('base64url');
  const redirect = d.base.replace(/\/+$/, '') + '/google/callback';
  const scope = d.scope || 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.events';
  pending.set(state, { client_id: d.client_id, client_secret: d.client_secret, redirect, scope, at: Date.now() });
  const q = new URLSearchParams({ client_id: d.client_id, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent', scope, state });
  return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + q, redirect };
}

export async function googleCallback(url) {
  const st = url.searchParams.get('state'), code = url.searchParams.get('code');
  const p = pending.get(st);
  if (!p || Date.now() - p.at > 15 * 60000) return 'Anmeldung abgelaufen oder unbekannt. Bitte in der App neu starten.';
  pending.delete(st);
  if (!code) return 'Google hat die Anmeldung abgelehnt: ' + (url.searchParams.get('error') || '?');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: p.client_id, client_secret: p.client_secret, redirect_uri: p.redirect, grant_type: 'authorization_code' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.refresh_token) return 'Google: ' + (j.error_description || j.error || r.status) + (j.access_token && !j.refresh_token ? ' (kein Refresh-Token – Zugriff unter myaccount.google.com entfernen und neu verbinden)' : '');
  await writeFile(GFILE(), JSON.stringify({ client_id: p.client_id, client_secret: p.client_secret, refresh_token: j.refresh_token, scope: j.scope || p.scope, at: Date.now() }), { mode: 0o600 });
  cache = { access_token: j.access_token, until: Date.now() + (j.expires_in || 3600) * 1000, scope: j.scope || p.scope };
  return '';
}

/** Zustand der Google-Anmeldung für die Fehlersuche (ohne Schlüssel); frisch = Zwischenspeicher vorher leeren */
export async function googleCheck(frisch) {
  if (frisch) cache = null;
  const c = await gconf();
  const r = await googleToken().catch((e) => ({ error: e.message }));
  return { ok: !r.error, fehler: r.error || '', verbundenSeit: c?.at ? new Date(c.at).toISOString() : 'nie' };
}

export async function googleToken() {
  if (cache && Date.now() < cache.until - 120000) return { access_token: cache.access_token, expires_in: Math.round((cache.until - Date.now()) / 1000), scope: cache.scope };
  const c = await gconf();
  if (!c) return { code: 404, error: 'Google ist auf dem Heimserver noch nicht verbunden' };
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: 'refresh_token' }),
  });
  const j = await r.json().catch(() => ({}));
  // invalid_grant: Anmeldung abgelaufen (Google-Projekt im Status „Test“: nach 7 Tagen) oder entzogen – hilft nur neu verbinden
  if (!r.ok && j.error === 'invalid_grant') return { code: 502, error: 'Google-Anmeldung abgelaufen – bitte unter Einstellungen neu mit Google verbinden' };
  if (!r.ok) return { code: 502, error: 'Google: ' + (j.error_description || j.error || r.status) };
  cache = { access_token: j.access_token, until: Date.now() + (j.expires_in || 3600) * 1000, scope: j.scope || c.scope };
  return { access_token: j.access_token, expires_in: j.expires_in || 3600, scope: cache.scope };
}
