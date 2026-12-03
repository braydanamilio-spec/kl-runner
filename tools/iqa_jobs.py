#!/usr/bin/env python3
"""image-qa job plan for kl-runner: handles stay in the encrypted input; the public matrix holds only shard indexes.
  iqa_jobs.py in.json count | in.json job <k> | IMAGE-QA.md summary"""
import json, math, re, sys, urllib.request


def shards(cfg):
    want = [h for h in cfg.get("handles") or [] if h]
    if want: hs = sorted(set(want))
    else:
        ps = json.load(urllib.request.urlopen(urllib.request.Request("https://keptandloved.com/products.json?limit=250", headers={"User-Agent": "Mozilla/5.0 kl-runner"})))["products"]
        hs = sorted(p["handle"] for p in ps)
    per = max(int(cfg.get("per") or 3), math.ceil(len(hs) / 20))
    return [hs[i:i + per] for i in range(0, len(hs), per)]


f, cmd = sys.argv[1], sys.argv[2]
if cmd == "summary":
    try: t = open(f).read()
    except OSError: t = ""
    m = re.search(r"(\d+) products, (\d+) images, (\d+) flagged images, (\d+) download errors", t)
    print("image-qa: " + (f"{m.group(1)} products, {m.group(2)} images, {m.group(3)} flagged, {m.group(4)} errors" if m else "no report") + " (details encrypted in image-qa-enc)")
else:
    S = shards(json.load(open(f)))
    print("matrix=" + json.dumps({"k": list(range(len(S)))}) if cmd == "count" else ",".join(S[int(sys.argv[3])]))
