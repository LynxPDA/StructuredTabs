import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const PANEL = { width: 380, height: 760 };

const browser = await puppeteer.launch({ headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-dev-shm-usage'] });
try {
  let id;
  for (let i = 0; i < 60; i++) { const w = browser.targets().find(t => t.type() === 'service_worker'); const m = w && /^chrome-extension:\/\/([a-z]+)\//.exec(w.url()); if (m) { id = m[1]; break; } await new Promise(r => setTimeout(r, 100)); }
  const page = await browser.newPage();
  await page.setViewport({ ...PANEL, deviceScaleFactor: 1 });
  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 800));

  // ---- empty state: how much vertical space does the tree take / where is inbox
  console.log('EMPTY:', JSON.stringify(await page.evaluate(() => {
    const tree = document.querySelector('.app__tree');
    const empty = document.querySelector('.tree-empty');
    const inbox = document.querySelector('.inbox');
    const r = (el) => el ? el.getBoundingClientRect() : null;
    return {
      tree: r(tree) && { h: Math.round(r(tree).height), top: Math.round(r(tree).top) },
      empty: r(empty) && { h: Math.round(r(empty).height), top: Math.round(r(empty).top) },
      inboxTop: r(inbox) ? Math.round(r(inbox).top) : null,
      viewportH: window.innerHeight,
    };
  }), null, 2));

  // ---- settings menu overflow
  await page.evaluate(() => { document.querySelector('.toolbar__menu-anchor--end button')?.click(); });
  await new Promise(r => setTimeout(r, 400));
  console.log('SETTINGS MENU:', JSON.stringify(await page.evaluate(() => {
    const menu = document.querySelector('.menu--settings') || document.querySelector('.menu');
    if (!menu) return { found: false };
    const b = menu.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width), viewportW: window.innerWidth, overflowRight: Math.round(b.right - window.innerWidth) };
  }), null, 2));
  await page.keyboard.press('Escape');

  await seed(page);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 900));

  console.log('ROWS:', JSON.stringify(await page.evaluate(() => {
    const row = document.querySelector('.tree-row');
    const title = row?.querySelector('.row-title');
    const actions = row?.querySelector('.row-actions');
    const st = (el) => el ? getComputedStyle(el) : null;
    const tr = title?.getBoundingClientRect();
    return {
      rowRadius: st(row)?.borderRadius,
      rowGapToNext: (() => { const rows = [...document.querySelectorAll('.tree-row')]; const a = rows[0]?.getBoundingClientRect(); const b = rows[1]?.getBoundingClientRect(); return a && b ? Math.round(b.top - a.bottom) : null; })(),
      titleEllipsis: { scrollW: title?.scrollWidth, clientW: title?.clientWidth, overflowing: title ? title.scrollWidth > title.clientWidth : null },
      actionsOverlapsTitle: (() => { const ar = actions?.getBoundingClientRect(); return ar && tr ? Math.round(tr.right - ar.left) : null; })(),
      favicons: [...document.querySelectorAll('.tree-row')].map(r => ({ has: !!r.querySelector('img.row-favicon'), icon: !!r.querySelector('svg.row-favicon, svg.row-favicon--missing'), title: r.querySelector('.row-title')?.textContent?.slice(0, 18) })),
      statusDots: document.querySelectorAll('.status-pill').length,
    };
  }), null, 2));

  // right-edge overlay artifact: sample pixels near actions on a short row
  console.log('OVERLAY:', JSON.stringify(await page.evaluate(() => {
    // find a row whose title is short
    const rows = [...document.querySelectorAll('.tree-row')];
    for (const r of rows) {
      const t = r.querySelector('.row-title');
      if (t && t.scrollWidth <= t.clientWidth + 1) {
        const a = r.querySelector('.row-actions');
        const ab = a.getBoundingClientRect();
        return { title: t.textContent.slice(0, 20), freeSpaceBetweenTitleAndActions: Math.round(ab.left - (t.getBoundingClientRect().right)) };
      }
    }
    return { none: true };
  }), null, 2));

  // active vs hover colors
  console.log('COLORS:', JSON.stringify(await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { bgHover: cs.getPropertyValue('--bg-hover').trim(), bgActive: cs.getPropertyValue('--bg-active').trim(), accentSoft: cs.getPropertyValue('--accent-soft').trim() };
  }), null, 2));
  await page.screenshot({ path: '/tmp/ui-before.png' });
} finally { await browser.close(); }
