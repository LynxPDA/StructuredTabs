/**
 * End-to-end check: the date picker in the properties card.
 *
 * The text field is the primary way to set a date and is checked here too, but
 * most of this file is about the month grid: it is an overlay inside two nested
 * scroll containers, and both of them used to clip it.
 *
 *   npm run build:chrome && node scripts/e2e-calendar.mjs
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

/** Writes one tab node and makes its workspace active. */
const seedNode = (page, extraNodes = 0) =>
  page.evaluate(
    ({ pad }) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('structuredtabs');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['meta', 'workspaces', 'nodes'], 'readwrite');
          const now = Date.now();
          tx.objectStore('meta').put({ key: 'settings', value: { activeWorkspaceId: 'ws-cal' } });
          tx.objectStore('workspaces').put({
            id: 'ws-cal',
            name: 'Cal',
            order: 'a0',
            createdAt: now,
            updatedAt: now,
          });
          tx.objectStore('nodes').put({
            id: 'n-cal',
            workspaceId: 'ws-cal',
            parentId: null,
            type: 'tab',
            order: 'a0',
            title: 'Задача',
            url: 'https://cal.example/',
            collapsed: false,
            tabState: 'saved',
            createdAt: now,
            updatedAt: now,
          });
          for (let index = 0; index < pad; index += 1) {
            tx.objectStore('nodes').put({
              id: `n-pad-${index}`,
              workspaceId: 'ws-cal',
              parentId: null,
              type: 'tab',
              order: `b${String(index).padStart(3, '0')}`,
              title: `Pad ${index}`,
              url: `https://p${index}.example/`,
              collapsed: false,
              tabState: 'saved',
              createdAt: now,
              updatedAt: now,
            });
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    { pad: extraNodes },
  );

const readNode = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('structuredtabs');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction('nodes').objectStore('nodes').get('n-cal');
          get.onsuccess = () => {
            request.result.close();
            resolve({ startDate: get.result?.startDate, dueDate: get.result?.dueDate });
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
  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760 });
  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar');
  await seedNode(panel);
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 700));

  /** Hovers the row so its actions render, then opens the properties card. */
  const point = await panel.evaluate(() => {
    const row = document.querySelector('.tree-row');
    const box = row.getBoundingClientRect();
    return { x: box.x + 40, y: box.y + box.height / 2 };
  });
  await panel.mouse.move(point.x, point.y);
  await new Promise((r) => setTimeout(r, 300));
  const opened = await panel.evaluate(() => {
    const button = document.querySelector('[title="Свойства"]');
    button?.click();
    return Boolean(button);
  });
  await panel.waitForSelector('.props-drawer');
  check('the properties card opens', opened);

  const pickers = await panel.evaluate(
    () => document.querySelectorAll('.props-date__pick').length,
  );
  check('each date field has a picker button', pickers === 2, pickers);

  /** Opens the picker of the nth date field (0 is the start date). */
  const openPicker = async (index) => {
    await panel.evaluate((i) => document.querySelectorAll('.props-date__pick')[i].click(), index);
    await new Promise((r) => setTimeout(r, 250));
  };

  await openPicker(0);
  const grid = await panel.evaluate(() => {
    const calendar = document.querySelector('.calendar');
    if (!calendar) return null;
    const box = calendar.getBoundingClientRect();
    return {
      days: calendar.querySelectorAll('.calendar__day').length,
      outside: calendar.querySelectorAll('.calendar__day.is-outside').length,
      label: calendar.querySelector('.calendar__label')?.textContent ?? '',
      dows: [...calendar.querySelectorAll('.calendar__dow')].map((d) => d.textContent),
      width: Math.round(box.width),
      height: Math.round(box.height),
      left: Math.round(box.left),
      right: Math.round(box.right),
      top: Math.round(box.top),
      bottom: Math.round(box.bottom),
    };
  });
  check('clicking the picker opens a month grid', grid !== null);
  check('the grid is six weeks of seven days', grid?.days === 42, grid?.days);
  check('the month has days from its neighbours', (grid?.outside ?? 0) > 0, grid?.outside);
  check(
    'the week starts on Monday',
    grid?.dows[0] === 'Пн' && grid?.dows[6] === 'Вс',
    grid?.dows.join(' '),
  );

  /*
   * The card sits inside `.tree-row-wrap` and `.app__tree`, and both used to clip
   * this overlay. The check is on the rendered box, because that is what the user
   * sees: a grid cut at the card's edge still reports 42 days in the DOM.
   */
  const inside = await panel.evaluate(() => {
    const calendar = document.querySelector('.calendar');
    const box = calendar.getBoundingClientRect();
    const drawer = document.querySelector('.props-drawer').getBoundingClientRect();
    const tree = document.querySelector('.app__tree').getBoundingClientRect();
    return {
      belowDrawer: box.bottom > drawer.bottom,
      inViewport:
        box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight,
      inTree: box.left >= tree.left && box.right <= tree.right,
    };
  });
  check(
    'the grid is not clipped by the card',
    inside.belowDrawer,
    `belowDrawer=${inside.belowDrawer}`,
  );
  check('the grid stays inside the panel', inside.inViewport && inside.inTree, JSON.stringify(inside));

  // The label, the Today button and the Clear button have to be reachable.
  const footer = await panel.evaluate(() => {
    const buttons = [...document.querySelectorAll('.calendar__foot button')];
    return buttons.map((b) => b.textContent.trim());
  });
  check(
    'the Today and Clear buttons are rendered',
    footer.length === 2 && footer[0] === 'Сегодня',
    footer.join(' | '),
  );

  // Pick a day and confirm it lands in IndexedDB as the stored format.
  const picked = await panel.evaluate(() => {
    const cells = [...document.querySelectorAll('.calendar__day')].filter(
      (c) => !c.classList.contains('is-outside'),
    );
    const target = cells[14];
    const day = target.textContent;
    target.click();
    return day;
  });
  await new Promise((r) => setTimeout(r, 400));
  const stored = await readNode(panel);
  check(
    'a picked day is stored as YYYY-MM-DD',
    /^\d{4}-\d{2}-\d{2}$/.test(stored.startDate ?? '') && stored.startDate?.endsWith(`-${picked}`),
    `${picked} → ${stored.startDate}`,
  );
  check('the grid closes after a pick', (await panel.evaluate(() => !document.querySelector('.calendar'))));

  const shown = await panel.evaluate(
    () => document.querySelectorAll('.props-input--date')[0].value,
  );
  check(
    'the text field shows the day first',
    /^\d{2}\.\d{2}\.\d{4}$/.test(shown),
    shown,
  );

  // The second field is at the right edge; its grid used to run out of the panel.
  await openPicker(1);
  const second = await panel.evaluate(() => {
    const calendar = document.querySelector('.calendar');
    if (!calendar) return null;
    const box = calendar.getBoundingClientRect();
    return {
      right: Math.round(box.right),
      viewWidth: window.innerWidth,
      flipped: calendar.classList.contains('is-flipped-x'),
    };
  });
  check(
    'the second picker flips instead of leaving the panel',
    Boolean(second) && second.right <= second.viewWidth,
    JSON.stringify(second),
  );

  // Escape closes without writing anything.
  const beforeEscape = (await readNode(panel)).dueDate;
  await panel.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 200));
  check('Escape closes the grid', await panel.evaluate(() => !document.querySelector('.calendar')));
  check('Escape writes nothing', (await readNode(panel)).dueDate === beforeEscape);

  // "Today" writes today's date in the stored format.
  await openPicker(0);
  await panel.evaluate(() => {
    const today = [...document.querySelectorAll('.calendar__foot button')][0];
    today.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  const todayIso = new Date().toISOString().slice(0, 10);
  const afterToday = (await readNode(panel)).startDate;
  /*
   * `toISOString` is UTC and the picker is local, so an evening run in a zone
   * ahead of UTC can legitimately differ by a day. Compare against both.
   */
  const localToday = new Date();
  const localIso = `${localToday.getFullYear()}-${String(localToday.getMonth() + 1).padStart(2, '0')}-${String(localToday.getDate()).padStart(2, '0')}`;
  check(
    'Today writes the local date',
    afterToday === localIso || afterToday === todayIso,
    `${afterToday} (local ${localIso})`,
  );

  // Clear empties the field and the node.
  await openPicker(0);
  await panel.evaluate(() => {
    const clear = [...document.querySelectorAll('.calendar__foot button')][1];
    clear.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  check('Clear empties the stored date', (await readNode(panel)).startDate === undefined);

  // Typing a date still works: the picker is an addition, not a replacement.
  /*
   * React listens for `focusout`, not for a synthesised `blur` Event: a plain
   * `Event('blur')` does not bubble the way the real one does, and the commit
   * lives in `onBlur`. Focusing the field first and then blurring it for real is
   * also closer to what a user does.
   */
  await panel.evaluate(() => {
    const input = document.querySelectorAll('.props-input--date')[0];
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    input.focus();
    setter.call(input, '12092026');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  });
  await new Promise((r) => setTimeout(r, 400));
  check(
    'a typed date still stores',
    (await readNode(panel)).startDate === '2026-09-12',
    (await readNode(panel)).startDate,
  );

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
