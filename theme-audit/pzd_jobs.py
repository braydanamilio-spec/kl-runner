#!/usr/bin/env python3
"""pz-deep job plan for kl-runner. Handles stay inside the encrypted input: the public matrix holds only shard indexes.
  pzd_jobs.py in.json count     -> matrix={"k":[0..n-1]}
  pzd_jobs.py in.json job <k>   -> MODE=, CFG=, HANDLES= lines (shell env file)
  pzd_jobs.py PZ-DEEP.md summary -> one line of counts for the public step summary"""
import json, re, shlex, sys


def jobs(cfg):
    per = max(1, int(cfg.get("per") or 4)); out = []
    for mode in ("wizard", "studio"):
        hs = [h.strip() for h in cfg.get(mode, []) if h.strip()]
        for c in cfg.get("cfgs") or ["pixel-chrome-412", "iphone-safari-390"]:
            for k in range(0, len(hs), per): out.append({"MODE": mode, "CFG": c, "HANDLES": json.dumps(hs[k:k + per])})
    return out[:20]


f, cmd = sys.argv[1], sys.argv[2]
if cmd == "summary":
    t = open(f).read() if __import__("os").path.exists(f) else ""
    m = re.search(r"(\d+) loads, (\d+) blocked by 429\. \*\*FAIL (\d+)\*\*", t)
    print(f"pz-deep: {m.group(1)} loads, {m.group(2)} blocked, FAIL {m.group(3)} (details encrypted in pz-deep-enc)" if m else "pz-deep: no report")
else:
    J = jobs(json.load(open(f)))
    if cmd == "count": print("matrix=" + json.dumps({"k": list(range(len(J)))}))
    else: print("\n".join(f"{k}={shlex.quote(v)}" for k, v in J[int(sys.argv[3])].items()))
