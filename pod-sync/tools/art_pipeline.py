#!/usr/bin/env python3
"""Kept and Loved art pipeline — one command after each ChatGPT batch. No Claude tokens.

Flow:
  1. designs/chatgpt-queue/queue.csv   prompts (id,status,prompt)
  2. agent `kl-art-runner` (Haiku)     the only step that needs a model: sends prompts on chatgpt.com,
                                       downloads kl-<id>.png, runs collect.sh -> designs/_downloads/<day>/chatgpt/<id>.png
  3. THIS SCRIPT:
       - vectorizes every collected PNG that has no designs/vector/<id>/qc.json yet (vectorize.py: SVG + print PNG + QC gates)
       - builds designs/vector/SHEET.jpg (all results in one image -> one cheap look, PASS green / FAIL red)
       - --requeue: FAIL ids go back to the queue as <id>-r<N> with a stricter "flat vector" suffix (max 2 retries)
       - prints a 1-line-per-id summary

Usage (venv has vtracer/resvg):
  pod-sync/.venv-svg/bin/python pod-sync/tools/art_pipeline.py [--requeue] [--redo ID ...]
"""
import argparse, csv, json, re, subprocess, sys
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
QUEUE = ROOT / "designs/chatgpt-queue/queue.csv"
DL = ROOT / "designs/_downloads"
VEC = ROOT / "designs/vector"
_VENV = ROOT / "pod-sync/.venv-svg/bin/python"
PY = _VENV if _VENV.exists() else Path(sys.executable)
STRICT = (" STRICT: flat vector clip-art only, large clean solid shapes, at most 8 flat colors, thick smooth outlines,"
          " no tiny details, no texture, no gradient, no shading, fully transparent background.")
MAX_RETRY = 2


def collected():
    """id -> newest collected PNG."""
    out = {}
    days = [d for d in __import__("os").environ.get("ART_DAYS", "").split(",") if d]   # CI: only these download days (e.g. 2026-12-01), local: all
    ids = {i for i in __import__("os").environ.get("ART_IDS", "").split(",") if i}   # CI shard: only these ids
    for p in sorted(DL.glob("*/chatgpt/*.png")):
        if days and p.parent.parent.name not in days: continue
        if ids and p.stem not in ids: continue
        out[p.stem] = p
    return out


def read_q():
    return list(csv.DictReader(QUEUE.open(newline=""))) if QUEUE.exists() else []


def write_q(rows):
    with QUEUE.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["id", "status", "prompt"]); w.writeheader(); w.writerows(rows)


def qc_of(rid):
    f = VEC / rid / "qc.json"
    return json.loads(f.read_text()) if f.exists() else None


def ok(rid):
    """PASS pipeline qc AND quality gates (designs/QUALITY-STANDARD.md: res, transparency, halo, ...)."""
    q = qc_of(rid)
    if not q or q["status"] != "PASS": return False
    try:
        sys.path.insert(0, str(ROOT / "pod-sync/tools")); import quality_score
        r = quality_score.score(rid)
        return not (r and r["gates"])
    except Exception as e:
        print(f"quality gate skipped for {rid}: {e}"); return True


def sheet(ids):
    if not ids: return None
    cell, pad = 300, 8
    cols = min(5, len(ids)); rows = -(-len(ids) // cols)
    S = Image.new("RGB", (cols * (cell + pad) + pad, rows * (cell + 40 + pad) + pad), (245, 242, 236))
    d = ImageDraw.Draw(S)
    for i, rid in enumerate(ids):
        x = pad + (i % cols) * (cell + pad); y = pad + (i // cols) * (cell + 40 + pad)
        q = qc_of(rid) or {}
        ok = q.get("status") == "PASS"
        pp = VEC / rid / "print.png"
        if pp.exists():
            im = Image.open(pp).convert("RGBA"); im.thumbnail((cell, cell))
            bg = Image.new("RGBA", (cell, cell), (200, 200, 200, 255))  # grey shows transparency
            bg.alpha_composite(im, ((cell - im.width) // 2, (cell - im.height) // 2))
            S.paste(bg.convert("RGB"), (x, y))
        d.rectangle([x, y + cell, x + cell, y + cell + 38], fill=(46, 125, 50) if ok else (198, 40, 40))
        d.text((x + 4, y + cell + 3), rid[:44], fill="white")
        d.text((x + 4, y + cell + 20), "PASS" if ok else (q.get("status", "no qc")[6:50]), fill="white")
    out = VEC / "SHEET.jpg"; S.save(out, quality=82); return out


def raster(rid, src):
    """Raster piece (photo / painterly art that must not be traced): cut out if no alpha, ESRGAN x4, Lanczos to print size."""
    sys.path.insert(0, str(ROOT / "pod-sync/tools"))
    import cutout as CU, upscale as UP, vectorize as V
    im = Image.open(src).convert("RGBA")
    if not rid.startswith('aop-') and not CU.has_real_alpha(im): im = CU.cutout(im)   # AOP art is opaque full-bleed: never cut out
    want = V.target_long(rid); out = UP.upscale(im, 4)
    k = want / max(out.size); out = out.resize((round(out.width * k), round(out.height * k)), Image.LANCZOS)
    d = VEC / rid; d.mkdir(parents=True, exist_ok=True)
    out.save(d / "print_raster.png", dpi=(300, 300), optimize=True)
    print(f"raster {rid}: {im.size} -> {out.size} print_raster.png")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--requeue", action="store_true", help="put FAIL ids back in the queue with a stricter prompt")
    ap.add_argument("--redo", nargs="*", default=[], help="re-vectorize these ids even if qc exists")
    ap.add_argument("--upscale", action="store_true", help="pass --upscale to vectorize (Real-ESRGAN before trace; opt-in, slow on CPU)")
    ap.add_argument("--raster", nargs="*", default=[], help="ids that must stay raster (photo-like): ESRGAN x4 + resize to print size -> designs/vector/<id>/print_raster.png")
    a = ap.parse_args()

    pngs = collected()
    rejected = {r["id"] for r in read_q() if r.get("status") == "rejected"}
    _rf = ROOT / "designs/chatgpt-queue/rejected.txt"   # ids reviewed by eye and retired (one per line, # comments)
    if _rf.exists(): rejected |= {l.split("#")[0].strip() for l in _rf.read_text().splitlines() if l.split("#")[0].strip()}
    pngs = {k: v for k, v in pngs.items() if k not in rejected}
    for rid in a.raster:
        if rid in pngs and rid.startswith("deep-"): raster(rid, pngs[rid])
    # deep-* = soft-shaded raster line (personalization/CLIPART-DEEP): never trace, QC or requeue as flat vector
    pngs = {k: v for k, v in pngs.items() if not k.startswith("deep-")}
    todo = [p for rid, p in pngs.items() if rid in a.redo or not (VEC / rid / "qc.json").exists()]
    if todo:
        subprocess.run([str(PY), str(ROOT / "pod-sync/tools/vectorize.py"), *(["--upscale"] if a.upscale else []), *map(str, todo)])
    for rid in a.raster:
        if rid in pngs: raster(rid, pngs[rid])

    ids = sorted(rid for rid in pngs if qc_of(rid))
    for i in sorted(rejected):
        print(f"skip rejected: {i}")
    sh = sheet(ids)

    rows = read_q()
    if a.requeue:
        have = {r["id"] for r in rows}
        for rid in ids:
            q = qc_of(rid)
            if ok(rid): continue
            base = re.sub(r"-r\d+$", "", rid); n = int(re.search(r"-r(\d+)$", rid).group(1)) if re.search(r"-r\d+$", rid) else 0
            new = f"{base}-r{n + 1}"
            if n + 1 > MAX_RETRY or new in have: continue
            src = next((r for r in rows if r["id"] in (rid, base)), None)
            if src:
                rows.append({"id": new, "status": "pending", "prompt": src["prompt"].split(" STRICT:")[0] + STRICT})
                print(f"requeued {new}")
        write_q(rows)

    passed = [i for i in ids if ok(i)]
    pend = sum(r["status"] == "pending" for r in rows)
    print(f"\nPASS {len(passed)}/{len(ids)} | queue pending {pend} | sheet {sh.relative_to(ROOT) if sh else '-'}")
    for i in ids:
        q = qc_of(i); print(f"  {i}: {q['status'][:70]} ({q['print_size']}, {q['paths']} paths)")
    failed = [i for i in ids if not ok(i)]
    if failed:
        print("FAIL (not rejected): " + ", ".join(failed)); sys.exit(1)


if __name__ == "__main__":
    main()
