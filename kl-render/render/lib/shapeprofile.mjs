// Ornament shape profiles for a listing-spec template: the listing art is one square design; each printed shape (circle / heart / star / oval, Printful product 881) gets per-slot
// {size, ls, maxW} multipliers so that (1) every line is >= 25.5 print px (QC fails below 22), (2) the line's box stays inside the printed outline (3% inset).
// Used by render (print file) AND text-pz/build.mjs (cfg.shapes -> storefront preview): preview == print.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './measure.mjs';
import { SHAPES, INSET, polyPx, insidePolyInset, insideEllipseInset, boxPoints } from './shapes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PS = JSON.parse(fs.readFileSync(path.join(ROOT, '../studio/print-specs.json'), 'utf8'));
const FACE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ornament-face.json'), 'utf8'));   // round/oval: the visible face is smaller than the print area (bleed)
const PRINT = { circle: PS.ornament_circle, heart: PS.ornament_heart, star: PS.ornament_star, oval: { w: 720, h: 1004 } };   // oval: legacy product (not in Printful), kept for old orders
const ASC = 0.78, DESC = 0.32;   // upper-case slots (caps + digits) use 0.05 below the baseline: no descenders
const MIN_SCALE = 0.36;   // qc.mjs LIMITS.minScaleFail 0.35 + measurement slack (not imported: qc -> layout -> spec -> shapeprofile cycle)
const MIN_PX = 23;   // readable floor for the auto-fitted line, print px (QC minTextPx 22); longer input than fits at this size -> per-shape maxlength
const LONG = 'Montgomery-Wellington-Bartholomew-Alexandria';   // wide worst case (M, W, no spaces to trim), same family as the QC test sample

function insideFaceInset(pt, fe, W, H, inset) {
  const a = fe[2] * W / 100 - inset, b = fe[3] * H / 100 - inset;
  return ((pt[0] - fe[0] * W / 100) / a) ** 2 + ((pt[1] - fe[1] * H / 100) / b) ** 2 <= 1;
}

export function ornamentShapes(tpl, legacy = null) {   // legacy: templates.json shapes; a `force`d shape keeps its hand-tuned slots, so its maxlength is computed from those
  const out = { circle: {}, heart: {}, star: {}, oval: {} };
  for (const [sh, p] of Object.entries(PRINT)) {
    const W = p.w, H = p.h, s = sh === 'oval' ? Math.min(W / tpl.w, H / tpl.h) : Math.max(W / tpl.w, H / tpl.h), xf = sh === 'heart' ? SHAPES.heartXf : sh === 'star' ? SHAPES.starXf : null, k = s * (xf ? xf.k : 1);
    const poly = sh === 'circle' || sh === 'oval' ? null : polyPx(sh, W, H), inset = Math.min(W, H) * (FACE[sh] ? INSET / 2 : INSET);   // face ellipse is measured on the ceramic itself: half the polygon inset
    const fe = FACE[sh];   // circle/oval: ellipse of the visible face (cx, cy, rx, ry in % of the print area), not the full print area
    const zone = pt => (poly ? insidePolyInset(pt, poly, inset) : fe ? insideFaceInset(pt, fe, W, H, inset) : insideEllipseInset(pt, W, H, inset));
    // template px -> print px (same affine as raster.mjs / composeSvg)
    const tx = (W - tpl.w * s) / 2, ty = (H - tpl.h * s) / 2;
    const X = x => (xf ? W / 2 + xf.k * (tx + x * s - W / 2) : tx + x * s), Y = y => (xf ? H / 2 + xf.k * (ty + y * s - H / 2) + xf.ty * H : ty + y * s);
    let prev = null;
    const adj = tpl.slots.map((sl, si) => {
      const m0 = Math.max(1, Math.ceil(25.5 / (sl.size * k) * 20) / 20);
      let best = null;
      for (const f of (fe ? [1] : [1, 0.92, 0.85, 0.78, 0.7, 0.62, 0.55, 0.5, 0.45])) {   // round/oval face: keep size and place (only a long value shrinks, via maxW)   // shrink the line (never below 26 print px) until a width-filling position exists
        const m = m0 * f; if (f < 1 && sl.size * m * k < 23) break;
        const want = sl.maxW * m, boxAt = (w, dy) => { const t = Y(sl.y + dy - sl.size * m * ASC), b = Y(sl.y + dy + sl.size * m * (sl.upper ? 0.05 : DESC)); return boxPoints(X(sl.cx - w / 2), t, X(sl.cx + w / 2), b).every(zone); };
        const widest = dy => { if (boxAt(want, dy)) return want; let lo = 0, hi = want; for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (boxAt(mid, dy)) lo = mid; else hi = mid; } return lo; };
        let hi = widest(0), bestDy = 0;
        if (hi < want * 0.999 && !fe) {   // move the line vertically (<= 35% of the art height, 1% steps, nearest first) to where the outline is wide enough
          for (let st = 1; st <= 35 && hi < want * 0.999; st++) for (const sg of [1, -1]) {
            const dy = sg * st * 0.01 * tpl.h; if (prev && sl.y > prev.y && (sl.y + dy) - (prev.y + prev.dy) < Math.min((sl.y - prev.y) * 0.95, prev.size * prev.m * 0.3 + sl.size * m * 0.78)) continue;   // keep the lines apart
            const nx = tpl.slots[si + 1]; if (nx && nx.y > sl.y && sl.y + dy > nx.y - (nx.y - sl.y) * 0.95) continue;   // ... and in order
            const w = widest(dy); if (w > hi + 1) { hi = w; bestDy = dy; } if (hi >= want * 0.999) break;
          }
        }
        const cand = { m, hi, want, bestDy, q: hi / want };
        if (!best || cand.q > best.q + 0.02) best = cand;
        if (hi >= want * 0.999) { best = cand; break; }
      }
      prev = { y: sl.y, dy: best.bestDy, size: sl.size, m: best.m };
      const o = {};
      if (best.m !== 1) { o.size = +best.m.toFixed(3); o.ls = best.m > 1 ? 0.6 : 1; }
      if (best.bestDy) o.dy = Math.round(best.bestDy);
      const mw = best.hi / sl.maxW;
      if (Math.abs(mw - 1) > 0.005) o.maxW = +mw.toFixed(3);
      // per-shape maxlength: the longest values of the slot's free text fields must still print >= MIN_PX and >= MIN_SCALE after shrink-to-fit
      // (several text fields in one line, e.g. "{a} & {b} · {year}", shrink together; year/number fields use their placeholder)
      const ids = sl.t ? [...sl.t.matchAll(/\{(\w+)\}/g)].map(x => x[1]) : [], fl = ids.map(id => (tpl.fields || []).find(x => x.id === id)).filter(Boolean), txt = fl.filter(x => x.type === 'text' && x.max > 3);
      const fs_ = legacy && legacy[sh] && legacy[sh].force && legacy[sh].slots ? legacy[sh].slots[si] || {} : null, oo = fs_ || o, mm = fs_ ? fs_.size || 1 : best.m;
      if (txt.length && fl.length === ids.length) {
        const eff = sl.maxW * (oo.maxW || 1), sz = sl.size * mm, lsz = (sl.ls || 0) * (oo.ls != null ? oo.ls : 1) * mm;
        const fit = n => { let t = sl.t.replace(/\{(\w+)\}/g, (_, id) => { const x = fl.find(y => y.id === id); return txt.includes(x) ? LONG.slice(0, Math.min(n, x.max)).replace(/-$/, '') : String(x.def || x.ph || '2026'); }); if (sl.upper) t = t.toUpperCase(); const w = measure(t, sl.font, sz, lsz).w; return Math.min(1, eff / w); };
        const ok = n => { const sc = fit(n); return sz * sc * k >= MIN_PX && sc >= MIN_SCALE; };   // same two limits QC enforces (minTextPx, minScaleFail): the storefront maxlength never lets through a value the render QC rejects
        const top = Math.max(...txt.map(x => x.max)); let n = top; while (n > 3 && !ok(n)) n--;
        for (const x of txt) if (n < x.max) (out[sh].max ||= {})[x.id] = n;
      }
      return o;
    });
    const mx = out[sh].max;
    out[sh] = adj.some(a => Object.keys(a).length) ? { slots: adj } : {};
    if (mx) out[sh].max = mx;
  }
  return out;
}
