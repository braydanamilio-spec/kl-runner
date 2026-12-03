// Deeper personalization checks the DOM-text smooth-matrix cannot do. Read-only: never writes a cart (cart/add is intercepted and aborted).
// MODE=wizard  KL Text Personalizer products whose preview draws names as paths (multi-name wizard): screenshot the preview with a short
//              sample name and with the longest name the input allows; pixel diff + edge test runs in pz-deep-report.py.
// MODE=studio  "Personalize it" card products (KL Studio interim, [data-klpz]): fields render inside the product form, maxlength + counter,
//              add-to-cart blocked while required fields are empty, typed values reach the cart/add request as properties[...],
//              colour/size switch keeps the values, photo control present when required. No upload is made.
// env: MODE, CFG (pixel-chrome-412 | iphone-safari-390), HANDLES (json array), PACE, BASE, OUT, SHARD
import fs from 'node:fs';
let pw; try { pw = await import('@playwright/test'); } catch { pw = await import('playwright'); }
const { chromium, webkit, devices } = pw.default && pw.default.chromium ? pw.default : pw;
const BASE = process.env.BASE || 'https://keptandloved.com', OUT = process.env.OUT || 'theme-audit/out'; fs.mkdirSync(`${OUT}/shots`, { recursive: true });
const CONFIGS = { 'pixel-chrome-412': { b: chromium, vp: [412, 915], ua: 'Pixel 7' }, 'iphone-safari-390': { b: webkit, vp: [390, 844], ua: 'iPhone 13' } };
const NAME = process.env.CFG || 'pixel-chrome-412', C = CONFIGS[NAME], MODE = process.env.MODE || 'wizard';
const HS = JSON.parse(process.env.HANDLES || '[]'), PACE = +(process.env.PACE || 8000), SH = process.env.SHARD || '0';
const LONG = 'Bartholomew Alexandria Montgomery-Wellington', SHORT = 'Emma';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b = await C.b.launch();
const o = { viewport: { width: C.vp[0], height: C.vp[1] }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: devices[C.ua].userAgent };
const results = []; const save = () => fs.writeFileSync(`${OUT}/pzdeep-${MODE}-${NAME}-${SH}.json`, JSON.stringify({ mode: MODE, cfg: NAME, results }, null, 1));
const slug = h => h.replace(/^personalized-/, '').slice(0, 40);

async function open(ctx, h, rec) {
  const p = await ctx.newPage();
  for (let t = 0; t < 4; t++) {
    const r = await p.goto(`${BASE}/products/${h}`, { waitUntil: 'load', timeout: 60000 }).catch(e => { rec.navErr = e.message.slice(0, 80); return null; });
    const st = r ? r.status() : 0; rec.status = st;
    if (st === 429 || (r && /Too Many Requests|Just a moment/i.test(await p.title().catch(() => '')))) { await sleep(20000 * (t + 1)); continue; }
    break;
  }
  await p.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {}); await sleep(1500);
  return p;
}

async function wizard(p, h, rec, add) {
  let inp = p.locator('input.klt-i:visible').first();
  for (let k = 0; k < 4 && !(await inp.count()); k++) {
    const pill = p.locator('.klt-pill:visible').first(); if (await pill.count()) { await pill.click().catch(() => {}); await sleep(500); }
    if (await p.locator('input.klt-i:visible').count()) break;
    const cont = p.getByRole('button', { name: /^continue$/i }).first(); if (await cont.count()) { await cont.click().catch(() => {}); await sleep(700); }
    inp = p.locator('input.klt-i:visible').first();
  }
  if (!(await inp.count())) { add('high', 'input', 'no visible name input'); return; }
  const n = await p.locator('input.klt-i:visible').count();
  const ml = await inp.evaluate(i => i.maxLength > 0 ? i.maxLength : 40);
  const long = LONG.slice(0, ml).trim(); rec.info.maxLength = ml; rec.info.inputs = n;
  const pv = p.locator('.klt-pv').first();
  if (!(await pv.count())) { add('high', 'preview', 'no .klt-pv preview element'); return; }
  const shot = async tag => { await pv.scrollIntoViewIfNeeded().catch(() => {}); await sleep(900); const f = `${OUT}/shots/${slug(h)}-${NAME}-${tag}.png`; await pv.screenshot({ path: f, animations: 'disabled' }); return f.replace(`${OUT}/`, ''); };
  const setAll = async v => { for (let i = 0; i < n; i++) { const x = p.locator('input.klt-i:visible').nth(i); await x.fill(v).catch(() => {}); await x.dispatchEvent('input').catch(() => {}); } await sleep(800); };
  await setAll(''); rec.info.blank = await shot('blank');
  await setAll(SHORT); rec.info.short = await shot('short');
  await setAll(long); rec.info.long = await shot('long');
  rec.info.longName = long;
}

async function studio(p, h, rec, add) {
  const card = p.locator('[data-klpz]').first();
  if (!(await card.count())) { rec.skipped = 'no Personalize it card'; return; }
  const f = await p.evaluate(() => {
    const c = document.querySelector('[data-klpz]'); const fid = c.dataset.form; const form = document.getElementById(fid);
    const els = [...document.querySelectorAll(`[form="${fid}"]`)].filter(e => c.contains(e));
    return { formFound: !!form, fields: els.map(e => ({ tag: e.tagName, type: e.type, name: e.name, req: e.required, ml: e.maxLength, vis: !!(e.offsetWidth || e.offsetHeight) })) };
  });
  rec.info.form = f;
  if (!f.formFound) add('high', 'form', 'card data-form does not match a product form');
  const text = f.fields.filter(x => x.type !== 'file' && x.type !== 'hidden' && x.vis), file = f.fields.find(x => x.type === 'file');
  if (!text.length) add('high', 'fields', 'no visible text field in the card');
  if ((file && file.req) || await p.locator('[data-klpz] [data-klpz-ph][data-req]').count()) rec.info.photoRequired = true;  // card marks a required photo on the wrapper
  for (const x of text) if (!(x.ml > 0)) add('low', 'fields', `field ${x.name} has no maxlength`);
  // add-to-cart while empty must be blocked (request intercepted either way, never reaches the store)
  const posts = [];
  await p.route(/\/cart\/add/, async r => { posts.push(r.request().postData() || ''); await r.abort(); });
  const atc = p.locator('button[name="add"]:visible, product-form button[type="submit"]:visible, .product-form__submit:visible').first();
  const reqText = text.filter(x => x.req);
  if (reqText.length && (await atc.count())) {
    await atc.click({ timeout: 5000 }).catch(() => {}); await sleep(1500);
    const bad = await p.evaluate(() => document.querySelectorAll('[data-klpz] .is-bad, [data-klpz] [aria-invalid="true"]').length + (document.querySelector('[data-klpz-msg]:not([hidden])') ? 1 : 0));
    rec.info.blockedEmpty = { posts: posts.length, invalidMarks: bad };
    if (posts.length) add('high', 'validate', 'add to cart was sent with required personalization fields empty');
    else if (!bad) add('low', 'validate', 'add to cart blocked but no visible error on the empty field');
  }
  // fill every visible text field with the longest allowed value
  const filled = {};
  for (const x of text) {
    const v = (x.name && /date/i.test(x.name)) ? '06.14.2019' : LONG.slice(0, x.ml > 0 ? x.ml : 40);
    const loc = p.locator(`[data-klpz] [name="${x.name}"]`).first(); await loc.fill(v).catch(() => {}); filled[x.name] = (await loc.inputValue().catch(() => '')) || '';
  }
  rec.info.filled = Object.fromEntries(Object.entries(filled).map(([k, v]) => [k, v.length]));
  const over = Object.entries(filled).filter(([k, v]) => { const x = text.find(t => t.name === k); return x && x.ml > 0 && v.length > x.ml; });
  if (over.length) add('medium', 'fields', 'value longer than maxlength accepted: ' + over.map(o => o[0]).join(', '));
  // colour/size switch keeps values
  const sw = await p.evaluate(async () => {
    const groups = {}; document.querySelectorAll('variant-picker input[type=radio], fieldset input[type=radio]').forEach(i => (groups[i.name] ||= []).push(i));
    const n = Object.keys(groups)[0]; if (!n) return null; const g = groups[n]; const cur = g.find(i => i.checked) || g[0]; const other = g.find(i => i !== cur && !i.disabled); if (!other) return null;
    (document.querySelector(`label[for="${other.id}"]`) || other).click(); await new Promise(r => setTimeout(r, 1800));
    return { group: n, to: other.value };
  });
  if (sw) {
    const now = {}; for (const k of Object.keys(filled)) now[k] = await p.locator(`[data-klpz] [name="${k}"]`).first().inputValue().catch(() => null);
    const lost = Object.keys(filled).filter(k => now[k] !== filled[k]); rec.info.variantSwitch = { ...sw, lost };
    if (lost.length) add('high', 'keep', `switching ${sw.group} to ${sw.to} cleared: ${lost.join(', ')}`);
  }
  // properties reach the cart/add request (aborted, never stored); only when no photo is required
  if (!rec.info.photoRequired && (await atc.count())) {
    const before = posts.length; await atc.click({ timeout: 5000 }).catch(() => {}); await sleep(2000);
    const body = posts.slice(before).join('\n'); rec.info.post = { sent: posts.length > before, props: (decodeURIComponent(body).match(/properties\[[^\]]+\]/g) || []).slice(0, 8) };
    if (posts.length === before) add('medium', 'cart', 'add to cart did not send after filling every field');
    else for (const k of Object.keys(filled)) if (!decodeURIComponent(body.replace(/\+/g, ' ')).includes(filled[k].slice(0, 12))) add('high', 'cart', `typed value of ${k} not in the cart/add request`);
  } else if (rec.info.photoRequired) rec.info.post = 'photo required: add-to-cart with properties not exercised (no upload in CI)';
}

for (const h of HS) {
  const rec = { h, cfg: NAME, mode: MODE, issues: [], info: {} }; const add = (sev, cat, m) => rec.issues.push({ sev, cat, m });
  const ctx = await b.newContext(o); await ctx.route(/web-pixels|browsing_context_suggestions|monorail|shopifysvc|otlp/, r => r.abort());
  try {
    const p = await open(ctx, h, rec);
    if (rec.status === 429) rec.blocked = true;
    else if (rec.status !== 200) add('high', 'load', `HTTP ${rec.status} ${rec.navErr || ''}`);
    else await (MODE === 'studio' ? studio : wizard)(p, h, rec, add);
  } catch (e) { add('medium', 'run', 'script error ' + e.message.split('\n')[0].slice(0, 100)); }
  results.push(rec); save(); console.log(h.slice(0, 40), rec.issues.map(i => i.sev + ':' + i.cat).join(' ') || 'ok');
  await ctx.close(); await sleep(PACE);
}
await b.close(); save();
