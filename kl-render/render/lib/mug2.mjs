// Two-sided mug wrap: the centred listing design (bounding box bb, template px) is shown twice, centred at 25% and 75% of the wrap (the two faces beside the handle),
// each at most MAXW of the wrap wide (uniform shrink only, never cropped / redrawn). SAME rule as pod-sync/tools/mug_twosided.py and as the storefront preview (text-pz/src/tpz.js mug2()).
export const MUG2_MAXW = 0.30, MUG2_CENTERS = [0.25, 0.75];
// -> [{ s, cx, cy }]: per copy, template-space transform x' = cx + s (x - bbCx), y' = cy + s (y - bbCy)   (bb = [l,t,r,b])
export function mug2Copies(tpl) {
  const [l, t, r, b] = tpl.mug2, W = tpl.w, H = tpl.h, bw = r - l, bh = b - t;
  const s = Math.min(1, MUG2_MAXW * W / bw);
  const cy0 = (t + b) / 2, m = 0.02 * H, cy = Math.min(Math.max(cy0, m + bh * s / 2), H - m - bh * s / 2);
  return MUG2_CENTERS.map(c => ({ s, cx: c * W, cy, bcx: (l + r) / 2, bcy: cy0 }));
}
