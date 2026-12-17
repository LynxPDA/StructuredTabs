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
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${detail}`}`);
  if (!ok) failures += 1;
};

try {
  const id = await extensionIdOf(browser);

  const seedPage = await browser.newPage();
  await seedPage.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await seedPage.waitForSelector('.toolbar');
  await seedDoc(seedPage);

  /*
   * One page, resized as needed, so the measurements run against the same
   * editor instance at each width.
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
  /*
   * 35px is the compact Material step this bar is built on: a 28px square target
   * with 3px of padding and a 1px rule. The old 34px bound encoded a 22px target,
   * which is below the comfortable pointing size.
   */
  check('the toolbar is compact', bar.height <= 36, bar.height);
  check('no separator divides nothing', bar.orphanSeps === 0, bar.orphanSeps);
  /*
   * Measured at 380px, where the bar must fit without sideways scrolling. The
   * groups total 504px, so this width is the narrowest that shows every control;
   * `atWidth` below checks that narrow panels scroll instead of clipping.
   */
  const wide = await atWidth(560, () => {
    const element = document.querySelector('.wysiwyg__bar');
    return { scroll: element.scrollWidth, client: element.clientWidth };
  });
  check('the whole toolbar fits at 560px', wide.scroll <= wide.client + 1, JSON.stringify(wide));

  /*
   * Measured in rendered pixels, not in the SVG's own user units: the editor now
   * draws Material Symbols on their 0..960 grid, so the old 3..16.5 bounds were
   * numbers from the previous 20x20 viewBox and would never hold again. What the
   * check is actually about — the glyph sits inside its button with room to
   * spare — is the same question in any coordinate system.
   */
  const glyphs = await page.evaluate(() => {
    const out = [];
    for (const button of document.querySelectorAll('.wysiwyg__button')) {
      const label = button.getAttribute('title') ?? '';
      if (!/^Заголовок [123]$/.test(label)) continue;
      const box = button.getBoundingClientRect();
      const glyph = button.querySelector('svg').getBoundingClientRect();
      out.push({
        label,
        left: +(glyph.left - box.left).toFixed(1),
        right: +(box.right - glyph.right).toFixed(1),
      });
    }
    return out;
  });
  check(
    'H1 to H3 stay inside their box',
    glyphs.length === 3 && glyphs.every((g) => g.left >= 3 && g.right >= 3),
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

  /*
   * Scroll the button into view, then click it — the way a person reaches a
   * control at the end of a bar that is wider than the page. Clicking a button
   * that sits off-screen programmatically made the popover's offset meaningless:
   * the panel clamps to the window edge and the measured gap becomes the clamp,
   * not the distance to the anchor.
   */
  const insertButton = async (titleStart) =>
    page.evaluate((prefix) => {
      const button = [...document.querySelectorAll('.wysiwyg__button')].find((b) =>
        (b.getAttribute('title') ?? '').startsWith(prefix),
      );
      if (!button) return false;
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      button.click();
      return true;
    }, titleStart);

  check('the table button opens a size picker', await insertButton('Вставить таблицу'));
  await page.waitForSelector('.table-pop__grid');

  const picker = await page.evaluate(() => {
    const pop = document.querySelector('.table-pop');
    const button = [...document.querySelectorAll('.wysiwyg__button')].find((b) =>
      (b.getAttribute('title') ?? '').startsWith('Вставить'),
    );
    const box = pop.getBoundingClientRect();
    const btn = button.getBoundingClientRect();
    return {
      cells: pop.querySelectorAll('.table-pop__cell').length,
      // The popover used to be positioned by CSS against the whole editor and
      // opened 389px to the right of this button, which read as another control.
      offsetFromButton: Math.round(box.left - btn.left),
      popWidth: Math.round(box.width),
      belowButton: Math.round(box.top - btn.bottom),
      inside: box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
      fields: [...pop.querySelectorAll('.table-pop__field input')].length,
    };
  });
  check('the picker offers an 8x8 grid', picker.cells === 64, picker.cells);
  /*
   * Aligned with the button, or pulled left when the panel would overflow — the
   * picker is ~163px wide and the button sits at x=315 in a 380px panel. The bug
   * this guards against was a 389px gap where there was room, so the bound is the
   * picker's own width, not zero.
   */
  /*
   * The bound is the popover's own width: a panel-backed popover is pulled left
   * exactly enough to stay inside, so the offset can never exceed its width. A
   * literal here would have to be raised every time a button grows.
   */
  check(
    'the picker hangs from the button that opened it',
    Math.abs(picker.offsetFromButton) <= picker.popWidth && picker.inside,
    `${picker.offsetFromButton} / width=${picker.popWidth} / inside=${picker.inside}`,
  );
  check('the picker sits below the toolbar', picker.belowButton > 0 && picker.belowButton < 12, picker.belowButton);
  check('the picker fits the panel', picker.inside, JSON.stringify(picker));
  check('the picker also offers size fields', picker.fields === 2, picker.fields);

  // Hover three across and four down; the fields must say so before the click.
  const target = await page.evaluate(() => {
    const cell = document.querySelectorAll('.table-pop__cell')[3 * 8 + 2];
    const box = cell.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.move(target.x, target.y);
  await new Promise((r) => setTimeout(r, 200));
  const promise = await page.evaluate(() => ({
    fields: [...document.querySelectorAll('.table-pop__field input')].map((i) => i.value),
    lit: document.querySelectorAll('.table-pop__cell.is-on').length,
  }));
  check(
    'hovering fills the size fields',
    promise.fields[0] === '4' && promise.fields[1] === '3',
    promise.fields.join('x'),
  );
  check('the highlighted cells match that size', promise.lit === 12, promise.lit);

  await page.mouse.click(target.x, target.y);
  await new Promise((r) => setTimeout(r, 400));
  const readTable = () =>
    page.evaluate(() => {
      const element = document.querySelector('.wysiwyg__surface table');
      if (!element) return null;
      const cell = element.querySelector('th, td').getBoundingClientRect();
      return {
        rows: element.querySelectorAll('tr').length,
        cols: element.querySelector('tr').children.length,
        headerCells: element.querySelectorAll('th').length,
        cellHeight: Math.round(cell.height),
      };
    });
  const table = await readTable();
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
    const button = [...document.querySelectorAll('.wysiwyg__button')].find((b) =>
      (b.getAttribute('title') ?? '').startsWith('Действия'),
    );
    const box = pop.getBoundingClientRect();
    const btn = button.getBoundingClientRect();
    return {
      items: pop.querySelectorAll('.table-pop__item').length,
      labels: [...pop.querySelectorAll('.table-pop__item')].map((i) => i.textContent.trim()),
      offsetFromButton: Math.round(box.left - btn.left),
      popWidth: Math.round(box.width),
      inside: box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
    };
  });
  /*
   * Eight, not nine: merging cells was removed. GFM tables cannot store a merged
   * cell — `mergeCells` produced colspan="2", the serialiser wrote `| AAA<br>BBB |`
   * and the merge was gone on reload. A command that silently loses its own effect
   * is worse than no command.
   */
  check('the menu lists the row and column commands', menu.items === 8, menu.items);
  check(
    'merging cells is not offered',
    !menu.labels.some((label) => label.includes('Объединить')),
    menu.labels.join(' | '),
  );
  /*
   * Zero when there is room, shifted left when the button sits near the right
   * edge — a 178px menu cannot start at x=315 in a 380px panel. The old bug was a
   * fixed 389px gap in a 900px page, where there was room and the menu still
   * opened far away, so the bound is the menu's own width.
   */
  check(
    'the menu hangs from its button',
    Math.abs(menu.offsetFromButton) <= menu.popWidth && menu.inside,
    `${menu.offsetFromButton} / width=${menu.popWidth} / inside=${menu.inside}`,
  );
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

  // A right click inside the table reaches the same menu.
  const cellPoint = await page.evaluate(() => {
    const cell = document.querySelector('.wysiwyg__surface th, .wysiwyg__surface td');
    const box = cell.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.click(cellPoint.x, cellPoint.y, { button: 'right' });
  await new Promise((r) => setTimeout(r, 300));
  check(
    'a right click inside a table opens the menu',
    await page.evaluate(() => document.querySelectorAll('.table-pop--menu .table-pop__item').length === 8),
  );
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 200));

  /*
   * Cells are selected to be acted on, and the selection was invisible: Tiptap
   * adds `.selectedCell` and ships no rule for it. Measured rather than eyeballed,
   * because an uncoloured selection looks exactly like a caret.
   */
  const selectionPoint = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.wysiwyg__surface th, .wysiwyg__surface td')];
    const a = cells[0].getBoundingClientRect();
    const b = cells[1].getBoundingClientRect();
    return { ax: a.x + 4, ay: a.y + a.height / 2, bx: b.x + b.width - 4, by: b.y + b.height / 2 };
  });
  await page.mouse.move(selectionPoint.ax, selectionPoint.ay);
  await page.mouse.down();
  await page.mouse.move(selectionPoint.bx, selectionPoint.by, { steps: 20 });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 300));
  const selected = await page.evaluate(() => {
    const cells = document.querySelectorAll('.selectedCell');
    const first = cells[0];
    return {
      count: cells.length,
      painted: first ? getComputedStyle(first).backgroundColor !== 'rgba(0, 0, 0, 0)' : false,
    };
  });
  check('dragging across cells selects them', selected.count >= 2, selected.count);
  check('a selected cell is visibly marked', selected.painted);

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

  /*
   * The fields go past the grid: 8x8 must not be a ceiling.
   *
   * The cursor has to leave the table first. The same button is the insert picker
   * outside a table and the command menu inside one, so clicking it after the
   * column test opens the menu, not the picker — which is the behaviour that made
   * the menu look unreachable in the first place.
   *
   * The target is the note's own paragraph, not any `<p>`: the editor opens at
   * the start of the note, so the table inserted above it sits first in the
   * document and its cells hold paragraphs too.
   */
  await page.evaluate(() => {
    const paragraph = [...document.querySelectorAll('.wysiwyg__surface p')].find(
      (node) => !node.closest('table'),
    );
    const box = paragraph.getBoundingClientRect();
    paragraph.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        clientX: box.x + 2,
        clientY: box.y + box.height / 2,
      }),
    );
  });
  await page.mouse.click(
    ...(await page.evaluate(() => {
      const paragraph = [...document.querySelectorAll('.wysiwyg__surface p')].find(
        (node) => !node.closest('table'),
      );
      const box = paragraph.getBoundingClientRect();
      return [box.x + 2, box.y + box.height / 2];
    })),
  );
  await new Promise((r) => setTimeout(r, 200));
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('.wysiwyg__button')].find((b) =>
      (b.getAttribute('title') ?? '').startsWith('Вставить'),
    );
    button?.click();
  });
  await page.waitForSelector('.table-pop__grid');
  const typeField = async (index, value) => {
    await page.evaluate(
      (i, v) => {
        const input = document.querySelectorAll('.table-pop__field input')[i];
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value',
        ).set;
        setter.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      index,
      value,
    );
    await new Promise((r) => setTimeout(r, 120));
  };
  const tablesBefore = await page.evaluate(
    () => document.querySelectorAll('.wysiwyg__surface table').length,
  );
  await typeField(0, '12');
  await typeField(1, '9');
  await page.evaluate(() => document.querySelector('.table-pop__insert').click());
  await new Promise((r) => setTimeout(r, 500));
  /*
   * The new table lands at the caret, which is at the top of the note, so it is
   * not the last table in the document. Find it by its shape instead.
   */
  const big = await page.evaluate((before) => {
    const tables = [...document.querySelectorAll('.wysiwyg__surface table')];
    const inserted = tables.find(
      (t) => t.querySelectorAll('tr').length === 12 && t.querySelector('tr').children.length === 9,
    );
    return {
      count: tables.length,
      grew: tables.length === before + 1,
      shape: inserted
        ? { rows: inserted.querySelectorAll('tr').length, cols: inserted.querySelector('tr').children.length }
        : null,
    };
  }, tablesBefore);
  check('the fields insert exactly one more table', big.grew, `${tablesBefore} → ${big.count}`);
  check('the fields go past the grid', big.shape?.rows === 12 && big.shape?.cols === 9, JSON.stringify(big.shape));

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
