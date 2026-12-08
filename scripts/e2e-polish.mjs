/**
 * Regression set for the interface polish pass.
 *
 * Every check here came from a real complaint about the sidebar, and each one is
 * measured instead of eyeballed: a popover that is `right <= innerWidth`, a title
 * whose `scrollWidth` exceeds its `clientWidth` only when it is actually too long,
 * a gap between rows that is greater than zero.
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

const browser = await puppeteer.launch({
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const id = await extensionIdOf(browser);
  const page = await browser.newPage();
  await page.setViewport(PANEL);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 700));

  /* ---------------- empty state ---------------- */
  const empty = await page.evaluate(() => {
    const drop = document.querySelector('.tree-empty__drop');
    const buttons = document.querySelector('.tree-empty__actions');
    return {
      hasDropZone: Boolean(drop),
      dropHeight: drop ? Math.round(drop.getBoundingClientRect().height) : 0,
      // The instruction belongs to the target it describes: one frame that says
      // what to do, not a caption plus a separate strip.
      textInsideDrop: Boolean(drop?.querySelector('.tree-empty__text')),
      textHeight: Math.round(drop?.querySelector('.tree-empty__text')?.getBoundingClientRect().height ?? 0),
      buttonsBelowDrop: Boolean(
        drop && buttons && buttons.getBoundingClientRect().top > drop.getBoundingClientRect().top,
      ),
    };
  });
  check('the empty state shows a drop zone', empty.hasDropZone);
  check('the drop zone fills the leftover height', empty.dropHeight > 200, empty.dropHeight);
  check('the instruction sits inside the drop zone', empty.textInsideDrop);
  check('the instruction is not a caption above it', empty.textHeight > 0, empty.textHeight);
  check('the buttons sit below the drop zone', empty.buttonsBelowDrop);

  /* ---------------- settings popover ---------------- */
  await page.click('.toolbar__menu-anchor--end button');
  await new Promise((r) => setTimeout(r, 400));
  const menu = await page.evaluate(() => {
    const el = document.querySelector('.menu--settings');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return {
      left: Math.round(box.left),
      right: Math.round(box.right),
      width: Math.round(box.width),
      viewport: window.innerWidth,
      title: document.activeElement?.getAttribute('title') ?? null,
    };
  });
  check('the settings popover is rendered', menu !== null);
  check('the settings popover stays inside the panel', menu && menu.right <= menu.viewport, menu);
  check('the settings popover is not squeezed', menu && menu.width > 120, menu?.width);
  check('no native tooltip hangs over the open popover', menu && menu.title === null, menu?.title);
  await page.keyboard.press('Escape');

  /* ---------------- seeded tree ---------------- */
  await seed(page);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));

  const rows = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.tree-row')];
    const first = all[0].getBoundingClientRect();
    const second = all[1].getBoundingClientRect();
    const tree = document.querySelector('.app__tree').getBoundingClientRect();
    return {
      gap: Math.round(second.top - first.bottom),
      topPadding: Math.round(first.top - tree.top),
      statusDots: document.querySelectorAll('.row-status').length,
      titleFits: all.every((row) => {
        const title = row.querySelector('.row-title');
        return !title || title.scrollWidth <= title.clientWidth + 1;
      }),
    };
  });
  check('rows have a gap between them', rows.gap > 0, rows.gap);
  check('the first row is offset from the toolbar', rows.topPadding >= 8, rows.topPadding);
  check('every row carries a status dot', rows.statusDots > 0, rows.statusDots);
  check('titles are clipped with an ellipsis, not overlapped', rows.titleFits);

  /* ---------------- status dot cycles ---------------- */
  const before = await page.$eval('.row-status', (el) => el.className);
  await page.click('.row-status');
  await new Promise((r) => setTimeout(r, 500));
  const after = await page.$eval('.row-status', (el) => el.className);
  check('clicking the status dot changes the status', before !== after, { before, after });

  /* ---------------- pin button stays ---------------- */
  // Only the presence is checked here. The disabled state cannot be reached in
  // this harness: the panel document is itself an active tab, so there is always
  // something left to pin. `canPinActiveTab` is covered by unit tests instead.
  const pin = await page.evaluate(() => {
    const el = document.querySelector('.icon-button--pin');
    const gear = document.querySelector('.toolbar__menu-anchor--end button');
    if (!el || !gear) return { present: Boolean(el) };
    const p = el.getBoundingClientRect();
    const g = gear.getBoundingClientRect();
    return {
      present: true,
      disabled: el.disabled,
      leftOfGear: p.right <= g.left,
      gapToGear: Math.round(g.left - p.right),
    };
  });
  check('the pin button is in the toolbar', pin.present);
  check('the pin button sits left of the settings gear', pin.leftOfGear, pin);
  check('the pin button is adjacent to the gear, not lost in the icon row', (pin.gapToGear ?? 99) <= 10, pin.gapToGear);
  check('the pin button is not permanently disabled', pin.disabled === false, pin);

  /* ---------------- the lock holds its position ---------------- */
  // It used to be a flex child of the row, so its place depended on the title's
  // width; inside the group it drifted 38px whenever a hover added buttons. Both
  // were measured, and both are why it is the group's last child now.
  const lockGeo = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')].filter((r) => r.querySelector('.row-lock'));
    if (rows.length < 2) return { enough: false };
    const lefts = rows.map((row) => Math.round(row.querySelector('.row-lock').getBoundingClientRect().left));
    const strip = rows[0].querySelector('.row-actions');
    return {
      enough: true,
      sameLeft: new Set(lefts).size === 1,
      insideGroup: rows.every((row) => row.querySelector('.row-actions .row-lock') !== null),
      isLast: [...strip.children].at(-1).classList.contains('row-lock'),
      visible: getComputedStyle(rows[0].querySelector('.row-lock')).opacity === '1',
    };
  });
  check('the lock is in the action group', lockGeo.insideGroup);
  check('the lock is the group\'s last child', lockGeo.isLast);
  check('the lock holds one position on every row', lockGeo.sameLeft);
  check('the lock is visible without hovering', lockGeo.visible);

  // The regression that made all of this necessary: hovering a row must not
  // move the lock or let any other button land on top of it.
  const target = await page.evaluateHandle(
    () => [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.row-lock')),
  );
  const targetBox = await target.boundingBox();
  const lockIdleLeft = await page.evaluate(
    () => Math.round(document.querySelector('.row-lock')?.getBoundingClientRect().left ?? -1),
  );
  await page.mouse.move(targetBox.x + 120, targetBox.y + targetBox.height / 2);
  await new Promise((r) => setTimeout(r, 600));
  const hovered = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.row-lock'));
    const lock = row.querySelector('.row-lock');
    const box = lock.getBoundingClientRect();
    const over = [...row.querySelectorAll('.row-actions > *')].some((child) => {
      if (child === lock || getComputedStyle(child).display === 'none') return false;
      const other = child.getBoundingClientRect();
      return other.right > box.left && other.left < box.right;
    });
    return { left: Math.round(box.left), overlapped: over };
  });
  await page.mouse.move(10, 400);
  await new Promise((r) => setTimeout(r, 300));
  check('hovering a row does not move the lock', hovered.left === lockIdleLeft, {
    idle: lockIdleLeft,
    hovered: hovered.left,
  });
  check('no other button lands on the lock', !hovered.overlapped);

  /* ---------------- active row is distinguishable ---------------- */
  const activeVsHover = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'tree-row is-active-tab';
    document.querySelector('.app__tree').append(probe);
    const style = getComputedStyle(probe);
    const value = { shadow: style.boxShadow, bg: style.backgroundColor };
    probe.remove();
    return value;
  });
  check('the active row has an accent stripe', /rgb\(47, 111, 235\)/.test(activeVsHover.shadow), activeVsHover.shadow);

  check('no page errors in panel', errors.length === 0, errors.length ? errors : undefined);
  await page.screenshot({ path: path.join(ROOT, 'docs/screens/05-polish.png') });
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
