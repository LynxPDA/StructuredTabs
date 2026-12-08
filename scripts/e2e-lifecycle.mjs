/**
 * The tab lifecycle as the tree now understands it.
 *
 * The rules under test: a pinned row is a bookmark and survives its tab
 * closing, an unpinned row disappears with it, and deleting from the structure
 * always closes the tab. These are the places where "the tree and the browser
 * disagree" bugs used to live.
 */
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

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

/** Reads the rows of one node straight out of IndexedDB. */
const readNode = (panel, id) =>
  panel.evaluate(
    (nodeId) =>
      new Promise((resolve) => {
        const open = indexedDB.open('structuredtabs');
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('nodes').objectStore('nodes').get(nodeId);
          tx.onsuccess = () => {
            db.close();
            resolve(tx.result ?? null);
          };
        };
      }),
    id,
  );

const rowTitles = (panel) =>
  panel.evaluate(() =>
    [...document.querySelectorAll('.tree-row')].map((r) => r.textContent.trim().slice(0, 30)),
  );

/** Clicks the single lock glyph that both shows and toggles the pin. */
const clickLock = async (panel, rowText) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const clicked = await panel.evaluate((text) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes(text),
      );
      const button = row?.querySelector('.row-lock');
      if (!button) return false;
      button.click();
      return true;
    }, rowText);
    if (clicked) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

/** Hovers a row so its action buttons mount, then clicks one by title. */
const clickRowAction = async (panel, rowText, title) => {
  const point = await panel.evaluate((text) => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => r.textContent.includes(text));
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return { x: box.x + 60, y: box.y + box.height / 2 };
  }, rowText);
  if (!point) return false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await panel.mouse.move(point.x - 20, point.y + 30);
    await panel.mouse.move(point.x, point.y);
    await new Promise((r) => setTimeout(r, 150));
    const clicked = await panel.evaluate(
      ({ text, wanted }) => {
        const row = [...document.querySelectorAll('.tree-row')].find((r) =>
          r.textContent.includes(text),
        );
        const button = [...(row?.querySelectorAll('.row-actions button') ?? [])].find(
          (b) => b.title === wanted,
        );
        if (!button) return false;
        button.click();
        return true;
      },
      { text: rowText, wanted: title },
    );
    if (clicked) return true;
  }
  return false;
};

/**
 * Clicks an action on a row found by node id.
 *
 * Used where the row's title is expected to change under the test: a title that
 * follows its tab is the behaviour being checked elsewhere, so it cannot also be
 * the handle used to find the row.
 */
const clickRowActionById = async (panel, nodeId, title) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const point = await panel.evaluate((id) => {
      const row = document.querySelector(`[data-node-id="${id}"]`);
      if (!row) return null;
      const box = row.getBoundingClientRect();
      return { x: box.x + 60, y: box.y + box.height / 2 };
    }, nodeId);
    if (point) {
      await panel.mouse.move(point.x - 20, point.y + 30);
      await panel.mouse.move(point.x, point.y);
    }
    await new Promise((r) => setTimeout(r, 150));
    const clicked = await panel.evaluate(
      ({ id, wanted }) => {
        const row = document.querySelector(`[data-node-id="${id}"]`);
        const button = [...(row?.querySelectorAll('.row-actions button') ?? [])].find(
          (b) => b.title === wanted,
        );
        if (!button) return false;
        button.click();
        return true;
      },
      { id: nodeId, wanted: title },
    );
    if (clicked) return true;
  }
  return false;
};

try {
  let id;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) {
      id = match[1];
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760 });
  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar');
  await seed(panel);
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  // Opacity is animated, and a headless page does not always advance the
  // animation clock, so a mid-transition read is not evidence of anything.
  // Transitions are disabled here and every visibility check measures the
  // settled value the user ends up seeing.
  await panel.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { transition: none !important; }';
    document.head.appendChild(style);
  });
  await new Promise((r) => setTimeout(r, 700));

  // A seeded tab is a saved row; opening it creates the browser tab.
  await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 1200));
  const opened = await readNode(panel, 'n-mdn');
  check('clicking a closed row reopens it', opened?.tabState === 'active', opened?.tabState);

  // Pinning makes the row outlive its tab. One glyph carries the state and the
  // toggle, so there must never be a second lock sitting next to it.
  const lockCount = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    return row?.querySelectorAll('.row-lock').length ?? -1;
  });
  check('a tab row has exactly one lock glyph', lockCount === 1, `locks=${lockCount}`);
  const pinned = await clickLock(panel, 'MDN');
  check('the lock glyph pins the row', pinned);
  await new Promise((r) => setTimeout(r, 500));
  check('the pin is stored', (await readNode(panel, 'n-mdn'))?.lockUrl === true);
  const pinnedGlyph = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    const lock = row?.querySelector('.row-lock');
    return {
      count: row?.querySelectorAll('.row-lock').length ?? -1,
      locked: lock?.classList.contains('is-locked') === true,
      title: lock?.title ?? '',
      // A pinned row must show the glyph without waiting for a hover.
      opacity: lock ? getComputedStyle(lock).opacity : '0',
    };
  });
  check(
    'a pinned row still has one lock and shows it',
    pinnedGlyph.count === 1 && pinnedGlyph.locked && pinnedGlyph.opacity === '1',
    JSON.stringify(pinnedGlyph),
  );
  check(
    'the lock tooltip offers to unpin',
    pinnedGlyph.title.includes('открепить'),
    pinnedGlyph.title,
  );

  // Clicking the same glyph again must unpin and hide it again.
  await clickLock(panel, 'MDN');
  await new Promise((r) => setTimeout(r, 600));
  const unpinned = await readNode(panel, 'n-mdn');
  check('the same glyph unpins the row', unpinned?.lockUrl !== true);
  // Pin it back: the rest of the suite needs a bookmark.
  await clickLock(panel, 'MDN');
  await new Promise((r) => setTimeout(r, 600));
  check('pinning is repeatable', (await readNode(panel, 'n-mdn'))?.lockUrl === true);

  const closed = await clickRowAction(panel, 'MDN', 'Закрыть вкладку');
  check('an open row offers a close action', closed);
  await new Promise((r) => setTimeout(r, 800));
  const afterClose = await readNode(panel, 'n-mdn');
  check('a pinned row survives closing its tab', afterClose != null, afterClose?.tabState);
  check('the closed row is marked saved', afterClose?.tabState === 'saved');

  // Reopening a closed pinned row must work: this is the reported bug.
  await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 1200));
  const reopened = await readNode(panel, 'n-mdn');
  check('a grey pinned row reopens on click', reopened?.tabState === 'active', reopened?.tabState);

  // An unpinned row is a live tab only: closing it removes the row.
  // `data:` keeps the check offline and avoids the browser replacing a
  // failed navigation with an error page.
  await panel.evaluate(() => {
    const open = indexedDB.open('structuredtabs');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('nodes', 'readwrite');
      tx.objectStore('nodes').put({
        id: 'n-loose',
        workspaceId: 'ws-demo',
        parentId: null,
        type: 'tab',
        order: 'a9',
        title: 'Временная вкладка',
        url: 'data:text/html,loose',
        collapsed: false,
        tabState: 'saved',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => db.close();
    };
  });
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 700));

  const loosePoint = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Временная вкладка'),
    );
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return { x: box.x + 60, y: box.y + box.height / 2 };
  });
  if (loosePoint) await panel.mouse.click(loosePoint.x, loosePoint.y);
  await new Promise((r) => setTimeout(r, 1200));
  check(
    'the unpinned tab was opened by the click',
    (await readNode(panel, 'n-loose'))?.tabState === 'active',
  );
  /*
   * The row is found by id, not by its text.
   *
   * Its title follows the tab now, so opening `data:text/html,loose` renamed the
   * row to the URL — a heading that tracks the tab is the point, and the old
   * title is simply gone by the time the row is closed.
   */
  const didClose = await clickRowActionById(panel, 'n-loose', 'Закрыть вкладку');
  check('the close action is reachable on an unpinned row', didClose);
  await new Promise((r) => setTimeout(r, 800));
  const loose = await readNode(panel, 'n-loose');
  check(
    'closing an unpinned row drops it from the tree',
    loose === null,
    JSON.stringify(loose && { tabState: loose.tabState, lockUrl: loose.lockUrl }),
  );
  check(
    'the dropped row is gone from the panel',
    !(await rowTitles(panel)).some((text) => text.includes('Временная вкладка')),
  );

  // Deleting from the structure still removes a pinned row for good.
  await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('MDN'),
    );
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 900));
  await clickRowAction(panel, 'MDN', 'Удалить из структуры');
  await panel.waitForSelector('.modal', { timeout: 5000 });
  await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.modal__actions .props-action')].find((b) =>
      b.textContent.includes('Удалить'),
    );
    button?.click();
  });
  await new Promise((r) => setTimeout(r, 900));
  check('deleting a pinned row removes it outright', (await readNode(panel, 'n-mdn')) === null);

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
