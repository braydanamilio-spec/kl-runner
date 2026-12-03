#!/usr/bin/env python3
"""A/B for the art pipeline's heavy steps on designs that already passed review (run on CI: .github/workflows/art-ab.yml).

  python pod-sync/tools/art_ab.py --ids id1,id2 [--cutout isnet-general-use,birefnet-hr-matting] [--sr x4plus,dat-x4,hat-x4] [--out designs/vector/ab-x]

Ground truth comes from the approved source PNG itself (real alpha, full resolution):
  cutout: flatten the source on white (what an opaque ChatGPT PNG looks like) -> each cut-out model -> compare alpha to the true alpha
          (IoU at alpha>=128, mean abs error in the 6px edge band).
  sr:     downscale the source x0.5 -> each model upscales x2 -> PSNR / edge-band MAE vs the source on opaque pixels.
Writes AB.md (numbers) + AB-<id>.jpg (crops side by side, for the eye check). Decide on numbers AND eyes; change defaults only if clearly better.
"""
import argparse, json, sys, time
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pod-sync/tools"))
Image.MAX_IMAGE_PIXELS = None


def src_png(rid):
    c = sorted(ROOT.glob(f"designs/_downloads/*/chatgpt/{rid}.png"))
    if not c: raise SystemExit(f"missing source PNG for {rid}")
    return Image.open(c[-1]).convert("RGBA")


def band(a, r=6):
    m = Image.fromarray(((a >= 128) * 255).astype("uint8"))
    return (np.asarray(m.filter(ImageFilter.MaxFilter(2 * r + 1))) > 0) & ~(np.asarray(m.filter(ImageFilter.MinFilter(2 * r + 1))) > 0)


def cut_ab(im, models):
    a0 = np.asarray(im.getchannel("A")).astype(np.float32)
    flat = Image.new("RGB", im.size, "white"); flat.paste(im, mask=im.getchannel("A"))
    flat = flat.convert("RGBA")
    import cutout as CU
    res, outs = {}, {}
    for m in models:
        t = time.time(); o = CU.cutout(flat, m); dt = time.time() - t
        a = np.asarray(o.getchannel("A").resize(im.size)).astype(np.float32)
        g, p = a0 >= 128, a >= 128
        b = band(a0)
        res[m] = dict(iou=round(float((g & p).sum() / max(1, (g | p).sum())), 4),
                      edge_mae=round(float(np.abs(a - a0)[b].mean() / 255), 4), sec=round(dt, 1))
        outs[m] = o
    return res, outs


def sr_ab(im, models):
    import upscale as UP
    W, H = im.size
    lo = im.resize((W // 2, H // 2), Image.LANCZOS)
    a0 = np.asarray(im).astype(np.float32); op = a0[..., 3] >= 128; b = band(a0[..., 3])
    res, outs = {}, {}
    for m in ["lanczos"] + list(models):
        t = time.time()
        o = lo.resize((W, H), Image.LANCZOS) if m == "lanczos" else UP.upscale(lo, 2, m).resize((W, H), Image.LANCZOS)
        dt = time.time() - t
        x = np.asarray(o.convert("RGBA")).astype(np.float32)
        mse = float(((x[..., :3] - a0[..., :3]) ** 2)[op].mean())
        res[m] = dict(psnr=round(10 * np.log10(255 ** 2 / max(mse, 1e-6)), 2),
                      edge_mae=round(float(np.abs(x[..., :3] - a0[..., :3])[b & op].mean() / 255), 4), sec=round(dt, 1))
        outs[m] = o
    return res, outs


def crop_sheet(rid, im, groups, out):
    W, H = im.size; S = 320
    a = np.asarray(im.getchannel("A")); ys, xs = np.where(a > 128)
    cy, cx = (int(ys.mean()), int(xs.mean())) if len(xs) else (H // 2, W // 2)
    box = (max(0, cx - S // 2), max(0, cy - S // 2), min(W, cx + S // 2), min(H, cy + S // 2))
    tiles = [("source", im)] + [(f"{k}:{m}", o) for k, d in groups for m, o in d.items()]
    sh = Image.new("RGB", (len(tiles) * S, S + 18), (150, 150, 150)); dr = ImageDraw.Draw(sh)
    for j, (name, o) in enumerate(tiles):
        t = o.convert("RGBA").resize(im.size).crop(box)
        bg = Image.new("RGBA", t.size, (150, 150, 150, 255)); bg.alpha_composite(t)
        sh.paste(bg.convert("RGB"), (j * S, 18)); dr.text((j * S + 3, 3), name, fill=(0, 0, 0))
    sh.save(out / f"AB-{rid}.jpg", quality=88)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", required=True)
    ap.add_argument("--cutout", default="isnet-general-use,birefnet-hr-matting")
    ap.add_argument("--sr", default="x4plus,dat-x4,hat-x4")
    ap.add_argument("--out", default=str(ROOT / "designs/vector/ab"))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    cms = [m for m in a.cutout.split(",") if m and m != "="]; sms = [m for m in a.sr.split(",") if m and m != "="]
    allres = {}
    for rid in [i for i in a.ids.split(",") if i]:
        im = src_png(rid); groups = []; r = {}
        if cms:
            r["cutout"], o = cut_ab(im, cms); groups.append(("cut", o))
        if sms:
            r["sr"], o = sr_ab(im, sms); groups.append(("sr", o))
        crop_sheet(rid, im, groups, out); allres[rid] = r
        print(rid, json.dumps(r), flush=True)
    (out / "AB.json").write_text(json.dumps(allres, indent=1))
    L = ["# art A/B", "", "cutout: IoU higher = better, edge_mae lower = better. sr: PSNR higher = better, edge_mae lower = better. Check AB-<id>.jpg by eye.", ""]
    for kind, keys in (("cutout", ("iou", "edge_mae", "sec")), ("sr", ("psnr", "edge_mae", "sec"))):
        ms = sorted({m for r in allres.values() for m in r.get(kind, {})})
        if not ms: continue
        L += [f"## {kind}", "", "| id | " + " | ".join(f"{m} {k}" for m in ms for k in keys) + " |", "|---" * (1 + len(ms) * len(keys)) + "|"]
        for rid, r in allres.items():
            L.append(f"| {rid} | " + " | ".join(str(r.get(kind, {}).get(m, {}).get(k, "")) for m in ms for k in keys) + " |")
        L.append("| **mean** | " + " | ".join(str(round(float(np.mean([r[kind][m][k] for r in allres.values() if m in r.get(kind, {})])), 4)) for m in ms for k in keys) + " |")
        L.append("")
    (out / "AB.md").write_text("\n".join(L))
    print("\n".join(L))


if __name__ == "__main__":
    main()
