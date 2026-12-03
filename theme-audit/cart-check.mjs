// Cartability check: every active product, sample variants (first/last) -> POST /cart/add.js (anonymous cart, cleared after). No browser, no checkout.
// Any non-200 (422 sold out etc.) = HIGH. 429 retried with backoff; still 429 = blocked (not a failure). env: BASE, PACE(ms), OUT, ALL=1 (every variant)
import fs from 'fs';
const BASE = process.env.BASE || 'https://keptandloved.com', PACE = +(process.env.PACE || 3500), OUT = process.env.OUT || 'theme-audit/out', ALL = process.env.ALL === '1';
const DEADLINE = Date.now() + 14 * 60 * 1000; // hard stop: results so far are saved, remaining products are skipped
const sleep = ms => new Promise(r => setTimeout(r, ms));
let cookie = {}; const ck = () => Object.entries(cookie).map(([k, v]) => k + '=' + v).join('; ');
async function f(path, init = {}) {
  for (let t = 0; t < 3; t++) {
    if (Date.now() > DEADLINE) break;
    const r = await fetch(BASE + path, { ...init, headers: { 'User-Agent': 'Mozilla/5.0 kl-ci-cartcheck', Cookie: ck(), ...(init.headers || {}) } });
    for (const c of (r.headers.getSetCookie?.() || [])) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookie[kv.slice(0, i)] = kv.slice(i + 1); }
    if (r.status !== 429) return r; await sleep(6000 * (t + 1));
  } return { status: 429, text: async () => '', json: async () => ({}) };
}
const list = await (await f('/collections/all/products.json?limit=250')).json().catch(() => ({ products: [] }));
const OFF = +(process.env.OFFSET || 0), LIM = +(process.env.LIMIT || 1000), SH = process.env.SHARD || '0';
list.products = (list.products || []).sort((a, b) => a.handle < b.handle ? -1 : 1).slice(OFF, OFF + LIM);
if (process.env.ONLY) { const o = process.env.ONLY.split(","); list.products = (list.products || []).filter(p => o.includes(p.handle)); }
const MARKET_EXCLUDE = /family christmas ornament|forest green family ornament|pet's christmas ornament|our first christmas ornament|pet memorial ornament|pet line-art embroidered hoodie/i; // margin-excluded from the UK/Europe catalog (pod-sync/data/shipping-policy.json exclude_titles)
const results = [];
function save() { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(`${OUT}/site-cart-api-${SH}.json`, JSON.stringify({ cfg: 'cart-api', results }, null, 1)); }
for (const p of list.products || []) {
  if (Date.now() > DEADLINE) { console.log('deadline reached, partial'); break; }
  const rec = { h: p.handle, cfg: 'cart-api', issues: [], info: {} };
  const vs = p.variants, pick = ALL ? vs : [...new Set([0, vs.length - 1])].map(i => vs[i]);
  let bl = 0, bad = 0;
  for (const v of pick) {
    const r = await f('/cart/add.js', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: v.id, quantity: 1 }) });
    if (r.status === 429) bl++; else if (r.status !== 200) { bad++; rec.issues.push({ sev: 'high', cat: 'cart', m: `add to cart ${r.status} for variant "${v.title}" (${(await r.text()).slice(0, 90)})` }); }
    await f('/cart/clear.js', { method: 'POST' }); await sleep(PACE);
  }
  // UK/EU catalog check: PDP must be reachable (200) in the GB and DE markets (404 = product missing from the market catalog). Separate cookie jar so the cart stays in the US market.
  if (!MARKET_EXCLUDE.test(p.title)) {
    const saved = cookie;
    for (const cc of ['GB', 'DE']) {
      cookie = {}; const r = await f(`/products/${p.handle}?country=${cc}`);
      if (r.status === 429) bl++; else if (r.status !== 200) rec.issues.push({ sev: 'high', cat: 'market', m: `PDP ${r.status} in market ${cc} (product missing from UK/Europe catalog?)` });
      await sleep(PACE);
      if (r.status === 200) { // add-to-cart in that market (v2 variants returned 422 "sold out" in GB/DE on 2/12 while US was fine)
        const a = await f(`/cart/add.js?country=${cc}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: vs[0].id, quantity: 1 }) });
        if (a.status === 429) bl++; else if (a.status !== 200) rec.issues.push({ sev: 'high', cat: 'market-cart', m: `add to cart ${a.status} in market ${cc} for "${vs[0].title}" (${(await a.text()).slice(0, 70)})` });
        await f('/cart/clear.js', { method: 'POST' }); await sleep(PACE);
      }
    }
    cookie = saved;
  }
  rec.info = { variants: pick.length, bad, blocked: bl }; if (bl >= pick.length + 2) rec.blocked = true;
  results.push(rec); save(); console.log(p.handle.slice(0, 40), pick.length, 'bad', bad, 'blocked', bl);
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/site-cart-api-${SH}.json`, JSON.stringify({ cfg: 'cart-api', results }, null, 1));
const bad = results.filter(r => r.issues.length); console.log(`${results.length} products, ${bad.length} with add-to-cart failures`);
if (!results.length) { console.log('no products listed (blocked?)'); }
process.exit(bad.length ? 1 : 0);
