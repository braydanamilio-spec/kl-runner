#!/usr/bin/env python3
"""Merge theme-audit/out/**/site-*.json + lh-*.json into one markdown report. usage: ci-matrix-report.py <out_dir> <report.md> [run_url]"""
import json, glob, os, sys, datetime, collections
src, dst = sys.argv[1], sys.argv[2]; run = sys.argv[3] if len(sys.argv) > 3 else ''
site = []; lh = []
for f in glob.glob(src + '/**/site-*.json', recursive=True): site += json.load(open(f))['results']
for f in glob.glob(src + '/**/lh-*.json', recursive=True):
    try: lh += json.load(open(f))
    except Exception: pass
shots = [os.path.basename(f) for f in glob.glob(src + '/**/shot-*.jpg', recursive=True)]
sev = collections.defaultdict(lambda: collections.defaultdict(set))
for r in site:
    for i in r['issues']: sev[i['sev']][(i['cat'], i['m'])].add((r['cfg'], r['h'][:40]))
n = len(site); blocked = sum(1 for r in site if r.get('blocked')); ok = n - blocked
c = {s: sum(len(v) for v in sev[s].values()) for s in ('high', 'medium', 'low')}
L = [f"# CI matrix {datetime.date.today()}", '', f"Run: {run or 'local'}. {n} PDP loads ({ok} measured, {blocked} blocked by Shopify/Cloudflare 429 and not counted as failures).",
     f"Findings (cfg x product): high {c['high']}, medium {c['medium']}, low {c['low']}.", '',
     'Coverage: pixel-chrome-412 loads every active product; other engines/devices are rotating samples (datacenter IPs get 429 after ~6 loads per IP, so each job loads <=6 products).', '']
cov = collections.defaultdict(lambda: [0, 0, 0])
for r in site: v = cov[r['cfg']]; v[0] += 1; v[1] += 1 if r.get('blocked') else 0; v[2] += 1 if any(i['sev'] in ('high', 'medium') for i in r['issues']) else 0
L += ['| config | loads | blocked | with high/medium |', '|---|---|---|---|'] + [f'| {k} | {v[0]} | {v[1]} | {v[2]} |' for k, v in sorted(cov.items())] + ['']
for s in ('high', 'medium', 'low'):
    if not sev[s]: continue
    L += [f'## {s.upper()}', '']
    for (cat, m), who in sorted(sev[s].items(), key=lambda x: -len(x[1])):
        cfgs = sorted({w[0] for w in who}); hs = sorted({w[1] for w in who})
        L.append(f"- **{cat}**: {m} — {len(who)} hit(s); cfg {', '.join(cfgs)}; e.g. {', '.join(hs[:3])}{' …' if len(hs) > 3 else ''}")
    L.append('')
if lh:
    L += ['## Lighthouse mobile (1 run each, datacenter, noisy)', '', '| url | perf | a11y | bp | seo | LCP ms | CLS | TBT ms |', '|---|---|---|---|---|---|---|---|']
    for x in lh: L.append(f"| {x['url'].replace('https://keptandloved.com','')[:60] or '/'} | " + (' | '.join(str(x.get(k, '-')) for k in ('perf', 'a11y', 'bp', 'seo', 'lcp', 'cls', 'tbt')) if 'perf' in x else f"error: {x.get('err')} | | | | | |") + ' |')
    L.append('')
if shots: L += ['## Evidence (screenshots in the run artifact)', ''] + [f'- {s}' for s in sorted(shots)[:40]] + ['']
open(dst, 'w').write('\n'.join(L))
if os.environ.get('GITHUB_STEP_SUMMARY'): open(os.environ['GITHUB_STEP_SUMMARY'], 'a').write('\n'.join(L))
print('\n'.join(L[:6]))
