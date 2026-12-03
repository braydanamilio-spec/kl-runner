#!/usr/bin/env python3
"""PNG (ChatGPT art) -> clean SVG -> print PNG at any size, with automatic QC.

Run with the venv that has vtracer + resvg-py:
  pod-sync/.venv-svg/bin/python pod-sync/tools/vectorize.py <png> [<png> ...] [--long 4500]
Default --long is picked from the file id (mug 2700, tee/sweatshirt 4500, ornament 1800, blanket 9325).

Writes designs/vector/<id>/{art.svg, print.png, qc.json} and appends to designs/vector/QC.md.
QC gates (all must pass for PASS): visual match >= 97%, shape error <= 1% (ignoring a 2px edge band),
paths <= 6000, svg <= 4 MB, print.png long side == target, transparent background kept.
"""
import argparse, os, io, json, re, sys
from pathlib import Path

import vtracer, resvg_py
sys.path.insert(0, str(Path(__file__).parent))
from PIL import Image, ImageChops, ImageFilter, ImageStat

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "designs" / "vector"
GATES = dict(match=97.0, shape_err_pct=1.0, max_paths=6000, max_svg_mb=4.0)


def target_long(name: str) -> int:
    n = name.lower()
    if n.startswith("aop-"): return 5400   # all-over-print tee front 4200x5400 (hoodie 6000)
    if "blanket" in n: return 9325
    if "ornament" in n: return 1800
    if "mug" in n: return 2700
    return 4500  # tee / sweatshirt


def clean_alpha(im: Image.Image) -> Image.Image:
    """Binarise alpha so the trace has no semi-transparent fringe."""
    r, g, b, a = im.split()
    a = a.point(lambda v: 255 if v >= 128 else 0)
    im = Image.merge("RGBA", (r, g, b, a))
    bg = Image.new("RGBA", im.size, (0, 0, 0, 0))
    return Image.composite(im, bg, a)


def fill_enclosed_holes(im: Image.Image) -> Image.Image:
    """Ornaments are solid disks: transparent pockets not connected to the border are artifacts.
    Fill them with the most common opaque colour bordering the pocket area."""
    from PIL import ImageDraw
    a = im.getchannel("A").point(lambda v: 255 if v else 0)
    ext = a.copy()
    W, H = ext.size
    for x, y in [(0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)]:
        if ext.getpixel((x, y)) == 0:
            ImageDraw.floodfill(ext, (x, y), 128)
    holes = ext.point(lambda v: 255 if v == 0 else 0)  # transparent but not reachable from outside
    if not holes.getbbox():
        return im
    ring = ImageChops.subtract(holes.filter(ImageFilter.MaxFilter(9)), holes)
    px = [im.getpixel((x, y))[:3] for y in range(0, H, 2) for x in range(0, W, 2) if ring.getpixel((x, y))]
    col = max(set(px), key=px.count) if px else (0, 0, 0)
    fill = Image.new("RGBA", im.size, col + (255,))
    return Image.composite(fill, im, holes)


def disk_solid(im: Image.Image) -> float:
    """% of transparent pixels inside the inscribed circle (should be ~0 for ornaments)."""
    W, H = im.size; cx, cy, r = W / 2, H / 2, min(W, H) / 2 * 0.9
    a = im.getchannel("A"); tot = bad = 0
    for y in range(0, H, 3):
        for x in range(0, W, 3):
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
                tot += 1; bad += a.getpixel((x, y)) < 128
    return bad / (tot or 1) * 100


def trace(im: Image.Image) -> str:
    cfg = vtracer.Config()
    cfg.mode = "spline"
    cfg.hierarchical = "stacked"
    cfg.filter_speckle = 4
    cfg.color_precision = 6
    cfg.layer_difference = 16
    cfg.corner_threshold = 60
    cfg.length_threshold = 4.0
    cfg.splice_threshold = 45
    cfg.path_precision = 3
    svg = vtracer.convert_pixels(im.tobytes(), im.width, im.height, cfg)
    return re.sub(r'<svg ([^>]*)width="(\d+)" height="(\d+)"',
                  lambda m: f'<svg {m.group(1)}width="{m.group(2)}" height="{m.group(3)}" viewBox="0 0 {m.group(2)} {m.group(3)}"',
                  svg, count=1)


def render(svg: str, width: int, height: int = 0) -> Image.Image:
    """Render the vector at an exact pixel width by rewriting the root width/height (viewBox keeps the drawing)."""
    m = re.search(r'viewBox="0 0 (\d+) (\d+)"', svg)
    vw, vh = int(m.group(1)), int(m.group(2))
    h = height or round(vh * width / vw)
    sized = re.sub(r'(<svg [^>]*?)width="\d+" height="\d+"', rf'\1width="{width}" height="{h}"', svg, count=1)
    im = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=sized)))).convert("RGBA")
    if im.width != width:
        raise RuntimeError(f"renderer returned {im.size}, wanted width {width}")
    return im


def on_white(im):
    bg = Image.new("RGBA", im.size, (255, 255, 255, 255)); bg.alpha_composite(im); return bg.convert("RGB")


def qc(orig: Image.Image, svg: str, print_png: Image.Image, want_long: int) -> dict:
    back = render(svg, orig.width).resize(orig.size)
    diff = ImageChops.difference(on_white(orig), on_white(back))
    mean = sum(ImageStat.Stat(diff).mean) / 3
    a1 = orig.getchannel("A").point(lambda v: 255 if v else 0)
    a2 = back.getchannel("A").point(lambda v: 255 if v >= 128 else 0)
    cnt = lambda m: m.histogram()[255]
    inter = cnt(ImageChops.multiply(a1, a2)); union = cnt(ImageChops.lighter(a1, a2)) or 1
    band = ImageChops.subtract(a1.filter(ImageFilter.MaxFilter(5)), a1.filter(ImageFilter.MinFilter(5)))
    wrong = ImageChops.subtract(ImageChops.difference(a1, a2), band)   # mismatch away from edges
    shape_err = cnt(wrong) / (cnt(a1) or 1) * 100
    small = print_png.resize(orig.size, Image.LANCZOS)
    pmean = sum(ImageStat.Stat(ImageChops.difference(on_white(orig), on_white(small))).mean) / 3
    r = dict(
        print_match=round(100 - pmean / 255 * 100, 2),
        match=round(100 - mean / 255 * 100, 2),
        alpha_iou=round(inter / union, 4),
        shape_err_pct=round(shape_err, 3),
        paths=len(re.findall(r"<path", svg)),
        svg_mb=round(len(svg.encode()) / 1e6, 2),
        print_size=f"{print_png.width}x{print_png.height}",
        transparent_bg=print_png.mode == "RGBA" and print_png.getchannel("A").getextrema()[0] == 0,
    )
    fails = []
    if r["print_match"] < GATES["match"]: fails.append(f"print file differs from source ({r['print_match']}%)")
    if r["match"] < GATES["match"]: fails.append(f"match {r['match']}<{GATES['match']}")
    if r["shape_err_pct"] > GATES["shape_err_pct"]: fails.append(f"shape error {r['shape_err_pct']}%")
    if r["paths"] > GATES["max_paths"]: fails.append(f"paths {r['paths']} (too detailed/texture)")
    if r["svg_mb"] > GATES["max_svg_mb"]: fails.append(f"svg {r['svg_mb']}MB")
    if max(print_png.size) != want_long: fails.append("print size")
    if not r["transparent_bg"]: fails.append("background not transparent")
    r["status"] = "PASS" if not fails else "FAIL: " + "; ".join(fails)
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pngs", nargs="+")
    ap.add_argument("--long", type=int, default=0)
    ap.add_argument("--upscale", action="store_true", help="Real-ESRGAN x4 (CPU/ncnn) before tracing; see PIPELINE.md for when it helps")
    ap.add_argument("--no-svgo", action="store_true")
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    log = OUT / "QC.md"
    if not log.exists():
        log.write_text("| id | status | match % | alpha IoU | paths | svg MB | print |\n|---|---|---|---|---|---|---|\n")
    bad = 0
    for p in a.pngs:
        p = Path(p); rid = p.stem
        src_im = Image.open(p).convert("RGBA")
        cut = False
        import cutout as CU
        if not CU.has_real_alpha(src_im):          # opaque / white background -> rembg (isnet-general-use, commercial-safe)
            src_im = CU.cutout(src_im, os.environ.get("ART_CUTOUT", "isnet-general-use")); cut = True
        if a.upscale:
            import upscale as UP
            src_im = UP.upscale(src_im, 2, os.environ.get("ART_SR_MODEL", "x4plus"))  # x4 model, resized to x2 (keeps path count sane)
        orig = clean_alpha(src_im)
        if "ornament" in rid:
            orig = fill_enclosed_holes(orig)
        svg = trace(orig)
        svgo_info = None
        if not a.no_svgo:
            import svgo_opt as SO
            tmp = OUT / f".{rid}.tmp.svg"; tmp.write_text(svg)
            kept, b0, b1, m = SO.optimize(tmp)
            if kept: svg = tmp.read_text()
            tmp.unlink()
            svgo_info = dict(svgo_kept=kept, svgo_before_mb=round(b0 / 1e6, 2), svgo_match=m)
        want = a.long or target_long(rid)
        scale = want / max(orig.size)
        pp = render(svg, round(orig.width * scale), want if orig.height > orig.width else 0)
        d = OUT / rid; d.mkdir(exist_ok=True)
        (d / "art.svg").write_text(svg)
        pp.save(d / "print.png", dpi=(300, 300), optimize=True)
        r = qc(orig, svg, pp, want)
        if "ornament" in rid:
            r["disk_hole_pct"] = round(disk_solid(pp.resize(orig.size)), 3)
            if r["disk_hole_pct"] > 0.2:
                r["status"] = ("FAIL: " if r["status"] == "PASS" else r["status"] + "; ") + f"ornament disk has holes {r['disk_hole_pct']}%"
        if svgo_info: r.update(svgo_info)
        r["cutout"] = cut and os.environ.get("ART_CUTOUT", "isnet-general-use"); r["upscaled"] = bool(a.upscale) and os.environ.get("ART_SR_MODEL", "x4plus")
        r["src"] = str(p.relative_to(ROOT)) if p.is_absolute() and ROOT in p.parents else str(p)
        (d / "qc.json").write_text(json.dumps(r, indent=1))
        with log.open("a") as f:
            f.write(f"| {rid} | {r['status']} | {r['match']} | {r['alpha_iou']} | {r['paths']} | {r['svg_mb']} | {r['print_size']} |\n")
        print(f"{rid}: {r['status']} match={r['match']} iou={r['alpha_iou']} paths={r['paths']} svg={r['svg_mb']}MB print={r['print_size']}")
        bad += r["status"] != "PASS"
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
