// Text ink measuring via resvg (same call the pod-sync generators use). No dependency on layout/spec, so shapeprofile.mjs can use it.
import { Resvg } from '@resvg/resvg-js';
import { FONT_FILES, fontStack, textContent } from './font.mjs';
export const fontOpts = { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Playfair Display' };
const mcache = new Map();
export function measure(text, font, size, ls) {
  const key = font + '|' + size.toFixed(3) + '|' + ls.toFixed(3) + '|' + text;
  if (mcache.has(key)) return mcache.get(key);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="8000"><text x="1000" y="4000" font-family="${fontStack(font)}" font-size="${size}" letter-spacing="${ls}">${textContent(font, text)}</text></svg>`;
  const b = new Resvg(svg, { font: fontOpts }).getBBox();
  const r = b ? { x: b.x - 1000, y: b.y - 4000, w: b.width, h: b.height } : { x: 0, y: 0, w: 0, h: 0 };
  if (mcache.size > 2000) mcache.clear();
  mcache.set(key, r);
  return r;
}

