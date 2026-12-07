# kl-runner
Public GitHub Actions runner for heavy image jobs (art pipeline first). The repo holds only workflow + tool code.
Job inputs and outputs are AES-256-GCM blobs (`tools/klr_crypt.py`, repo secret `KL_RUNNER_KEY`); nothing readable is committed, logged or uploaded.
Inputs arrive on a throw-away branch `in/<random>` (deleted after the run); artifacts are kept 3 days.

## kl-render
Print-file render for orders (`.github/workflows/kl-render.yml`, code in `kl-render/`). No order data is committed, logged or uploaded; designs/fonts are in the encrypted `kl-render/assets.enc`.
`kl-render/render/*.mjs` is a generated copy: edit the source project and re-sync, not here.

## upscale-art
Real-ESRGAN x4 (CPU) + `pod-sync/tools/sr_gate.py` quality gate (`.github/workflows/upscale-art.yml`). mode=art: print-size PNG; mode=base: x2 JPG for mockup bases. Same encrypted in/out scheme; key only in the decrypt/encrypt steps (isolated venv).
