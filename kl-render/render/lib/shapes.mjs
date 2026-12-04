// Printed ornament shapes. Polygons (star, heart) are the SAME clip paths the web preview uses (text-pz/src/tpz.css, copied to
// data/shapes.json by build-assets.mjs), in % of the print area. Circle / oval = ellipse inscribed in the print area.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHAPES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/shapes.json'), 'utf8'));
export const INSET = 0.03;   // text must stay this fraction of the print area (min side) inside the shape outline

// the preview draws the heart art scaled (k) and nudged up (ty, fraction of the height): same affine for the print file
export function shapeXf(shape, W, H) {
  const x = shape === 'heart' ? SHAPES.heartXf : shape === 'star' ? SHAPES.starXf : null;
  if (!x) return null;
  const { k, ty } = x;
  return { k, cx: W / 2, cy: H / 2, ty: ty * H };
}
export const applyXf = (xf, x, y) => (xf ? [xf.cx + xf.k * (x - xf.cx), xf.cy + xf.k * (y - xf.cy) + xf.ty] : [x, y]);

export function polyPx(shape, W, H) { return (SHAPES[shape] || null) && SHAPES[shape].map(([x, y]) => [x * W / 100, y * H / 100]); }
function inPoly(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
export function insidePolyInset(pt, poly, inset) {
  if (!inPoly(pt, poly)) return false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (distSeg(pt, poly[j], poly[i]) < inset) return false;
  return true;
}
export function insideEllipseInset(pt, W, H, inset) {
  const a = W / 2 - inset, b = H / 2 - inset;
  return ((pt[0] - W / 2) / a) ** 2 + ((pt[1] - H / 2) / b) ** 2 <= 1;
}
// sample the rectangle outline of a text ink box (canvas px)
export function boxPoints(l, t, r, b, n = 12) {
  const pts = [];
  for (let i = 0; i <= n; i++) { const u = i / n; pts.push([l + (r - l) * u, t], [l + (r - l) * u, b], [l, t + (b - t) * u], [r, t + (b - t) * u]); }
  return pts;
}
