/**
 * End-to-end check: the overdue quick filter and the single-button accent-colour
 * filter against real IndexedDB in Chrome.
 *
 *   npm run build:chrome && node scripts/e2e-filters.mjs
 */
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await wait(100);
  }
  throw new Error('extension service worker never appeared');
}

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 60000,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
});

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  const id = await extensionIdOf(browser);
  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760 });
  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar');
  await seed(panel);
  await panel.evaluate(async () => {
    const open = () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('structuredtabs');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['nodes', 'meta'], 'readwrite');
      const nodes = tx.objectStore('nodes');
      const patch = (id, over) => {
        const req = nodes.get(id);
        req.onsuccess = () => nodes.put({ ...req.result, ...over });
      };
      patch('n-spec', { dueDate: '2020-01-01', status: 'in_progress' });
      patch('n-repo', { dueDate: '2999-01-01', status: 'todo' });
      patch('n-plan', { dueDate: '2020-01-01', status: 'done' });
      patch('n-mdn', { dueDate: '2020-01-01' });
      const settings = tx.objectStore('meta').get('settings');
      settings.onsuccess = () => {
        tx.objectStore('meta').put({
          key: 'settings',
          value: { ...(settings.result?.value ?? {}), showFilter: true },
        });
      };
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.chips');
  await panel.waitForSelector('.tree-row');
  await wait(500);

  const visibleIds = () =>
    panel.evaluate(() =>
      [...document.querySelectorAll('.tree-row')]
        .map((row) => row.dataset.nodeId)
        .filter(Boolean)
        .sort(),
    );
  const allIds = await visibleIds();
  const sameSet = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  const waitVisible = async (expected, timeout = 2500) => {
    const target = [...expected].sort();
    const deadline = Date.now() + timeout;
    let last = [];
    while (Date.now() < deadline) {
      last = await visibleIds();
      if (sameSet(last, target)) return last;
      await wait(80);
    }
    return last;
  };
  const click = (selector) =>
    panel.evaluate((s) => document.querySelector(s)?.click(), selector);
  const menuState = () =>
    panel.evaluate(() => {
      const menu = document.querySelector('.color-filter__menu');
      if (!menu) return null;
      const box = menu.getBoundingClientRect();
      return {
        swatches: menu.querySelectorAll('.color-filter__swatch').length,
        inside:
          box.left >= 0 &&
          box.top >= 0 &&
          box.right <= window.innerWidth &&
          box.bottom <= window.innerHeight,
      };
    });
  const colorState = () =>
    panel.evaluate(() => {
      const button = document.querySelector('.color-filter__button');
      return {
        accent: button?.getAttribute('data-accent') ?? null,
        dot: Boolean(button?.querySelector('.color-filter__dot')),
        title: button?.getAttribute('title') ?? null,
        expanded: button?.getAttribute('aria-expanded'),
      };
    });

  const overdueIds = ['n-mdn', 'n-proj', 'n-research', 'n-spec'];
  const blueIds = ['n-figma', 'n-mdn', 'n-plan', 'n-proj', 'n-repo', 'n-research', 'n-spec'];

  const badges = await panel.evaluate(() => ({
    spec: Boolean(document.querySelector('[data-node-id="n-spec"] .row-pill--due.is-overdue')),
    repo: Boolean(document.querySelector('[data-node-id="n-repo"] .row-pill--due.is-overdue')),
    plan: Boolean(document.querySelector('[data-node-id="n-plan"] .row-pill--due.is-overdue')),
    mdn: Boolean(document.querySelector('[data-node-id="n-mdn"] .row-pill--due.is-overdue')),
  }));
  check('overdue badges stay on past rows and not on done or future rows', badges.spec && !badges.repo && !badges.plan && badges.mdn, JSON.stringify(badges));

  await click('.chip[data-filter="overdue"]');
  const overdueShown = await waitVisible(overdueIds);
  check('the overdue chip shows overdue rows and their ancestors', sameSet(overdueShown, overdueIds), overdueShown.join(','));
  check(
    'the overdue chip expands the path without changing stored folders',
    await panel.evaluate(() => {
      const rows = [...document.querySelectorAll('.tree-row')];
      const project = rows.find((r) => r.dataset.nodeId === 'n-proj');
      const research = rows.find((r) => r.dataset.nodeId === 'n-research');
      return project?.getAttribute('aria-expanded') === 'true' && research?.getAttribute('aria-expanded') === 'true';
    }),
  );
  await click('.chip[data-filter="overdue"]');
  check('turning the overdue chip off restores the tree', sameSet(await waitVisible(allIds), allIds));

  await click('.color-filter__button');
  await wait(150);
  let menu = await menuState();
  const openState = await colorState();
  check('the colour button opens one popover with eight colours', menu?.swatches === 8, JSON.stringify(menu));
  check('the open popover stays inside the panel viewport', menu?.inside === true, JSON.stringify(menu));
  check(
    'the open button drops its native title and reports its state',
    openState.expanded === 'true' && openState.title === null,
    JSON.stringify(openState),
  );

  // Outside mousedown closes the popover.
  await panel.mouse.click(8, 700);
  await wait(150);
  check('clicking outside closes the colour popover', (await menuState()) === null);
  check('outside click does not select a colour', (await colorState()).accent === '');

  await click('.color-filter__button');
  await wait(100);
  await panel.keyboard.press('Escape');
  await wait(150);
  check('Escape closes the colour popover', (await menuState()) === null);

  await click('.color-filter__button');
  await wait(100);
  await click('.color-filter__menu [data-accent="blue"]');
  const blueShown = await waitVisible(blueIds);
  check('choosing blue filters by inherited accent colour', sameSet(blueShown, blueIds), blueShown.join(','));
  await wait(100);
  let filled = await colorState();
  check('the colour button shows the selected colour', filled.accent === 'blue' && filled.dot === true, JSON.stringify(filled));

  // Picking the already selected colour again clears the filter.
  await click('.color-filter__button');
  await wait(100);
  await click('.color-filter__menu [data-accent="blue"]');
  check('choosing the same colour again clears the filter', sameSet(await waitVisible(allIds), allIds));
  await wait(80);
  filled = await colorState();
  check('clearing the colour restores the neutral button', filled.accent === '' && filled.dot === false, JSON.stringify(filled));

  await click('.color-filter__button');
  await wait(100);
  await click('.color-filter__menu [data-accent="amber"]');
  check('amber shows only the amber row', sameSet(await waitVisible(['n-doc2']), ['n-doc2']));
  await click('.color-filter__button');
  await wait(100);
  await click('.color-filter__menu .color-filter__all');
  check('"All colours" clears the colour filter', sameSet(await waitVisible(allIds), allIds));

  await click('.chip[data-filter="overdue"]');
  await wait(100);
  await click('.color-filter__button');
  await wait(100);
  await click('.color-filter__menu [data-accent="blue"]');
  const combined = await waitVisible(overdueIds);
  check('colour and quick filters combine by AND', sameSet(combined, overdueIds), combined.join(','));
  await panel.waitForSelector('.chip--clear');
  await click('.chip--clear');
  check('Reset clears both quick filters and the colour', sameSet(await waitVisible(allIds), allIds));
  await wait(100);
  const resetState = await panel.evaluate(() => ({
    accent: document.querySelector('.color-filter__button')?.getAttribute('data-accent'),
    on: document.querySelectorAll('.chip.is-on').length,
  }));
  check('Reset leaves no active filter state', resetState.accent === '' && resetState.on === 0, JSON.stringify(resetState));

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
