// PNG helpers: read IHDR, stamp 300 DPI (pHYs). No dependencies.
const T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf) { let c = 0xFFFFFFFF; for (const b of buf) c = T[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
export function pngInfo(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504E47) throw new Error('not a PNG');
  const info = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colorType: buf[25], dpi: null };
  for (let o = 8; o < buf.length - 12;) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'pHYs' && buf[o + 16] === 1) info.dpi = Math.round(buf.readUInt32BE(o + 8) * 0.0254);
    if (type === 'IDAT') break;
    o += 12 + len;
  }
  return info;
}
export function setDpi(buf, dpi = 300) {
  const ppm = Math.round(dpi / 0.0254), data = Buffer.alloc(9);
  data.writeUInt32BE(ppm, 0); data.writeUInt32BE(ppm, 4); data[8] = 1;
  const typeAndData = Buffer.concat([Buffer.from('pHYs'), data]);
  const chunk = Buffer.alloc(12 + 9); chunk.writeUInt32BE(9, 0); typeAndData.copy(chunk, 4); chunk.writeUInt32BE(crc32(typeAndData), 17);
  return Buffer.concat([buf.subarray(0, 33), chunk, buf.subarray(33)]);   // right after IHDR (8 sig + 25)
}
// explicit sRGB tag (rendering intent 0 = perceptual) right after IHDR, so no colour-managed reader guesses another profile
export function tagSrgb(buf) {
  const td = Buffer.concat([Buffer.from('sRGB'), Buffer.from([0])]);
  const chunk = Buffer.alloc(13); chunk.writeUInt32BE(1, 0); td.copy(chunk, 4); chunk.writeUInt32BE(crc32(td), 9);
  return Buffer.concat([buf.subarray(0, 33), chunk, buf.subarray(33)]);
}
// drop colour-management / density chunks another encoder (sharp) wrote, so ours are the only ones
export function stripMeta(buf) {
  const drop = new Set(['pHYs', 'sRGB', 'gAMA', 'cHRM', 'iCCP']), parts = [buf.subarray(0, 8)];
  for (let o = 8; o < buf.length;) { const len = buf.readUInt32BE(o), t = buf.toString('latin1', o + 4, o + 8); if (!drop.has(t)) parts.push(buf.subarray(o, o + 12 + len)); o += 12 + len; }
  return Buffer.concat(parts);
}
