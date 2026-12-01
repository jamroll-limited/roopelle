// Measures production builds against the e2e stack. Usage: node scripts/perf.mjs  (stack must be up)
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../e2e/package.json', import.meta.url))('@playwright/test');
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const b = await chromium.launch(); const rows = [];
for (const profile of ['desktop', 'mobile-4g']) for (const [name, url] of [['Home', '/'], ['Shop', '/shop'], ['Product', '/product/fixture-11'], ['Search', '/search?q=serum'], ['Cart', '/cart'], ['Checkout', '/checkout']]) {
  const runs = [];
  for (let i = 0; i < 6; i++) {
    const c = await b.newContext(profile === 'desktop' ? { viewport: { width: 1280, height: 900 } } : { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
    const p = await c.newPage(); const cdp = await c.newCDPSession(p); await cdp.send('Network.enable');
    if (profile !== 'desktop') { await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8 * 1, uploadThroughput: 750e3 / 8 }); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); }
    const t = { js: 0, css: 0, img: 0, all: 0, n: 0 }; const type = new Map();
    cdp.on('Network.responseReceived', (e) => type.set(e.requestId, e.type)); cdp.on('Network.loadingFinished', (e) => { t.n++; t.all += e.encodedDataLength; const k = { Script: 'js', Stylesheet: 'css', Image: 'img' }[type.get(e.requestId)]; if (k) t[k] += e.encodedDataLength; });
    await p.addInitScript(() => { window.__m = { lcp: 0, cls: 0 }; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await p.goto('http://localhost:3100' + url, { waitUntil: 'networkidle' });
    const m = await p.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { ttfb: n.responseStart, load: n.loadEventEnd, ...window.__m }; });
    if (i) runs.push({ ...m, ...t }); await c.close(); // first run warms caches and is discarded
  }
  const g = (k) => med(runs.map((r) => r[k])); rows.push(`| ${profile} | ${name} | ${g('ttfb').toFixed(0)} | ${g('lcp').toFixed(0)} | ${g('cls').toFixed(3)} | ${g('load').toFixed(0)} | ${g('n')} | ${(g('all') / 1024).toFixed(0)} | ${(g('js') / 1024).toFixed(0)} | ${(g('css') / 1024).toFixed(0)} | ${(g('img') / 1024).toFixed(0)} |`);
}
await b.close();
console.log('| Profile | Page | TTFB ms | LCP ms | CLS | Load ms | Requests | Total KB | JS KB | CSS KB | Images KB |\n|---|---|---|---|---|---|---|---|---|---|---|\n' + rows.join('\n'));
console.log('\n| API | cold ms | warm median ms |\n|---|---|---|');
for (const [l, u] of [['homepage', '/homepage'], ['listing', '/products'], ['listing+filters', '/products?category=skincare&brand=fixture-aurelle&sort=price-asc'], ['search', '/search?q=serum'], ['suggest', '/search/suggest?q=clea'], ['product', '/products/fixture-11'], ['cart', '/cart']]) {
  const q = u + (u.includes('?') ? '&' : '?'); const time = async (x) => { const s = performance.now(); await (await fetch('http://localhost:4100/api/v1' + x)).text(); return performance.now() - s; };
  const cold = u.includes('search') || u.startsWith('/products?') || u === '/products' ? await time(q + `maxPrice=${99000 + Math.floor(Math.random() * 900)}`) : null; await time(u); const w = []; for (let i = 0; i < 30; i++) w.push(await time(u)); console.log(`| ${l} | ${cold ? cold.toFixed(0) : '–'} | ${med(w).toFixed(1)} |`);
}
