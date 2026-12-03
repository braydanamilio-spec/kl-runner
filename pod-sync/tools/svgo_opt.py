#!/usr/bin/env python3
"""Shrink art.svg with SVGO (safe preset, svgo.config.cjs) and keep the result only if a resvg render
is >= 99.5% identical to the original render (RGBA, mean abs diff on white + alpha). Otherwise keep original.

  pod-sync/.venv-svg/bin/python pod-sync/tools/svgo_opt.py designs/vector/<id>/art.svg [...]   (in place)
Needs: node + pod-sync/bin/svgo (npm i svgo, MIT).
"""
import subprocess, sys, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
SVGO = ROOT / "pod-sync/bin/svgo/node_modules/.bin/svgo"
CFG = Path(__file__).with_name("svgo.config.cjs")
MIN_MATCH = 99.5


def _render(svg, w=1200):
    sys.path.insert(0, str(Path(__file__).parent))
    import vectorize as V
    return V.render(svg, w)


def match(a_svg: str, b_svg: str, w=1200) -> float:
    from PIL import ImageChops, ImageStat
    a, b = _render(a_svg, w), _render(b_svg, w)
    if a.size != b.size: return 0.0
    ch = lambda im: im.convert("RGBa").convert("RGBA")  # premultiplied compare avoids junk colour under alpha 0
    d = ImageChops.difference(ch(a), ch(b))
    return round(100 - sum(ImageStat.Stat(d).mean) / 4 / 255 * 100, 3)


def optimize(path: Path):
    """returns (kept: bool, before_bytes, after_bytes, match_pct)"""
    src = path.read_text()
    if not SVGO.exists(): return False, len(src), len(src), None
    with tempfile.TemporaryDirectory() as t:
        out = Path(t) / "o.svg"
        r = subprocess.run([str(SVGO), "--config", str(CFG), "-i", str(path), "-o", str(out), "-q"], capture_output=True, text=True)
        if r.returncode or not out.exists(): return False, len(src), len(src), None
        new = out.read_text()
    m = match(src, new)
    if m >= MIN_MATCH and len(new) < len(src):
        path.write_text(new)
        return True, len(src), len(new), m
    return False, len(src), len(new), m


def main():
    for p in sys.argv[1:]:
        k, b, a, m = optimize(Path(p))
        print(f"{p}: {'KEPT' if k else 'original'} {b/1e6:.2f}MB -> {a/1e6:.2f}MB ({(1-a/b)*100:.1f}%) match={m}")


if __name__ == "__main__":
    main()
