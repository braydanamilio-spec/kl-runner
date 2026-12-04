// Raster print file / preview from the listing art (data/specs/<id>/art*.webp) + live text rows.
// Art is scaled with the SAME placement() rule as the vector path (uniform scale, cover / contain, centred), never upscaled silently (caller warns), text is drawn as vector by resvg
// (same fonts / layout as always) in small crops and composited, so a 9450x7950 blanket never needs a full-size SVG raster.
import path from 'node:path';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { ROOT, placement, textSvg, fontOpts, n1 } from './layout.mjs';
import { artFile } from './spec.mjs';
import { mug2Copies } from './mug2.mjs';
import fs from 'node:fs';

sharp.cache(false);
const SHP = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/shapes.json'), 'utf8')); const xfOf = sh => (sh === 'heart' ? SHP.heartXf : sh === 'star' ? SHP.starXf : null);
const hexRgb = h => { h = String(h).replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), alpha: 1 }; };

// -> { img: sharp pipeline (RGBA, W x H), art: {file, px, scale, upscale} }
// customer photo -> RGBA layer for the spec's photo window (art px box {x,y,w,h,shape:'circle'|'oval'|'rect'}); cover-fit, EXIF-rotated, white-flattened, masked.
// The window is grown by `bleed` (share of its short side) so the frame art, drawn on top, hides the edge. Returns {layer, info} or null when fully off-canvas.
export async function photoLayer(buf, ph, s, ox, oy, W, H) {
  const bleed = ph.bleed == null ? 0.03 : ph.bleed, g = Math.min(ph.w, ph.h) * bleed;
  const bx = ph.x - g, by = ph.y - g, bw = Math.max(2, Math.round((ph.w + 2 * g) * s)), bh = Math.max(2, Math.round((ph.h + 2 * g) * s));
  const left = Math.round(ox + bx * s), top = Math.round(oy + by * s);
  const shp = ph.shape || 'circle', rx = shp === 'rect' ? Math.round(Math.min(bw, bh) * (ph.r || 0)) : null;
  const archD = `M0 ${bh} L0 ${bw / 2} A ${bw / 2} ${bw / 2} 0 0 1 ${bw} ${bw / 2} L${bw} ${bh} Z`;   // arch: straight sides, semicircle top
  const mask = Buffer.from(shp === 'arch' ? `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}"><path d="${archD}" fill="#fff"/></svg>` : shp === 'rect' ? `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}"><rect width="${bw}" height="${bh}" rx="${rx}" fill="#fff"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}"><ellipse cx="${bw / 2}" cy="${bh / 2}" rx="${bw / 2}" ry="${bh / 2}" fill="#fff"/></svg>`);
  const ringW = ph.ring ? Math.max(1, Math.round(ph.ring.w * s)) : 0;
  const ring = ringW ? Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}"><ellipse cx="${bw / 2}" cy="${bh / 2}" rx="${bw / 2 - ringW / 2}" ry="${bh / 2 - ringW / 2}" fill="none" stroke="${ph.ring.color}" stroke-width="${ringW}"/></svg>`) : null;   // thin outline in the art's brown: hides the photo's cut edge, the wreath (drawn on top) overlaps it
  const src = sharp(buf, { limitInputPixels: 80e6 }).rotate(), meta = await sharp(buf).rotate().metadata();
  const rot = await src.flatten({ background: '#ffffff' }).resize({ width: bw, height: bh, fit: 'cover', position: 'centre', kernel: 'lanczos3' }).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }].concat(ring ? [{ input: ring }] : [])).raw().toBuffer({ resolveWithObject: true });
  const l = Math.max(0, left), t = Math.max(0, top), r = Math.min(W, left + bw), b = Math.min(H, top + bh);
  if (r <= l || b <= t) return null;
  let data = rot.data;
  if (l !== left || t !== top || r !== left + bw || b !== top + bh) data = await sharp(rot.data, { raw: { width: bw, height: bh, channels: 4 } }).extract({ left: l - left, top: t - top, width: r - l, height: b - t }).raw().toBuffer();
  const sw = (meta.orientation || 1) >= 5 ? meta.height : meta.width, sh = (meta.orientation || 1) >= 5 ? meta.width : meta.height;
  return { layer: { input: data, raw: { width: r - l, height: b - t, channels: 4 }, left: l, top: t }, info: { px: { w: sw, h: sh }, box: { w: bw, h: bh } } };
}

export async function composeRaster(tpl, rows, W, H, { bg, shape, color, textOnly = false, photo = null } = {}) {
  const p = placement(tpl, W, H, shape), hx = xfOf(shape) || null;
  let s = p.s, ox = p.tx, oy = p.ty;
  if (hx) { s = p.s * hx.k; ox = W / 2 + hx.k * (p.tx - W / 2); oy = H / 2 + hx.k * (p.ty - H / 2) + hx.ty * H; }
  const solid = textOnly ? null : bg || (tpl.paper && (tpl.frame === 'blanket' || tpl.frame === 'ornament' || tpl.frame === 'aop' || tpl.frame === 'mug') ? tpl.paper : null);
  const layers = [], info = {};
  const file = path.join(tpl.spec.dir, artFile(tpl.spec.data, { color, shape }));
  // two-sided mug: same art + text drawn twice (25% / 75% of the wrap), see lib/mug2.mjs
  const places = tpl.frame === 'mug' && tpl.mug2 ? mug2Copies(tpl).map(c => ({ s: p.s * c.s, ox: p.tx + p.s * (c.cx - c.s * c.bcx), oy: p.ty + p.s * (c.cy - c.s * c.bcy) })) : [{ s, ox, oy }];
  for (const pl of places) {
  const { s, ox, oy } = pl;
  const aw = Math.max(1, Math.round(tpl.w * s)), ah = Math.max(1, Math.round(tpl.h * s)), x0 = Math.round(ox), y0 = Math.round(oy);
  const l = Math.max(0, x0), t = Math.max(0, y0), r = Math.min(W, x0 + aw), b = Math.min(H, y0 + ah);
  const ph = tpl.spec && tpl.spec.data && tpl.spec.data.photo;
  if (!textOnly && photo && ph) { const pl = await photoLayer(photo, ph, s, ox, oy, W, H); if (pl) { layers.push(pl.layer); (info.photos = info.photos || []).push(pl.info); } }   // under the art: the frame hides the window edge
  if (!textOnly && r > l && b > t) {
    const src = sharp(file, { limitInputPixels: false }), meta = await src.metadata();
    info.file = path.basename(file); info.px = { w: meta.width, h: meta.height }; info.scale = aw / meta.width; info.upscale = aw > meta.width * 1.02;
    const o = await src.resize({ width: aw, height: ah, fit: 'fill', kernel: 'lanczos3' }).extract({ left: l - x0, top: t - y0, width: r - l, height: b - t }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    layers.push({ input: o.data, raw: { width: o.info.width, height: o.info.height, channels: 4 }, left: l, top: t });
  }
  for (const row of rows) {   // text: vector via resvg, one crop per row (print px)
    const pad = Math.ceil(row.size * s * 0.35) + 6;
    const cl = Math.max(0, Math.floor(ox + row.ink.l * s - pad)), ct = Math.max(0, Math.floor(oy + row.ink.t * s - pad));
    const cr = Math.min(W, Math.ceil(ox + row.ink.r * s + pad)), cb = Math.min(H, Math.ceil(oy + row.ink.b * s + pad));
    if (cr <= cl || cb <= ct) continue;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cr - cl}" height="${cb - ct}" viewBox="0 0 ${cr - cl} ${cb - ct}"><g transform="translate(${n1(ox - cl)} ${n1(oy - ct)}) scale(${s})">${textSvg(row)}</g></svg>`;
    layers.push({ input: Buffer.from(new Resvg(svg, { font: fontOpts, fitTo: { mode: 'original' } }).render().asPng()), left: cl, top: ct });
  }
  }
  const img = sharp({ create: { width: W, height: H, channels: 4, background: solid ? hexRgb(solid) : { r: 0, g: 0, b: 0, alpha: 0 } }, limitInputPixels: false }).composite(layers);
  return { img, art: info, solid };
}
