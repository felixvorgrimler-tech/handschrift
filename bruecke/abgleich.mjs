// Abgleich Tablet ↔ Handy: legt verschlüsselte Pakete ab und reicht sie weiter. Der Inhalt ist mit dem Kopplungscode
// verschlüsselt, den der Server nie bekommt – hier liegen nur unlesbare Dateien mit Prüfsummen-Namen.
//   stand  {v, index, ops:[Paketnamen]}   index = Paket mit der Dateiliste (schreibt nur das Tablet), ops = Aufträge vom Handy
import { mkdir, readFile, writeFile, rename, readdir, stat, unlink } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const RAUM = /^[0-9a-f]{24}$/, NAME = /^[0-9a-f]{40}$/;
const MAX_PAKET = 200e6, MAX_RAUM = 10e9, ALT = 2 * 86400e3;
let ROOT = '';
const raeume = new Map();
export function start(dir) { ROOT = join(dir, 'abgleich'); }

async function raum(id) {
  let r = raeume.get(id);
  if (!r) {
    r = { dir: join(ROOT, id), st: { v: 0, index: null, refs: [], ops: [] }, warter: new Set(), kette: Promise.resolve(), belegt: 0 };
    await mkdir(join(r.dir, 'pakete'), { recursive: true, mode: 0o700 });
    try { r.st = { ...r.st, ...JSON.parse(await readFile(join(r.dir, 'stand.json'), 'utf8')) }; } catch {}
    for (const n of await readdir(join(r.dir, 'pakete'))) r.belegt += (await stat(join(r.dir, 'pakete', n)).catch(() => ({ size: 0 }))).size;
    const da = raeume.get(id); if (da) return da;   // gleichzeitig angelegt
    raeume.set(id, r);
  }
  return r;
}
// Änderungen am Stand nacheinander, erst auf die Platte, dann melden
const aendern = (r, f) => (r.kette = r.kette.catch(() => {}).then(async () => {
  const neu = structuredClone(r.st); const out = await f(neu);
  if (out?.error) return out;
  neu.v = Math.max(neu.v + 1, Date.now());
  const tmp = join(r.dir, 'stand.tmp');
  await writeFile(tmp, JSON.stringify(neu), { mode: 0o600 }); await rename(tmp, join(r.dir, 'stand.json'));
  r.st = neu; for (const w of [...r.warter]) w();
  return { v: neu.v };
}));
const da = async (r, n) => { try { await stat(join(r.dir, 'pakete', n)); return true; } catch { return false; } };
const kurz = (s) => ({ v: s.v, index: s.index, ops: s.ops.map((o) => o.name) });

async function aufraeumen(r) {
  const gut = new Set([r.st.index, ...r.st.refs, ...r.st.ops.flatMap((o) => [o.name, ...o.refs])]);
  for (const n of await readdir(join(r.dir, 'pakete'))) {
    if (gut.has(n)) continue;
    const f = join(r.dir, 'pakete', n); const s = await stat(f).catch(() => null);
    if (s && Date.now() - s.mtimeMs > ALT) { await unlink(f).catch(() => {}); r.belegt -= s.size; }
  }
}

/** liefert true, wenn die Antwort schon geschrieben ist, sonst {code?, …} */
export async function route(req, res, url) {
  const [, , id, was, name] = url.pathname.split('/');
  if (!RAUM.test(id || '')) return { code: 400, error: 'Raum ungültig' };
  const r = await raum(id);
  const json = async (max = 20e6) => { const t = []; let n = 0; for await (const c of req) { n += c.length; if (n > max) throw new Error('Zu groß'); t.push(c); } return JSON.parse(Buffer.concat(t).toString('utf8') || '{}'); };
  const namen = (l) => (Array.isArray(l) ? l : []).filter((n) => typeof n === 'string' && NAME.test(n));
  if (was === 'stand' && req.method === 'GET') {
    const v = Number(url.searchParams.get('v')) || 0, warte = Math.min(50, Number(url.searchParams.get('warte')) || 0);
    if (r.st.v === v && warte > 0) await new Promise((ok) => {
      const ende = () => { clearTimeout(t); r.warter.delete(ende); ok(); };
      const t = setTimeout(ende, warte * 1000); r.warter.add(ende); res.on('close', ende);
    });
    return kurz(r.st);
  }
  if (was === 'paket' && NAME.test(name || '')) {
    const f = join(r.dir, 'pakete', name);
    if (req.method === 'GET') {
      const s = await stat(f).catch(() => null); if (!s) return { code: 404, error: 'Paket fehlt' };
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': s.size });
      createReadStream(f).on('error', () => res.destroy()).pipe(res); return true;
    }
    if (req.method === 'PUT') {
      const tmp = `${f}.${randomBytes(4).toString('hex')}.tmp`; let n = 0;
      const o = createWriteStream(tmp, { mode: 0o600 });
      try {
        for await (const c of req) { n += c.length; if (n > MAX_PAKET || r.belegt + n > MAX_RAUM) throw new Error('Zu groß'); if (!o.write(c)) await new Promise((ok) => o.once('drain', ok)); }
        await new Promise((ok, nein) => { o.on('error', nein); o.end(ok); });
        const soll = Number(req.headers['content-length']); if (soll && soll !== n) throw new Error('Übertragung abgebrochen');
        const alt = await stat(f).catch(() => null); await rename(tmp, f); r.belegt += n - (alt?.size || 0);
      } catch (e) { o.destroy(); await unlink(tmp).catch(() => {}); throw e; }
      return { ok: true };
    }
  }
  if (req.method !== 'POST') return { code: 404, error: 'Unbekannt' };
  const d = await json();
  if (was === 'fehlt') { const out = []; for (const n of namen(d.namen)) if (!(await da(r, n))) out.push(n); return { fehlt: out }; }
  if (was === 'index') {
    if (!NAME.test(d.index || '') || !(await da(r, d.index))) return { code: 409, error: 'Index-Paket fehlt' };
    const refs = namen(d.refs); for (const n of refs) if (!(await da(r, n))) return { code: 409, error: 'Paket fehlt' };
    const out = await aendern(r, async (s) => { s.index = d.index; s.refs = refs; });
    aufraeumen(r).catch((e) => console.error('Abgleich aufräumen:', e.message));
    return out;
  }
  if (was === 'op') {
    if (!NAME.test(d.name || '') || !(await da(r, d.name))) return { code: 409, error: 'Paket fehlt' };
    return await aendern(r, async (s) => { if (s.ops.length > 5000) return { error: 'Zu viele offene Aufträge' }; if (!s.ops.some((o) => o.name === d.name)) s.ops.push({ name: d.name, refs: namen(d.refs) }); });
  }
  if (was === 'fertig') { const weg = new Set(namen(d.namen)); return await aendern(r, async (s) => { s.ops = s.ops.filter((o) => !weg.has(o.name)); }); }
  return { code: 404, error: 'Unbekannt' };
}
