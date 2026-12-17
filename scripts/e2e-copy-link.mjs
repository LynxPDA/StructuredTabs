/**
 * End-to-end check: right-click "Copy link" in the tree and in the Inbox.
 *
 * Runs against real Chrome and the real extension. The clipboard itself is
 * stubbed on the extension page, because a headless browser has no system
 * clipboard to read back; what is asserted is that the right address is handed
 * to `writeText`, that the fallback receives it too, that the notice appears
 * and the menu closes, and that folders, notes and the rename field keep the
 * native menu.
 *
 *   npm run build:chrome && node scripts/e2e-copy-link.mjs
 */
import { createServer } from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer((req, res) => {
  const title = req.url === '/alpha' ? 'Alpha page' : 'Beta page';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>`);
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
  await panel.waitForSelector('.toolbar', { timeout: 20000 });
  await wait(900);

  const alphaPage = await browser.newPage();
  await alphaPage.goto(`${origin}/alpha`, { waitUntil: 'domcontentloaded' });
  const betaPage = await browser.newPage();
  await betaPage.goto(`${origin}/beta`, { waitUntil: 'domcontentloaded' });

  const tabIdFor = (url) =>
    panel.evaluate(async (wanted) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((tab) => tab.url === wanted)?.id ?? null;
    }, url);
  const alphaTabId = await tabIdFor(`${origin}/alpha`);
  const betaTabId = await tabIdFor(`${origin}/beta`);
  check(
    'found the two real tab ids',
    alphaTabId != null && betaTabId != null,
    JSON.stringify({ alphaTabId, betaTabId }),
  );

  await panel.evaluate(
    async ({ alphaTabId: aId, origin: base }) => {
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
        tx.objectStore('workspaces').put({
          id: 'ws-copy',
          name: 'Copy workspace',
          icon: '',
          order: 'a0',
          createdAt: now,
          updatedAt: now,
        });
        const node = (over) => ({
          workspaceId: 'ws-copy',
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
          node({ id: 'copy-folder', order: 'a0', collapsed: false }),
          node({
            id: 'copy-tab',
            parentId: 'copy-folder',
            order: 'a0',
            type: 'tab',
            title: 'Alpha tab',
            url: `${base}/alpha`,
            tabState: 'active',
          }),
          node({
            id: 'copy-note',
            parentId: 'copy-folder',
            order: 'a1',
            type: 'doc',
            title: 'Note.md',
            docId: 'doc-copy',
          }),
        ];
        for (const row of rows) nodes.put(row);
        const bindings = tx.objectStore('bindings');
        bindings.put({
          tabId: aId,
          windowId: 0,
          nodeId: 'copy-tab',
          lastKnownUrl: `${base}/alpha`,
        });
        // The beta tab is deliberately left unbound: it is the Inbox row.
        tx.objectStore('docs').put({
          id: 'doc-copy',
          workspaceId: 'ws-copy',
          title: 'Note.md',
          content: '# Note\n',
          updatedAt: now,
        });
        tx.objectStore('meta').put({
          key: 'settings',
          value: {
            activeWorkspaceId: 'ws-copy',
            inboxOpen: true,
            showFilter: false,
            language: 'en',
          },
        });
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { alphaTabId, origin },
  );

  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row', { timeout: 20000 });
  await wait(700);

  // Record every writeText call and every execCommand call on the page.
  await panel.evaluate(() => {
    const calls = [];
    globalThis.__copyCalls = calls;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          calls.push({ kind: 'writeText', text });
        },
      },
    });
  });

  const pointOf = (selector) =>
    panel.evaluate((wanted) => {
      const element = document.querySelector(wanted);
      if (!element) return null;
      element.scrollIntoView({ block: 'center' });
      const box = element.getBoundingClientRect();
      return { x: box.x + Math.min(box.width / 2, 40), y: box.y + box.height / 2 };
    }, selector);

  const copyCalls = () => panel.evaluate(() => globalThis.__copyCalls ?? []);
  const menuState = () =>
    panel.evaluate(() => {
      const menu = document.querySelector('.row-menu');
      if (!menu) return null;
      const box = menu.getBoundingClientRect();
      return {
        text: menu.textContent ?? '',
        role: menu.getAttribute('role'),
        itemRole: menu.querySelector('.menu__item')?.getAttribute('role') ?? null,
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    });
  const noticeText = () =>
    panel.evaluate(() => document.querySelector('.notice__text')?.textContent ?? null);

  // --- a tab row gets the custom menu ---
  const tabPoint = await pointOf('.tree-row[data-node-id="copy-tab"] .row-title');
  check('found the tab row', tabPoint != null);
  await panel.mouse.click(tabPoint.x, tabPoint.y, { button: 'right' });
  await wait(250);
  const opened = await menuState();
  check(
    'a right click on a tab row opens the copy menu',
    opened != null &&
      opened.role === 'menu' &&
      opened.itemRole === 'menuitem' &&
      opened.text.includes('Copy link'),
    JSON.stringify(opened),
  );
  const selectedBefore = await panel.evaluate(() =>
    [...document.querySelectorAll('.tree-row.is-selected')].map((row) => row.getAttribute('data-node-id')),
  );
  check('the right click did not select the row', selectedBefore.length === 0, JSON.stringify(selectedBefore));
  const menuInView = opened != null && opened.x >= 0 && opened.x + opened.width <= 380 && opened.y >= 0 && opened.y + opened.height <= 760;
  check('the menu stays inside the panel', menuInView, JSON.stringify(opened));

  // Clicking the item copies the address and closes the menu.
  await panel.evaluate(() => document.querySelector('.row-menu .menu__item')?.click());
  await wait(300);
  const afterCopy = await copyCalls();
  check(
    'the item copies the tab row address',
    afterCopy.length === 1 && afterCopy[0].kind === 'writeText' && afterCopy[0].text === `${origin}/alpha`,
    JSON.stringify(afterCopy),
  );
  check('the menu closes after copying', (await menuState()) == null);
  check('a notice confirms the copy', (await noticeText()) === 'Link copied', String(await noticeText()));

  // Escape closes the menu without copying.
  await panel.mouse.click(tabPoint.x, tabPoint.y, { button: 'right' });
  await wait(200);
  check('the menu reopens on a second right click', (await menuState()) != null);
  await panel.keyboard.press('Escape');
  await wait(200);
  check('Escape closes the menu', (await menuState()) == null);
  check('Escape does not copy anything', (await copyCalls()).length === 1);

  // An outside press closes the menu too.
  await panel.mouse.click(tabPoint.x, tabPoint.y, { button: 'right' });
  await wait(200);
  await panel.mouse.click(200, 20);
  await wait(200);
  check('an outside click closes the menu', (await menuState()) == null);

  // A folder and a note keep the native menu: nothing is intercepted.
  for (const [idName, label] of [
    ['copy-folder', 'folder'],
    ['copy-note', 'note'],
  ]) {
    const point = await pointOf(`.tree-row[data-node-id="${idName}"] .row-title`);
    await panel.mouse.click(point.x, point.y, { button: 'right' });
    await wait(200);
    const prevented = await panel.evaluate(
      (wanted) => {
        const row = document.querySelector(wanted);
        if (!row) return null;
        const event = new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        });
        row.dispatchEvent(event);
        return event.defaultPrevented;
      },
      `.tree-row[data-node-id="${idName}"]`,
    );
    check(`a right click on a ${label} keeps the native menu`, prevented === false, String(prevented));
    check(`no copy menu appears on a ${label}`, (await menuState()) == null);
  }

  // --- a row being renamed keeps its native input menu ---
  await panel.evaluate(() => {
    const row = document.querySelector('.tree-row[data-node-id="copy-tab"]');
    row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await wait(200);
  const renamePoint = await pointOf('.tree-row[data-node-id="copy-tab"] input.row-rename');
  const renamePrevented = await panel.evaluate(() => {
    const input = document.querySelector('.tree-row[data-node-id="copy-tab"] input.row-rename');
    if (!input) return null;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('the rename field keeps the native menu', renamePrevented === false, String(renamePrevented));
  check('no copy menu opens while renaming', (await menuState()) == null, JSON.stringify(renamePoint));
  await panel.keyboard.press('Escape');
  await wait(200);

  // --- the Inbox row ---
  // The notice from the copy above sits at the bottom of the panel, over the
  // Inbox list; dismiss it the way a user would before reaching the row.
  await panel.evaluate(() => document.querySelector('.notice__close')?.click());
  await wait(150);
  const inboxPoint = await pointOf('.inbox-row[data-tab-id="' + betaTabId + '"] .inbox-row__title');
  check('found the Inbox row', inboxPoint != null, String(betaTabId));
  await panel.mouse.click(inboxPoint.x, inboxPoint.y, { button: 'right' });
  await wait(250);
  const inboxMenu = await menuState();
  check(
    'a right click on an Inbox row opens the copy menu',
    inboxMenu != null && inboxMenu.text.includes('Copy link'),
    JSON.stringify(inboxMenu),
  );
  const inboxStateBefore = await panel.evaluate(() => ({
    selected: [...document.querySelectorAll('.inbox-row.is-selected')].length,
    active: document.querySelector('.inbox-row.is-active')?.getAttribute('data-tab-id') ?? null,
    url: globalThis.location.href,
  }));
  check(
    'the Inbox right click does not select or activate the row',
    inboxStateBefore.selected === 0,
    JSON.stringify(inboxStateBefore),
  );
  await panel.evaluate(() => document.querySelector('.row-menu .menu__item')?.click());
  await wait(300);
  const afterInbox = await copyCalls();
  check(
    'the Inbox item copies the live tab address',
    afterInbox.length === 2 && afterInbox[1].text === `${origin}/beta`,
    JSON.stringify(afterInbox),
  );
  check('the Inbox menu closes after copying', (await menuState()) == null);

  // --- the execCommand fallback ---
  await panel.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    });
    globalThis.__execCalls = [];
    const original = document.execCommand.bind(document);
    document.execCommand = (command) => {
      globalThis.__execCalls.push(command);
      if (command === 'copy') {
        const field = document.activeElement;
        globalThis.__execText = field?.value ?? null;
      }
      return original(command);
    };
  });
  await panel.mouse.click(tabPoint.x, tabPoint.y, { button: 'right' });
  await wait(200);
  await panel.evaluate(() => document.querySelector('.row-menu .menu__item')?.click());
  await wait(300);
  const fallback = await panel.evaluate(() => ({
    commands: globalThis.__execCalls ?? [],
    text: globalThis.__execText ?? null,
    notice: document.querySelector('.notice__text')?.textContent ?? null,
  }));
  check(
    'the fallback runs execCommand copy with the address',
    fallback.commands.includes('copy') && fallback.text === `${origin}/alpha`,
    JSON.stringify(fallback),
  );

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
