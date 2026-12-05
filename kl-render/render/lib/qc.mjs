// Automatic QC for a personalized print file. Returns {ok, fails:[{code,msg}], warns:[...]}.
//   fail  -> order line goes to needs_review (never auto-confirmed at Printful)
//   warn  -> informational, still passes
import { missingGlyphs } from './font.mjs';
import { fieldValues, placement, shapeProfile } from './layout.mjs';
import { shapeXf, applyXf, polyPx, insidePolyInset, insideEllipseInset, boxPoints, INSET } from './shapes.mjs';

export const LIMITS = {
  minScaleFail: 0.35,   // auto-fit may shrink text down to 35% of the designed size; below that it is unreadable / ugly
  minScaleWarn: 0.6,
  minTextPx: 22, warnTextPx: 25,       // final em size in print px (~5 pt at 300 dpi); the green ornament design itself is ~29 px
  safeMargin: 0.025,    // text must stay this fraction of the visible area away from the print edge
  inkSlack: 1.03,       // allowed ink width vs slot.maxW (measurement tolerance)
  minDpi: 300,
  maxBytes: 19 * 1024 * 1024,   // Shopify Files generic FILE limit ~20 MB (Apps Script endpoint: 25 MB)
};
const NAME_RE = /^\p{L}[\p{L}\p{M} '’.&-]*$/u;
const LINE_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’.&,:#!·\/-]*$/u;   // field.line (headline / date / address lines)
const EMOJI_RE = /[\p{Extended_Pictographic}‍️⃣]/u;
const HIDDEN_RE = /[\u0000-\u001f\u007f​-‏‪-‮⁠⁦-⁩﻿]/u;
// small obscenity / slur / hate list, matched on whole words and on the letters-only form of each name
// (so "Dick" / "Fanny" stay allowed as real names; extend as needed)
export const BLOCKLIST = ['fuck', 'fucker', 'fucking', 'shit', 'bitch', 'cunt', 'asshole', 'bastard', 'nigger', 'nigga', 'faggot', 'fag', 'whore', 'slut',
  'retard', 'nazi', 'hitler', 'rapist', 'rape', 'pussy', 'cock', 'dildo', 'porn', 'kkk', 'jihad', 'isis', 'penis', 'vagina', 'tits', 'cum'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
export function profane(text) {
  const lower = String(text).toLowerCase().replace(/[01345 7@$!]/g, c => (LEET[c] && c !== ' ' ? LEET[c] : c));
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  const squashed = lower.replace(/[^a-z]/g, '');
  return BLOCKLIST.filter(w => words.includes(w) || squashed === w || (w.length >= 5 && squashed.includes(w)));
}

// checks that need no rendering (also used by the Apps Script side logic via the worker)
export function checkFields(tpl, design, props, shape) {
  const fails = [], warns = [], fv = fieldValues(tpl, design);
  const countF = tpl.fields.find(f => f.type === 'count');
  if (countF && design.c != null && (+design.c < countF.min || +design.c > countF.max)) fails.push({ code: 'count', msg: 'count ' + design.c + ' outside ' + countF.min + '-' + countF.max });
  for (const f of tpl.fields) {
    if (f.type === 'count' || !fv.vis(f)) continue;
    const v = fv.val(f);
    if (!v) { if (f.req) fails.push({ code: 'required', msg: 'required field "' + f.label + '" is empty' }); continue; }
    if (HIDDEN_RE.test(v)) fails.push({ code: 'hidden_chars', msg: f.label + ': contains control / invisible characters' });
    if (EMOJI_RE.test(v)) fails.push({ code: 'emoji', msg: f.label + ': contains emoji' });
    if (f.type === 'year') { if (!/^(19|20)\d\d$/.test(v)) fails.push({ code: 'year', msg: f.label + ': "' + v + '" is not a 4-digit year' }); continue; }
    if (f.type === 'pills') { if (f.opts && !f.opts.includes(v)) warns.push({ code: 'pill', msg: f.label + ': "' + v + '" is not one of the offered options' }); continue; }
    if (!(f.line ? LINE_RE : NAME_RE).test(v) && !EMOJI_RE.test(v)) fails.push({ code: 'chars', msg: f.label + ': "' + v + '" has characters outside letters, space and \' - . &' });
    const sm = (shapeProfile(tpl, shape) || {}).max, smax = sm && sm[f.id];
    if (smax && [...v].length > smax) fails.push({ code: 'shape_max', msg: f.label + ': ' + [...v].length + ' chars > max ' + smax + ' for the ' + shape + ' shape' });
    else if (f.max && [...v].length > f.max) warns.push({ code: 'too_long', msg: f.label + ': ' + [...v].length + ' chars > max ' + f.max });
    const bad = profane(v);
    if (bad.length) fails.push({ code: 'profanity', msg: f.label + ': blocklist hit (' + bad.join(', ') + ')' });
  }
  // the human-readable line item properties must agree with the design JSON (properties can be forged / edited)
  if (props) {
    for (const f of tpl.fields) {
      if (f.type === 'count' || !f.key || !fv.vis(f)) continue;
      const p = props[f.key] == null ? '' : String(props[f.key]).replace(/\s+/g, ' ').trim(), v = fv.val(f);
      if (p && v && p !== v) fails.push({ code: 'props_mismatch', msg: '"' + f.key + '" property "' + p + '" differs from design value "' + v + '"' });
    }
  }
  return { fails, warns, fv };
}

export function checkLayout(tpl, rows, print) {
  const fails = [], warns = [], W = print.w, H = print.h, p = placement(tpl, W, H, print.shape);
  const v = p.vis, vw = v.r - v.l, vh = v.b - v.t, mx = vw * LIMITS.safeMargin, my = vh * LIMITS.safeMargin;
  const ell = print.shape === 'circle' || print.shape === 'oval' || (tpl.frame === 'ornament' && !print.shape);
  const inset = Math.min(W, H) * INSET, poly = polyPx(print.shape, W, H);
  const zone = poly ? pt => insidePolyInset(pt, poly, inset) : ell ? pt => insideEllipseInset(pt, W, H, inset) : null;
  const cv = p.cv, cx = (cv.l + cv.r) / 2, cy = (cv.t + cv.b) / 2, cw = cv.r - cv.l, ch = cv.b - cv.t;   // ellipse = the print area itself
  if (!rows.length) fails.push({ code: 'no_text', msg: 'no text rows would be printed' });
  for (const r of rows) {
    const tag = '"' + r.text + '"';
    if (!(r.inkW > 0)) { fails.push({ code: 'blank', msg: tag + ' renders no ink' }); continue; }
    if (r.scale < LIMITS.minScaleFail) fails.push({ code: 'min_scale', msg: tag + ' would shrink to ' + Math.round(r.scale * 100) + '% (min ' + LIMITS.minScaleFail * 100 + '%): too long for its slot' });
    else if (r.scale < LIMITS.minScaleWarn) warns.push({ code: 'small_scale', msg: tag + ' shrinks to ' + Math.round(r.scale * 100) + '%' });
    if (r.inkW > r.maxW * LIMITS.inkSlack) fails.push({ code: 'overflow', msg: tag + ' ink ' + Math.round(r.inkW) + ' > slot ' + r.maxW });
    const xf = shapeXf(print.shape, W, H), k = r.size * p.s * (xf ? xf.k : 1);
    if (k < LIMITS.minTextPx) fails.push({ code: 'tiny', msg: tag + ' text height ' + Math.round(k) + ' px < ' + LIMITS.minTextPx });
    else if (k < LIMITS.warnTextPx) warns.push({ code: 'small_text', msg: tag + ' text em size ' + Math.round(k) + ' px is small (small oval ornament?)' });
    const { l, r: rr, t, b } = r.ink;
    if (l < v.l + mx || rr > v.r - mx || t < v.t + my || b > v.b - my) fails.push({ code: 'safe_zone', msg: tag + ' leaves the safe zone of the print area' });
    if (zone) {   // the real printed outline (ellipse / star / heart), inset 3% of the print area
      const c0 = applyXf(xf, p.tx + l * p.s, p.ty + t * p.s), c1 = applyXf(xf, p.tx + rr * p.s, p.ty + b * p.s);
      const pts = boxPoints(Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1]));
      if (!pts.every(zone)) fails.push({ code: 'shape_zone', msg: tag + ' leaves the ' + (print.shape || 'round') + ' printed shape (3% inset)' });
    }
  }
  // two different rows must not collide
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    const a = rows[i].ink, b = rows[j].ink, ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    const scr = rows[i].gv || rows[j].gv, hit = ox > 0 && oy > Math.min(a.b - a.t, b.b - b.t) * 0.25;
    // a script descender / swash dipping into the small line below (g, y, p, j...) is part of the listing designs: the shopper sees exactly this in the preview -> warning; collisions between two non-script lines stay a failure
    if (hit && scr) warns.push({ code: 'script_overlap', msg: '"' + rows[i].text + '" script descender touches "' + rows[j].text + '" (as in the listing design)' });
    else if (hit) fails.push({ code: 'overlap', msg: '"' + rows[i].text + '" overlaps "' + rows[j].text + '"' });
  }
  return { fails, warns };
}

// The storefront preview ships a Latin + Latin Extended-A + Vietnamese subset of each font (+ Greek/Cyrillic via fallback fonts) (text-pz/build.mjs): other letters are drawn there with a fallback font.
const PREVIEW_RANGES = [[0x20, 0x7E], [0xA0, 0xFF], [0x100, 0x17F], [0x1A0, 0x1A1], [0x1AF, 0x1B0], [0x300, 0x301], [0x303, 0x303], [0x309, 0x309], [0x323, 0x323], [0x1EA0, 0x1EF9], [0x218, 0x21B], [0x370, 0x3FF], [0x400, 0x4FF]];   // + Romanian comma-below, Greek, Cyrillic (via the per-glyph fallback fonts kl-font-fb-*)   // = text-pz/build.mjs --unicodes
const PREVIEW_OK = cp => PREVIEW_RANGES.some(([a, b]) => cp >= a && cp <= b) || [0x2013, 0x2014, 0x2018, 0x2019, 0x2026, 0xB7].includes(cp);
export function checkGlyphs(rows) {
  const fails = [];
  for (const r of rows) {
    const off = [...new Set([...r.text.normalize('NFC')].filter(c => !PREVIEW_OK(c.codePointAt(0))))];
    if (off.length) fails.push({ code: 'preview_subset', msg: '"' + r.text + '": ' + off.join(' ') + ' was not shown in the storefront preview font (customer saw a fallback look): confirm with the customer' });
    const bad = missingGlyphs(r.font, r.text);
    if (bad.length) fails.push({ code: 'glyph', msg: '"' + r.text + '": font ' + r.font + ' has no glyph for ' + [...new Set(bad)].map(c => '"' + c + '" (U+' + c.codePointAt(0).toString(16).toUpperCase() + ')').join(', ') });
  }
  return { fails };
}

export function checkFile(info, print, bytes) {
  const fails = [], warns = [];
  if (info.width !== print.w || info.height !== print.h) fails.push({ code: 'dims', msg: 'file ' + info.width + 'x' + info.height + ' != print spec ' + print.w + 'x' + print.h });
  const need = Math.min(LIMITS.minDpi, print.dpi || LIMITS.minDpi);   // Printful blanket printfiles are 150 dpi (studio/print-specs.json)
  if (info.dpi != null && info.dpi < need) fails.push({ code: 'dpi', msg: 'dpi ' + info.dpi + ' < ' + need });
  if (info.width < print.w || info.height < print.h) fails.push({ code: 'dpi', msg: 'file smaller than the print area (would be upscaled)' });
  if (bytes > LIMITS.maxBytes) fails.push({ code: 'size', msg: 'file ' + (bytes / 1048576).toFixed(1) + ' MB > ' + LIMITS.maxBytes / 1048576 + ' MB upload limit' });
  return { fails, warns };
}
