// Listing design spec (vendored from pod-sync/designs by tools/sync-specs.mjs) -> template. SINGLE SOURCE for the storefront preview (text-pz/build.mjs) AND the print file (render.mjs).
// Spec coordinates are px of art.png (logical w x h); y = TOP of the text box as PIL draws it, baseline = y + ASC * size.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ornamentShapes } from './shapeprofile.mjs';

export const SPEC_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'specs');
export const ASC = 0.8;

export function loadSpec(id, root = SPEC_ROOT) {
  const dir = path.join(root, id), f = path.join(dir, 'spec.json');
  if (!fs.existsSync(f)) return null;
  return { dir, spec: JSON.parse(fs.readFileSync(f, 'utf8')) };
}

// spec fields -> template slots (key = spec field key, used by the per-colour ink overrides)
export function specSlots(spec, gvTrack = 0) {
  return spec.fields.filter(f => f.personalised !== false).map(f => ({
    k: f.key, font: f.font.family, size: f.font.size, ls: +((f.ls || 0) + (f.font.family === 'Great Vibes' ? f.font.size * gvTrack : 0)).toFixed(2), fill: f.fill, cx: f.cx, y: Math.round((f.y + f.font.size * ASC) * 100) / 100, maxW: f.maxw, upper: !!f.upper,
    t: f.template || '{' + f.key + '}', ...(f.list ? { list: f.list } : {}), ...(f.n ? { n: f.n } : {}), ...(f.bold ? { bold: f.bold } : {}),
  }));
}

// colour key used for the ink lookup: the chosen colour option, else the single surface of single-surface products (mug / blanket / ornament = "White")
export function inkColour(spec, color) {
  if (color) return color;
  const ks = Object.keys(spec.surfaces || {}).filter(k => !k.startsWith('*'));
  return ks.length === 1 ? ks[0] : null;
}
export function inkFor(spec, color) {
  const m = spec.inkByColor; if (!m) return null;
  const c = inkColour(spec, color);
  return (c && m[c]) || m['*'] || null;
}
// art file (relative to the spec dir) for a colour / shape: ink variant > option variant > default
export function artFile(spec, { color = null, shape = null } = {}) {
  const v = inkFor(spec, color);
  if (v && v.art) return v.art;
  const eq = (a, b) => b != null && String(a).toLowerCase() === String(b).toLowerCase();
  const o = (spec.variants || []).find(x => eq(x.value, color) || eq(x.value, shape));
  return (o && o.art) || spec.art.file;
}
export const recolorFill = (rec, fill) => (rec && fill && rec[String(fill).toUpperCase()]) || fill;
// text fill of a slot for a colour: spec ink override > template recolor (contrast fix) > spec fill
export function slotFill(tpl, slot, color) {
  const v = tpl.spec && inkFor(tpl.spec.data, color);
  if (v && v.fields && slot.k && v.fields[slot.k]) return v.fields[slot.k];
  return recolorFill(tpl.recolor, slot.fill);
}

// per-shape max name length (legacy template data, QC 'shape_max') survives the automatic profiles
export function withMax(prof, legacy) { for (const [sh, p] of Object.entries(prof)) { if (legacy && legacy[sh] && legacy[sh].max) p.max = { ...(p.max || {}), ...legacy[sh].max }; if (legacy && legacy[sh] && legacy[sh].force && legacy[sh].slots) prof[sh] = { ...p, slots: legacy[sh].slots }; } return prof; }   // `force`: hand-tuned slots replace the auto profile where the outline is too narrow for the auto fit (family-ornament star)

// background colour behind the art: single surface (White) / the baked opaque background of the art ('*(baked bg)') / white; tees: none (garment colour)
export function specPaper(spec, frame) {
  if (frame === 'tee') return null;
  const ks = Object.keys(spec.surfaces || {});
  return ks.length === 1 ? Object.values(spec.surfaces)[0] : '#FFFFFF';
}
// garment colours the design-upgrade audit did not list (e.g. Light Blue): light garments get the dark-ink entry of the lightest listed colour
const lumHex = h => { const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export function completeInk(spec, colors) {
  const m = { ...(spec.inkByColor || {}) }, keys = Object.keys(m).filter(k => k !== '*' && colors[k]);
  if (!keys.length) return spec.inkByColor;
  const lightest = keys.sort((a, b) => lumHex(colors[b]) - lumHex(colors[a]))[0];
  for (const [c, hex] of Object.entries(colors)) if (!m[c] && lumHex(hex) > 0.35) m[c] = m[lightest];
  return m;
}

// overlay the spec on a template record (fields / summary / colours / handles stay); returns the template itself
export function applySpec(tpl, root = SPEC_ROOT) {
  const s = loadSpec(tpl.id, root); if (!s) return tpl;
  const { spec, dir } = s;
  tpl.w = spec.art.w; tpl.h = spec.art.h; tpl.art = null; tpl.slots = specSlots(spec, tpl.gvTrack || 0);
  tpl.spec = { dir, data: spec };
  if (tpl.frame === 'mug' && spec.mug2) tpl.mug2 = spec.mug2;   // two-sided wrap bbox recorded with the listing spec (wins over the legacy templates.json value)
  const pp = specPaper(spec, tpl.frame); if (pp) tpl.paper = pp;
  if (tpl.frame === 'tee' && tpl.colors) spec.inkByColor = completeInk(spec, tpl.colors);
  if (tpl.frame === 'ornament') tpl.shapes = withMax(ornamentShapes(tpl, tpl.shapes), tpl.shapes);
  return tpl;
}
