// Site matrix: per PDP on one device config: load, variants, preview/gallery sanity, personalizer, add to cart (optional), axe.
// env: CFG (see CONFIGS), HANDLES (json array) | OFFSET+LIMIT over theme-audit/all-handles.json, CART=1, AXE=0 to skip, PACE ms, BASE, OUT.
// Never checks out. CART=1 adds to an anonymous cart then clears it. Read-only for store data. Datacenter IPs get 429: paced + retried, 429 is reported as "blocked", not as a failure.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let pw; try { pw = await import('@playwright/test'); } catch { pw = await import('playwright'); }
const { chromium, firefox, webkit, devices } = pw.default && pw.default.chromium ? pw.default : pw;
const BASE = process.env.BASE || 'https://keptandloved.com', OUT = process.env.OUT || 'theme-audit/out'; fs.mkdirSync(OUT, { recursive: true });
const CONFIGS = {
  'desktop-chrome-1440': { b: chromium, vp: [1440, 900] },
  'desktop-firefox-1280': { b: firefox, vp: [1280, 800] },
  'desktop-safari-1440': { b: webkit, vp: [1440, 900] },
  'iphone-safari-390': { b: webkit, vp: [390, 844], mobile: true, ua: 'iPhone 13' },
  'iphone-safari-375': { b: webkit, vp: [375, 667], mobile: true, ua: 'iPhone 13' },
  'pixel-chrome-412': { b: chromium, vp: [412, 915], mobile: true, ua: 'Pixel 7' },
  'ipad-safari-768': { b: webkit, vp: [768, 1024], mobile: true },
  'slow3g-pixel-390': { b: chromium, vp: [390, 844], mobile: true, ua: 'Pixel 7', throttle: true },
};
const NAME = process.env.CFG || 'pixel-chrome-412', C = CONFIGS[NAME]; if (!C) throw new Error('unknown CFG ' + NAME);
const ALL = JSON.parse(fs.readFileSync('theme-audit/all-handles.json', 'utf8'));
const HS = process.env.HANDLES ? JSON.parse(process.env.HANDLES) : ALL.slice(+(process.env.OFFSET || 0), +(process.env.OFFSET || 0) + +(process.env.LIMIT || 99));
const CART = process.env.CART === '1', AXE = process.env.AXE !== '0', PACE = +(process.env.PACE || 8000);
const NOISE = /monorail|shop\.app|cloudflare|favicon|cdn-cgi|perf-kit|sentry|shopifysvc|web-pixels|otlp|\.well-known|facebook|google|judge\.me|jdgm/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let axeSrc = ''; try { axeSrc = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch {}
const b = await C.b.launch();
const o = { viewport: { width: C.vp[0], height: C.vp[1] }, deviceScaleFactor: C.mobile ? 2 : 1 };
if (C.mobile) { o.hasTouch = true; o.isMobile = C.b !== firefox; if (C.ua && devices[C.ua]) o.userAgent = devices[C.ua].userAgent; }
const results = [];
for (const h of HS) {
  const rec = { h, cfg: NAME, issues: [], info: {} }; const add = (sev, cat, m) => rec.issues.push({ sev, cat, m });
  const ctx = await b.newContext(o); const p = await ctx.newPage();
  await ctx.route(/web-pixels|browsing_context_suggestions|monorail|shopifysvc|otlp/, r => r.abort());
  if (C.throttle) { const s = await ctx.newCDPSession(p); await s.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 400 * 1024 / 8, uploadThroughput: 400 * 1024 / 8 }); }
  const errs = [], bad = [];
  p.on('pageerror', e => errs.push(e.message.slice(0, 140)));
  p.on('response', r => { if (r.status() >= 400 && !NOISE.test(r.url())) bad.push(r.status() + ' ' + r.url().slice(0, 90)); });
  try {
    let st = 0; const t0 = Date.now();
    for (let t = 0; t < 4; t++) {
      const r = await p.goto(`${BASE}/products/${h}`, { waitUntil: 'load', timeout: C.throttle ? 120000 : 60000 }).catch(e => { rec.navErr = e.message.slice(0, 80); return null; });
      st = r ? r.status() : 0; if (st === 429 || (r && /Too Many Requests|Just a moment/i.test(await p.title().catch(() => '')))) { await sleep(20000 * (t + 1)); continue; } break;
    }
    rec.status = st; rec.loadMs = Date.now() - t0;
    if (st === 429 || /Just a moment|Verify your browser/i.test(await p.title().catch(() => ''))) { rec.blocked = true; results.push(rec); await ctx.close(); await sleep(PACE); continue; }
    if (st !== 200) add('high', 'load', `HTTP ${st} ${rec.navErr || ''}`);
    await p.waitForLoadState('networkidle', { timeout: C.throttle ? 40000 : 15000 }).catch(() => {});
    await p.addStyleTag({ content: '#shopify-pc__banner,[id*=pc__banner],shopify-chat,#PBarNextFrameWrapper{display:none!important}' }).catch(() => {});
    const page = await p.evaluate(() => {
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map(s => { try { return JSON.parse(s.textContent); } catch { return null; } }).flat().filter(Boolean);
      const prod = ld.find(x => /Product/.test(x['@type'] || '')); const offers = prod && (prod.offers || (prod.hasVariant && prod.hasVariant[0] && prod.hasVariant[0].offers));
      const o1 = Array.isArray(offers) ? offers[0] : offers;
      const imgs = [...document.querySelectorAll('img.product-media__image')];
      return {
        h1: document.querySelectorAll('h1').length, title: document.title, desc: (document.querySelector('meta[name=description]') || {}).content || '', canon: !!document.querySelector('link[rel=canonical]'),
        over: document.documentElement.scrollWidth - innerWidth, ldProduct: !!prod, ldPrice: o1 && o1.price, ldAvail: o1 && o1.availability,
        galleryImgs: imgs.length, brokenImgs: imgs.filter(i => i.complete && i.naturalWidth === 0).length,
        atc: [...document.querySelectorAll('product-form-component button, form[action*="/cart/add"] button')].some(x => /add to cart|personali|buy/i.test(x.textContent) && x.getBoundingClientRect().height > 0),
        price: (document.querySelector('product-price .price, product-price') || {}).textContent, pz: !!document.querySelector('[data-klt]'), klpz: !!document.querySelector('.klpz-i'), kltInput: !!document.querySelector('input.klt-i'),
        optionGroups: [...new Set([...document.querySelectorAll('variant-picker input[type=radio], fieldset input[type=radio]')].map(i => i.name))].length,
      };
    });
    Object.assign(rec.info, page);
    if (page.h1 !== 1) add('medium', 'seo', `h1 count ${page.h1}`);
    if (!page.desc) add('medium', 'seo', 'no meta description');
    if (!page.canon) add('medium', 'seo', 'no canonical');
    if (!page.ldProduct) add('high', 'seo', 'no Product JSON-LD'); else if (!page.ldPrice || !/InStock|OutOfStock|PreOrder/.test(page.ldAvail || '')) add('high', 'seo', `Offer incomplete price=${page.ldPrice} avail=${page.ldAvail}`);
    if (page.over > 1) add('high', 'layout', `horizontal overflow ${page.over}px`);
    if (page.brokenImgs) add('medium', 'display', `${page.brokenImgs} broken gallery images`);
    if (!page.galleryImgs) add('high', 'display', 'no gallery images');
    if (!page.atc) add('high', 'cart', 'no visible add-to-cart/personalize button');
    if (!/\d/.test(page.price || '')) add('high', 'price', 'price not shown');
    if (rec.loadMs > (C.throttle ? 60000 : 12000)) add('low', 'perf', `slow load ${rec.loadMs}ms`);
    // variants: click a different value of the first non-size option, expect price/availability to stay valid; record image change
    const v = await p.evaluate(async () => {
      const groups = {}; document.querySelectorAll('variant-picker input[type=radio], fieldset input[type=radio]').forEach(i => (groups[i.name] ||= []).push(i));
      const names = Object.keys(groups); if (!names.length) return { skipped: 'no options' };
      const gname = names.find(n => /colou?r/i.test(n)) || names[0]; const g = groups[gname]; const cur = g.find(i => i.checked) || g[0]; const other = g.find(i => i !== cur && !i.disabled); if (!other) return { skipped: 'single value' };
      const img0 = (document.querySelector('img.product-media__image') || {}).currentSrc, pr0 = (document.querySelector('product-price') || {}).textContent;
      (document.querySelector(`label[for="${other.id}"]`) || other).click(); await new Promise(r => setTimeout(r, 1500));
      const img1 = (document.querySelector('img.product-media__image') || {}).currentSrc, pr1 = (document.querySelector('product-price') || {}).textContent;
      return { group: gname, from: cur.value, to: other.value, imgChanged: img0 !== img1, price0: (pr0 || '').trim().replace(/\s+/g, ' ').slice(0, 40), price1: (pr1 || '').trim().replace(/\s+/g, ' ').slice(0, 40), checked: other.checked, url: location.search };
    }).catch(e => ({ err: e.message.slice(0, 80) }));
    rec.info.variant = v;
    if (v.err) add('medium', 'variant', 'variant click error ' + v.err); else if (!v.skipped) {
      if (!v.checked) add('medium', 'variant', `option ${v.group}=${v.to} did not become selected`);
      if (!/\d/.test(v.price1 || '')) add('high', 'variant', `price missing after selecting ${v.to}`);
      if (/colou?r/i.test(v.group) && !v.imgChanged) add('low', 'variant', `colour ${v.from}->${v.to} does not change the gallery image`);
    }
    // personalizer
    if (page.kltInput) {
      const r = await p.evaluate(async () => { const i = document.querySelector('input.klt-i'); const ov = document.querySelector('.klt-ov'); const a = ov ? ov.innerHTML.length : -1; i.focus(); i.value = 'Quinn'; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(r => setTimeout(r, 800)); const z = ov ? ov.innerHTML.length : -1; return { hasOv: !!ov, changed: a !== z || (ov && /Quinn/i.test(ov.textContent)) }; }).catch(() => ({ err: 1 }));
      rec.info.pz = r; if (!r.hasOv) add('high', 'custom', 'personalizer has no preview overlay'); else if (!r.changed) add('medium', 'custom', 'preview did not change after typing a name');
    }
    // add to cart on non-personalized products only (personalized flow is covered by pz-matrix)
    if (CART && !page.pz && !page.klpz) {
      await p.evaluate(() => document.querySelector('product-form-component button[name=add], product-form-component button[type=submit]')?.click()).catch(() => {});
      await sleep(2500);
      const cart = await p.evaluate(() => fetch('/cart.js').then(r => r.json())).catch(() => null);
      if (!cart || !cart.item_count) add('high', 'cart', 'add to cart produced an empty cart'); else { rec.info.cart = { n: cart.item_count, total: cart.total_price / 100 }; await p.evaluate(() => fetch('/cart/clear.js', { method: 'POST' })).catch(() => {}); }
    }
    // axe
    if (AXE && axeSrc) {
      const ax = await p.evaluate(async src => { try { (0, eval)(src); const r = await axe.run(document, { exclude: [['#PBarNextFrame'], ['#preview-bar-iframe'], ['#shopify-pc__banner']], resultTypes: ['violations'] }); return r.violations.map(x => ({ id: x.id, impact: x.impact, n: x.nodes.length, t: x.nodes[0].target.join(' ').slice(0, 70) })); } catch (e) { return { err: e.message.slice(0, 80) }; } }, axeSrc).catch(e => ({ err: e.message.slice(0, 80) }));
      if (ax.err) rec.info.axeErr = ax.err; else { rec.info.axe = ax; for (const x of ax.filter(x => ['serious', 'critical'].includes(x.impact))) add('medium', 'a11y', `${x.id} [${x.impact}] x${x.n} ${x.t}`); }
    }
    const e5 = errs.filter(e => !NOISE.test(e) && !/^(Failed to fetch|TypeError: Load failed|Load failed|NetworkError when attempting to fetch resource\.?)$/.test(e)); if (e5.length) add('medium', 'js', 'pageerror: ' + e5.slice(0, 2).join(' | '));
    const b5 = bad.filter(u => !/^(403|404) .*(\/cdn\/shopifycloud|\.well-known)/.test(u)); if (b5.length) rec.info.badResponses = b5.slice(0, 5);
    if (b5.some(x => /^5\d\d /.test(x))) add('medium', 'net', '5xx: ' + b5.filter(x => /^5\d\d /.test(x))[0]);
    if (rec.issues.some(i => i.sev === 'high' || i.sev === 'medium')) await p.screenshot({ path: `${OUT}/shot-${NAME}-${h.slice(0, 40)}.jpg`, type: 'jpeg', quality: 40 }).catch(() => {});
  } catch (e) { add('high', 'crash', e.message.slice(0, 120)); }
  results.push(rec); await ctx.close(); await sleep(PACE);
}
await b.close();
const tag = process.env.SHARD || (process.env.OFFSET || '0');
fs.writeFileSync(`${OUT}/site-${NAME}-${tag}.json`, JSON.stringify({ cfg: NAME, results }, null, 1));
const c = s => results.reduce((n, r) => n + r.issues.filter(i => i.sev === s).length, 0);
console.log(`site-matrix ${NAME}: ${results.length} PDP, blocked ${results.filter(r => r.blocked).length}, high ${c('high')}, medium ${c('medium')}, low ${c('low')}`);
