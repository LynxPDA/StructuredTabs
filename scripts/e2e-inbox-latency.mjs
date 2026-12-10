/**
 * How fast the Inbox reacts when a tab is filed.
 *
 * Reported from real use: dragging a row out of the Inbox left the row on screen
 * for a noticeable moment. Measured inside the page, the binding was gone in 2ms
 * while the Inbox repainted 80ms later: the database change notification was
 * routed through the 60ms debounce meant for bursts of `tabs.onUpdated`, so a
 * precise signal waited for a window it did not need.
 *
 * Everything here uses real browser tabs. An earlier version of this script
 * seeded tree nodes directly, which have no browser tab behind them: the node was
 * removed and nothing appeared in the Inbox, because there was no tab to show. The
 * measurement was reporting the fixture, not the bug — and a second version
 * passed even with the fix reverted, which is why the budget is now 60ms instead
 * of 150ms.
 */
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const PANEL = { width: 380, height: 760 };

/** Above this the drop reads as "nothing happened", even when it worked. */
const BUDGET_MS = 60;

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

/** Replays a drag with the real pointer: Pragmatic DnD ignores synthetic events. */
async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 15; step += 1) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * step) / 15,
      from.y + ((to.y - from.y) * step) / 15,
    );
    await new Promise((r) => setTimeout(r, 20));
  }
  const droppedAt = Date.now();
  await page.mouse.up();
  return droppedAt;
}

/** Polls until `done(arg)` is true, returning the elapsed milliseconds or null. */
async function untilDone(page, droppedAt, done, arg) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await page.evaluate(done, arg)) return Date.now() - droppedAt;
    await new Promise((r) => setTimeout(r, 10));
  }
  return null;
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

  await page.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.toolbar', { timeout: 20000 });

  // A real tab. Nothing is seeded, so the Inbox row exists because a browser tab
  // exists — which is the only state where the reported symptom can be observed.
  await page.evaluate(async () => {
    const api = globalThis.chrome ?? globalThis.browser;
    await api.tabs.create({ url: 'https://example.com/latency', active: false });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const listed = await untilDone(page, Date.now(), () => document.querySelectorAll('.inbox-row').length > 0);
  check('the new tab shows up in the Inbox', listed !== null);

  /* ---------------- Inbox → tree ---------------- */
  const outOf = await page.evaluate(() => {
    const row = document.querySelector('.inbox-row');
    const tree = document.querySelector('.app__tree');
    if (!row || !tree) return null;
    const box = row.getBoundingClientRect();
    const target = tree.getBoundingClientRect();
    return {
      title: row.querySelector('.inbox-row__title')?.textContent ?? '',
      from: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      to: { x: target.x + target.width / 2, y: target.y + 40 },
    };
  });
  check('the Inbox row can be dragged', outOf !== null);

  if (outOf) {
    const droppedAt = await drag(page, outOf.from, outOf.to);
    /*
     * Rows are counted, not matched by title.
     *
     * A tab's title keeps changing while the page loads — `common.untitled`
     * until the address arrives, `node.fallbackTab` when a row is built from a
     * tab with neither title nor url, the real heading after that. Comparing
     * titles across the two halves of this test therefore compared different
     * snapshots of the same tab and failed whenever the title moved on mid-run.
     */
    const elapsed = await untilDone(
      page,
      droppedAt,
      () => document.querySelectorAll('.inbox-row').length === 0,
    );
    check('the filed row leaves the Inbox', elapsed !== null, outOf.title);
    check(`it leaves within ${BUDGET_MS}ms`, elapsed !== null && elapsed <= BUDGET_MS, `${elapsed}ms`);
  }

  /* ---------------- tree → Inbox ---------------- */
  // The Inbox empties before the tree finishes repainting: the two are separate
  // reads of the same table. Wait for the row to exist rather than racing it.
  await untilDone(page, Date.now(), () => {
    const rows = [...document.querySelectorAll('.tree-row')];
    return rows.some((r) => r.querySelector('.row-lock'));
  });

  const into = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.row-lock'));
    // A row is grabbed anywhere on it, so the gesture starts over the title.
    const handle = row?.querySelector('.row-title');
    const inbox = document.querySelector('.inbox');
    if (!row || !handle || !inbox) return null;
    const box = handle.getBoundingClientRect();
    const target = inbox.getBoundingClientRect();
    return {
      title: row.querySelector('.row-title')?.textContent ?? '',
      from: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      to: { x: target.x + target.width / 2, y: target.y + 12 },
    };
  });
  check('a filed tab can be dragged back out', into !== null);

  if (into) {
    const droppedAt = await drag(page, into.from, into.to);
    const elapsed = await untilDone(
      page,
      droppedAt,
      () => document.querySelectorAll('.inbox-row').length > 0,
    );
    check('the returned row appears in the Inbox', elapsed !== null, into.title);
    check(`it appears within ${BUDGET_MS}ms`, elapsed !== null && elapsed <= BUDGET_MS, `${elapsed}ms`);
  }

  check('no page errors in panel', errors.length === 0, errors.length ? errors : undefined);
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
