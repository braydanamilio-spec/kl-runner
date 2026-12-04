// Sample text of a listing design (spec field `sample`, = the text printed on the Printful sample file / gallery mockups) -> storefront field values.
// SINGLE SOURCE for the preview placeholder text: text-pz/build.mjs writes these as field.sample (+ count.def), so the "Sample preview"
// shows exactly the gallery's text (bug 30/11/2026: preview "Mom" vs gallery "Sarah"). Also used by the parity checks
// (pod-sync/tools/preview_sync_check.py via text-pz/tools/preview-parity.mjs).
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// one spec field: template "EST. {year}" + sample "EST. 2015" -> { year: "2015" }   (case-insensitive, whitespace-tolerant)
export function matchTemplate(template, sample) {
  const ids = [], re = template.split(/(\{[a-z0-9_]+\})/i).map(p => {
    const m = p.match(/^\{([a-z0-9_]+)\}$/i);
    if (m) { ids.push(m[1]); return '(.+?)'; }
    return p.trim() ? esc(p.trim()).replace(/\s+/g, '\\s*') : (p ? '\\s*' : '');
  }).join('\\s*');
  const m = String(sample || '').trim().match(new RegExp('^' + re + '$', 'i'));
  if (!m) return null;
  const out = {}; ids.forEach((id, i) => { out[id] = m[i + 1].trim(); });
  return out;
}

// -> { values: {fieldId: sample}, count: n | null, errors: [] }   fields = storefront template fields (text-pz/templates.mjs)
export function specSamples(spec, fields = []) {
  const values = {}, errors = [];
  for (const f of spec.fields || []) {
    if (f.personalised === false || f.sample == null) continue;
    const tpl = f.template || '{' + f.key + '}';
    if (f.list && f.list.sep) {   // list line: "EMMA · LIAM · NOAH" -> n1..nk
      const parts = String(f.sample).split(f.list.sep.trim()).map(s => s.trim()).filter(Boolean);
      const prefix = tpl.split('{')[0].trim();
      if (prefix && parts.length && parts[0].toUpperCase().startsWith(prefix.toUpperCase())) parts[0] = parts[0].slice(prefix.length).trim();
      parts.forEach((v, i) => { if (f.list.fields[i]) values[f.list.fields[i]] = v; });
      continue;
    }
    const m = matchTemplate(tpl, f.sample);
    if (!m) { errors.push(`${f.key}: sample "${f.sample}" does not fit template "${tpl}"`); continue; }
    Object.assign(values, m);
  }
  const ids = new Set(fields.map(f => f.id));
  for (const k of Object.keys(values)) if (fields.length && !ids.has(k)) errors.push(`spec sample field "${k}" has no storefront field`);
  const cf = fields.find(f => f.type === 'count');
  let count = null;
  if (cf) { count = fields.filter(f => f.n && values[f.id] != null).reduce((a, f) => Math.max(a, f.n), 0) || null; if (count && (count < cf.min || count > cf.max)) errors.push(`sample has ${count} names, count field allows ${cf.min}-${cf.max}`); }
  return { values, count, errors };
}

// title-case an all-caps sample for the input ("EMMA" -> "Emma"); pills keep their option text
export const niceCase = v => (/[a-z]/.test(v) || v.length < 2 ? v : v.toLowerCase().replace(/(^|[\s\-&.])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()));
