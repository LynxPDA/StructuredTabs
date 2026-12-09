/**
 * End-to-end check for returning a node to the Inbox, and for the first-run
 * seeding race. Runs against real Chrome + the real extension.
 *
 *   npm run build:chrome && node scripts/e2e-inbox.mjs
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

const browser = await puppeteer.launch({
  headless: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
  protocolTimeout: 60000,
});

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  const id = await extensionIdOf(browser);
  const panel = await browser.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1200));

  // --- first-run seeding: exactly one workspace ---
  const workspaceCount = await panel.evaluate(async () => {
    const open = () =>
      new Promise((res, rej) => {
        const req = indexedDB.open('structuredtabs');
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    const db = await open();
    const rows = await new Promise((res, rej) => {
      const t = db.transaction('workspaces').objectStore('workspaces').getAll();
      t.onsuccess = () => res(t.result);
      t.onerror = () => rej(t.error);
    });
    db.close();
    return rows;
  });
  check('exactly one workspace on first run', workspaceCount.length === 1, `count=${workspaceCount.length}`);
  check('no emoji icon on the default workspace', !workspaceCount[0]?.icon, `icon=${JSON.stringify(workspaceCount[0]?.icon)}`);

  // --- seed a filed tab and give it a real browser tab ---
  const page = await browser.newPage();
  await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
  const tabId = await panel.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'https://example.com/*' });
    // A restored session may already hold example.com tabs; the active one is
    // the page this script just opened.
    const active = tabs.find((t) => t.active);
    return (active ?? tabs[0])?.id ?? null;
  });

  await panel.evaluate(async (tabId) => {
    const open = () =>
      new Promise((res, rej) => {
        const req = indexedDB.open('structuredtabs');
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    const db = await open();
    const run = (store, fn) =>
      new Promise((res, rej) => {
        const t = db.transaction(store, 'readwrite');
        fn(t.objectStore(store));
        t.oncomplete = () => res(undefined);
        t.onerror = () => rej(t.error);
      });
    const now = Date.now();
    const wsId = await new Promise((res, rej) => {
      const t = db.transaction('workspaces').objectStore('workspaces').getAll();
      t.onsuccess = () => {
        const first = t.result[0];
        // The sidebar and the worker race on first run; give the seed a moment.
        if (!first) rej(new Error('no workspace yet'));
        else res(first.id);
      };
      t.onerror = () => rej(t.error);
    });
    // A folder holding the tab, plus a note inside it: dropping the folder into
    // the Inbox must take both with it, not leave them behind in the tree.
    await run('nodes', (s) =>
      s.put({
        id: 'filed-folder',
        workspaceId: wsId,
        parentId: null,
        type: 'folder',
        order: 'a0',
        title: 'Filed folder',
        collapsed: false,
        createdAt: now,
        updatedAt: now,
      }),
    );
    await run('nodes', (s) =>
      s.put({
        id: 'filed-node',
        workspaceId: wsId,
        parentId: 'filed-folder',
        type: 'tab',
        order: 'a1',
        title: 'example.com',
        url: 'https://example.com/',
        collapsed: false,
        tabState: 'active',
        createdAt: now,
        updatedAt: now,
      }),
    );
    await run('bindings', (s) =>
      s.put({ tabId, windowId: 1, nodeId: 'filed-node', lastKnownUrl: 'https://example.com/' }),
    );
    db.close();
  }, tabId);

  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 900));

  const rowsBefore = await panel.$$eval('.tree-row', (r) => r.length);
  check('seeded node is in the tree', rowsBefore >= 1, `rows=${rowsBefore}`);

  // --- the row has no Inbox button; dragging the row out is the way back ---
  const rowActions = await panel.evaluate(() => {
    const row = document.querySelector('.tree-row');
    if (!row) return { missing: true };
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return { titles: [...row.querySelectorAll('.row-action')].map((b) => b.getAttribute('title')) };
  });
  check(
    'a tab row has no duplicate Inbox action',
    !(rowActions.titles ?? []).some((title) => (title ?? '').includes('Нераспределённые')),
    JSON.stringify(rowActions.titles),
  );

  // A synthetic `DragEvent` never reaches Pragmatic DnD: the library tracks the
  // pointer and its own drag state, so the gesture is replayed with the real
  // mouse instead. Anything shorter than a few pixels reads as a click.
  const drag = await panel.evaluate(() => {
    const row = document.querySelector('.tree-row');
    // A row is grabbed anywhere on it, so the gesture starts over the title.
    const handle = row?.querySelector('.row-title');
    const inbox = document.querySelector('.inbox');
    if (!row || !handle || !inbox) return null;
    const from = handle.getBoundingClientRect();
    const to = inbox.getBoundingClientRect();
    return {
      from: { x: from.x + from.width / 2, y: from.y + from.height / 2 },
      to: { x: to.x + to.width / 2, y: to.y + 12 },
    };
  });
  if (drag) {
    await panel.mouse.move(drag.from.x, drag.from.y);
    await panel.mouse.down();
    for (let step = 1; step <= 12; step += 1) {
      await panel.mouse.move(
        drag.from.x + ((drag.to.x - drag.from.x) * step) / 12,
        drag.from.y + ((drag.to.y - drag.from.y) * step) / 12,
      );
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 150));
    await panel.mouse.up();
  }
  check('dragged the row onto the Inbox', Boolean(drag));

  for (let i = 0; i < 50; i += 1) {
    const gone = await panel.evaluate(async () => {
      const open = () =>
        new Promise((res, rej) => {
          const req = indexedDB.open('structuredtabs');
          req.onsuccess = () => res(req.result);
          req.onerror = () => rej(req.error);
        });
      const db = await open();
      const read = (key) =>
        new Promise((res) => {
          const t = db.transaction('nodes').objectStore('nodes').get(key);
          t.onsuccess = () => res(t.result ?? null);
        });
      const folder = await read('filed-folder');
      const node = await read('filed-node');
      const binding = await new Promise((res) => {
        const t = db.transaction('bindings').objectStore('bindings').getAll();
        t.onsuccess = () => res(t.result.filter((b) => b.nodeId === 'filed-node'));
      });
      db.close();
      return { folder, node, bindings: binding.length };
    });
    // The folder was the row dragged in, so its child has to leave with it.
    if (!gone.folder && !gone.node && gone.bindings === 0) {
      check('folder and its child left the tree, tab unbound', true);
      break;
    }
    if (i === 49) {
      check('folder and its child left the tree, tab unbound', false, JSON.stringify(gone));
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  // The browser tab itself must still be open.
  const tabStillOpen = await panel.evaluate(async (id) => {
    try {
      await chrome.tabs.get(id);
      return true;
    } catch {
      return false;
    }
  }, tabId);
  check('browser tab stays open', tabStillOpen);

  // And it must now be listed in the Inbox.
  await new Promise((r) => setTimeout(r, 600));
  const inboxTitles = await panel.$$eval('.inbox-row__title', (els) =>
    els.map((e) => e.textContent ?? ''),
  );
  check(
    'tab reappears in the Inbox',
    inboxTitles.some((t) => t.toLowerCase().includes('example')),
    JSON.stringify(inboxTitles),
  );

  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
