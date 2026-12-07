#!/usr/bin/env python3
"""sr_gate: cong do net sau upscale (Real-ESRGAN/waifu2x/...). Chi dung PIL + numpy, khong can mo hinh, nhe RAM (do theo o nho).

  python3 sr_gate.py SRC UP [--kind tee|hoodie|poster|ornament|mug|blanket] [--print-width-in 12] [--min-dpi 285] [--json out.json]
  exit 0 = PASS, 1 = FAIL. In 1 dong JSON cuoi cung (kem "checks" tung cong).

Cong (moi cong co gia tri do + nguong, tat ca phai dat):
  size      UP cung ti le voi SRC (lech <=1%), UP lon hon SRC >= 2x.
  dpi       dpi hieu dung = UP.width / print_width_in >= min_dpi (mac dinh 285); in kem dpi cua SRC.
  ssim      ha UP ve co SRC (Lanczos) roi SSIM do sang (alpha tren nen trang) >= 0.93: UP khong bia/dich noi dung.
  sharp     do nhay canh (p90 gradient) tren o cau truc tren UP / Lanczos(SRC) >= 0.95: khong mem hon phong Lanczos.
  halo      vanh sang/toi o mep alpha (UP o nho): chenh luminance vanh mep vs vanh trong <= 18.
  ringing   ha UP ve co SRC: ti le diem vuot [min,max] cuc bo cua SRC qua 14 muc <= 0.8%.
  lines     net manh (diem toi hon trung binh cuc bo 5x5 >=22 muc): so luong sau ha mau trong [0.85,1.15] SRC, IoU >= 0.75.
  alpha     alpha ha ve co SRC: IoU >= 0.985 (silhouette giu nguyen).
Nguong la heuristic da chinh tren anh tong hop + art in; chinh o THR neu can, nhung ghi lai trong docs/UPSCALE-CI-2026-12-07.md.
Gate do trung thuc ky thuat, KHONG thay mat nguoi soi crop 100% o mat/tay/chu.
"""
import argparse, json, sys
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
PRINT_WIDTH_IN = {"tee": 12.0, "hoodie": 12.0, "poster": 18.0, "ornament": 3.5, "mug": 8.5, "blanket": 50.0}
THR = dict(min_dpi=285.0, min_scale=2.0, aspect_tol=0.01, ssim=0.93, sharp=0.95, halo=18.0, ringing=0.008,
           lines_lo=0.85, lines_hi=1.15, lines_iou=0.75, alpha_iou=0.985)
TILE = 256          # canh o nho tren SRC
NTILES = 4


def _lum(im):
    """RGBA -> luminance float32 0..255 (alpha tren nen trang)."""
    a = np.asarray(im.convert("RGBA"), dtype=np.float32)
    al = a[..., 3:4] / 255.0
    rgb = a[..., :3] * al + 255.0 * (1 - al)
    return 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]


def _alpha(im):
    return np.asarray(im.convert("RGBA").getchannel("A"), dtype=np.float32)


def box(a, r):
    """box mean ban kinh r (cua so 2r+1), bien lap, bang cumsum."""
    p = np.pad(a, r, mode="edge").astype(np.float64)
    c = np.cumsum(np.cumsum(p, 0), 1)
    c = np.pad(c, ((1, 0), (1, 0)))
    k = 2 * r + 1
    s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return (s / (k * k)).astype(np.float32)


def ssim(x, y, r=3):
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    mx, my = box(x, r), box(y, r)
    vx, vy = box(x * x, r) - mx * mx, box(y * y, r) - my * my
    cxy = box(x * y, r) - mx * my
    m = ((2 * mx * my + c1) * (2 * cxy + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2))
    return float(m.mean())


def grad_mag(l):
    gy, gx = np.gradient(l)
    return np.hypot(gx, gy)


def erode(m, n):
    """erosion bang n buoc 4-lang gieng; m bool."""
    for _ in range(n):
        p = np.pad(m, 1, constant_values=False)
        m = m & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    return m


def dilate(m, n):
    for _ in range(n):
        p = np.pad(m, 1, constant_values=False)
        m = m | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return m


def pick_tiles(src_l):
    """NTILES o TILExTILE tren SRC co nhieu canh nhat (luoi khong chong)."""
    h, w = src_l.shape
    t = min(TILE, h, w)
    g = grad_mag(src_l)
    cells = []
    for y in range(0, h - t + 1, t):
        for x in range(0, w - t + 1, t):
            cells.append((float(g[y:y + t, x:x + t].mean()), x, y))
    if not cells:
        cells = [(0.0, 0, 0)]
    cells.sort(reverse=True)
    return t, [(x, y) for _, x, y in cells[:NTILES]]


def run(src_path, up_path, kind="tee", print_width_in=None, min_dpi=None, thr=None):
    T = dict(THR); T.update(thr or {})
    if min_dpi: T["min_dpi"] = min_dpi
    pw = print_width_in or PRINT_WIDTH_IN.get(kind, 12.0)
    src = Image.open(src_path).convert("RGBA")
    up = Image.open(up_path).convert("RGBA")
    sw, sh = src.size; uw, uh = up.size
    checks, out = {}, {"src": [sw, sh], "up": [uw, uh], "kind": kind, "print_width_in": pw}

    def add(name, value, ok, limit):
        checks[name] = {"value": value, "limit": limit, "pass": bool(ok)}

    scale = uw / sw
    asp = abs((uw / uh) / (sw / sh) - 1)
    add("size", {"scale": round(scale, 3), "aspect_err": round(asp, 4)}, asp <= T["aspect_tol"] and scale >= T["min_scale"],
        "aspect<=%.2f, scale>=%.1f" % (T["aspect_tol"], T["min_scale"]))
    dpi = uw / pw
    out["dpi_src"] = round(sw / pw, 1); out["dpi_up"] = round(dpi, 1)
    add("dpi", round(dpi, 1), dpi >= T["min_dpi"], ">=%g (src %.0f)" % (T["min_dpi"], sw / pw))
    if not checks["size"]["pass"] and asp > T["aspect_tol"]:
        return _finish(out, checks)          # khac ti le: cac cong sau vo nghia

    # --- tren co SRC: ssim, ringing, lines, alpha
    down = up.resize((sw, sh), Image.LANCZOS)
    ls, ld = _lum(src), _lum(down)
    s = ssim(ls, ld)
    add("ssim", round(s, 4), s >= T["ssim"], ">=%g" % T["ssim"])

    lo = -box(-ls, 2) * 0  # placeholder to keep dtype
    mn, mx = _local_minmax(ls, 2)
    over = (ld > mx + 14) | (ld < mn - 14)
    rr = float(over.mean())
    add("ringing", round(rr, 5), rr <= T["ringing"], "<=%g" % T["ringing"])

    ms, md = box(ls, 2), box(ld, 2)
    line_s, line_d = ls < ms - 22, ld < md - 22
    ns, nd = int(line_s.sum()), int(line_d.sum())
    if ns < 50:
        add("lines", {"note": "src khong co net manh de do", "n": ns}, True, "skip")
    else:
        ratio = nd / ns
        inter = int((line_s & line_d).sum()); uni = int((line_s | line_d).sum())
        iou = inter / uni if uni else 1.0
        # IoU tren net 1-2 px nhay voi lech nua pixel: so sanh voi mask nong 1px
        iou = max(iou, int((dilate(line_s, 1) & line_d).sum() + (line_s & dilate(line_d, 1)).sum()) / (2.0 * max(1, uni)) )
        add("lines", {"count_ratio": round(ratio, 3), "iou": round(iou, 3)},
            T["lines_lo"] <= ratio <= T["lines_hi"] and iou >= T["lines_iou"],
            "ratio %.2f-%.2f, iou>=%.2f" % (T["lines_lo"], T["lines_hi"], T["lines_iou"]))

    a_s, a_d = _alpha(src) > 127, _alpha(down) > 127
    if a_s.all() and a_d.all():
        add("alpha", "opaque", True, "skip")
    else:
        u = int((a_s | a_d).sum()); iou = int((a_s & a_d).sum()) / u if u else 1.0
        add("alpha", round(iou, 4), iou >= T["alpha_iou"], ">=%g" % T["alpha_iou"])

    # --- tren o nho o do phan giai UP: sharp, halo
    t, tiles = pick_tiles(ls)
    k = max(1, round(scale))
    ratios, halos = [], []
    for (x, y) in tiles:
        su = src.crop((x, y, x + t, y + t))
        ref = su.resize((t * k, t * k), Image.LANCZOS)
        ux, uy = round(x * scale), round(y * scale)
        ut = up.crop((ux, uy, ux + round(t * scale), uy + round(t * scale))).resize((t * k, t * k), Image.LANCZOS)
        gu, gr = grad_mag(_lum(ut)), grad_mag(_lum(ref))
        pu, pr = float(np.percentile(gu, 90)), float(np.percentile(gr, 90))
        if pr > 1e-3:
            ratios.append(pu / pr)
        halos.append(_halo(ut))
    sharp = float(np.median(ratios)) if ratios else 1.0
    add("sharp", round(sharp, 3), sharp >= T["sharp"], ">=%g" % T["sharp"])
    halo = max([h for h in halos if h is not None] or [0.0])
    add("halo", round(halo, 2), halo <= T["halo"], "<=%g" % T["halo"])
    return _finish(out, checks)


def _local_minmax(l, r):
    """min/max cuc bo (cua so 2r+1) bang dich mang."""
    h, w = l.shape
    p = np.pad(l, r, mode="edge")
    mn = np.full_like(l, 1e9); mx = np.full_like(l, -1e9)
    for dy in range(2 * r + 1):
        for dx in range(2 * r + 1):
            v = p[dy:dy + h, dx:dx + w]
            np.minimum(mn, v, out=mn); np.maximum(mx, v, out=mx)
    return mn, mx


def _halo(im):
    """chenh luminance (vanh mep alpha) - (vanh ben trong). Chi do khi o co ca nen trong suot va noi dung."""
    al = _alpha(im)
    if al.min() > 250 or al.max() < 5:
        return None
    sol = al > 200
    inner = erode(sol, 2) & ~erode(sol, 6)
    edge = (al > 8) & (al < 200) | (dilate(sol, 2) & ~erode(sol, 1) & ~sol) | (sol & ~erode(sol, 2))
    if inner.sum() < 50 or edge.sum() < 50:
        return None
    rgba = np.asarray(im, dtype=np.float32)
    lum = 0.299 * rgba[..., 0] + 0.587 * rgba[..., 1] + 0.114 * rgba[..., 2]   # RGB thuan, khong tron nen
    return float(abs(lum[edge].mean() - lum[inner].mean()))


def _finish(out, checks):
    out["checks"] = checks
    out["status"] = "PASS" if all(c["pass"] for c in checks.values()) else "FAIL"
    out["failed"] = [k for k, c in checks.items() if not c["pass"]]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("src"); ap.add_argument("up")
    ap.add_argument("--kind", default="tee", choices=sorted(PRINT_WIDTH_IN))
    ap.add_argument("--print-width-in", type=float)
    ap.add_argument("--min-dpi", type=float)
    ap.add_argument("--json", help="ghi them ket qua vao file")
    a = ap.parse_args()
    r = run(a.src, a.up, a.kind, a.print_width_in, a.min_dpi)
    s = json.dumps(r, ensure_ascii=False)
    if a.json:
        open(a.json, "w").write(json.dumps(r, indent=1, ensure_ascii=False))
    print(s)
    sys.exit(0 if r["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
