/**
 * Visual smoke test: loads the built extension into headless Chrome and captures
 * the sidebar in its key states.
 *
 * Headless Chrome cannot dock a `side_panel`, so the panel document is opened as
 * a normal tab at its real size instead — the same React tree, Dexie data and
 * CSS render, which is what we want to inspect. Run with:
 *
 *   npm run build:chrome && node scripts/screenshots.mjs
 *
 * `--lang=en` captures the same states in English, which is the set the README
 * shows: the published screenshots sit next to English prose. `--out=<dir>`
 * decides where they land, so the Italian-style "all of them again" run does
 * not overwrite the reference set.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

const argValue = (prefix) =>
  process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? null;
const LANGUAGE = argValue('--lang=') === 'en' ? 'en' : 'ru';
/** The `ru_RU` shape the engines expect, derived from the flag above. */
const LOCALE = LANGUAGE === 'en' ? 'en_US.UTF-8' : 'ru_RU.UTF-8';
const OUT = path.resolve(ROOT, argValue('--out=') ?? 'docs/screens');

/** Panel viewport mirrors a docked sidebar. */
const PANEL = { width: 380, height: 760 };

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('extension service worker never appeared');
}

/**
 * Writes rows straight into the live Dexie database.
 *
 * Runs after the app booted, so the schema already exists: opening IDB without a
 * version number avoids fighting Dexie's own version counter.
 */

const browser = await puppeteer.launch({
  headless: true,
  /*
   * The locale must reach the whole browser, not just the page. The first-run
   * workspace is named by whichever context boots first, usually the background
   * worker, and that context reads its own `navigator.language`. `--lang` and
   * `evaluateOnNewDocument` only reach pages, so a Russian machine produced an
   * English panel whose workspace was still called «Работа».
   */
  env: { ...process.env, LANG: LOCALE, LANGUAGE: LOCALE },
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--font-render-hinting=none',
    `--lang=${LOCALE}`,
  ],
});

try {
  const id = await extensionIdOf(browser);
  console.log('extension id:', id);
  await mkdir(OUT, { recursive: true });

  const page = await browser.newPage();
  await page.setViewport({ ...PANEL, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  const shot = async (name) => {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    console.log('saved', path.relative(ROOT, file));
  };

  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  await shot('01-empty');

  const count = await seed(page, LANGUAGE);
  console.log('seeded nodes:', count);

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  await shot('02-tree');

  // Clicking a note opens it as a page on the right, in its own tab.
  const pagesBefore = (await browser.pages()).length;
  const docRow = await page.$$eval('.tree-row', (rows) => {
    const target = rows.find((r) => r.textContent?.includes('Sprint plan') || r.textContent?.includes('План спринта'));
    if (!target) return false;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  });
  console.log('clicked doc row:', docRow);

  let editorPage = null;
  for (let i = 0; i < 60; i += 1) {
    const pages = await browser.pages();
    if (pages.length > pagesBefore) {
      editorPage = pages.find((p) => p.url().includes('/editor.html'));
      if (editorPage) break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  if (editorPage) {
    await editorPage.setViewport({ width: 1100, height: 760, deviceScaleFactor: 2 });
    await editorPage.waitForSelector('.editor-page', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 900));
    await editorPage.screenshot({ path: path.join(OUT, '03-editor.png') });
    console.log('saved', path.relative(ROOT, path.join(OUT, '03-editor.png')));

    /*
     * The note toolbar, then a table with its commands open. The toolbar was two
     * rows with a separator dividing nothing, and a table could not be resized or
     * extended at all; both are visible at a glance here.
     *
     * The width is the bar's own content width. At a narrow panel the bar scrolls
     * sideways, which is right for a panel and wrong for a showcase: the last two
     * groups were cut off by the frame.
     */
    const barWidth = await editorPage.evaluate(() => {
      const bar = document.querySelector('.wysiwyg__bar');
      return bar ? Math.ceil(bar.scrollWidth) + 2 : 560;
    });
    await editorPage.setViewport({
      width: Math.max(380, Math.min(barWidth, 620)),
      height: 760,
      deviceScaleFactor: 2,
    });
    await new Promise((r) => setTimeout(r, 400));
    await editorPage.screenshot({ path: path.join(OUT, '09-toolbar.png') });
    console.log('saved', path.relative(ROOT, path.join(OUT, '09-toolbar.png')));

    await editorPage.evaluate(() => {
      const button = [...document.querySelectorAll('.wysiwyg__button')].find(
        (b) =>
          (b.getAttribute('title') ?? '').startsWith('Insert a table') ||
          (b.getAttribute('title') ?? '').startsWith('Вставить таблицу'),
      );
      button?.click();
    });
    await new Promise((r) => setTimeout(r, 300));
    await editorPage.evaluate(() => {
      const cell = document.querySelectorAll('.table-pop__cell')[3 * 8 + 2];
      cell?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    await new Promise((r) => setTimeout(r, 200));
    await editorPage.screenshot({ path: path.join(OUT, '10-table-picker.png') });
    console.log('saved', path.relative(ROOT, path.join(OUT, '10-table-picker.png')));

    await editorPage.setViewport({ width: 1100, height: 760, deviceScaleFactor: 2 });
    await new Promise((r) => setTimeout(r, 300));
    await editorPage.bringToFront();
  } else {
    console.log('note page did not open');
  }

  await page.bringToFront();

  // Settings menu lives behind the workspace name button.
  const menu = await page.$('.workspace-select');
  if (menu) {
    await menu.click();
    await new Promise((r) => setTimeout(r, 500));
    await shot('04-menu');
    await page.keyboard.press('Escape');
  } else {
    console.log('settings menu trigger not found');
  }

  // States that came out of the first real run: a popover at the right edge, a
  // long title squeezed by the hover actions, and an expanded card.
  const gear = await page.$('.toolbar__menu-anchor--end button');
  if (gear) {
    await gear.click();
    await new Promise((r) => setTimeout(r, 500));
    await shot('05-settings');
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 200));
  }

  /*
   * Drop the focus ring before the shot.
   *
   * The gear was opened by script, so the browser still marks it as focused and
   * `:focus-visible` draws a ring around it — an artefact of the screenshot run,
   * not of the interface a person sees after a mouse click. The ring is left in
   * place everywhere else, because it is what a keyboard user navigates by.
   */
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await new Promise((r) => setTimeout(r, 150));

  // Hover a row with a long title so the action overlay and the ellipsis show.
  const longRow = await page.$$('.tree-row');
  for (const row of longRow) {
    const wide = await row.evaluate((el) => {
      const t = el.querySelector('.row-title');
      return t ? t.scrollWidth > t.clientWidth : false;
    });
    if (wide) {
      await row.hover();
      await new Promise((r) => setTimeout(r, 400));
      break;
    }
  }
  await shot('06-row-actions');

  // The properties card, glued to its row, and the date picker over it.
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.row-lock'));
    row?.querySelector('.row-actions .row-action')?.click();
  });
  await new Promise((r) => setTimeout(r, 600));
  await shot('07-props');

  /*
   * The date picker, because it is the one thing here that hangs outside the
   * card it belongs to: if the clip comes back, this is the screenshot that shows
   * a half-drawn month.
   */
  await page.evaluate(() => document.querySelector('.props-date__pick')?.click());
  await new Promise((r) => setTimeout(r, 400));
  await shot('08-calendar');
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 200));

  const metrics = await page.evaluate(() => ({
    rows: document.querySelectorAll('.tree-row').length,
    bodyHeight: document.body.scrollHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  }));

  // A second click must focus the existing note page, not open another one.
  const pagesAfterFirst = (await browser.pages()).length;
  await page.$$eval('.tree-row', (rows) => {
    const target = rows.find(
      (r) => r.textContent?.includes('Sprint plan') || r.textContent?.includes('План спринта'),
    );
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 800));
  const pagesAfterSecond = (await browser.pages()).length;
  console.log('note page reused:', pagesAfterFirst === pagesAfterSecond, {
    before: pagesAfterFirst,
    after: pagesAfterSecond,
  });
  console.log('metrics:', metrics);

  console.log('errors:', errors.length ? errors : 'none');
  await page.close();
} finally {
  await browser.close();
}
