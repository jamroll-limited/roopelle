import { chromium } from '@playwright/test';
const [out, ...specs] = process.argv.slice(2); const b = await chromium.launch();
for (const s of specs) { const [name, url, w, full] = s.split('|'); const p = await b.newPage({ viewport: { width: +w, height: 900 } }); await p.goto('http://localhost:3100' + url); await p.waitForLoadState('networkidle'); await p.screenshot({ path: `${out}/${name}.png`, fullPage: full === '1' }); await p.close(); }
await b.close();
