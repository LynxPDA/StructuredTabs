/**
 * End-to-end check: the note editor's chrome and its tables.
 *
 * Three things broke in real use and are checked here as measurements rather
 * than as impressions: the toolbar wrapped into a second row and left a
 * separator dividing nothing, the page title carried a suffix, and a table could
 * not be sized, extended or trimmed.
 *
 *   npm run build:chrome && node scripts/e2e-notes-ui.mjs
 */
import path from 'node:path';
import puppeteer from 'puppeteer';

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

/** One document node, so the editor page has something to open. */
const seedDoc = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('structuredtabs');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['meta', 'workspaces', 'docs', 'nodes'], 'readwrite');
          const now = Date.now();
          tx.objectStore('meta').put({ key: 'settings', value: { activeWorkspaceId: 'ws-note' } });
          tx.objectStore('workspaces').put({
            id: 'ws-note',
            name: 'Notes',
            order: 'a0',
            createdAt: now,
            updatedAt: now,
          });
          tx.objectStore('docs').put({
            id: 'doc-note',
            workspaceId: 'ws-note',
            title: 'Заметка.md',
            content: 'x\n',
            createdAt: now,
            updatedAt: now,
          });
          tx.objectStore('nodes').put({
            id: 'node-note',
            workspaceId: 'ws-note',
            parentId: null,
            type: 'doc',
            docId: 'doc-note',
            order: 'a0',
            title: 'Заметка.md',
            collapsed: false,
            createdAt: now,
            updatedAt: now,
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );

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
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  const id = await extensionIdOf(browser);

  const seedPage = await browser.newPage();
  await seedPage.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await seedPage.waitForSelector('.toolbar');
  await seedDoc(seedPage);

  /*
   * One page, resized as needed. Opening a note page for each width looked
   * tidier and broke: the background closes note pages the user has left, so the
   * first page was shut underneath the test the moment a second one appeared.
   */
  const page = await browser.newPage();
  await page.setViewport({ width: 380, height: 760 });
  await page.goto(`chrome-extension://${id}/editor.html?docId=doc-note`, {
    waitUntil: 'networkidle2',
  });
  await page.waitForSelector('.wysiwyg__bar');
  await new Promise((r) => setTimeout(r, 500));

  const atWidth = async (width, read) => {
    await page.setViewport({ width, height: 760 });
    await new Promise((r) => setTimeout(r, 300));
    const value = await page.evaluate(read);
    await page.setViewport({ width: 380, height: 760 });
    await new Promise((r) => setTimeout(r, 200));
    return value;
  };

  const title = await page.title();
  /*
   * Exactly the note's name. The suffix was harmless-looking and pushed the part
   * that differs off the end of a narrow tab, so this compares the whole string
   * rather than a prefix.
   */
  check('the page title is just the note name', title === 'Заметка.md', title);

  const bar = await page.evaluate(() => {
    const element = document.querySelector('.wysiwyg__bar');
    const box = element.getBoundingClientRect();
    const buttons = [...element.querySelectorAll('.wysiwyg__button')];
    const seps = [...element.querySelectorAll('.wysiwyg__sep')];
    /*
     * Compare vertical centres, not tops: the separator is 18px tall inside a
     * 22px button row, so its top sits 2px lower than the button's and a top-to-top
     * comparison reports two lines where there is one.
     */
    const centre = (node) => {
      const box = node.getBoundingClientRect();
      return Math.round(box.y + box.height / 2);
    };
    const rows = new Set(buttons.map(centre));
    const sepRows = new Set(seps.map(centre));
    return {
      height: Math.round(box.height),
      rows: rows.size,
      sepRows: sepRows.size,
      buttons: buttons.length,
      seps: seps.length,
      /*
       * A separator is only meaningful if a button shares its line *and* sits on
       * both sides of it. One alone at the start of a line divides nothing, which
       * is what the wrapped bar produced.
       */
      orphanSeps: seps.filter((sep) => {
        const x = sep.getBoundingClientRect().x;
        const y = centre(sep);
        const onLine = buttons.filter((b) => centre(b) === y);
        const before = onLine.some((b) => b.getBoundingClientRect().right <= x);
        const after = onLine.some((b) => b.getBoundingClientRect().left >= x);
        return !(before && after);
      }).length,
      overflow: element.scrollWidth > element.clientWidth + 1,
    };
  });
  check('the toolbar is a single row', bar.rows === 1 && bar.sepRows === 1, JSON.stringify(bar));
  check('the toolbar is compact', bar.height <= 34, bar.height);
  check('no separator divides nothing', bar.orphanSeps === 0, bar.orphanSeps);
  check('the whole toolbar fits at panel width', !bar.overflow, bar.overflow);

  const glyphs = await page.evaluate(() => {
    const out = [];
    for (const button of document.querySelectorAll('.wysiwyg__button')) {
      const label = button.getAttribute('title') ?? '';
      if (!/^Заголовок [123]$/.test(label)) continue;
      const box = button.querySelector('path').getBBox();
      out.push({
        label,
        left: +box.x.toFixed(1),
        right: +(box.x + box.width).toFixed(1),
      });
    }
    return out;
  });
  check(
    'H1 to H3 stay inside their box',
    glyphs.length === 3 && glyphs.every((g) => g.right <= 16.5 && g.left >= 3),
    JSON.stringify(glyphs),
  );

  // Narrow: the bar scrolls instead of growing a second row.
  const narrowBar = await atWidth(280, () => {
    const element = document.querySelector('.wysiwyg__bar');
    return {
      rows: new Set(
        [...element.querySelectorAll('.wysiwyg__button')].map((b) =>
          Math.round(b.getBoundingClientRect().y),
        ),
      ).size,
      overflow: element.scrollWidth > element.clientWidth + 1,
    };
  });
  check('at 280px the bar still has one row', narrowBar.rows === 1, JSON.stringify(narrowBar));
  check('at 280px the bar scrolls', narrowBar.overflow, narrowBar.overflow);

  const wideBar = await atWidth(1200, () => {
    const element = document.querySelector('.wysiwyg__bar');
    return {
      overflow: element.scrollWidth > element.clientWidth + 1,
      height: Math.round(element.getBoundingClientRect().height),
    };
  });
  check('at 1200px nothing scrolls', !wideBar.overflow);

  // ---- Tables ----

  const insertButton = async (titleStart) =>
    page.evaluate((prefix) => {
      const button = [...document.querySelectorAll('.wysiwyg__button')].find((b) =>
        (b.getAttribute('title') ?? '').startsWith(prefix),
      );
      button?.click();
      return Boolean(button);
    }, titleStart);

  check('the table button opens a size picker', await insertButton('Вставить таблицу'));
  await page.waitForSelector('.table-pop__grid');

  const picker = await page.evaluate(() => {
    const pop = document.querySelector('.table-pop');
    const box = pop.getBoundingClientRect();
    return {
      cells: pop.querySelectorAll('.table-pop__cell').length,
      width: Math.round(box.width),
      right: Math.round(box.right),
      viewWidth: window.innerWidth,
      inside: box.left >= 0 && box.right <= window.innerWidth,
    };
  });
  check('the picker offers a 6x6 grid', picker.cells === 36, picker.cells);
  check('the picker fits the panel', picker.inside, JSON.stringify(picker));

  // Hover three across and four down; the label must say so before the click.
  const target = await page.evaluate(() => {
    const cell = document.querySelectorAll('.table-pop__cell')[3 * 6 + 2];
    const box = cell.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.move(target.x, target.y);
  await new Promise((r) => setTimeout(r, 200));
  const promise = await page.evaluate(() => ({
    label: document.querySelector('.table-pop__size')?.textContent ?? '',
    lit: document.querySelectorAll('.table-pop__cell.is-on').length,
  }));
  check('hovering shows the size that will be inserted', promise.label === '4 на 3', promise.label);
  check('the highlighted cells match that size', promise.lit === 12, promise.lit);

  await page.mouse.click(target.x, target.y);
  await new Promise((r) => setTimeout(r, 400));
  const table = await page.evaluate(() => {
    const element = document.querySelector('.wysiwyg__surface table');
    if (!element) return null;
    const cell = element.querySelector('th, td').getBoundingClientRect();
    return {
      rows: element.querySelectorAll('tr').length,
      cols: element.querySelectorAll('tr th, tr td').length / element.querySelectorAll('tr').length,
      headerCells: element.querySelectorAll('th').length,
      cellHeight: Math.round(cell.height),
    };
  });
  check('the picked size is the inserted size', table?.rows === 4 && table?.cols === 3, JSON.stringify(table));
  check('the header row is there', (table?.headerCells ?? 0) === 3, table?.headerCells);
  /*
   * 45px was the old cell height: a paragraph inside the cell kept its 0.5em
   * margin, so an empty cell was twice as tall as its text needed.
   */
  check('a cell is not padded by a paragraph margin', (table?.cellHeight ?? 99) <= 32, table?.cellHeight);

  // The same button now offers the row and column commands.
  check('inside a table the button offers commands', await insertButton('Действия с таблицей'));
  await page.waitForSelector('.table-pop--menu');
  const menu = await page.evaluate(() => {
    const pop = document.querySelector('.table-pop--menu');
    const box = pop.getBoundingClientRect();
    return {
      items: pop.querySelectorAll('.table-pop__item').length,
      inside: box.left >= 0 && box.right <= window.innerWidth,
    };
  });
  check('the menu lists every row and column command', menu.items === 9, menu.items);
  check('the menu fits the panel', menu.inside);

  const rowsBefore = await page.evaluate(
    () => document.querySelectorAll('.wysiwyg__surface table tr').length,
  );
  await page.evaluate(() => {
    const item = [...document.querySelectorAll('.table-pop__item')].find((i) =>
      (i.textContent ?? '').includes('ниже'),
    );
    item?.click();
  });
  await new Promise((r) => setTimeout(r, 300));
  const rowsAfter = await page.evaluate(
    () => document.querySelectorAll('.wysiwyg__surface table tr').length,
  );
  check('adding a row adds exactly one', rowsAfter === rowsBefore + 1, `${rowsBefore} → ${rowsAfter}`);

  const colsBefore = await page.evaluate(
    () => document.querySelector('.wysiwyg__surface table tr').children.length,
  );
  await insertButton('Действия с таблицей');
  await page.waitForSelector('.table-pop--menu');
  await page.evaluate(() => {
    const item = [...document.querySelectorAll('.table-pop__item')].find((i) =>
      (i.textContent ?? '').includes('справа'),
    );
    item?.click();
  });
  await new Promise((r) => setTimeout(r, 300));
  const colsAfter = await page.evaluate(
    () => document.querySelector('.wysiwyg__surface table tr').children.length,
  );
  check(
    'adding a column adds exactly one',
    colsAfter === colsBefore + 1,
    `${colsBefore} → ${colsAfter}`,
  );

  // The table must survive the round trip to markdown, which is what is stored.
  const markdown = await page.evaluate(async () => {
    const open = () =>
      new Promise((resolve) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => resolve(request.result);
      });
    const db = await open();
    const row = await new Promise((resolve) => {
      const get = db.transaction('docs').objectStore('docs').get('doc-note');
      get.onsuccess = () => resolve(get.result);
    });
    db.close();
    return row?.content ?? '';
  });
  check(
    'the table is stored as markdown',
    /\|\s*---/.test(markdown) && markdown.split('\n').filter((l) => l.includes('|')).length >= 5,
    markdown.split('\n').length,
  );

  await page.close();
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
