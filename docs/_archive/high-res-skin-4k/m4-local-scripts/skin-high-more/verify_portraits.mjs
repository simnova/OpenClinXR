
import { chromium } from '/Volumes/files/src/ocl-skin-high-more/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5197';
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const metrics = {};

async function capturePortrait(stem, label, tier) {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  const errors = [];
  const skinReqs = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => { if (r.url().includes('/skin-high/')) skinReqs.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.route(BASE + '/__portrait_harness.html', route => {
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body><script type="module" src="/src/__tmp_portrait_harness.ts"></script></body></html>' });
  });
  await page.goto(BASE + '/__portrait_harness.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => typeof window.__runPortraitCapture === 'function', { timeout: 60000 });
  const result = await page.evaluate(async (args) => window.__runPortraitCapture(args), { stem, tier });
  fs.writeFileSync(path.join(OUT, label + '-' + tier + '-front.png'), Buffer.from(result.frontData.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(OUT, label + '-' + tier + '-3q.png'), Buffer.from(result.threeQData.split(',')[1], 'base64'));
  await page.close();
  const { frontData, threeQData, ...summary } = result;
  metrics[label + '-' + tier] = { ...summary, errors, skinReqs };
  console.log('[portrait ' + label + ' ' + tier + ']', JSON.stringify(summary.upgrade), 'skin', JSON.stringify(summary.skinInfo), 'errors', errors.length, 'reqs', JSON.stringify(skinReqs));
}

const jobs = [
  ['mpfb-gown-ed-robert-hayes', 'robert'],
  ['mpfb-clinical-physician-adult', 'physician'],
  ['mpfb-peds-parent-aisha', 'parent'],
  ['mpfb-peds-nurse-kevin', 'kevin'],
];
for (const [stem, label] of jobs) {
  await capturePortrait(stem, label, 'standard');
  await capturePortrait(stem, label, 'high');
}
fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));
await browser.close();
