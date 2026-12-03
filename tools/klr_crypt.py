#!/usr/bin/env python3
"""AES-256-GCM for kl-runner job inputs/outputs (the repo is public; data stays private).
  KL_RUNNER_KEY=<base64 32 bytes> python3 tools/klr_crypt.py enc <in> <out.enc>
  KL_RUNNER_KEY=...               python3 tools/klr_crypt.py dec <in.enc> <out>
Format: b'KLR1' + 12-byte nonce + ciphertext||tag. Never prints the key or the plaintext."""
import base64, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
k = base64.b64decode(os.environ.get("KL_RUNNER_KEY", ""))
if len(k) != 32: sys.exit("KL_RUNNER_KEY missing or not 32 bytes (base64)")
op, src, dst = sys.argv[1:4]
data = open(src, "rb").read()
if op == "enc":
    n = os.urandom(12); out = b"KLR1" + n + AESGCM(k).encrypt(n, data, b"kl-runner")
elif op == "dec":
    if data[:4] != b"KLR1": sys.exit("not a KLR1 blob")
    out = AESGCM(k).decrypt(data[4:16], data[16:], b"kl-runner")
else: sys.exit("usage: enc|dec <in> <out>")
open(dst, "wb").write(out); print(op, len(data), "->", len(out), "bytes")
