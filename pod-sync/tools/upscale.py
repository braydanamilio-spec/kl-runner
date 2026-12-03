#!/usr/bin/env python3
"""Real-ESRGAN upscaler that keeps the alpha channel (RGB and alpha are upscaled separately).

  pod-sync/.venv-svg/bin/python pod-sync/tools/upscale.py in.png out.png [--scale 4] [--model x4plus|x4plus-anime]
                                                         [--backend auto|ncnn|torch] [--alpha lanczos|esrgan]

Backends (auto = ncnn first, torch if ncnn fails):
  ncnn   pod-sync/bin/realesrgan/realesrgan-ncnn-vulkan  (official release 20220424, MIT; Metal/MoltenVK, fast)
         -> does NOT work inside the Claude Code sandbox (no Metal); works in the user's own Terminal.
  torch  spandrel + torch CPU, weights pod-sync/bin/models/RealESRGAN_x4plus*.pth (BSD-3, works everywhere, slower)
Scales other than 4: model runs x4 then Lanczos resize to the exact factor.
Licences: Real-ESRGAN code BSD-3-Clause, ncnn-vulkan MIT; weights published by the same author with no use restriction.
"""
import argparse, subprocess, sys, tempfile, time
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "pod-sync/bin"
NCNN = BIN / "realesrgan/realesrgan-ncnn-vulkan"
PTH = {"x4plus": BIN / "models/RealESRGAN_x4plus.pth", "x4plus-anime": BIN / "models/RealESRGAN_x4plus_anime_6B.pth",
       # transformer SR via spandrel (torch only, slow on CPU; use on CI). Licences checked 3/12/2026:
       # DAT (zhengchen1999/DAT, Apache-2.0; weights mirror OzzyGT/DAT_X4 apache-2.0), HAT (XPixelGroup/HAT, Apache-2.0; mirror Acly/hat apache-2.0)
       "dat-x4": BIN / "models/DAT_x4.safetensors", "hat-x4": BIN / "models/HAT_SRx4_ImageNet-pretrain.pth",
       "hat-gan": BIN / "models/Real_HAT_GAN_sharper.pth"}
NCNN_MODELS = ("x4plus", "x4plus-anime")
_torch_cache = {}


def _ncnn(rgb: Image.Image, model: str) -> Image.Image:
    with tempfile.TemporaryDirectory() as t:
        i, o = Path(t) / "i.png", Path(t) / "o.png"
        rgb.save(i)
        r = subprocess.run([str(NCNN), "-i", str(i), "-o", str(o), "-n", f"realesrgan-{model}", "-s", "4",
                            "-m", str(NCNN.parent / "models")], capture_output=True, text=True)
        if r.returncode or not o.exists():
            raise RuntimeError("ncnn failed: " + (r.stderr or r.stdout)[-200:])
        return Image.open(o).convert("RGB")


def _torch(rgb: Image.Image, model: str, tile=256, pad=16) -> Image.Image:
    import torch
    from spandrel import ModelLoader
    if model not in _torch_cache:
        m = ModelLoader().load_from_file(str(PTH[model])).model.eval()
        _torch_cache[model] = m
    m = _torch_cache[model]
    torch.set_num_threads(max(1, torch.get_num_threads()))
    x = torch.from_numpy(np.asarray(rgb, dtype=np.float32) / 255).permute(2, 0, 1)[None]
    _, _, H, W = x.shape
    out = torch.zeros(1, 3, H * 4, W * 4)
    with torch.no_grad():
        for y0 in range(0, H, tile):
            for x0 in range(0, W, tile):
                ya, yb = max(0, y0 - pad), min(H, y0 + tile + pad)
                xa, xb = max(0, x0 - pad), min(W, x0 + tile + pad)
                o = m(x[:, :, ya:yb, xa:xb]).clamp(0, 1)
                ys, xs = (y0 - ya) * 4, (x0 - xa) * 4
                h, w = min(tile, H - y0) * 4, min(tile, W - x0) * 4
                out[:, :, y0 * 4:y0 * 4 + h, x0 * 4:x0 * 4 + w] = o[:, :, ys:ys + h, xs:xs + w]
    return Image.fromarray((out[0].permute(1, 2, 0).numpy() * 255 + .5).astype(np.uint8))


def sr4(rgb: Image.Image, model: str, backend: str) -> Image.Image:
    if backend in ("auto", "ncnn") and NCNN.exists() and model in NCNN_MODELS:
        try:
            return _ncnn(rgb, model)
        except Exception as e:
            if backend == "ncnn": raise
            print(f"[upscale] ncnn unavailable ({str(e)[:60]}...), using torch CPU", file=sys.stderr)
    return _torch(rgb, model)


def bleed(im: Image.Image) -> Image.Image:
    """Fill fully transparent pixels with nearby opaque colour so the SR model doesn't smear black/garbage into edges."""
    a = np.asarray(im.getchannel("A"))
    if a.min() > 0: return im.convert("RGB")
    import cv2
    rgb = np.asarray(im.convert("RGB")).copy()
    mask = (a == 0).astype(np.uint8)
    return Image.fromarray(cv2.inpaint(rgb, mask, 3, cv2.INPAINT_TELEA)) if mask.mean() < 0.9 else im.convert("RGB")


def upscale(im: Image.Image, scale: float = 4, model: str = "x4plus", backend: str = "auto", alpha: str = "lanczos") -> Image.Image:
    im = im.convert("RGBA")
    W, H = im.size
    rgb = sr4(bleed(im), model, backend)
    a = im.getchannel("A")
    if a.getextrema() == (255, 255):
        A = None
    elif alpha == "esrgan":
        g = sr4(Image.merge("RGB", (a, a, a)), model, backend)
        A = g.getchannel("G")
    else:
        A = a.resize(rgb.size, Image.LANCZOS)
    out = rgb.convert("RGBA")
    if A is not None: out.putalpha(A)
    if scale != 4:
        out = out.resize((round(W * scale), round(H * scale)), Image.LANCZOS)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inp"); ap.add_argument("out")
    ap.add_argument("--scale", type=float, default=4)
    ap.add_argument("--model", choices=list(PTH), default="x4plus")
    ap.add_argument("--backend", choices=["auto", "ncnn", "torch"], default="auto")
    ap.add_argument("--alpha", choices=["esrgan", "lanczos"], default="lanczos")
    a = ap.parse_args()
    t = time.time()
    im = Image.open(a.inp)
    out = upscale(im, a.scale, a.model, a.backend, a.alpha)
    out.save(a.out, dpi=(300, 300), optimize=True)
    print(f"{im.size} -> {out.size} in {time.time() - t:.1f}s ({a.model}, {a.backend})")


if __name__ == "__main__":
    main()
