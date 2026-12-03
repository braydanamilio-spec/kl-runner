#!/usr/bin/env python3
"""site-matrix plan for kl-runner (same plan as kl-ci's site-matrix.yml). Handles stay in the encrypted input
(in.json = {"handles": [...], "cart": "0", "seed": ""}); the public matrix holds only job indexes.
  sm_jobs.py in.json count | in.json job <i> (env lines) | CI-MATRIX.md summary"""
import datetime, json, re, shlex, sys

B = "https://keptandloved.com"


def plan(cfg):
    H = cfg["handles"]; n = len(H)
    seed = int(cfg.get("seed") or datetime.datetime.now(datetime.timezone.utc).timetuple().tm_yday)
    jobs = []
    for i in range(-(-n // 6)):
        hs = H[i * 6:i * 6 + 6]; t = 0
        while len(hs) < 6: hs.append(H[(seed * 3 + t * 7) % n]); t += 1
        jobs.append({"KIND": "pdp", "CFG": "pixel-chrome-412", "HANDLES": list(dict.fromkeys(hs))})
    spot = [("iphone-safari-390", 6), ("iphone-safari-390", 6), ("desktop-safari-1440", 6), ("desktop-firefox-1280", 6), ("desktop-firefox-1280", 6),
            ("ipad-safari-768", 6), ("slow3g-pixel-390", 3), ("iphone-safari-375", 6), ("desktop-chrome-1440", 6)]
    for j, (c, cnt) in enumerate(spot):
        jobs.append({"KIND": "pdp", "CFG": c, "HANDLES": list(dict.fromkeys(H[(seed * 7 + j * 6 + t * 5 + j) % n] for t in range(cnt)))})
    for u in ([B + "/", B + "/collections/all", B + "/products/" + H[seed % n]], [B + "/products/" + H[(seed + 9) % n], B + "/products/" + H[(seed + 19) % n], B + "/cart"]):
        jobs.append({"KIND": "lh", "URLS": u})
    return jobs[:20]


f, cmd = sys.argv[1], sys.argv[2]
if cmd == "summary":
    try: t = open(f).read()
    except OSError: t = ""
    m = re.search(r"(\d+) PDP loads \((\d+) measured, (\d+) blocked", t)
    print("site-matrix: " + (f"{m.group(1)} PDP loads, {m.group(2)} measured, {m.group(3)} blocked" if m else "no report") + " (details encrypted in site-matrix-enc)")
else:
    cfg = json.load(open(f)); J = plan(cfg)
    if cmd == "count": print("matrix=" + json.dumps({"i": list(range(len(J)))}))
    else:
        j = J[int(sys.argv[3])]
        print("\n".join(f"{k}={shlex.quote(json.dumps(v) if k == 'HANDLES' else ' '.join(v) if k == 'URLS' else v)}" for k, v in j.items()))
        print("CART=" + shlex.quote(str(cfg.get("cart") or "0")))
