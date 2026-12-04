// Minimal TrueType cmap reader (formats 4 and 12) -> Set of supported code points. No dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
export const FONT_FILE = {
  'Great Vibes': 'GreatVibes-Regular.ttf', 'Montserrat': 'Montserrat-Medium.ttf', 'Playfair Display': 'PlayfairDisplay-Regular.ttf',
  'Cormorant Garamond': 'CormorantGaramond-Medium.ttf', 'Allura': 'Allura-Regular.ttf', 'Dancing Script': 'DancingScript-Medium.ttf',
  'Bodoni Moda': 'BodoniModa-Text700.ttf', 'Cormorant Garamond SemiBold': 'CormorantGaramond-SemiBold-KL.ttf',   // dad mug title / story blanket (listing specs); family names patched (render/fonts)
  // per-glyph fallbacks (OFL, Latin + Greek + Cyrillic): used ONLY for glyphs the main font lacks (e.g. Greek names). Same logic in the storefront preview (tpz.js).
  'Alegreya': 'Alegreya-Italic-Fallback.ttf', 'EB Garamond': 'EBGaramond-Fallback.ttf', 'Noto Sans': 'NotoSans-Fallback.ttf',
};
export const FALLBACK = { 'Great Vibes': 'Alegreya', 'Allura': 'Alegreya', 'Dancing Script': 'Alegreya', 'Cormorant Garamond': 'EB Garamond', 'Cormorant Garamond SemiBold': 'EB Garamond', 'Bodoni Moda': 'EB Garamond', 'Playfair Display': 'EB Garamond', 'Montserrat': 'Noto Sans' };
// Glyphs whose accent / stroke is too faint in the main font to survive print (e.g. Allura 'Ł' reads as 'L'): drawn with the per-glyph FALLBACK font instead, in print, in the
// measurements and in the storefront preview (text-pz/build.mjs removes them from the preview subset so the browser falls back too). Verified by test/glyph-legibility.test.mjs.
export const WEAK_GLYPHS = {   // font -> glyphs drawn with FALLBACK[font]
  'Great Vibes': 'łđ', 'Playfair Display': 'ŁłĐđ', 'Cormorant Garamond': 'ŁłĐđ', 'Cormorant Garamond SemiBold': 'ŁłĐđ', 'Bodoni Moda': 'ŁłĐđø', 'Allura': 'ŁłĐđŢţŐő',
};
export const esc1 = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// escaped SVG text content; weak glyphs wrapped in a tspan of the fallback family
export function textContent(family, text) {
  const weak = WEAK_GLYPHS[family], fb = FALLBACK[family];
  if (!weak || !fb) return esc1(text);
  return [...text.normalize('NFC')].map(ch => weak.includes(ch) ? `<tspan font-family="${fb}">${esc1(ch)}</tspan>` : esc1(ch)).join('');
}
export const fontStack = family => FALLBACK[family] ? `${family}, ${FALLBACK[family]}` : family;
export const FONT_FILES = fs.readdirSync(FONT_DIR).filter(f => f.endsWith('.ttf')).map(f => path.join(FONT_DIR, f));

export function cmapSet(buf) {
  const u16 = o => buf.readUInt16BE(o), u32 = o => buf.readUInt32BE(o);
  const n = u16(4), tables = {};
  for (let i = 0; i < n; i++) { const o = 12 + i * 16; tables[buf.toString('latin1', o, o + 4)] = u32(o + 8); }
  if (!tables.cmap) throw new Error('font has no cmap');
  const base = tables.cmap, cnt = u16(base + 2), subs = [];
  for (let i = 0; i < cnt; i++) subs.push({ pid: u16(base + 4 + i * 8), eid: u16(base + 6 + i * 8), off: base + u32(base + 8 + i * 8) });
  const rank = s => (s.pid === 3 && s.eid === 10 ? 0 : s.pid === 3 && s.eid === 1 ? 1 : s.pid === 0 ? 2 : 9);
  subs.sort((a, b) => rank(a) - rank(b));
  const set = new Set();
  for (const s of subs) {
    if (rank(s) > 2) continue;
    const fmt = u16(s.off);
    if (fmt === 4) {
      const segX2 = u16(s.off + 6), endO = s.off + 14, startO = endO + segX2 + 2, deltaO = startO + segX2, rangeO = deltaO + segX2;
      for (let i = 0; i < segX2 / 2; i++) {
        const end = u16(endO + i * 2), start = u16(startO + i * 2), ro = u16(rangeO + i * 2);
        for (let c = start; c <= end && c < 0xFFFF; c++) {
          let g;
          if (ro === 0) g = (c + buf.readInt16BE(deltaO + i * 2)) & 0xFFFF;
          else { const p = rangeO + i * 2 + ro + (c - start) * 2; g = p + 2 <= buf.length ? u16(p) : 0; }
          if (g) set.add(c);
        }
      }
    } else if (fmt === 12) {
      const ng = u32(s.off + 12);
      for (let i = 0; i < ng; i++) { const o = s.off + 16 + i * 12, a = u32(o), b = u32(o + 4), g0 = u32(o + 8); for (let c = a; c <= b; c++) if (g0 + (c - a)) set.add(c); }
    }
    if (set.size) break;
  }
  return set;
}

const cache = new Map();
export function coverage(family) {
  if (!cache.has(family)) {
    const f = FONT_FILE[family];
    if (!f) throw new Error('unknown font family ' + family);
    cache.set(family, cmapSet(fs.readFileSync(path.join(FONT_DIR, f))));
  }
  return cache.get(family);
}
// code points of `text` the font cannot draw (spaces / NBSP are always fine)
export function missingGlyphs(family, text, { fallback = true } = {}) {
  const cov = coverage(family), fb = fallback && FALLBACK[family] ? coverage(FALLBACK[family]) : null, bad = [];
  for (const ch of text.normalize('NFC')) { const cp = ch.codePointAt(0); if (cp !== 32 && cp !== 0xA0 && !cov.has(cp) && !(fb && fb.has(cp))) bad.push(ch); }
  return bad;
}
