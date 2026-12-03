#!/usr/bin/env python3
"""Image QA signal for mockups (helps the human/agent review, never replaces it). Runs on GitHub Actions kl-ci only (CPU torch, ~1 s/image).
Model: open_clip ViT-L-14 (openai weights, MIT code) zero-shot + LAION improved-aesthetic-predictor head (Apache-2.0, sac+logos+ava1-l14-linearMSE).
Per image: who is in it (woman / man / girl / boy / no person), flat-lay, "graphic cut off at the edge", aesthetic 1-10.
Per product: audience from title/tags (women: mom/mama/grandma/nana/wife/her ...; men: dad/papa/grandpa/husband/him ...; kids) ->
  flags: model gender/age does not match the audience (CLAUDE.md rule b), cut-off design (rule a/c), aesthetic below the calibrated floor.

  score   python pod-sync/tools/image_qa.py score --live h1,h2 --out scores.json      (public products.json images, live store)
          python pod-sync/tools/image_qa.py score --dir slug=path/to/mockups --out scores.json   (draft mockups; audience from slug)
  report  python pod-sync/tools/image_qa.py report scores*.json --out IMAGE-QA.md [--calibrate]  (no model needed)
--calibrate writes pod-sync/data/image_qa_thresholds.json from the scores of live (= already approved) products: cut-off floor = p99 of
approved images floored at 0.25 (most approved images score <0.05, p95 flagged ~5% noise), aesthetic floor = p2 of approved images, person threshold 0.55. Without it the saved thresholds are used."""
import argparse, glob, io, json, os, re, sys, urllib.request
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
THR = ROOT / "pod-sync/data/image_qa_thresholds.json"
AES = ROOT / "pod-sync/bin/models/sac+logos+ava1-l14-linearMSE.pth"
UA = {"User-Agent": "Mozilla/5.0 kl-ci image-qa"}
PERSON = {"woman": "a photo of an adult woman wearing or holding the product",
          "man": "a photo of an adult man wearing or holding the product",
          "girl": "a photo of a young girl child wearing or holding the product",
          "boy": "a photo of a young boy child wearing or holding the product",
          "none": "a product photo with no person in it"}
FLAT = ["a flat lay photo of clothing laid on a surface, seen from above", "a photo of a product on a person or on a table, side view"]
CUT = ["a product photo where the printed graphic is fully visible and centered", "a close-up photo where the printed graphic is cut off by the edge of the image"]
W = re.compile(r"\b(mom|mama|mother|mum|grandma|granny|nana|gigi|wife|her|she|women|woman|girlfriend|aunt|sister|daughter|bride|ladies|lady)\b", re.I)
M = re.compile(r"\b(dad|daddy|papa|father|grandpa|grandad|granddad|husband|him|he|men|man|boyfriend|uncle|brother|son|groom|guys)\b", re.I)
K = re.compile(r"\b(kid|kids|baby|toddler|youth|child|children)\b.*\b(tee|t-shirt|shirt|hoodie|sweatshirt)\b|\b(youth|toddler|onesie)\b", re.I)


KN = re.compile(r"\b(grand)?(kids|children)'?s?\s+names?\b", re.I)  # "mama shirt with kids names" is an adult item


def audience(text):
    w, m, k = bool(W.search(text)), bool(M.search(text)), bool(K.search(KN.sub(" ", text)))
    if k: return "kids"
    if w and not m: return "women"
    if m and not w: return "men"
    return "any"


def get(u):
    return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60).read()


def live_items(handles):
    ps = json.loads(get("https://keptandloved.com/products.json?limit=250"))["products"]
    want = set(handles) if handles else None
    for p in ps:
        if want and p["handle"] not in want: continue
        aud = audience(p["title"] + " " + " ".join(t for t in p["tags"] if not t.startswith(("design:", "kl-"))))
        for i, im in enumerate(p["images"]):
            src = im["src"]; src += ("&" if "?" in src else "?") + "width=640"
            yield p["handle"], aud, i, src, (im.get("alt") or "")


def dir_items(specs):
    for s in specs:
        slug, d = s.split("=", 1)
        for i, f in enumerate(sorted(glob.glob(os.path.join(d, "*.jpg")) + glob.glob(os.path.join(d, "*.png")) + glob.glob(os.path.join(d, "*.webp")))):
            yield slug, audience(slug.replace("-", " ")), i, f, os.path.basename(f)


def score(a):
    import torch, open_clip
    from PIL import Image
    torch.set_num_threads(os.cpu_count() or 2)
    model, _, prep = open_clip.create_model_and_transforms("ViT-L-14", pretrained="openai")
    tok = open_clip.get_tokenizer("ViT-L-14"); model.eval()
    head = torch.nn.Sequential(torch.nn.Linear(768, 1024), torch.nn.Dropout(0.2), torch.nn.Linear(1024, 128), torch.nn.Dropout(0.2),
                               torch.nn.Linear(128, 64), torch.nn.Dropout(0.1), torch.nn.Linear(64, 16), torch.nn.Linear(16, 1))
    sd = torch.load(AES, map_location="cpu"); head.load_state_dict({k.replace("layers.", ""): v for k, v in sd.items()}); head.eval()
    with torch.no_grad():
        T = {k: model.encode_text(tok(v)) for k, v in {"person": list(PERSON.values()), "flat": FLAT, "cut": CUT}.items()}
        T = {k: v / v.norm(dim=-1, keepdim=True) for k, v in T.items()}
    items = list(live_items([h for h in (a.live or "").split(",") if h]) if a.live is not None else dir_items(a.dir))
    out = []
    for n, (h, aud, i, src, alt) in enumerate(items):
        try:
            raw = get(src) if src.startswith("http") else open(src, "rb").read()
            im = Image.open(io.BytesIO(raw)).convert("RGB")
        except Exception as e:
            out.append({"h": h, "aud": aud, "i": i, "src": src, "err": str(e)[:80]}); continue
        with torch.no_grad():
            e = model.encode_image(prep(im).unsqueeze(0)); e = e / e.norm(dim=-1, keepdim=True)
            pr = lambda k: (100 * e @ T[k].T).softmax(dim=-1)[0].tolist()
            ps, fl, ct = pr("person"), pr("flat"), pr("cut")
            aes = float(head(e.float())[0][0])
        r = {"h": h, "aud": aud, "i": i, "src": src, "alt": alt[:80], "person": dict(zip(PERSON, [round(x, 3) for x in ps])),
             "flat": round(fl[0], 3), "cut": round(ct[1], 3), "aes": round(aes, 2)}
        out.append(r); print(n + 1, "/", len(items), h[:40], i, max(r["person"], key=r["person"].get), r["aes"], flush=True)
    json.dump(out, open(a.out, "w"), indent=0)


def report(a):
    rows = [r for f in a.scores for r in json.load(open(f)) if "err" not in r]
    errs = [r for f in a.scores for r in json.load(open(f)) if "err" in r]
    if a.calibrate:
        q = lambda xs, f: sorted(xs)[min(len(xs) - 1, int(f * len(xs)))] if xs else None
        thr = {"person": 0.55, "cut": round(max(0.25, q([r["cut"] for r in rows], 0.99)), 3), "aes": round(q([r["aes"] for r in rows], 0.02), 2),
               "calibrated_on": f"{len({r['h'] for r in rows})} live products, {len(rows)} images"}
        THR.parent.mkdir(parents=True, exist_ok=True); json.dump(thr, open(THR, "w"), indent=1)
    thr = json.load(open(THR)) if THR.exists() else {"person": 0.55, "cut": 0.8, "aes": 4.5}
    bad = {"women": {"man", "boy"}, "men": {"woman", "girl"}, "kids": {"woman", "man"}}
    by = {}
    for r in rows:
        f = []
        who = max(r["person"], key=r["person"].get); pw = r["person"][who]
        if who in bad.get(r["aud"], set()) and pw >= thr["person"]: f.append(f"model looks like a {who} ({pw:.2f}) on a {r['aud']} product")
        if r["cut"] >= thr["cut"]: f.append(f"graphic may be cut off ({r['cut']:.2f})")
        if r["aes"] < thr["aes"]: f.append(f"aesthetic {r['aes']} < {thr['aes']}")
        by.setdefault((r["h"], r["aud"]), []).append((r, who, f))
    L = ["# Image QA (open_clip ViT-L/14 + LAION aesthetic head)", "",
         "Signal for the reviewer, not a verdict: look at every flagged image before acting. Thresholds: " + json.dumps(thr), "",
         f"{len(by)} products, {len(rows)} images, {sum(1 for v in by.values() for x in v if x[2])} flagged images, {len(errs)} download errors.", "",
         "| product | audience | images | people (w/m/girl/boy/none) | flat-lay | median aes | flags |", "|---|---|---|---|---|---|---|"]
    for (h, aud), v in sorted(by.items(), key=lambda kv: -sum(1 for x in kv[1] if x[2])):
        cnt = {k: sum(1 for x in v if x[1] == k) for k in PERSON}
        aes = sorted(x[0]["aes"] for x in v)[len(v) // 2]
        fl = sum(1 for x in v if x[0]["flat"] >= 0.6)
        flags = "; ".join(f"#{x[0]['i']} {', '.join(x[2])}" for x in v if x[2]) or "-"
        L.append(f"| {h[:50]} | {aud} | {len(v)} | {cnt['woman']}/{cnt['man']}/{cnt['girl']}/{cnt['boy']}/{cnt['none']} | {fl} | {aes} | {flags[:400]} |")
    open(a.out, "w").write("\n".join(L) + "\n"); print("\n".join(L[:6]))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest="cmd", required=True)
    s = sp.add_parser("score"); s.add_argument("--live", nargs="?", const=""); s.add_argument("--dir", nargs="*", default=[]); s.add_argument("--out", required=True)
    r = sp.add_parser("report"); r.add_argument("scores", nargs="+"); r.add_argument("--out", required=True); r.add_argument("--calibrate", action="store_true")
    a = ap.parse_args(); score(a) if a.cmd == "score" else report(a)
