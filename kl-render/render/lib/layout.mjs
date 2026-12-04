// Pure text layout: SAME rules as the storefront (text-pz/src/tpz.js): field visibility by count, list rows (per / gap),
// upper-casing, ghost-free (an order always has real values), shrink-to-fit when wider than slot.maxW (size and letter-spacing scale together).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { FONT_FILES, fontStack, textContent } from './font.mjs';
import { applySpec, slotFill } from './spec.mjs';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/templates.json'), 'utf8')).templates;
for (const t of Object.values(TEMPLATES)) if (t.spec) applySpec(t);   // listing spec (vendored data/specs/<id>) = single source of the art + slot geometry
import { fontOpts, measure } from './measure.mjs';
export { fontOpts };
export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

// ---- design parsing: `_kl_design` = {t: templateId, c: count, v: {fieldId: value}} ----
export function parseDesign(raw) {
  let d = raw;
  if (typeof raw === 'string') { try { d = JSON.parse(raw); } catch (e) { return { error: 'design JSON is not valid' }; } }
  if (!d || typeof d !== 'object' || typeof d.t !== 'string' || typeof d.v !== 'object' || d.v === null) return { error: 'design has no template id / values' };
  const tpl = TEMPLATES[d.t];
  if (!tpl) return { error: 'unknown template id "' + d.t + '"' };
  return { tpl, design: d };
}
export function fieldValues(tpl, design) {
  const countF = tpl.fields.find(f => f.type === 'count');
  const count = countF ? Math.min(countF.max, Math.max(countF.min, +design.c || countF.def)) : 0;
  const vals = {}, byId = {};
  for (const f of tpl.fields) {
    byId[f.id] = f;
    if (f.type === 'count') continue;
    const v = design.v[f.id];
    vals[f.id] = clean(v != null ? v : (f.type === 'pills' ? f.def : ''));
  }
  const vis = f => !f.n || count >= f.n;
  return { count, vals, byId, vis, val: f => vals[f.id] || '' };
}

export function slotRows(slot, fv) {
  const { count, byId, vis, val } = fv;
  if (slot.n && count < slot.n) return [];
  let rows = [];
  if (slot.list) {
    const vs = slot.list.fields.map(id => byId[id]).filter(vis).map(val).filter(Boolean);
    if (!vs.length) return [];
    const per = slot.list.per || 99, nr = Math.ceil(vs.length / per), sz = Math.ceil(vs.length / nr);
    for (let i = 0; i < nr; i++) rows.push(vs.slice(i * sz, (i + 1) * sz).join(slot.list.sep));
  } else {
    let skip = false;
    const t = slot.t.replace(/\{(\w+)\}/g, (m, id) => { const f = byId[id], v = val(f); if (!v && !f.req) skip = true; return v; });
    if (skip) return [];
    rows = [t];
  }
  return rows.map(r => (slot.upper ? r.toUpperCase() : r));
}

export { measure } from './measure.mjs';   // ink bounds via resvg (own module: shapeprofile.mjs needs it without importing layout -> spec -> shapeprofile)

// Returns [{k, slot, text, font, size, ls, x, y (baseline, start-anchored, ink-centred on cx), fill, scale, ink:{l,r,t,b}, gv}]
export const shapeProfile = (tpl, shape) => (tpl.shapes && tpl.shapes[shape]) || null;
export function layoutRows(tpl, fv, shape, color = null) {
  const out = [], prof = shapeProfile(tpl, shape);
  tpl.slots.forEach((s0, si) => {
    const adj = (prof && prof.slots && prof.slots[si]) || {};
    if (adj.hide) return;
    const s = adj.size || adj.ls != null || adj.maxW || adj.dx || adj.dy
      ? { ...s0, size: s0.size * (adj.size || 1), ls: (s0.ls || 0) * (adj.ls != null ? adj.ls : 1), maxW: s0.maxW * (adj.maxW || 1), cx: s0.cx + (adj.dx || 0), y: s0.y + (adj.dy || 0) } : s0;
    const rows = slotRows(s, fv), n = rows.length, gap = (s.list && s.list.gap) || 1.9;
    rows.forEach((text, i) => {
      let size = s.size, ls = s.ls || 0, m = measure(text, s.font, size, ls);
      let scale = 1;
      if (m.w > s.maxW) { scale = s.maxW / m.w; size = s.size * scale; ls = (s.ls || 0) * scale; m = measure(text, s.font, size, ls); }
      const cy = n > 1 ? s.y + (i - (n - 1) / 2) * s.size * gap : s.y;
      const x = s.cx - (m.x + m.w / 2);
      out.push({ k: si + '.' + i, slot: si, text, font: s.font, size, ls, x, y: cy, fill: tpl.spec ? slotFill(tpl, s, color) : s.fill, scale, maxW: s.maxW, gv: s.font === 'Great Vibes', bold: s.bold || 0,
        ink: { l: s.cx - m.w / 2, r: s.cx + m.w / 2, t: cy + m.y, b: cy + m.y + m.h }, inkW: m.w });
    });
  });
  return out;
}

// Nudge a row vertically (max 6% of the visible height) when its ink (e.g. a tall accent on a script capital) would touch the print edge.
export function nudgeRows(tpl, rows, W, H, margin = 0.025, shape) {
  const v = placement(tpl, W, H, shape).vis, vh = v.b - v.t, my = vh * margin, maxShift = vh * 0.06;
  for (const r of rows) {
    let d = 0;
    if (r.ink.t < v.t + my) d = v.t + my - r.ink.t; else if (r.ink.b > v.b - my) d = v.b - my - r.ink.b;
    if (d && Math.abs(d) <= maxShift) { r.y += d; r.ink.t += d; r.ink.b += d; r.nudged = d; }
  }
  return rows;
}

export const n1 = v => +(+v).toFixed(2);
export function textSvg(r) {
  return `<text x="${n1(r.x)}" y="${n1(r.y)}" font-family="${fontStack(r.font)}" font-size="${n1(r.size)}" letter-spacing="${n1(r.ls)}" fill="${r.fill}"` +
    (r.gv || r.bold ? ` stroke="${r.fill}" stroke-width="${n1(r.size * (r.bold || 0.007))}" stroke-linejoin="round"` : '') + `>${textContent(r.font, r.text)}</text>`;
}

// ---- print placement: template space (w x h) -> print canvas (W x H), uniform scale, centred ----
export function placement(tpl, W, H, shape) {
  // oval ornament: the whole (square) art is scaled to fit INSIDE the oval print area (no cover-crop); the paper colour fills the rest, like the web preview
  const fit = shape === 'oval' ? 'contain' : tpl.fit;
  const sx = W / tpl.w, sy = H / tpl.h, s = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  const tx = (W - tpl.w * s) / 2, ty = (H - tpl.h * s) / 2;
  // visible part of the template, in template coordinates
  const vis = { l: Math.max(0, -tx / s), t: Math.max(0, -ty / s), r: Math.min(tpl.w, (W - tx) / s), b: Math.min(tpl.h, (H - ty) / s) };
  return { s, tx, ty, vis, cv: { l: -tx / s, t: -ty / s, r: (W - tx) / s, b: (H - ty) / s } };
}

const SHP = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/shapes.json'), 'utf8')); const xfOf = sh => (sh === 'heart' ? SHP.heartXf : sh === 'star' ? SHP.starXf : null);
export function composeSvg(tpl, rows, W, H, { bg, shape } = {}) {
  const p = placement(tpl, W, H, shape);
  let art = '';
  if (tpl.art) {
    const raw = fs.readFileSync(path.join(ROOT, 'data', tpl.art), 'utf8');
    art = raw.replace(/<svg[^>]*>/, `<svg x="0" y="0" width="${tpl.w}" height="${tpl.h}" viewBox="0 0 ${tpl.w} ${tpl.h}" overflow="hidden">`);
  }
  const solid = bg || (tpl.paper && (tpl.frame === 'blanket' || tpl.frame === 'ornament' || tpl.frame === 'aop') ? tpl.paper : null);
  const hx = xfOf(shape) || null;   // heart + star: art + text drawn scaled/nudged exactly like the web preview
  const outer = hx ? `translate(0 ${n1(hx.ty * H)}) translate(${W / 2} ${H / 2}) scale(${hx.k}) translate(${-W / 2} ${-H / 2}) ` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    (solid ? `<rect width="${W}" height="${H}" fill="${solid}"/>` : '') +
    `<g transform="${outer}translate(${n1(p.tx)} ${n1(p.ty)}) scale(${p.s})">${art}${rows.map(textSvg).join('')}</g></svg>`;
}
