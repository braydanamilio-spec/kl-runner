#!/usr/bin/env node
// Print-file renderer + QC.
//   node render.mjs <order-row.json> <out.png> [--preview preview.png] [--color "Sand"] [--no-file]
// order-row.json: a row of the "KL Orders" sheet (or a minimal object):
//   { "order_name":"#1001", "line_id":"123", "_kl_design": "{\"t\":\"name-mug\",\"c\":0,\"v\":{\"name\":\"Mom\"}}" | {...},
//     "properties": {"Name":"Mom", ...}   (optional, cross-checked with the design),
//     "print": {"w":2475,"h":1155,"shape":"circle"}   (optional; default = the template's own size) }
// Exit code: 0 = QC passed, 2 = QC failed (files are still written for review), 1 = error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { composeRaster, photoLayer } from './lib/raster.mjs';
import { parseDesign, layoutRows, nudgeRows, composeSvg, fontOpts, placement } from './lib/layout.mjs';
import { checkFields, checkLayout, checkGlyphs, checkFile } from './lib/qc.mjs';
import { pngInfo, setDpi, tagSrgb, stripMeta } from './lib/png.mjs';

const asObj = v => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch (e) { return null; } })() : v);

// garment colour of an order line: explicit row.color > the order variant's Color option (selected_options) > a known colour in variant_title ("Black / L") > design.col
export function colourOfRow(row, tpl, design) {
  if (row.color || row.print_color) return row.color || row.print_color;
  const known = [...Object.keys(tpl.colors || {}), ...Object.keys((tpl.spec && tpl.spec.data && tpl.spec.data.inkByColor) || {})].filter(k => k !== '*');
  const eq = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase(), canon = v => known.find(k => eq(k, v)) || String(v).trim();
  let so = row.selected_options; if (typeof so === 'string') so = asObj(so);
  const o = Array.isArray(so) && so.find(x => x && /colou?r/i.test(x.name || ''));
  if (o && o.value) return canon(o.value);
  for (const seg of String(row.variant_title || '').split('/')) { const k = known.find(c => eq(c, seg)); if (k) return k; }
  return design.col ? canon(design.col) : null;
}

// Layout + all QC that needs no pixels (fast, sync). The pixels are drawn by renderRow().
export function planRow(row, { color = null } = {}) {
  const res = { ok: false, fails: [], warns: [], template: null, rows: [], print: null };
  const designRaw = row._kl_design != null ? row._kl_design : row.kl_design != null ? row.kl_design : row.design;
  const parsed = parseDesign(designRaw);
  if (parsed.error) { res.fails.push({ code: 'design', msg: parsed.error }); return res; }
  const { tpl, design } = parsed;
  res.template = tpl.id;
  const print = Object.assign({ w: tpl.w, h: tpl.h }, asObj(row.print) || {});
  if (row.print_w) print.w = +row.print_w; if (row.print_h) print.h = +row.print_h; if (row.print_shape) print.shape = row.print_shape;
  print.w = Math.round(print.w); print.h = Math.round(print.h);
  res.print = print;
  if (!(print.w >= 200 && print.h >= 200 && print.w * print.h <= 140e6)) { res.fails.push({ code: 'print_spec', msg: 'bad print size ' + print.w + 'x' + print.h }); return res; }
  const props = asObj(row.properties);
  const col = color || colourOfRow(row, tpl, design) || (props && tpl.colorOption && props[tpl.colorOption]) || null;
  res.color = col;
  const f = checkFields(tpl, design, props && typeof props === 'object' ? props : null, print.shape);
  const rows = nudgeRows(tpl, layoutRows(tpl, f.fv, print.shape, col), print.w, print.h, 0.025, print.shape);
  res.rows = rows.map(r => ({ text: r.text, font: r.font, scale: +r.scale.toFixed(3), size: +r.size.toFixed(1) }));
  const parts = [f, checkGlyphs(rows), checkLayout(tpl, rows, print)];
  for (const p of parts) { res.fails.push(...(p.fails || [])); res.warns.push(...(p.warns || [])); }
  Object.defineProperty(res, '_plan', { value: { tpl, rows, print, color: col }, enumerable: false });
  res.ok = res.fails.length === 0;
  return res;
}

// QC-only convenience (no pixels): same result object as renderRow minus the file
export const qcRow = (row, o) => planRow(row, o);

const flat = (tpl, color) => (tpl.colors ? (tpl.colors[color] || Object.values(tpl.colors)[0]) : (tpl.frame === 'mug' ? '#FFFFFF' : null));

// Pixels: print file (PNG, or JPEG for blankets per studio/print-specs.json) + optional preview. async (sharp)
export async function renderRow(row, { preview = null, color = null, writePng = true, textOnly = false } = {}) {
  const res = planRow(row, { color });
  if (!res._plan) return res;
  const { tpl, rows, print } = res._plan, col = res._plan.color;
  // customer photo (templates whose spec has a photo window): row.photo_buf (Buffer) is required; quality is checked on the pixels that actually land in the window
  const phSpec = tpl.spec && tpl.spec.data && tpl.spec.data.photo, photo = row.photo_buf || null;
  if (phSpec && !textOnly) {
    if (!photo) { res.fails.push({ code: 'photo_missing', msg: 'this product prints the customer photo but none was supplied' }); res.ok = false; return res; }
    try { await sharp(photo, { limitInputPixels: 80e6 }).metadata(); } catch (e) { res.fails.push({ code: 'photo_bad', msg: 'customer photo cannot be decoded' }); res.ok = false; return res; }
  }
  const fmt = print.format || (tpl.frame === 'blanket' ? 'jpeg' : 'png'), dpi = print.dpi || (tpl.frame === 'blanket' ? 150 : 300);
  const paper = (!textOnly && tpl.paper) || '#FFFFFF'; print.dpi = dpi;
  let png = null, info = null, art = null;
  if (writePng) {
    if (tpl.spec) {
      const c = await composeRaster(tpl, rows, print.w, print.h, { shape: print.shape, color: col, textOnly, photo }); art = c.art;
      for (const pi of (art.photos || []).slice(0, 1)) {   // effective dpi of the photo inside its window at the print dpi
        const eff = Math.round(Math.min(pi.px.w, pi.px.h) / (Math.min(pi.box.w, pi.box.h) / dpi)); res.photo = { px: pi.px, box: pi.box, dpi: eff };
        if (eff < (phSpec.minDpi || 100)) res.fails.push({ code: 'photo_low_res', msg: 'customer photo is only ' + eff + ' dpi in the print window (need ' + (phSpec.minDpi || 100) + ')' });
        else if (eff < (phSpec.warnDpi || 150)) res.warns.push({ code: 'photo_soft', msg: 'customer photo is ' + eff + ' dpi in the print window' });
      }
      if (art.upscale) res.warns.push({ code: 'art_upscaled', msg: 'listing art ' + art.px.w + ' px wide is upscaled x' + art.scale.toFixed(2) + ' for this print size (effective ' + Math.round(art.px.w / (print.w / dpi)) + ' dpi)' });
      if (fmt === 'jpeg') {
        png = await c.img.flatten({ background: paper }).toColourspace('srgb').jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).withMetadata({ density: dpi }).toBuffer();
        const m = await sharp(png).metadata(); info = { width: m.width, height: m.height, dpi: m.density || null };
      } else { png = tagSrgb(setDpi(stripMeta(await c.img.png({ compressionLevel: 6 }).toBuffer()), dpi)); info = pngInfo(png); }
    } else {
      const svg = composeSvg(textOnly ? { ...tpl, art: null, paper: null } : tpl, rows, print.w, print.h, { shape: print.shape });
      png = Buffer.from(new Resvg(svg, { font: fontOpts, fitTo: { mode: 'original' } }).render().asPng());
      if (fmt === 'jpeg') {
        png = await sharp(png, { limitInputPixels: false }).flatten({ background: paper }).toColourspace('srgb').jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).withMetadata({ density: dpi }).toBuffer();
        const m = await sharp(png).metadata(); info = { width: m.width, height: m.height, dpi: m.density || null };
      } else { png = tagSrgb(setDpi(png, dpi)); info = pngInfo(png); }
    }
    const fc = checkFile(info, print, png.length);
    res.fails.push(...fc.fails); res.warns.push(...fc.warns);
    res.file = { width: info.width, height: info.height, dpi: info.dpi, bytes: png.length, format: fmt, sha256: crypto.createHash('sha256').update(png).digest('hex'), art: art ? { file: art.file, px: art.px } : null };
    res.mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png'; res.ext = fmt === 'jpeg' ? 'jpg' : 'png';
    res.png = png;   // the print file buffer (PNG or JPEG, see res.mime)
  }
  if (preview) {   // small mock-up: art on the garment colour (tee) or paper, ~900 px wide
    const gcol = flat(tpl, col), pw = Math.min(900, print.w), ph = Math.max(1, Math.round(print.h * pw / print.w));
    if (tpl.spec) { const c = await composeRaster(tpl, rows, pw, ph, { bg: gcol || undefined, shape: print.shape, color: col, photo }); res.preview = await c.img.png().toBuffer(); }
    else res.preview = Buffer.from(new Resvg(composeSvg(tpl, rows, print.w, print.h, { bg: gcol || undefined, shape: print.shape }), { font: fontOpts, fitTo: { mode: 'width', value: pw } }).render().asPng());
  }
  res.ok = res.fails.length === 0;
  return res;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2), opt = n => { const i = a.indexOf(n); return i < 0 ? null : a.splice(i, 2)[1]; };
  const prev = opt('--preview'), color = opt('--color'), noFile = a.includes('--no-file');
  const args = a.filter(x => !x.startsWith('--'));
  if (args.length < 2 && !(noFile && args.length)) { console.error('usage: node render.mjs <order-row.json> <out.png> [--preview p.png] [--color Sand]'); process.exit(1); }
  try {
    const row = JSON.parse(fs.readFileSync(args[0], 'utf8'));
    const t0 = Date.now(), res = await renderRow(row, { preview: !!prev, color, writePng: !noFile });
    if (res.png && args[1]) fs.writeFileSync(args[1], res.png);   // NB: a blanket file is a JPEG: name it .jpg
    if (res.preview && prev) fs.writeFileSync(prev, res.preview);
    if (args[1]) fs.writeFileSync(args[1].replace(/\.png$/i, '') + '.qc.json', JSON.stringify({ ok: res.ok, template: res.template, print: res.print, file: res.file, fails: res.fails, warns: res.warns, rows: res.rows }, null, 2));
    console.log((res.ok ? 'QC PASS' : 'QC FAIL') + '  ' + (res.template || '?') + '  ' + (res.print ? res.print.w + 'x' + res.print.h : '') + '  ' + (Date.now() - t0) + ' ms');
    for (const x of res.fails) console.log('  FAIL [' + x.code + '] ' + x.msg);
    for (const x of res.warns) console.log('  warn [' + x.code + '] ' + x.msg);
    process.exit(res.ok ? 0 : 2);
  } catch (e) { console.error('ERROR', e && e.stack || e); process.exit(1); }
}
