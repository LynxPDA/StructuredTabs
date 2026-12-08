/**
 * Three gestures on a row that used to fight each other.
 *
 * Reported from real use: a new folder arrived named "New folder" and stayed that
 * way, and double-clicking its title renamed nothing.
 *
 * A row is dragged from anywhere on it, which is the gesture people expect, so the
 * browser marks it `draggable="true"` and its text is not selectable. The title
 * opts out of that attribute so a double click is delivered as a click; the row
 * keeps it, so a drag still starts wherever the pointer is.
 *
 * The other half is subtler. Opening a row is deferred by one double-click
 * interval, because a tab row opens a browser tab on a single click and that takes
 * the focus from the panel: a rename field opened by a double click was blurred
 * and unmounted 7ms later. Measured as `focusout:row-rename @18`, then
 * `INPUT REMOVED @19`.
 */
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const PANEL = { width: 380, height: 760 };

let failures = 0;
function check(label, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('extension service worker never appeared');
}

/** A genuine double click: the browser only fires `dblclick` on `clickCount: 2`. */
async function doubleClick(cdp, x, y) {
  for (const clickCount of [1, 2]) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
  }
}

async function openPanel(browser, id, language) {
  const page = await browser.newPage();
  await page.setViewport(PANEL);
  if (language) {
    await page.evaluateOnNewDocument((value) => {
      Object.defineProperty(navigator, 'language', { get: () => value });
    }, language);
  }
  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 900));
  return page;
}

const browser = await puppeteer.launch({
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const id = await extensionIdOf(browser);

  /* ---------------- a new folder names itself in the active language ---------------- */
  for (const [language, expected] of [['ru-RU', 'Новая папка'], ['en-US', 'New folder']]) {
    const page = await openPanel(browser, id, language);
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.icon-button, .tree-empty__action')].find(
        (el) => /папк|folder/i.test(el.getAttribute('title') ?? el.textContent ?? ''),
      );
      button?.click();
    });
    await new Promise((r) => setTimeout(r, 900));
    const created = await page.evaluate(() => {
      const input = document.querySelector('.row-rename');
      if (!input) return { open: false };
      return {
        open: true,
        value: input.value,
        focused: document.activeElement === input,
        // The placeholder has to be selected, otherwise typing appends to it.
        selectedAll: input.selectionStart === 0 && input.selectionEnd === input.value.length,
      };
    });
    check(`a new folder is named in ${language}`, created.value === expected, created.value);
    check('a new folder opens its rename field', created.open && created.focused);
    check('the placeholder name is selected', created.selectedAll === true);
    await page.close();
  }

  /* ---------------- selection and double click on the title ---------------- */
  const page = await openPanel(browser, id);
  await seed(page);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 900));

  const geometry = await page.$eval('.tree-row .row-title', (el) => {
    const box = el.getBoundingClientRect();
    return { x: box.x, y: box.y + box.height / 2, width: box.width };
  });

  const cdp = await page.createCDPSession();
  await page.evaluate(() => {
    window.__dbl = 0;
    document.addEventListener('dblclick', () => { window.__dbl += 1; }, true);
  });
  await doubleClick(cdp, geometry.x + 20, geometry.y);
  await new Promise((r) => setTimeout(r, 900));
  check('a double click reaches the row', (await page.evaluate(() => window.__dbl)) > 0);
  check('it opens the rename field', await page.evaluate(() => document.querySelector('.row-rename') !== null));
  check('the field is focused with its text selected', await page.evaluate(() => {
    const input = document.querySelector('.row-rename');
    return Boolean(input) && document.activeElement === input
      && input.selectionStart === 0 && input.selectionEnd === input.value.length;
  }));
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 300));

  /* ---------------- the drag still works, from the handle ---------------- */
  const before = await page.evaluate(() => document.querySelectorAll('.tree-row').length);
  // From the middle of the row, over the title: a row is grabbed anywhere on it.
  const handle = await page.$eval('.tree-row .row-title', (el) => {
    const box = el.getBoundingClientRect();
    return { x: box.x + 30, y: box.y + box.height / 2 };
  });
  const inbox = await page.$eval('.inbox', (el) => {
    const box = el.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + 12 };
  });
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  for (let step = 1; step <= 14; step += 1) {
    await page.mouse.move(
      handle.x + ((inbox.x - handle.x) * step) / 14,
      handle.y + ((inbox.y - handle.y) * step) / 14,
    );
    await new Promise((r) => setTimeout(r, 22));
  }
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 900));
  const after = await page.evaluate(() => document.querySelectorAll('.tree-row').length);
  check('dragging the row by its title still moves it', after < before, { before, after });

  check('the row is draggable but its title opts out', await page.evaluate(() => {
    const row = document.querySelector('.tree-row');
    const title = row.querySelector('.row-title');
    return row.getAttribute('draggable') === 'true' && title.getAttribute('draggable') === 'false';
  }));
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
