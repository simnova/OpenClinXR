import { chromium } from '/Volumes/files/src/ocl-skin-high-more/node_modules/playwright/index.mjs';
const BASE = 'http://127.0.0.1:5197';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
page.on('console', m => console.log('console', m.type(), m.text().slice(0, 400)));
page.on('pageerror', e => console.log('pageerror', String(e).slice(0, 500)));
page.on('response', r => { if (r.status() >= 400) console.log('bad', r.status(), r.url()); });
await page.route(BASE + '/__portrait_harness.html', route => {
  route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body><script type="module" src="/src/__tmp_portrait_harness.ts"></script></body></html>' });
});
const resp = await page.goto(BASE + '/__portrait_harness.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log('goto', resp && resp.status(), page.url());
await page.waitForTimeout(4000);
console.log('fn', await page.evaluate(() => typeof window.__runPortraitCapture));
console.log('html', (await page.content()).slice(0, 400));
await browser.close();
