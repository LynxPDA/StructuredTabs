/**
 * End-to-end check: the reveal-current-tab button in real Chrome.
 *
 * Exercises the collapsed deep path, the filters, the local Jira-block fold,
 * another workspace, an unbound Inbox tab, and the absence of an automatic
 * follow mode.
 *
 *   npm run build:chrome && node scripts/e2e-locate.mjs
 */
import { createServer } from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGES = {
  '/alpha': '<!doctype html><meta charset="utf-8"><title>Alpha page</title><h1>Alpha</h1>',
  '/beta': '<!doctype html><meta charset="utf-8"><title>Beta page</title><h1>Beta</h1>',
  '/delta': '<!doctype html><meta charset="utf-8"><title>Delta page</title><h1>Delta</h1>',
  '/gamma': '<!doctype html><meta charset="utf-8"><title>Gamma page</title><h1>Gamma</h1>',
};

const server = createServer((req, res) => {
  const body = PAGES[req.url] ?? '<!doctype html><title>404</title>404';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await wait(100);
  }
  throw new Error('extension service worker never appeared');
}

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

try {
  const id = await extensionIdOf(browser);
  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760 });
  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar');

  const alphaPage = await browser.newPage();
  await alphaPage.goto(`${origin}/alpha`, { waitUntil: 'domcontentloaded' });
  const betaPage = await browser.newPage();
  await betaPage.goto(`${origin}/beta`, { waitUntil: 'domcontentloaded' });
  const deltaPage = await browser.newPage();
  await deltaPage.goto(`${origin}/delta`, { waitUntil: 'domcontentloaded' });
  const gammaPage = await browser.newPage();
  await gammaPage.goto(`${origin}/gamma`, { waitUntil: 'domcontentloaded' });

  const tabIdFor = (url) =>
    panel.evaluate(async (wanted) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((tab) => tab.url === wanted)?.id ?? null;
    }, url);
  const alphaTabId = await tabIdFor(`${origin}/alpha`);
  const betaTabId = await tabIdFor(`${origin}/beta`);
  const deltaTabId = await tabIdFor(`${origin}/delta`);
  const gammaTabId = await tabIdFor(`${origin}/gamma`);
  check(
    'found the four real tab ids',
    [alphaTabId, betaTabId, deltaTabId, gammaTabId].every((value) => value != null),
    JSON.stringify({ alphaTabId, betaTabId, deltaTabId, gammaTabId }),
  );

  await panel.evaluate(
    async ({ alphaTabId: aId, betaTabId: bId, deltaTabId: dId, wsA, wsB }) => {
      const open = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('structuredtabs');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(
          ['nodes', 'workspaces', 'bindings', 'docs', 'meta'],
          'readwrite',
        );
        for (const store of ['nodes', 'workspaces', 'bindings', 'docs', 'meta']) {
          tx.objectStore(store).clear();
        }
        const now = Date.now();
        const workspaces = tx.objectStore('workspaces');
        workspaces.put({ id: wsA, name: 'Workspace A', icon: '', order: 'a0', createdAt: now, updatedAt: now });
        workspaces.put({ id: wsB, name: 'Workspace B', icon: '', order: 'a1', createdAt: now, updatedAt: now });
        const node = (over) => ({
          workspaceId: wsA,
          parentId: null,
          type: 'folder',
          title: over.id,
          collapsed: false,
          createdAt: now,
          updatedAt: now,
          ...over,
        });
        const nodes = tx.objectStore('nodes');
        const rows = [
          node({ id: 'a-root', order: 'a0', collapsed: true }),
          node({ id: 'a-branch', parentId: 'a-root', order: 'a0', collapsed: true }),
          node({
            id: 'a-target',
            parentId: 'a-branch',
            order: 'a0',
            type: 'tab',
            title: 'Alpha',
            url: `${origin}/alpha`,
            tabState: 'active',
          }),
          node({ id: 'a-sibling', parentId: 'a-root', order: 'a1', collapsed: false }),
          node({
            id: 'a-sibling-child',
            parentId: 'a-sibling',
            order: 'a0',
            type: 'tab',
            title: 'Sibling child',
            tabState: 'saved',
          }),
          node({ id: 'a-other', order: 'a1', collapsed: false }),
          node({
            id: 'a-other-child',
            parentId: 'a-other',
            order: 'a0',
            type: 'tab',
            title: 'Other child',
            tabState: 'saved',
          }),
          node({ id: 'a-jira-folder', order: 'a2' }),
          node({
            id: 'a-jira-issue',
            parentId: 'a-jira-folder',
            order: 'a0',
            type: 'tab',
            title: 'BETA-1 — issue',
            url: `${origin}/beta`,
            tabState: 'active',
            jiraIssue: {
              key: 'BETA-1',
              folderNodeId: 'a-jira-folder',
              remoteStatusName: 'Open',
              remoteStatusCategory: 'new',
              remoteStatusColor: 'blue',
            },
          }),
          node({ id: 'b-root', workspaceId: wsB, order: 'a0', collapsed: true }),
          node({ id: 'b-other', workspaceId: wsB, order: 'a1', collapsed: false }),
          node({
            id: 'b-target',
            workspaceId: wsB,
            parentId: 'b-root',
            order: 'a0',
            type: 'tab',
            title: 'Delta',
            url: `${origin}/delta`,
            tabState: 'active',
          }),
        ];
        for (const row of rows) nodes.put(row);
        const bindings = tx.objectStore('bindings');
        bindings.put({ tabId: aId, windowId: 0, nodeId: 'a-target', lastKnownUrl: `${origin}/alpha` });
        bindings.put({ tabId: bId, windowId: 0, nodeId: 'a-jira-issue', lastKnownUrl: `${origin}/beta` });
        bindings.put({ tabId: dId, windowId: 0, nodeId: 'b-target', lastKnownUrl: `${origin}/delta` });
        tx.objectStore('meta').put({
          key: 'settings',
          value: {
            activeWorkspaceId: wsA,
            inboxOpen: false,
            showFilter: true,
            language: 'en',
          },
        });
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { alphaTabId, betaTabId, deltaTabId, wsA: 'ws-a', wsB: 'ws-b' },
  );

  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await wait(500);

  const dbState = () =>
    panel.evaluate(
      () =>
        new Promise((resolve) => {
          const req = indexedDB.open('structuredtabs');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['nodes', 'meta'], 'readonly');
            const nodesReq = tx.objectStore('nodes').getAll();
            const metaReq = tx.objectStore('meta').get('settings');
            tx.oncomplete = () => {
              const collapsed = {};
              for (const row of nodesReq.result) {
                if (row.type === 'folder') collapsed[row.id] = row.collapsed;
              }
              db.close();
              resolve({ collapsed, settings: metaReq.result?.value ?? {} });
            };
          };
        }),
    );
  const visibleIds = () =>
    panel.evaluate(() =>
      [...document.querySelectorAll('.tree-row')]
        .map((row) => row.dataset.nodeId)
        .filter(Boolean)
        .sort(),
    );
  const locateEnabled = () =>
    panel.evaluate(() => {
      const button = document.querySelector('.icon-button--locate');
      return Boolean(button) && !button.disabled;
    });
  const waitLocateEnabled = async (timeout = 7000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await locateEnabled()) return true;
      await wait(100);
    }
    return false;
  };
  const waitLocateDisabled = async (timeout = 7000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!(await locateEnabled())) return true;
      await wait(100);
    }
    return false;
  };
  const rowIsActive = (nodeId) =>
    panel.evaluate(
      (id) => Boolean(document.querySelector(`.tree-row[data-node-id="${id}"]`)?.classList.contains('is-active-tab')),
      nodeId,
    );
  const waitRowInactive = async (nodeId, timeout = 7000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!(await rowIsActive(nodeId))) return true;
      await wait(100);
    }
    return false;
  };
  const clickLocate = () =>
    panel.evaluate(() => document.querySelector('.icon-button--locate')?.click());
  const waitRowFocused = async (nodeId, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const state = await panel.evaluate((id) => {
        const row = document.querySelector(`.tree-row[data-node-id="${id}"]`);
        if (!row) return null;
        const box = row.getBoundingClientRect();
        return {
          focused: document.activeElement === row,
          selected: row.classList.contains('is-selected'),
          inView: box.bottom > 0 && box.top < window.innerHeight,
        };
      }, nodeId);
      if (state?.focused) return state;
      await wait(100);
    }
    return null;
  };

  // Collapse the Jira block through its own twisty before locating anything.
  await panel.waitForSelector('.jira-bundle-sep');
  await panel.evaluate(() => document.querySelector('.jira-bundle-sep')?.click());
  await wait(250);
  check(
    'the Jira block starts folded',
    await panel.evaluate(() => !document.querySelector('[data-node-id="a-jira-issue"]')),
  );

  // The panel itself is an internal page: there is nothing to locate.
  await panel.bringToFront();
  check('the locate button is disabled for the internal panel tab', await waitLocateDisabled());

  // Bring the bound Alpha tab forward and let the panel observe it first.
  await alphaPage.bringToFront();
  check('the locate button becomes active for a bound tab', await waitLocateEnabled());

  // Put a query, a quick chip and a colour on the panel; all must be cleared.
  await panel.evaluate(() => {
    const input = document.querySelector('.search input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'no-such-row');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await wait(150);
  await panel.evaluate(() => document.querySelector('.chip[data-filter="closed"]')?.click());
  await wait(150);
  await panel.evaluate(() => document.querySelector('.color-filter__button')?.click());
  await wait(150);
  await panel.evaluate(() =>
    document.querySelector('.color-filter__menu [data-accent="amber"]')?.click(),
  );
  await wait(200);
  check(
    'search, chips and colour hide the target before locating',
    await panel.evaluate(() => !document.querySelector('[data-node-id="a-target"]')),
  );

  await clickLocate();
  const alphaFocus = await waitRowFocused('a-target');
  check(
    'a bound tab opens its path, clears filters and focuses the row',
    Boolean(alphaFocus?.focused && alphaFocus?.selected && alphaFocus?.inView),
    JSON.stringify(alphaFocus),
  );
  const afterAlpha = await dbState();
  check(
    'only the target path stays open in its workspace',
    afterAlpha.collapsed['a-root'] === false &&
      afterAlpha.collapsed['a-branch'] === false &&
      afterAlpha.collapsed['a-sibling'] === true &&
      afterAlpha.collapsed['a-other'] === true &&
      afterAlpha.collapsed['a-jira-folder'] === true,
    JSON.stringify(afterAlpha.collapsed),
  );
  const visibleAfterAlpha = await visibleIds();
  check(
    'the revealed branch hides sibling and Jira rows',
    visibleAfterAlpha.includes('a-target') &&
      !visibleAfterAlpha.includes('a-sibling-child') &&
      !visibleAfterAlpha.includes('a-jira-issue'),
    visibleAfterAlpha.join(','),
  );
  const cleared = await panel.evaluate(() => ({
    query: document.querySelector('.search input')?.value,
    chips: document.querySelectorAll('.chip.is-on').length,
    accent: document.querySelector('.color-filter__button')?.getAttribute('data-accent'),
    dot: Boolean(document.querySelector('.color-filter__button .color-filter__dot')),
  }));
  check(
    'locating clears search, quick filters and colour',
    cleared.query === '' && cleared.chips === 0 && cleared.accent === '' && !cleared.dot,
    JSON.stringify(cleared),
  );

  // Switching tabs without a click must not move the tree.
  await betaPage.bringToFront();
  check('the locate button becomes active for the bound Jira tab', await waitLocateEnabled());
  check('the active highlight leaves the Alpha row', await waitRowInactive('a-target'));
  await wait(700);
  const afterSwitch = await dbState();
  check(
    'switching tabs does nothing without a click',
    afterSwitch.collapsed['a-root'] === false &&
      afterSwitch.collapsed['a-branch'] === false &&
      afterSwitch.collapsed['a-sibling'] === true &&
      afterSwitch.collapsed['a-other'] === true &&
      afterSwitch.collapsed['a-jira-folder'] === true,
    JSON.stringify(afterSwitch.collapsed),
  );
  check(
    'the unclicked Jira issue stays hidden',
    !(await visibleIds()).includes('a-jira-issue'),
  );

  await clickLocate();
  const betaFocus = await waitRowFocused('a-jira-issue');
  check(
    'locating a Jira issue opens its folded block first',
    Boolean(betaFocus?.focused && betaFocus?.selected),
    JSON.stringify(betaFocus),
  );
  const afterBeta = await dbState();
  check(
    'the Jira folder expands while its siblings collapse',
    afterBeta.collapsed['a-jira-folder'] === false &&
      afterBeta.collapsed['a-root'] === true &&
      afterBeta.collapsed['a-branch'] === true &&
      afterBeta.collapsed['a-sibling'] === true &&
      afterBeta.collapsed['a-other'] === true,
    JSON.stringify(afterBeta.collapsed),
  );

  await deltaPage.bringToFront();
  check('the locate button becomes active for a tab in another workspace', await waitLocateEnabled());
  check('the active highlight leaves the Beta row', await waitRowInactive('a-jira-issue'));
  await clickLocate();
  const deltaFocus = await waitRowFocused('b-target');
  const afterDelta = await dbState();
  check(
    'a row in another workspace switches the workspace and focuses it',
    Boolean(deltaFocus?.focused && deltaFocus?.selected) &&
      afterDelta.settings.activeWorkspaceId === 'ws-b' &&
      afterDelta.collapsed['b-root'] === false &&
      afterDelta.collapsed['b-other'] === true,
    JSON.stringify({ deltaFocus, workspace: afterDelta.settings.activeWorkspaceId, collapsed: afterDelta.collapsed }),
  );
  check(
    'the workspace switcher follows the located workspace',
    await panel.evaluate(() => document.querySelector('.workspace-select__name')?.textContent?.trim() === 'Workspace B'),
  );

  await gammaPage.bringToFront();
  check('the locate button becomes active for an unbound visible tab', await waitLocateEnabled());
  check('the active highlight leaves the Delta row', await waitRowInactive('b-target'));
  await clickLocate();
  const inboxFocus = await (async () => {
    const deadline = Date.now() + 5000;
    let last = null;
    while (Date.now() < deadline) {
      last = await panel.evaluate((tabId) => {
        const row = document.querySelector(`.inbox-row[data-tab-id="${tabId}"]`);
        if (!row) return null;
        const box = row.getBoundingClientRect();
        return {
          focused: document.activeElement === row,
          selected: row.classList.contains('is-selected'),
          pressed: row.getAttribute('aria-pressed'),
          visible: box.height > 0 && box.bottom > 0 && box.top < window.innerHeight,
        };
      }, gammaTabId);
      if (last?.focused) return last;
      await wait(100);
    }
    return last;
  })();
  const afterGamma = await dbState();
  check(
    'an unbound tab opens the Inbox, selects and focuses its row',
    Boolean(inboxFocus?.focused && inboxFocus?.selected && inboxFocus?.visible) &&
      inboxFocus?.pressed === 'true' &&
      afterGamma.settings.inboxOpen === true,
    JSON.stringify({ inboxFocus, settings: afterGamma.settings }),
  );
  check(
    'opening the Inbox collapses the current workspace folders',
    afterGamma.collapsed['b-root'] === true && afterGamma.collapsed['b-other'] === true,
    JSON.stringify(afterGamma.collapsed),
  );

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  server.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
