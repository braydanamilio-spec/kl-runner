#!/usr/bin/env bash
# Weights for the art pipeline on CI (licenses checked 3/12): Real-ESRGAN BSD-3, DAT Apache-2.0, HAT Apache-2.0, BiRefNet MIT.
# usage: pod-sync/tools/art_models.sh <sr models comma separated> [cutout model]
set -euo pipefail
D=pod-sync/bin/models; mkdir -p "$D"
get() { [ -s "$D/$1" ] || curl -fsSL -o "$D/$1" "$2"; }
get RealESRGAN_x4plus.pth https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth
for m in ${1//,/ }; do
  case "$m" in
    dat-x4)  get DAT_x4.safetensors https://huggingface.co/OzzyGT/DAT_X4/resolve/main/DAT_x4.safetensors ;;
    hat-x4)  get HAT_SRx4_ImageNet-pretrain.pth https://huggingface.co/Acly/hat/resolve/main/HAT_SRx4_ImageNet-pretrain.pth ;;
    hat-gan) get Real_HAT_GAN_sharper.pth https://huggingface.co/Acly/hat/resolve/main/Real_HAT_GAN_sharper.pth ;;
  esac
done
case ",${2:-}," in *birefnet*) pip install -q transformers timm kornia einops ;; esac
