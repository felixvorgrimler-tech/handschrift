"""Deutsche Texterkennung (TrOCR, ONNX wie in der App) für Striche, ohne transformers.

    from ocr_lines import Reader; r = Reader(); text, conf = r.read(strokes)

Als Skript: python tools/ocr_lines.py  → liest alle noch nicht abgeschriebenen Zeilen aus daten/seiten*
und schreibt die sicher erkannten nach daten/ocr_zeilen.json (für build_glyphs.py --ocr).
"""
import json, math, os, sys, glob, time
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw
from tokenizers import Tokenizer

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, '..', 'ocr', 'de-trocr')


class Reader:
    def __init__(self, threads=0):
        so = ort.SessionOptions()
        if threads:
            so.intra_op_num_threads = threads
        self.enc = ort.InferenceSession(os.path.join(MODEL, 'onnx', 'encoder_model_quantized.onnx'), so)
        self.dec = ort.InferenceSession(os.path.join(MODEL, 'onnx', 'decoder_model_merged_quantized.onnx'), so)
        self.tok = Tokenizer.from_file(os.path.join(MODEL, 'tokenizer.json'))
        self.dec_inputs = [i.name for i in self.dec.get_inputs()]
        self.dec_outputs = [o.name for o in self.dec.get_outputs()]

    @staticmethod
    def image(strokes):
        """wie ocr.js: schwarz auf weiß, Höhe 64 px, dann auf 384×384 gestreckt"""
        xs = [p[0] for s in strokes for p in s]; ys = [p[1] for s in strokes for p in s]
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        H, pad = 64, 6
        sc = (H - 2 * pad) / max(1e-6, y1 - y0)
        W = min(2000, int(math.ceil((x1 - x0) * sc + 2 * pad)))
        im = Image.new('L', (max(W, 16), H), 255)
        d = ImageDraw.Draw(im)
        for s in strokes:
            pts = [(pad + (p[0] - x0) * sc, pad + (p[1] - y0) * sc) for p in s]
            if len(pts) == 1:
                x, y = pts[0]; d.ellipse([x - 1.5, y - 1.5, x + 1.5, y + 1.5], fill=0)
            else:
                d.line(pts, fill=0, width=2, joint='curve')
        im = im.convert('RGB').resize((384, 384), Image.BICUBIC)
        a = (np.asarray(im, dtype=np.float32) / 255.0 - 0.5) / 0.5
        return a.transpose(2, 0, 1)[None]

    def read(self, strokes, max_len=48):
        hid = self.enc.run(None, {'pixel_values': self.image(strokes)})[0]
        ids, logp = [2], 0.0
        past = None
        for step in range(max_len):
            feeds = {'encoder_hidden_states': hid}
            if past is None:
                feeds['input_ids'] = np.array([ids], dtype=np.int64)
                feeds['use_cache_branch'] = np.array([False])
                for n in self.dec_inputs:
                    if n.startswith('past_key_values'):
                        feeds[n] = np.zeros((1, 8, 0, 32), dtype=np.float32)
            else:
                feeds['input_ids'] = np.array([[ids[-1]]], dtype=np.int64)
                feeds['use_cache_branch'] = np.array([True])
                feeds.update(past)
            out = self.dec.run(None, feeds)
            logits = out[0][0, -1].astype(np.float64)
            m = logits.max(); lp = logits - m - math.log(np.exp(logits - m).sum())
            nxt = int(lp.argmax())
            # Cache übernehmen (Encoder-Teil nur aus dem ersten Schritt)
            pres = dict(zip(self.dec_outputs, out))
            newpast = {}
            for n in self.dec_inputs:
                if n.startswith('past_key_values'):
                    pn = n.replace('past_key_values', 'present')
                    if '.encoder.' in n and past is not None:
                        newpast[n] = past[n]
                    else:
                        newpast[n] = pres[pn]
            past = newpast
            if nxt == 2:
                break
            ids.append(nxt); logp += lp[nxt]
        text = self.tok.decode(ids[1:], skip_special_tokens=True).strip()
        n = max(1, len(ids) - 1)
        return text, math.exp(logp / n)


def main():
    root = os.path.join(HERE, '..', 'daten')
    done = set()
    for ab in ('abschrift_v2.json', 'abschrift.json'):
        p = os.path.join(root, ab)
        if os.path.exists(p):
            done |= set(json.load(open(p, encoding='utf-8')).keys())
    out_p = os.path.join(root, 'ocr_zeilen.json')
    out = json.load(open(out_p, encoding='utf-8')) if os.path.exists(out_p) else []
    have = {o['id'] for o in out}
    seen_pages = set()
    r = Reader()
    files = sorted(glob.glob(os.path.join(root, 'seiten_v2', '*.json')) + glob.glob(os.path.join(root, 'seiten', '*.json'))
                   + glob.glob(os.path.join(root, 'seiten_rest', '*.json')))
    t0, n_read = time.time(), 0
    for f in files:
        page = os.path.basename(f)[:-5]
        if page == 'index' or page in done or page in seen_pages:
            continue
        seen_pages.add(page)
        data = json.load(open(f, encoding='utf-8'))
        for ln in data.get('lines', []):
            lid = f'{page}:{ln["n"]}'
            st = ln.get('strokes') or []
            if lid in have or len(st) < 4 or not ln.get('ok', True):
                continue
            text, conf = r.read(st)
            n_read += 1
            have.add(lid)
            out.append({'id': lid, 'text': text, 'conf': round(conf, 3), 'strokes': st, 'src': 'ocr'})
        if n_read and len(seen_pages) % 10 == 0:
            json.dump(out, open(out_p, 'w', encoding='utf-8'), ensure_ascii=False)
            print(f'{len(seen_pages)} Seiten, {n_read} Zeilen, {time.time() - t0:.0f} s', flush=True)
    json.dump(out, open(out_p, 'w', encoding='utf-8'), ensure_ascii=False)
    print('fertig:', len(out), 'Zeilen in', out_p)


if __name__ == '__main__':
    main()
