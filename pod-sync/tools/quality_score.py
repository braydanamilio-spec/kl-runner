#!/usr/bin/env python3
"""Chấm điểm tự động (60đ) theo designs/QUALITY-STANDARD.md cho designs/vector/*/print.png.
Điểm thị giác (40đ) đọc từ designs/quality_visual.json {id: {"score":0-40,"note":"..","gate":"fail?"}}.
  python3 pod-sync/tools/quality_score.py [--json out.json]   (exit 1 nếu có mục rớt <85 hoặc rớt cổng); "rich":0-10 tuỳ chọn trong quality_visual (≤4 = mỏng, trừ thêm)"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parents[2]; V = ROOT / "designs/vector"
vis = json.load(open(ROOT / "designs/quality_visual.json")) if (ROOT / "designs/quality_visual.json").exists() else {}

def metrics(png):
    im = Image.open(png).convert("RGBA"); W, H = im.size
    s = 768 / max(W, H); sm = im.resize((max(1, int(W * s)), max(1, int(H * s))), Image.LANCZOS)
    a = np.asarray(sm); al = a[..., 3]; rgb = a[..., :3].reshape(-1, 3); op = al > 200
    m = {"px": f"{W}x{H}", "short": min(W, H)}
    m["alpha_clean"] = bool(al.min() == 0)
    m["opaque_frac"] = round(float(op.mean()), 3)
    edge = (al > 10) & (al < 245); lite = (a[..., :3].min(-1) > 225)
    m["halo"] = round(float((edge & lite).sum() / max(1, edge.sum())), 3)
    ys, xs = np.where(al > 20)
    if len(xs):
        h, w = al.shape; m["margin"] = round(min(xs.min() / w, (w - 1 - xs.max()) / w, ys.min() / h, (h - 1 - ys.max()) / h), 3)
    else: m["margin"] = 0
    px = rgb[op.reshape(-1)]
    if len(px):
        q = (px // 32).astype(int); k = q[:, 0] * 64 + q[:, 1] * 8 + q[:, 2]
        cnt = np.bincount(k, minlength=512); m["colors"] = int((cnt > 0.01 * len(px)).sum())
    else: m["colors"] = 0
    ink = Image.fromarray(((al > 128) * 255).astype("uint8")); op3 = ink.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    tot = (np.asarray(ink) > 0).sum(); m["thin"] = round(float(1 - (np.asarray(op3) > 0).sum() / max(1, tot)), 3)
    return m

def score(id_):
    d = V / id_; png = d / "print.png"
    if not png.exists(): return None
    q = json.load(open(d / "qc.json")) if (d / "qc.json").exists() else {}
    m = metrics(png); pts = {}; gates = []
    if (str(id_).startswith("mw-") or "-tb-" in str(id_)) and m["short"] >= 1050 * 1.5: m = dict(m, short=4000)  # mug wrap: chuẩn in 2700x1050, 4500x1800 là dư; không chấm theo cạnh ngắn áo
    pts["res"] = 15 if m["short"] >= 4000 else 10 if m["short"] >= 2700 else 5 if m["short"] >= 1800 else 0
    if m["short"] < 1800: gates.append("res<1800")
    pts["alpha"] = 10 if m["alpha_clean"] and m["halo"] < 0.08 else 5 if m["alpha_clean"] else 0
    if not m["alpha_clean"]: gates.append("khong co nen trong suot")
    if m["halo"] >= 0.25 and not str(id_).startswith(("v2d-","ms-zine-")): gates.append("halo trang")  # lane D (sticker) có viền trắng dày chủ ý; chỉ dùng trên áo màu
    pts["colors"] = 10 if m["colors"] <= 10 else 6 if m["colors"] <= 14 else 2
    pts["stroke"] = 10 if m["thin"] < 0.08 else 6 if m["thin"] < 0.2 else 2
    pts["margin"] = 5 if m["margin"] >= 0.02 else 0
    mt = q.get("print_match", q.get("match", 0)); pts["vector"] = 5 if mt >= 97 else 3 if mt >= 94 else 0
    pts["paths"] = 5 if q.get("paths", 0) and q["paths"] <= 6000 else 0 if q.get("paths") else 2
    if q.get("status") and q["status"] != "PASS": gates.append("art_pipeline " + q["status"][:40])
    # Độ phong phú (2/12): trừ nặng design mỏng/trống. Proxy tự động: số path (lớp/chi tiết), số màu 4-6+, độ phủ khung.
    npth = q.get("paths", 0) or 0; pen = 0; why = []
    if npth < 30: pen += 25; why.append("path<30")
    elif npth < 90: pen += 12; why.append("path<90")
    elif npth < 150: pen += 6; why.append("path<150")
    if m["colors"] < 4: pen += 15; why.append("mau<4")
    if m["opaque_frac"] < 0.25: pen += 8; why.append("phu<25%")
    elif m["opaque_frac"] < 0.35: pen += 3; why.append("phu<35%")
    pts["rich_pen"] = -pen
    auto = sum(v_ for k_, v_ in pts.items() if k_ != "rich_pen"); v = vis.get(id_)
    if v and v.get("rich") is not None and v["rich"] <= 4: pen += (5 - v["rich"]) * 4; why.append(f"rich(mat)={v['rich']}")
    if pen >= 15: gates.append("mong/so sai: " + ",".join(why))
    if v and v.get("gate"): gates.append(v["gate"])
    total = auto + v["score"] - pen if v and "score" in v else None
    return {"id": id_, "auto": auto, "visual": v.get("score") if v else None, "total": total, "pts": pts, "m": m, "gates": gates, "note": (v or {}).get("note", ""), "rich_pen": pen, "rich_why": why}

if __name__ == "__main__":
    ids = sorted(p.name for p in V.iterdir() if p.is_dir())
    res = [r for r in (score(i) for i in ids) if r]
    if "--json" in sys.argv: json.dump(res, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    bad = [r for r in res if r["gates"] or (r["total"] is not None and r["total"] < 85)]
    print(f"{len(res)} chấm, auto TB {sum(r['auto'] for r in res)/max(1,len(res)):.1f}/60, rớt cổng/<85: {len(bad)}")
    sys.exit(1 if bad else 0)
