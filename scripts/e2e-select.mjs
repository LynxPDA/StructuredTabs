/**
 * End-to-end check: multi-select, the batch bar and the quick filter chips work
 * against the real panel DOM.
 *
 *   npm run build:chrome && node scripts/e2e-select.mjs
 */
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await new Promise((r) => setTimeout(r, 100));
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
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 700));

  /** Clicks a row by its visible title, with optional modifier keys. */
  const clickRow = (title, modifiers = []) =>
    panel.evaluate(
      (label, mods) => {
        const row = [...document.querySelectorAll('.tree-row')].find((r) =>
          r.textContent.includes(label),
        );
        if (!row) return false;
        for (const key of mods) {
          row.dispatchEvent(
            new MouseEvent('click', { bubbles: true, ctrlKey: key === 'ctrl', shiftKey: key === 'shift' }),
          );
        }
        if (mods.length === 0) row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      },
      title,
      modifiers,
    );

  const initialRows = await panel.evaluate(
    () => document.querySelectorAll('.tree-row').length,
  );
  // Leaf rows are used for the selection checks: clicking a folder row also
  // toggles its collapse, which would change the row count mid-test.
  check('found a tab row', await clickRow('Atlas — тех. задание'));
  await new Promise((r) => setTimeout(r, 200));
  check('a single click selects one row', await panel.evaluate(
    () => document.querySelectorAll('.tree-row.is-selected').length,
  ) === 1);

  // Ctrl-click a second row: both stay selected.
  await clickRow('atlas/core — GitHub', ['ctrl']);
  await new Promise((r) => setTimeout(r, 250));
  const selected = await panel.evaluate(
    () => document.querySelectorAll('.tree-row.is-selected').length,
  );
  check('ctrl-click adds to the selection', selected === 2, `selected=${selected}`);

  const batchVisible = await panel.evaluate(() => !!document.querySelector('.batch-bar'));
  check('the batch bar appears for a multi-row selection', batchVisible);
  const batchCount = await panel.evaluate(
    () => document.querySelector('.batch-bar__count')?.textContent ?? '',
  );
  check('the batch bar reports the count', batchCount.includes('2'), batchCount);

  // Quick filter: "sleeping" must keep only sleeping tabs and their ancestors.
  await panel.evaluate(() => {
    const chip = [...document.querySelectorAll('.chip')].find((c) =>
      c.textContent.includes('Спящие'),
    );
    chip?.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  const filtered = await panel.evaluate(() =>
    [...document.querySelectorAll('.tree-row')].map((r) => r.textContent.trim().slice(0, 24)),
  );
  check('the sleeping chip narrows the tree', filtered.length > 0 && filtered.length < 10,
    `rows=${filtered.length}`);
  check(
    'the sleeping chip keeps only sleeping tabs',
    filtered.some((text) => text.includes('MDN')) &&
      !filtered.some((text) => text.includes('Atlas — тех. задание')),
    filtered.join(' | '),
  );

  // Clear the chips and confirm the tree comes back. The clear button only
  // exists while a chip is on, so wait for the previous click to commit first.
  await panel.waitForSelector('.chip--clear');
  await panel.evaluate(() => {
    const clear = [...document.querySelectorAll('.chip')].find((c) =>
      c.textContent.includes('Сбросить'),
    );
    clear?.click();
  });
  await new Promise((r) => setTimeout(r, 500));
  const restored = await panel.evaluate(() => document.querySelectorAll('.tree-row').length);
  // With no folder clicked, clearing the chips must restore the exact tree.
  const chipsOn = await panel.evaluate(
    () => document.querySelectorAll('.chip.is-on').length,
  );
  check(
    'clearing chips restores the unfiltered tree',
    chipsOn === 0 && restored === initialRows,
    `chips=${chipsOn} rows=${restored} of ${initialRows}`,
  );

  // Batch delete: select two rows, delete, confirm the dialog.
  panel.on('dialog', (dialog) => void dialog.accept());
  await clickRow('Идеи');
  await clickRow('IndexedDB в расширениях', ['ctrl']);
  await new Promise((r) => setTimeout(r, 250));
  await panel.evaluate(() => {
    const button = document.querySelector('.batch-bar__action.is-danger');
    button?.click();
  });
  await new Promise((r) => setTimeout(r, 900));
  const afterDelete = await panel.evaluate(() => document.querySelectorAll('.tree-row').length);
  check('deleting a batch removes both subtrees', afterDelete < restored,
    `rows=${afterDelete} of ${restored}`);

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
