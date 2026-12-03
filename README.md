# kl-runner
Public GitHub Actions runner for heavy image jobs (art pipeline first). The repo holds only workflow + tool code.
Job inputs and outputs are AES-256-GCM blobs (`tools/klr_crypt.py`, repo secret `KL_RUNNER_KEY`); nothing readable is committed, logged or uploaded.
Inputs arrive on a throw-away branch `in/<random>` (deleted after the run); artifacts are kept 3 days.
