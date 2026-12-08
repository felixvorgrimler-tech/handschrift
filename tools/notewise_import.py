"""Notewise-Export (ZIP mit PDFs) in eine Importdatei für die App umwandeln.

Aufruf: python tools/notewise_import.py <export.zip> <ausgabe.zip> [Name-Filter ...]

Gesamtexport: mit HW_PART_MB=150 wird die Ausgabe in mehrere Dateien (<ausgabe>-1.zip, -2.zip …) geteilt;
alle Teile gehören zu einem „Stand“ (set). Die App ersetzt dabei frühere, nicht weiterbearbeitete
Notewise-Notizen durch den neuen Stand; in der App bearbeitete oder neu geschriebene Notizen bleiben.

Notewise legt in jeder PDF-Seite zuerst die Bilder ab (Papiervorlage, eingefügte Arbeitsblätter, Fotos) und
danach jeden Stiftstrich als eigenen Block „q … RG … w … gs … cm x y m (x y l)* B Q“. Daraus wird:
- je Seite die Striche als bearbeitbare Linien (App-Einheiten, Notewise-Seite 1000 × 1414),
- je Seite ein Hintergrundbild ohne diese Striche (WebP), falls die Seite mehr als weißes Papier zeigt,
- Ordner aus den Pfaden im ZIP, Notizen aus den PDF-Namen, ein Vorschaubild je Notiz.

Jede Seite behält ihre Größe wie in Notewise (Arbeitsblätter, Querformat, A3): Notewise-Seite (842 pt) = 1000 Einheiten,
alle anderen im gleichen Maßstab, waagerecht mittig; die Größen stehen je Notiz in „sizes“.
Notewise stellt jeder exportierten Notiz KI-„Übersicht“-Seiten und eine Trennseite („Der Canvas beginnt auf der
nächsten Seite“) voran; die werden weggelassen.

Reihenfolge und Datum wie in Notewise: HW_ORDER=<datei.json> mit {"Ordnerpfad": [[Titel, "Heute, 21:14"], …], …}
(abgelesen in der Notewise-Ansicht „Zuletzt geöffnet“; "" = oberste Ebene, Ordner stehen mit drin). Stichtag für
„Heute“, „Gestern“, Wochentage: HW_TODAY=JJJJ-MM-TT (Standard: heute).

Ausgabe-ZIP: manifest.json, notes/<id>.json (Striche), bg/<id>/<seite>.webp (Hintergründe).
"""
import datetime as dt, io, json, os, re, sys, uuid, zipfile
import pymupdf
from PIL import Image

PAGE_W, PAGE_H = 1000, 1414
BG_PX = int(os.environ.get('HW_BG_PX', 2000))   # Breite der Hintergrundbilder für eine ganze Seite
STROKE_BLOCK = re.compile(
    rb'q\s+([-\d.\s]+)rg\s+([-\d.\s]+)RG\s+([-\d.]+)\s+w\s+\d\s+J\s+\d\s+j\s+/(\w+)\s+gs\s+([-\d.\s]+)cm\s+([-\d.\s]+m(?:\s+[-\d.\s]+l)*)\s+B\s+Q\s?')


MONTHS = ['jan', 'feb', 'm', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez']
WEEKDAYS = ['montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag']
MARKER = 'Der Canvas beginnt'


def parse_when(text, today):
    """Notewise-Zeitangabe („Heute, 21:14“, „Donnerstag, 07:48“, „9. Nov., 19:46“, „26. Sept. 2025, 12:40“)
    -> Millisekunden seit 1970 (Ortszeit) oder None."""
    m = re.match(r'\s*(.+?),\s*(\d{1,2}):(\d{2})\s*$', text or '')
    if not m:
        return None
    day, hh, mm = m.group(1).strip().lower(), int(m.group(2)), int(m.group(3))
    if day == 'heute':
        d = today
    elif day == 'gestern':
        d = today - dt.timedelta(days=1)
    elif day in WEEKDAYS:
        back = (today.weekday() - WEEKDAYS.index(day)) % 7 or 7
        d = today - dt.timedelta(days=back)
    else:
        m2 = re.match(r'(\d{1,2})\.\s*([^\s.]+)\.?\s*(\d{4})?', day)
        if not m2:
            return None
        mon = m2.group(2)
        idx = next((i for i, k in enumerate(MONTHS) if k != 'm' and mon.startswith(k)), None)
        if idx is None and mon.startswith('m'):
            idx = 2   # „März“ (auch mit kaputtem ä)
        if idx is None:
            return None
        d = dt.date(int(m2.group(3) or today.year), idx + 1, int(m2.group(1)))
    return int(dt.datetime(d.year, d.month, d.day, hh, mm).timestamp() * 1000)


def load_order(path, today):
    """{Ordnerpfad: [(Titel, ms, Rang), …]} aus der HW_ORDER-Datei."""
    if not path:
        return {}
    raw = json.load(open(path, encoding='utf-8'))
    return {k: [(t, parse_when(w, today), i) for i, (t, w, *_) in enumerate(v)] for k, v in raw.items()}


def lookup(order, folder_key, title):
    """Datum und Rang aus der Notewise-Liste holen. Gleichnamige Notizen exportiert Notewise als „Titel (1)“ usw.;
    die n-te Kopie bekommt den n-ten Eintrag dieses Namens. Rückgabe: (Anzeigename, ms, Rang)."""
    lst = order.get(folder_key, [])
    base, k = title, 0
    m = re.match(r'(.+) \((\d+)\)$', title)
    if m and not any(t == title for t, *_ in lst):
        base, k = m.group(1), int(m.group(2))
    hits = [e for e in lst if e[0] == base]
    if len(hits) > k:
        return base, hits[k][1], hits[k][2]
    return title, None, None


def zipname(info):
    return info.filename if info.flag_bits & 0x800 else info.filename.encode('cp437').decode('utf-8', 'replace')


def hexcolor(c):
    return '#%02X%02X%02X' % tuple(max(0, min(255, round(v * 255))) for v in c[:3])


def gs_alpha(doc, page, name, cache):
    """Deckkraft (CA) eines ExtGState der Seite, z. B. für Textmarker."""
    if name not in cache:
        alpha = 1.0
        try:
            t, ref = doc.xref_get_key(page.xref, f'Resources/ExtGState/{name}')
            if t == 'xref':
                t2, v = doc.xref_get_key(int(ref.split()[0]), 'CA')
                if t2 != 'null':
                    alpha = float(v)
        except Exception:
            pass
        cache[name] = alpha
    return cache[name]


def page_strokes(doc, pno, place, y_off):
    """Striche der Seite in App-Einheiten, direkt aus den Notewise-Strichblöcken im Inhaltsstrom gelesen
    (dieselben Blöcke, die background() entfernt: nichts doppelt, nichts verloren). Notewise zerlegt einen
    Strich nach Stiftdruck in mehrere lückenlos anschließende Blöcke; die werden wieder verbunden."""
    page = doc[pno]
    sc, ox, oy = place[:3]
    to_page = page.transformation_matrix   # PDF-Koordinaten -> Seite (oben links)
    cache = {}
    pieces = []
    for xref in page.get_contents():
        for m in STROKE_BLOCK.finditer(doc.xref_stream(xref)):
            stroke_rgb = [float(v) for v in m.group(2).split()]
            w = float(m.group(3))
            a, b_, c, d, e, f = [float(v) for v in m.group(5).split()]
            nums = [float(v) for v in re.findall(rb'-?[\d.]+', m.group(6))]
            pts = []
            for i in range(0, len(nums) - 1, 2):
                x, y = nums[i], nums[i + 1]
                p = pymupdf.Point(a * x + c * y + e, b_ * x + d * y + f) * to_page
                pts.append((p.x, p.y))
            w_pt = w * abs(a * d - b_ * c) ** 0.5
            pieces.append((pts, w_pt, hexcolor(stroke_rgb), gs_alpha(doc, page, m.group(4).decode(), cache)))
    strokes = []
    for pts, w, col, alpha in pieces:
        last = strokes[-1] if strokes else None
        if last and last['color'] == col and last['_a'] == alpha and abs(last['_end'][0] - pts[0][0]) < 0.05 and abs(last['_end'][1] - pts[0][1]) < 0.05:
            last['_pts'].extend((x, y, w) for x, y in pts[1:])
            last['_end'] = pts[-1]
        else:
            strokes.append({'color': col, '_a': alpha, '_pts': [(x, y, w) for x, y in pts], '_end': pts[-1]})
    out = []
    for s in strokes:
        ws = sorted(p[2] for p in s['_pts'])
        width = round(ws[len(ws) // 2] * sc, 3) or 0.5
        pts = []
        for x, y, w in s['_pts']:
            # App: Linienbreite = width × (0,35 + 0,9 × Druck); Druck so wählen, dass die Breite stimmt
            pr = min(1, max(0, ((w * sc) / width - 0.35) / 0.9))
            pts.append([round(ox + x * sc, 2), round(y_off + oy + y * sc, 2), round(pr, 2)])
        st = {'pts': pts, 'color': s['color'], 'width': width}
        if s['_a'] < 0.99:
            st['alpha'] = round(s['_a'], 2)
        out.append(st)
    return out


def background(doc, pno, place):
    """Seite ohne Notewise-Striche als Bild; None, wenn nur weißes Papier übrig bleibt.
    Rückgabe: (webp-bytes, [x, y, w, h] in Seiten-Einheiten) und Anzahl entfernter Strich-Blöcke."""
    page = doc[pno]
    removed = 0
    for xref in page.get_contents():
        data = doc.xref_stream(xref)
        new, n = STROKE_BLOCK.subn(b'', data)
        removed += n
        if n:
            doc.update_stream(xref, new)
    sc, ox, oy = place[:3]
    w_units = page.rect.width * sc
    zoom = BG_PX * (w_units / PAGE_W) / page.rect.width
    pix = doc[pno].get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    img = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
    if img.convert('L').getextrema()[0] >= 250:
        return None, removed
    buf = io.BytesIO()
    img.save(buf, 'WEBP', quality=72, method=4)
    return (buf.getvalue(), [round(ox, 2), round(oy, 2), round(w_units, 2), round(page.rect.height * sc, 2)]), removed


NW_PAGE_PT = 841.89   # Breite einer Notewise-Seite im Export (= PAGE_W in der App)


def placement(page):
    """Seite in ihrer eigenen Größe wie in Notewise: gleicher Maßstab für alle Seiten (Notewise-Seite = PAGE_W breit),
    waagerecht mittig. Rückgabe: Maßstab, Versatz x, Versatz y (innerhalb der Seite), Breite, Höhe in Einheiten."""
    sc = PAGE_W / NW_PAGE_PT
    w, h = round(page.rect.width * sc, 2), round(page.rect.height * sc, 2)
    return sc, round((PAGE_W - w) / 2, 2), 0.0, w, h


def thumb(doc_orig, pno):
    page = doc_orig[pno]
    zoom = 160 / page.rect.width
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    img = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=70)
    import base64
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()


class Parts:
    """Ausgabe in Teile von höchstens HW_PART_MB (0 = eine Datei)."""
    def __init__(self, dst, limit_mb, set_id, folders):
        self.dst, self.limit, self.set, self.folders = dst, limit_mb * 1e6, set_id, folders
        self.files, self.n, self.out = [], 0, None
        self.stamp = int(__import__('time').time() * 1000)   # Bezugszeit für die Notewise-Reihenfolge (Rang -> „geöffnet“)

    def name(self, i):
        root, ext = os.path.splitext(self.dst)
        return f'{root}-{i}{ext}' if self.limit else self.dst

    def start(self):
        self.n += 1
        self.out, self.notes, self.size = zipfile.ZipFile(self.name(self.n), 'w'), [], 0

    def write(self, name, data, comp):
        self.out.writestr(name, data, compress_type=comp)
        self.size += len(data)

    def add_note(self, note):
        self.notes.append(note)
        if self.limit and self.size >= self.limit:
            self.finish()

    def finish(self):
        if not self.out:
            return
        if self.notes:
            self.files.append((self.out, self.notes))
        else:
            self.out.close()
            os.remove(self.name(self.n))
            self.n -= 1
        self.out = None

    def close(self):
        self.finish()
        for i, (out, notes) in enumerate(self.files, 1):
            manifest = {'format': 'handschrift-import', 'version': 2, 'set': self.set, 'stamp': self.stamp, 'part': i, 'parts': len(self.files),
                        'folders': list(self.folders.values()), 'notes': notes}
            out.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False), compress_type=zipfile.ZIP_DEFLATED)
            out.close()
        return [self.name(i) for i in range(1, len(self.files) + 1)] if self.limit else [self.dst]


def main():
    src, dst = sys.argv[1], sys.argv[2]
    filters = sys.argv[3:]
    z = zipfile.ZipFile(src)
    folders = {}
    today = dt.date.fromisoformat(os.environ['HW_TODAY']) if os.environ.get('HW_TODAY') else dt.date.today()
    order = load_order(os.environ.get('HW_ORDER'), today)
    parts = Parts(dst, float(os.environ.get('HW_PART_MB', 0)), uuid.uuid4().hex[:12], folders)
    stats = {'notizen': 0, 'seiten': 0, 'striche': 0, 'hintergruende': 0}
    for info in z.infolist():
        name = zipname(info)
        if not name.lower().endswith('.pdf') or (filters and not any(f in name for f in filters)):
            continue
        segs = name.split('/')
        parent = None
        for i, fname in enumerate(segs[:-1]):   # Ordnerpfad anlegen
            key = '/'.join(segs[:i + 1])
            if key not in folders:
                folders[key] = {'id': uuid.uuid4().hex[:12], 'name': fname, 'parent': parent}
                _, when, rank = lookup(order, '/'.join(segs[:i]), fname)
                if when is not None:
                    folders[key].update(modified=when, rank=rank)
            parent = folders[key]['id']
        title, when, rank = lookup(order, '/'.join(segs[:-1]), os.path.splitext(segs[-1])[0])
        if order and when is None:
            print('  ! nicht in der Notewise-Liste:', name, flush=True)
        data = z.read(info)
        doc = pymupdf.open(stream=data, filetype='pdf')
        orig = pymupdf.open(stream=data, filetype='pdf')
        if not parts.out:
            parts.start()
        nid = uuid.uuid4().hex[:12]
        strokes, bgs, sizes, top = [], [], [], 0.0
        first = next((p + 1 for p in range(min(len(doc), 40)) if MARKER in doc[p].get_text()), 0)
        if first >= len(doc):
            first = 0
        for pno in range(first, len(doc)):
            place = placement(doc[pno])
            ps = page_strokes(doc, pno, place, top)
            sizes.append([place[3], place[4]])
            top += place[4]
            strokes += ps
            bg, removed = background(doc, pno, place)
            if bg:
                img, rect = bg
                parts.write(f'bg/{nid}/{pno - first}.webp', img, zipfile.ZIP_STORED)
                bgs.append({'page': pno - first, 'rect': rect})
                stats['hintergruende'] += 1
            stats['seiten'] += 1
        stats['striche'] += len(strokes)
        parts.write(f'notes/{nid}.json', json.dumps({'strokes': strokes}, separators=(',', ':')).encode(), zipfile.ZIP_DEFLATED)
        npages = len(doc) - first
        note = {'id': nid, 'title': title, 'src': name, 'folder': parent, 'pages': npages, 'sizes': sizes, 'backgrounds': bgs, 'thumb': thumb(orig, first)}
        if when is not None:
            note.update(modified=when, rank=rank)
        parts.add_note(note)
        stats['notizen'] += 1
        print(f'{name}: {npages} Seiten (ab {first + 1}), {len(strokes)} Striche, {len(bgs)} Hintergründe', flush=True)
    files = parts.close()
    print('fertig', stats, len(folders), 'Ordner')
    for f in files:
        print(' ', f, round(os.path.getsize(f) / 1e6, 1), 'MB')


if __name__ == '__main__':
    main()
