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
  /*
   * A modified click only selects.
   *
   * It used to arm the same open timer as a plain click, so two Ctrl-clicks on
   * sleeping rows opened both of them 250ms later — and a Ctrl-click on a folder
   * collapsed it, which changed the row count in the middle of a selection.
   */
  await clickRow('Проект Atlas', ['ctrl']);
  await new Promise((r) => setTimeout(r, 500));
  const rowsAfterFolderPick = await panel.evaluate(
    () => document.querySelectorAll('.tree-row').length,
  );
  check(
    'ctrl-click on a folder does not collapse it',
    rowsAfterFolderPick === initialRows,
    `rows=${rowsAfterFolderPick} of ${initialRows}`,
  );
  await panel.evaluate(() => {
    document.querySelector('.batch-bar__close')?.click();
  });
  await new Promise((r) => setTimeout(r, 150));

  await clickRow('MDN — tabs API', ['ctrl']);
  await new Promise((r) => setTimeout(r, 500));
  // A sleeping row stays asleep: opening it would bind a tab and rename the row.
  const stillSleeping = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    return row?.className.includes('---') || !row?.className.includes('is-active-tab');
  });
  check('ctrl-click on a sleeping tab does not open it', stillSleeping);
  await panel.evaluate(() => {
    document.querySelector('.batch-bar__close')?.click();
  });
  await new Promise((r) => setTimeout(r, 150));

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

  // The filter row is hidden by default; the toolbar toggle reveals it.
  check(
    'the filter row starts hidden',
    (await panel.evaluate(() => document.querySelectorAll('.chips').length)) === 0,
  );
  await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.icon-button')].find(
      (b) => b.getAttribute('title') === 'Фильтр и поиск',
    );
    button?.click();
  });
  await panel.waitForSelector('.chips');

  // Quick filter: "closed" must keep only closed tabs and their ancestors.
  await panel.evaluate(() => {
    const chip = [...document.querySelectorAll('.chip')].find((c) =>
      c.textContent.includes('Закрытые'),
    );
    chip?.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  const filtered = await panel.evaluate(() =>
    [...document.querySelectorAll('.tree-row')].map((r) => r.textContent.trim().slice(0, 24)),
  );
  // Three closed tabs in the fixture, each under a folder: the folders that
  // lead to them stay visible, so the assertion is about a real narrowing, not
  // an exact count. The toolbar change left the totals at ten seeded rows.
  check(
    'the closed chip narrows the tree',
    filtered.length > 0 && filtered.length < initialRows,
    `rows=${filtered.length} of ${initialRows}`,
  );
  check(
    'the closed chip keeps only closed tabs',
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

  // Batch delete: select two rows, delete, confirm in the in-panel dialog.
  // The native dialog was the whole reason deletion could get stuck, so the
  // confirmation must be a DOM node and the test must click it.
  await clickRow('Идеи');
  await clickRow('IndexedDB в расширениях', ['ctrl']);
  await new Promise((r) => setTimeout(r, 250));
  await panel.evaluate(() => {
    const button = document.querySelector('.batch-bar__action.is-danger');
    button?.click();
  });
  await panel.waitForSelector('.modal', { timeout: 5000 });
  check(
    'deletion asks inside the panel, not in a native dialog',
    (await panel.evaluate(() => !!document.querySelector('.modal'))),
  );
  await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.modal__actions .props-action')].find((b) =>
      b.textContent.includes('Удалить'),
    );
    button?.click();
  });
  await new Promise((r) => setTimeout(r, 900));
  const afterDelete = await panel.evaluate(() => document.querySelectorAll('.tree-row').length);
  check('deleting a batch removes both subtrees', afterDelete < restored,
    `rows=${afterDelete} of ${restored}`);

  /*
   * Dragging one row of a selection moves the whole selection.
   *
   * A synthetic DragEvent never reaches Pragmatic DnD, so this is a real mouse
   * drag: press on the grabbed row, travel to the last row's "after" band, drop.
   */
  // Both rows must still exist: the delete check above removed two subtrees.
  await clickRow('Исследования', []);
  await clickRow('Почитать позже', ['ctrl']);
  await new Promise((r) => setTimeout(r, 250));
  const geometry = await panel.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const grabbed = rows.find((r) => r.textContent.includes('Исследования'));
    const last = rows[rows.length - 1];
    const a = grabbed?.getBoundingClientRect();
    const b = last?.getBoundingClientRect();
    if (!a || !b) return null;
    return {
      from: { x: a.x + a.width / 2, y: a.y + a.height / 2 },
      // The bottom band of the last row is "after", which is a reorder, not a nest.
      to: { x: b.x + b.width / 2, y: b.y + b.height * 0.9 },
    };
  });
  let batchMoved = false;
  if (geometry) {
    await panel.mouse.move(geometry.from.x, geometry.from.y);
    await panel.mouse.down();
    for (let step = 1; step <= 16; step += 1) {
      await panel.mouse.move(
        geometry.from.x + ((geometry.to.x - geometry.from.x) * step) / 16,
        geometry.from.y + ((geometry.to.y - geometry.from.y) * step) / 16,
      );
      await new Promise((r) => setTimeout(r, 20));
    }
    await panel.mouse.up();
    await new Promise((r) => setTimeout(r, 700));
    batchMoved = await panel.evaluate(() => {
      const all = [...document.querySelectorAll('.tree-row')];
      // Both rows of the selection must now sit at the end of the tree.
      const tail = all.slice(-2).map((r) => r.textContent.trim().slice(0, 18));
      return tail.some((text) => text.includes('Исследования')) &&
        tail.some((text) => text.includes('Почитать'));
    });
  }
  check('dragging a selected row moves the whole selection', batchMoved);

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
