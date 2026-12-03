#!/bin/bash
# usage: lh-job.sh <n> <url>...   Lighthouse mobile (default throttling), 1 run per URL, paced. Writes theme-audit/out/lh-<n>.json
N=$1; shift; mkdir -p theme-audit/out/lh; echo '[]' > theme-audit/out/lh-$N.json
for u in "$@"; do
  for t in 1 2 3; do
    npx --yes lighthouse@12.2.1 "$u" --quiet --output=json --output-path=theme-audit/out/lh/r.json --form-factor=mobile --only-categories=performance,accessibility,best-practices,seo --chrome-flags="--headless=new --no-sandbox" >/dev/null 2>&1 && break; sleep 20
  done
  node -e '
    const fs=require("fs");const u=process.argv[1],f="theme-audit/out/lh-'$N'.json";const a=JSON.parse(fs.readFileSync(f));
    try{const r=JSON.parse(fs.readFileSync("theme-audit/out/lh/r.json"));const c=r.categories,x=r.audits;
      a.push({url:u,perf:Math.round(c.performance.score*100),a11y:Math.round(c.accessibility.score*100),bp:Math.round(c["best-practices"].score*100),seo:Math.round(c.seo.score*100),lcp:Math.round(x["largest-contentful-paint"].numericValue),cls:+x["cumulative-layout-shift"].numericValue.toFixed(3),tbt:Math.round(x["total-blocking-time"].numericValue),fcp:Math.round(x["first-contentful-paint"].numericValue),err:r.runtimeError&&r.runtimeError.code})}catch(e){a.push({url:u,err:"no result"})}
    fs.writeFileSync(f,JSON.stringify(a));' "$u"
  mv -f theme-audit/out/lh/r.json theme-audit/out/lh/raw-$N-$((++K)).json 2>/dev/null; sleep 15
done
