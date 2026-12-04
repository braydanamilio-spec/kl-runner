#!/usr/bin/env node
// Render worker (runs in GitHub Actions, or on any machine with Node >= 20; no card, no server):
//   APPS_SCRIPT_URL=https://script.google.com/macros/s/.../exec WORKER_TOKEN=... node worker.mjs
// Two transports (same render + QC code):
//   Apps Script (original):  APPS_SCRIPT_URL + WORKER_TOKEN
//   KL Studio Worker (new):  STUDIO_URL=https://kl-studio.<sub>.workers.dev  RENDER_CALLBACK_SECRET=...   (takes precedence when STUDIO_URL is set)
// 1. asks the backend for rows waiting for a print file (worker_pending / GET /api/internal/pending-jobs)
// 2. renders + QCs each row (render.mjs), 3. uploads passing PNGs through the Apps Script upload endpoint (-> Shopify Files CDN url)
// 4. reports every result (worker_result): rendered / QC failed / error. A crash on one row never blocks the others.
import { pathToFileURL } from 'node:url';
import { renderRow } from './render.mjs';
import { sampleGuard } from './lib/sampleguard.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// customer photo: only https://cdn.shopify.com (the url KL Studio itself stored), <= 25 MB, 20 s; -> Buffer, or null when the row carries none. Throws on a bad/unreachable file (row is reported as error, retried by the Studio).
export async function fetchPhoto(properties, fetchFn = fetch) {
  let p = properties; if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
  const u = String((p && (p.Photo || p._kl_photo)) || ''); if (!u) return null;
  if (!/^https:\/\/cdn\.shopify\.com\//.test(u)) throw new Error('photo url host not allowed');
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 20000);
  try {
    const r = await fetchFn(u, { signal: ac.signal }); if (!r.ok) throw new Error('photo download HTTP ' + r.status);
    const b = Buffer.from(await r.arrayBuffer()); if (b.length > 25 * 1048576) throw new Error('photo larger than 25 MB'); if (b.length < 200) throw new Error('photo file is empty');
    return b;
  } finally { clearTimeout(to); }
}

export async function runWorker({ url, token, studioUrl, studioSecret, fetchFn = fetch, limit = 10, maxRounds = 6, deadlineMs = 25 * 60 * 1000, log = console.log, sleepFn = sleep } = {}) {
  const studio = !!studioUrl;
  if (studio ? !studioSecret : (!url || !token)) throw new Error(studio ? 'STUDIO_URL and RENDER_CALLBACK_SECRET are required' : 'APPS_SCRIPT_URL and WORKER_TOKEN are required');
  const t0 = Date.now(), stats = { rows: 0, rendered: 0, qcFailed: 0, errors: 0 };
  // --- KL Studio transport: Bearer secret, JSON REST. The runner never holds a Shopify token: it asks the Worker for a staged-upload target,
  //     uploads the PNG straight to it, then asks the Worker to create + poll the Shopify File and return the cdn.shopify.com url.
  async function studioCall(method, path, body, tries = 4) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetchFn(studioUrl.replace(/\/+$/, '') + path, { method, headers: { authorization: 'Bearer ' + studioSecret, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        const txt = await res.text();
        if (res.status === 401) throw Object.assign(new Error('bad_token'), { fatal: true });
        let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('non-JSON answer (HTTP ' + res.status + '): ' + txt.slice(0, 120)); }
        if (!j.ok) throw new Error(j.error || 'not ok');
        return j;
      } catch (e) { last = e; if (e.fatal) throw e; await sleepFn(1500 * 2 ** i); }
    }
    throw last;
  }
  async function studioUpload(name, png, mime = 'image/png', ext = 'png') {
    const filename = name + '.' + ext, st = await studioCall('POST', '/api/internal/staged-upload', { filename, mime });
    const form = new FormData();
    for (const p of st.parameters || []) form.append(p.name, p.value);
    form.append('file', new Blob([png], { type: mime }), filename);             // file must be the last field
    let up; for (let i = 0; i < 3; i++) { up = await fetchFn(st.url, { method: 'POST', body: form }); if (up.status < 300) break; await sleepFn(1500 * 2 ** i); }
    if (up.status >= 300) throw new Error('staged upload HTTP ' + up.status);
    let fin = await studioCall('POST', '/api/internal/file-finalize', { resourceUrl: st.resourceUrl, filename });
    for (let i = 0; fin.pending && i < 10; i++) { await sleepFn(3000); fin = await studioCall('POST', '/api/internal/file-finalize', { fileId: fin.fileId, filename }); }
    if (!fin.url) throw new Error('file not READY in time');
    return fin.url;
  }
  async function api(body, tries = 4) {
    if (studio) {                                              // translate the Apps Script style actions to the Studio REST API
      if (body.action === 'worker_pending') return studioCall('GET', '/api/internal/pending-jobs?limit=' + (body.limit || 10), null, tries);
      if (body.action === 'worker_result') return studioCall('POST', '/api/internal/render-done', { results: body.results }, tries);
      if (body.action === 'upload') return { ok: true, url: await studioUpload(body.name, Buffer.from(body.data, 'base64'), body.mime, body.ext) };
    }
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetchFn(url, { method: 'POST', body: JSON.stringify({ ...body, token }), redirect: 'follow' });   // text/plain body: Apps Script answers via a 302
        const txt = await res.text();
        let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('non-JSON answer (HTTP ' + res.status + '): ' + txt.slice(0, 120)); }
        if (!j.ok) { if (j.error === 'bad_token') throw Object.assign(new Error('bad_token'), { fatal: true }); throw new Error(j.error || 'not ok'); }
        return j;
      } catch (e) { last = e; if (e.fatal) throw e; await sleepFn(1500 * 2 ** i); }
    }
    throw last;
  }
  for (let round = 0; round < maxRounds && Date.now() - t0 < deadlineMs; round++) {
    const { rows } = await api({ action: 'worker_pending', limit });
    if (!rows.length) break;
    log(`round ${round + 1}: ${rows.length} row(s) waiting`);
    for (const row of rows) {
      stats.rows++;
      let result;
      try {
        const photo_buf = await fetchPhoto(row.properties, fetchFn);
        const r = await renderRow({ photo_buf, order_name: row.order_name, line_id: row.line_id, _kl_design: row.kl_design, properties: row.properties, print_w: row.print_w, print_h: row.print_h, print_shape: row.print_shape, color: row.color, variant_title: row.variant_title, selected_options: row.selected_options });
        if (r.ok) { const g = sampleGuard(r.png, row.kl_design); if (g.fails.length) { r.ok = false; r.fails.push(...g.fails); } r.warns.push(...g.warns); }   // never upload a static sample file; flag sample text
        if (!r.ok) {
          stats.qcFailed++;
          result = { key: row.key, ok: false, qc: { fails: r.fails, warns: r.warns } };
          log(`  ${row.order_name} ${row.key}: QC FAIL ` + r.fails.map(f => f.code).join(','));
        } else {
          const up = await api({ action: 'upload', kind: 'fulfil', name: row.key.replace(':', '-'), mime: r.mime, ext: r.ext, data: r.png.toString('base64') });
          stats.rendered++;
          result = { key: row.key, ok: true, file_url: up.url, sha: r.file.sha256, qc: { warns: r.warns } };
          log(`  ${row.order_name} ${row.key}: ok ${r.print.w}x${r.print.h} ${(r.file.bytes / 1048576).toFixed(1)} MB` + (r.warns.length ? ' warns=' + r.warns.map(w => w.code).join(',') : ''));
        }
      } catch (e) {
        if (e.fatal) throw e;
        stats.errors++;
        result = { key: row.key, ok: false, error: String(e && e.message || e).slice(0, 300) };
        log(`  ${row.order_name} ${row.key}: ERROR ${result.error}`);
      }
      await api({ action: 'worker_result', results: [result] });     // report row by row: a later crash loses nothing
    }
  }
  log(`done: ${JSON.stringify(stats)}`);
  return stats;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  runWorker({ url: process.env.APPS_SCRIPT_URL, token: process.env.WORKER_TOKEN, studioUrl: process.env.STUDIO_URL, studioSecret: process.env.RENDER_CALLBACK_SECRET })
    .then(() => process.exit(0))
    .catch(e => { console.error('worker failed:', e.message); process.exit(1); });
}
