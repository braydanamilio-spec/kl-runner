#!/usr/bin/env python3
"""Merge pz-deep shards. Wizard: pixel diff of the preview (long name vs blank) -> text bbox; FAIL when the text touches the preview edge
(name runs out of the preview). Writes PZ-DEEP.md + PZ-DEEP-SHEET-<cfg>.jpg (blank | short | long, red box = long-name ink) for an eye check.
usage: pz-deep-report.py <dir> <out.md> <run-url>"""
import glob, json, os, sys
from PIL import Image, ImageChops, ImageDraw
d, out, url = sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else ''
R = []
for f in sorted(glob.glob(f'{d}/**/pzdeep-*.json', recursive=True)):
    base = os.path.dirname(f)
    for r in json.load(open(f))['results']: r['_base'] = base; R.append(r)

def ink(a, b):
    A, B = Image.open(a).convert('RGB'), Image.open(b).convert('RGB')
    if A.size != B.size: B = B.resize(A.size)
    m = ImageChops.difference(A, B).convert('L').point(lambda v: 255 if v > 40 else 0)
    return m.getbbox(), A.size

sheets = {}
for r in R:
    i = r['info']
    if r.get('mode') != 'wizard' or not i.get('long'): continue
    P = lambda k: os.path.join(r['_base'], i[k])
    try:
        bl, size = ink(P('long'), P('blank')); bs, _ = ink(P('short'), P('blank'))
    except Exception as e:
        r['issues'].append({'sev': 'low', 'cat': 'pixel', 'm': f'pixel diff failed: {e}'}); continue
    W, H = size; i['pix'] = {'size': size, 'long_bbox': bl, 'short_bbox': bs}
    if not bl: r['issues'].append({'sev': 'medium', 'cat': 'pixel', 'm': 'preview did not change for the long name'})
    else:
        edge = min(bl[0], bl[1], W - bl[2], H - bl[3])
        i['pix']['edge_px'] = edge; i['pix']['width_pct'] = round(100 * (bl[2] - bl[0]) / W)
        if edge <= 2: r['issues'].append({'sev': 'medium', 'cat': 'fit', 'm': f'long name "{i["longName"]}" reaches the preview edge (text box {bl} in {W}x{H})'})
        if bs and (bl[2] - bl[0]) > 2.6 * max(1, bs[2] - bs[0]) and (bl[2] - bl[0]) > 0.9 * W:
            r['issues'].append({'sev': 'low', 'cat': 'fit', 'm': 'long name spans >90% of the preview width (check shrink-to-fit by eye)'})
    row = [Image.open(P(k)).convert('RGB') for k in ('blank', 'short', 'long')]
    if bl: ImageDraw.Draw(row[2]).rectangle(bl, outline=(220, 30, 30), width=4)
    sheets.setdefault(r['cfg'], []).append((r['h'], row))
for cfg, rows in sheets.items():
    cw = 300; ch = max(int(cw * rw[1][0].height / rw[1][0].width) for rw in rows) + 24
    S = Image.new('RGB', (cw * 3, ch * len(rows)), 'white'); D = ImageDraw.Draw(S)
    for y, (h, row) in enumerate(rows):
        for x, im in enumerate(row):
            im = im.copy(); im.thumbnail((cw - 6, ch - 30)); S.paste(im, (x * cw + 3, y * ch + 24))
        D.text((4, y * ch + 4), h[:70], fill=(0, 0, 0))
    S.save(os.path.join(os.path.dirname(out) or '.', f'PZ-DEEP-SHEET-{cfg}.jpg'), quality=80)
bad = [r for r in R if any(x['sev'] in ('high', 'medium') for x in r['issues'])]
L = ['# Personalization deep check (wizard pixel fit + Personalize-it card)', '', f'Run: {url}', '',
     f'{len(R)} loads, {sum(1 for r in R if r.get("blocked"))} blocked by 429. **FAIL {len(bad)}** (high/medium). Contact sheets: PZ-DEEP-SHEET-<cfg>.jpg (blank | short | long, red = long-name ink).', '',
     '| product | mode | cfg | detail | issues |', '|---|---|---|---|---|']
for r in sorted(R, key=lambda r: (not any(x['sev'] in ('high', 'medium') for x in r['issues']), r['h'], r['cfg'])):
    i = r['info']
    det = (f"edge {i['pix'].get('edge_px')}px, width {i['pix'].get('width_pct')}%, max {i.get('maxLength')}" if i.get('pix') else
           f"fields {len([x for x in (i.get('form') or {}).get('fields', []) if x.get('vis')])}, photo req {bool(i.get('photoRequired'))}, post {json.dumps(i.get('post'))[:90]}" if r['mode'] == 'studio' else '-')
    st = 'blocked 429' if r.get('blocked') else r.get('skipped') or '; '.join(f"{x['sev']}: {x['m']}" for x in r['issues']) or 'PASS'
    L.append(f"| {r['h'][:55]} | {r['mode']} | {r['cfg']} | {det} | {st[:240]} |")
open(out, 'w').write('\n'.join(L) + '\n'); print('\n'.join(L[:7]))
