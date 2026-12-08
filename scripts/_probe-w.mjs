import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const browser = await puppeteer.launch({ headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-dev-shm-usage'] });
try {
  let id;
  for (let i = 0; i < 60; i++) { const w = browser.targets().find(t => t.type() === 'service_worker'); const m = w && /^chrome-extension:\/\/([a-z]+)\//.exec(w.url()); if (m) { id = m[1]; break; } await new Promise(r => setTimeout(r, 100)); }
  const page = await browser.newPage();
  await page.setViewport({ width: 380, height: 760 });
  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });
  await seed(page);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 900));
  // hover each row and measure overlay width
  const rows = await page.$$('.tree-row');
  const out = [];
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    await rows[i].hover();
    await new Promise(r => setTimeout(r, 150));
    out.push(await page.evaluate((idx) => {
      const r = document.querySelectorAll('.tree-row')[idx];
      const a = r.querySelector('.row-actions');
      const t = r.querySelector('.row-title');
      return { title: t?.textContent?.slice(0,22), overlayW: Math.round(a.getBoundingClientRect().width), rowW: Math.round(r.getBoundingClientRect().width), titleW: Math.round(t?.getBoundingClientRect().width ?? 0) };
    }, i));
  }
  console.log(JSON.stringify(out, null, 1));
} finally { await browser.close(); }
