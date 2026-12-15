/**
 * End-to-end check of new-tab placement against real Chrome.
 *
 * Unit tests use a fake browser; this proves the same behaviour with the real
 * `tabs` API and the real background service worker:
 *
 *   1. a tab is bound to a tree node,
 *   2. a link inside it opens a new tab (`target="_blank"` → openerTabId),
 *   3. the extension must nest the new tab under that node (or place it next to
 *      it, or leave it in the Inbox, depending on settings).
 *
 * Run with: npm run build:chrome && node scripts/e2e-tabs.mjs
 */
import { createServer } from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

const PAGES = {
  '/parent': `<!doctype html><meta charset="utf-8"><title>Parent page</title>
    <h1>Parent</h1><a id="link" href="/child" target="_blank">open child</a>`,
  '/child': `<!doctype html><meta charset="utf-8"><title>Child page</title><h1>Child</h1>`,
  '/child-external': `<!doctype html><meta charset="utf-8"><title>External page</title><h1>External</h1>`,
};

const server = createServer((req, res) => {
  const body = PAGES[req.url] ?? '<!doctype html><title>404</title>404';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
console.log('test server:', origin);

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

  const parentPage = await browser.newPage();
  await parentPage.goto(`${origin}/parent`, { waitUntil: 'domcontentloaded' });

  // Resolve the real tab id of the parent page via the extension's own API.
  const parentTabId = await panel.evaluate(async (url) => {
    const tabs = await globalThis.chrome.tabs.query({});
    return tabs.find((t) => t.url === url)?.id ?? null;
  }, `${origin}/parent`);
  check('found parent tab', parentTabId != null, `tabId=${parentTabId}`);

  /** Seeds one folder + one bound tab node, returns the node id. */
  const seedAndBind = (placement) =>
    panel.evaluate(
      async ({ tabId, placement: mode }) => {
        const open = () =>
          new Promise((resolve, reject) => {
            const req = indexedDB.open('structuredtabs');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
        const db = await open();
        const tx = (fn) =>
          new Promise((resolve, reject) => {
            const t = fn(db);
            t.oncomplete = () => resolve(undefined);
            t.onerror = () => reject(t.error);
          });

        await tx((d) => {
          const t = d.transaction('nodes', 'readwrite');
          t.objectStore('nodes').clear();
          return t;
        });
        await tx((d) => {
          const t = d.transaction('bindings', 'readwrite');
          t.objectStore('bindings').clear();
          return t;
        });

        const now = Date.now();
        const workspaceId = 'ws-e2e';
        const parentNodeId = 'node-parent';

        await tx((d) => {
          const t = d.transaction('workspaces', 'readwrite');
          t.objectStore('workspaces').put({
            id: workspaceId,
            name: 'E2E',
            icon: '🧪',
            order: 'a0',
                  createdAt: now,
            updatedAt: now,
          });
          return t;
        });
        await tx((d) => {
          const t = d.transaction('nodes', 'readwrite');
          t.objectStore('nodes').put({
            id: parentNodeId,
            workspaceId,
            parentId: null,
            type: 'tab',
            order: 'a0',
            title: 'Parent page',
            url: '',
            collapsed: false,
            tabState: 'active',
            createdAt: now,
            updatedAt: now,
          });
          return t;
        });
        await tx((d) => {
          const t = d.transaction('bindings', 'readwrite');
          t.objectStore('bindings').put({
            tabId,
            windowId: -1,
            nodeId: parentNodeId,
            lastKnownUrl: '',
          });
          return t;
        });
        await tx((d) => {
          const t = d.transaction('meta', 'readwrite');
          t.objectStore('meta').put({
            key: 'settings',
            value: { activeWorkspaceId: workspaceId, newTabPlacement: mode },
          });
          return t;
        });
        db.close();
        return parentNodeId;
      },
      { tabId: parentTabId, placement },
    );

  /** Reads the nodes created for the child page, all of them. */
  const readChildren = () =>
    panel.evaluate(async () => {
      const open = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('structuredtabs');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await open();
      const nodes = await new Promise((resolve, reject) => {
        const t = db.transaction('nodes').objectStore('nodes').getAll();
        t.onsuccess = () => resolve(t.result);
        t.onerror = () => reject(t.error);
      });
      db.close();
      return nodes
        .filter((n) => (n.url ?? '').includes('/child'))
        .map((n) => ({ id: n.id, parentId: n.parentId, order: n.order }));
    });

  /** Reads the node created for the child page, if any. */
  const readChild = () => readChildren().then((rows) => rows[0] ?? null);

  /** Clicks the link that opens a new tab, then waits for the node to appear. */
  const openChildFromParent = async () => {
    const pagesBefore = (await browser.pages()).length;
    await parentPage.bringToFront();
    await parentPage.click('#link');
    for (let i = 0; i < 60; i += 1) {
      if ((await browser.pages()).length > pagesBefore) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // The background listener writes asynchronously; poll for the node.
    for (let i = 0; i < 60; i += 1) {
      const child = await readChild();
      if (child) return child;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  };

  // --- child placement (default) ---
  await seedAndBind('child');
  let child = await openChildFromParent();
  check('child mode: node created', child != null);
  check('child mode: nested under opener', child?.parentId === 'node-parent', `parentId=${child?.parentId}`);

  /*
   * One tab, one row — even though Chromium sends `onCreated` with `url: ""` and
   * then several `onUpdated` events in the same millisecond. Before the guards,
   * two of those raced through `await` (`getSettings`, `attachNewTab`) and each
   * created a row: the second had no binding at all and outlived its tab.
   */
  check(
    'child mode: exactly one row for the link',
    (await readChildren()).length === 1,
    `${(await readChildren()).length} row(s)`,
  );

  // --- sibling placement ---
  await seedAndBind('sibling');
  child = await openChildFromParent();
  check('sibling mode: node created', child != null);
  check('sibling mode: same level as opener', child?.parentId === null, `parentId=${child?.parentId}`);

  // --- inbox placement ---
  await seedAndBind('inbox');
  child = await openChildFromParent();
  check('inbox mode: no node auto-created', child == null, `child=${JSON.stringify(child)}`);

  /*
   * A tab opened from the tree, not from the browser's "+".
   *
   * The row has to exist before the tab is reported, otherwise a browser event
   * for the same tab could reach `attachNewTab` before the binding and give it a
   * second row. The title is ours until the page supplies one: `about:blank`, or
   * the browser's own new-tab URL, is not a name.
   */
  const readTabs = () =>
    panel.evaluate(async () => {
      const open = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('structuredtabs');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await open();
      const [nodes, bindings] = await Promise.all([
        new Promise((resolve, reject) => {
          const t = db.transaction('nodes').objectStore('nodes').getAll();
          t.onsuccess = () => resolve(t.result);
          t.onerror = () => reject(t.error);
        }),
        new Promise((resolve, reject) => {
          const t = db.transaction('bindings').objectStore('bindings').getAll();
          t.onsuccess = () => resolve(t.result);
          t.onerror = () => reject(t.error);
        }),
      ]);
      db.close();
      return {
        tabs: nodes.filter((n) => n.type === 'tab').map((n) => ({ id: n.id, title: n.title, url: n.url })),
        bindings: bindings.length,
      };
    });

  const beforeOpen = await readTabs();
  const pagesBefore = (await browser.pages()).length;
  const clickedNewTab = await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.icon-button')].find((b) =>
      (b.getAttribute('title') ?? '').includes('Открыть новую вкладку'),
    );
    button?.click();
    return Boolean(button);
  });
  check('the toolbar has a new-tab button', clickedNewTab);

  let openedTabs = beforeOpen;
  for (let i = 0; i < 80; i += 1) {
    openedTabs = await readTabs();
    if (openedTabs.tabs.length > beforeOpen.tabs.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 800));
  openedTabs = await readTabs();

  check(
    'opening a tab from the tree adds exactly one row',
    openedTabs.tabs.length === beforeOpen.tabs.length + 1,
    `${beforeOpen.tabs.length} → ${openedTabs.tabs.length}`,
  );
  check(
    'the row is named before the page has a title',
    openedTabs.tabs.some((row) => row.title === 'Новая вкладка'),
    openedTabs.tabs.map((row) => row.title).join(' | '),
  );
  check(
    'a real browser tab was opened',
    (await browser.pages()).length > pagesBefore,
    `${pagesBefore} → ${(await browser.pages()).length}`,
  );

  /*
   * A URL launched by another application.
   *
   * Chrome also sets `openerTabId` on those tabs, which is why the same link
   * behaved differently depending on which program opened it. Only a real in-page
   * navigation fires `webNavigation.onCreatedNavigationTarget`, so this one has to
   * land in the Inbox instead of becoming a child of whatever tab was in front.
   */
  await seedAndBind('child');
  await panel.evaluate(
    async ({ parentId, url }) => {
      // The launch shape Chrome produces for an external program: an opener is
      // present, `onCreatedNavigationTarget` is not. `tabs.create` reproduces both.
      await globalThis.chrome.tabs.create({ url, openerTabId: parentId, active: false });
    },
    { parentId: parentTabId, url: `${origin}/child-external` },
  );
  await new Promise((r) => setTimeout(r, 1200));
  const afterExternal = await readTabs();
  check(
    'a launch by another application is not nested',
    !afterExternal.tabs.some((row) => (row.url ?? '').includes('child-external')),
    afterExternal.tabs.map((row) => row.title).join(' | '),
  );

  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  server.close();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
