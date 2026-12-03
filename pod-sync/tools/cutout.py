#!/usr/bin/env python3
"""Background removal with rembg, COMMERCIAL-SAFE models only (isnet-general-use, birefnet-general).
Never use RMBG-2.0 / bria / u2net_human_seg-style non-commercial weights here.

  pod-sync/.venv-svg/bin/python pod-sync/tools/cutout.py in.png out.png [--model isnet-general-use|birefnet-general]

Weights live in pod-sync/bin/models/u2net (U2NET_HOME). isnet-general-use: Apache-2.0 (DIS, xuebinqin). birefnet-general: MIT.
rembg itself: MIT. birefnet-general is not downloaded by default (~970MB): drop birefnet-general.onnx in that folder to use it.
"""
import argparse, os, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("U2NET_HOME", str(ROOT / "pod-sync/bin/models/u2net"))
ALLOWED = ("isnet-general-use", "birefnet-general", "birefnet-hr-matting")
# birefnet-hr-matting: ZhengPeng7/BiRefNet_HR-matting (code MIT, weights MIT on HF; checked 3/12/2026), run via transformers + torch, not rembg.
# Soft alpha matte (hair/fur/edges) at 2048px; heavy -> CI only (art-pipeline cutout_model input).
_bir = {}


def _birefnet(im):
    import torch, numpy as np
    from PIL import Image
    from transformers import AutoModelForImageSegmentation
    if "m" not in _bir:
        _bir["m"] = AutoModelForImageSegmentation.from_pretrained("ZhengPeng7/BiRefNet_HR-matting", trust_remote_code=True).eval().float()
    m = _bir["m"]; rgb = im.convert("RGB"); S = 2048
    x = torch.from_numpy(np.asarray(rgb.resize((S, S), Image.BICUBIC), dtype=np.float32) / 255).permute(2, 0, 1)
    x = (x - torch.tensor([.485, .456, .406])[:, None, None]) / torch.tensor([.229, .224, .225])[:, None, None]
    with torch.no_grad():
        p = m(x[None])[-1].sigmoid()[0, 0].numpy()
    a = Image.fromarray((p * 255).clip(0, 255).astype("uint8")).resize(im.size, Image.LANCZOS)
    out = rgb.convert("RGBA"); out.putalpha(a); return out


def has_real_alpha(im) -> bool:
    """True when the 4 corners are (mostly) transparent, alpha<128, same threshold vectorize.clean_alpha uses (a real cut-out); opaque/white background -> False."""
    if im.mode != "RGBA": return False
    w, h = im.size
    return all(im.getpixel(p)[3] < 128 for p in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)])


def cutout(im, model="isnet-general-use"):
    if model not in ALLOWED: raise SystemExit(f"model {model} not allowed (commercial-safe: {ALLOWED})")
    if model == "birefnet-hr-matting": return _birefnet(im)
    from rembg import remove, new_session
    return remove(im.convert("RGBA"), session=new_session(model, providers=["CPUExecutionProvider"]), post_process_mask=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inp"); ap.add_argument("out")
    ap.add_argument("--model", default="isnet-general-use", choices=ALLOWED)
    a = ap.parse_args()
    from PIL import Image
    im = Image.open(a.inp)
    cutout(im, a.model).save(a.out)
    print(f"cutout {a.inp} -> {a.out} ({a.model})")


if __name__ == "__main__":
    main()
