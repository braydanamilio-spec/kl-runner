// Runner-side sample-file guard (ORDER-PATH-AUDIT 4/12/2026). Two checks on every ORDER render (worker.mjs), never on preview/parity renders:
//  - sample_file (FAIL): the bytes of the file about to be uploaded are one of the static Printful sample/listing print files
//    (md5 list vendored from designs/manifest.json by tools/sync-sample-md5.mjs) -> never uploaded, the line goes to QC fail / owner.
//  - sample_values (WARN): every personalised value equals the listing sample text (e.g. "Sarah") -> legit but suspicious
//    (cart without personalization, or the customer kept the placeholder). Shown to the owner at the manual confirm; blocks auto-send (studio gate.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TEMPLATES } from './layout.mjs';
import { specSamples } from './samples.mjs';

const F = path.join(path.dirname(fileURLToPath(import.meta.url)), '../data/sample-md5.json');
let SAMPLE_MD5 = null;
export const sampleMd5Set = () => (SAMPLE_MD5 ||= new Set(fs.existsSync(F) ? Object.keys(JSON.parse(fs.readFileSync(F, 'utf8')).md5 || {}) : []));
export const md5 = buf => crypto.createHash('md5').update(buf).digest('hex');

const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toUpperCase();
export function sampleValuesWarn(designRaw) {
  let d = designRaw; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return null; } }
  const tpl = d && TEMPLATES[d.t]; if (!tpl || !tpl.spec) return null;
  const ss = specSamples(tpl.spec.data, tpl.fields).values, keys = Object.keys(ss).filter(k => (tpl.fields.find(f => f.id === k) || {}).type === 'text');
  if (!keys.length) return null;
  return keys.every(k => norm((d.v || {})[k]) === norm(ss[k])) ? { code: 'sample_values', msg: 'every personalised value equals the listing sample text (' + keys.map(k => ss[k]).join(', ') + '): check the order before sending' } : null;
}

/** -> {fails, warns} for one rendered order line (buf = the exact bytes that would be uploaded). */
export function sampleGuard(buf, designRaw, set = sampleMd5Set()) {
  const fails = [], warns = [];
  if (buf && set.has(md5(buf))) fails.push({ code: 'sample_file', msg: 'the print file is byte-identical to a static Printful sample/listing file: refused' });
  const w = sampleValuesWarn(designRaw); if (w) warns.push(w);
  return { fails, warns };
}
