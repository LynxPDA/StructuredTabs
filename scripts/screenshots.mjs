/**
 * Visual smoke test: loads the built extension into headless Chrome and captures
 * the sidebar in its key states.
 *
 * Headless Chrome cannot dock a `side_panel`, so the panel document is opened as
 * a normal tab at its real size instead — the same React tree, Dexie data and
 * CSS render, which is what we want to inspect. Run with:
 *
 *   npm run build:chrome && node scripts/screenshots.mjs
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const OUT = path.join(ROOT, 'docs/screens');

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
async function seed(page) {
  return page.evaluate(async () => {
    const open = () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('structuredtabs');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

    const put = (db, store, rows) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        for (const row of rows) tx.objectStore(store).put(row);
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });

    const clear = (db, store) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });

    const db = await open();
    for (const store of ['nodes', 'docs', 'workspaces', 'bindings']) await clear(db, store);

    const now = Date.now();
    const ws = {
      id: 'ws-demo',
      name: 'Работа',
      icon: '💼',
      order: 'a0',
      activePeekDocId: null,
      createdAt: now,
      updatedAt: now,
    };

    const node = (over) => ({
      id: over.id,
      workspaceId: 'ws-demo',
      parentId: over.parentId ?? null,
      type: over.type,
      order: over.order,
      title: over.title,
      collapsed: over.collapsed ?? false,
      status: over.status,
      url: over.url,
      favIconUrl: undefined,
      tabState: over.tabState,
      docId: over.docId,
      tasksTotal: over.tasksTotal,
      tasksDone: over.tasksDone,
      createdAt: now,
      updatedAt: now,
      lastAccessedAt: now,
    });

    const nodes = [
      node({ id: 'n-proj', type: 'folder', order: 'a0', title: 'Проект Atlas', status: 'in_progress' }),
      node({ id: 'n-spec', type: 'tab', parentId: 'n-proj', order: 'a0', title: 'Atlas — тех. задание', url: 'https://example.com/atlas/spec', tabState: 'active' }),
      node({ id: 'n-repo', type: 'tab', parentId: 'n-proj', order: 'a1', title: 'atlas/core — GitHub', url: 'https://github.com/example/atlas', tabState: 'active' }),
      node({ id: 'n-plan', type: 'doc', parentId: 'n-proj', order: 'a2', title: 'План спринта', docId: 'd-plan', tasksTotal: 4, tasksDone: 2 }),
      node({ id: 'n-research', type: 'folder', parentId: 'n-proj', order: 'a3', title: 'Исследования', collapsed: false }),
      node({ id: 'n-mdn', type: 'tab', parentId: 'n-research', order: 'a0', title: 'MDN — tabs API', url: 'https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/tabs', tabState: 'saved' }),
      node({ id: 'n-figma', type: 'tab', parentId: 'n-research', order: 'a1', title: 'Figma — структура дерева', url: 'https://figma.com/file/demo', tabState: 'saved' }),
      node({ id: 'n-later', type: 'folder', order: 'a1', title: 'Почитать позже', status: 'todo' }),
      node({ id: 'n-article', type: 'tab', parentId: 'n-later', order: 'a0', title: 'IndexedDB в расширениях', url: 'https://example.com/idb', tabState: 'discarded' }),
      node({ id: 'n-doc2', type: 'doc', order: 'a2', title: 'Идеи', docId: 'd-ideas', tasksTotal: 1, tasksDone: 0 }),
    ];

    const content = [
      '# План спринта',
      '',
      'Собрать MVP структуры вкладок и проверить на реальном браузере.',
      '',
      '## Задачи',
      '',
      '- [x] Модель данных в IndexedDB',
      '- [x] Дерево с drag and drop',
      '- [ ] Синхронизация с полосой вкладок',
      '- [ ] Проверка на Firefox',
      '',
      '> Заметка открывается в шторке снизу и в отдельной вкладке.',
      '',
    ].join('\n');

    const ideas = ['# Идеи', '', '- [ ] Экспорт папки в ZIP', ''].join('\n');

    const docs = [
      { id: 'd-plan', workspaceId: 'ws-demo', title: 'План спринта', content, updatedAt: now },
      { id: 'd-ideas', workspaceId: 'ws-demo', title: 'Идеи', content: ideas, updatedAt: now },
    ];

    await put(db, 'workspaces', [ws]);
    await put(db, 'nodes', nodes);
    await put(db, 'docs', docs);
    db.close();
    return nodes.length;
  });
}

const browser = await puppeteer.launch({
  headless: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--font-render-hinting=none',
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

  const count = await seed(page);
  console.log('seeded nodes:', count);

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  await shot('02-tree');

  // Clicking a note opens it as a page on the right, in its own tab.
  const pagesBefore = (await browser.pages()).length;
  const docRow = await page.$$eval('.tree-row', (rows) => {
    const target = rows.find((r) => r.textContent?.includes('План спринта'));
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
    console.log('saved docs/screens/03-editor.png');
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

  const metrics = await page.evaluate(() => ({
    rows: document.querySelectorAll('.tree-row').length,
    bodyHeight: document.body.scrollHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  }));

  // A second click must focus the existing note page, not open another one.
  const pagesAfterFirst = (await browser.pages()).length;
  await page.$$eval('.tree-row', (rows) => {
    const target = rows.find((r) => r.textContent?.includes('План спринта'));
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
