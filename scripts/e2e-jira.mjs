/**
 * End-to-end check: the Jira dialog and a folder refresh, against a local HTTP
 * server that imitates `/rest/api/2/myself` and `/rest/api/2/search`.
 *
 *   npm run build:chrome && node scripts/e2e-jira.mjs
 */
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

/** Minimal Jira: one issue, one moving status. */
const server = http.createServer((req, res) => {
  const send = (code, body, headers = {}) => {
    res.writeHead(code, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      ...headers,
    });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return send(204, {});
  if (req.url?.startsWith('/rest/api/2/myself')) return send(200, { displayName: 'Тестер' });
  if (req.url?.startsWith('/rest/api/2/search')) {
    return send(200, {
      issues: [
        {
          key: 'AT-1',
          fields: {
            summary: 'Проверить синхронизацию',
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            labels: ['e2e'],
            duedate: '2026-03-01',
            issuetype: { name: 'Task' },
            priority: { name: 'High' },
            assignee: { displayName: 'Тестер' },
          },
        },
      ],
    });
  }
  send(404, { errorMessages: ['not found'] });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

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
  let id;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) {
      id = match[1];
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760 });
  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  panel.on('dialog', (dialog) => void dialog.accept());
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar');
  await seed(panel);
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 700));

  // Open the connection dialog from the toolbar menu.
  await panel.click('.workspace-select');
  await new Promise((r) => setTimeout(r, 300));
  const openedMenu = await panel.evaluate(() => {
    const item = [...document.querySelectorAll('.menu__item')].find((b) =>
      b.textContent.includes('Jira'),
    );
    item?.click();
    return Boolean(item);
  });
  check('the menu offers a Jira connection', openedMenu);
  await new Promise((r) => setTimeout(r, 400));
  check('the Jira dialog opens', await panel.evaluate(() => !!document.querySelector('.modal')));
  check(
    'the dialog fits the panel',
    await panel.evaluate(() => {
      const box = document.querySelector('.modal')?.getBoundingClientRect();
      return Boolean(box) && box.right <= window.innerWidth && box.width > 200;
    }),
  );

  // Fill in the address and save: the click is the gesture the permission needs.
  await panel.evaluate((base) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const input = document.querySelector('.modal .props-input');
    setter.call(input, base);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, `http://127.0.0.1:${port}`);
  await new Promise((r) => setTimeout(r, 200));
  // A real mouse click: `permissions.request` is rejected without a user gesture,
  // and a synthetic `.click()` from `evaluate` does not count as one.
  const saveAt = await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.modal__actions .props-action')].find(
      (b) => b.textContent === 'Сохранить',
    );
    if (!button) return null;
    const box = button.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  if (saveAt) await panel.mouse.click(saveAt.x, saveAt.y);
  // Headless Chrome never resolves `permissions.request`, so the run waits on a
  // stored row rather than on the dialog closing.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await panel.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.open('structuredtabs');
          request.onsuccess = () => {
            const all = request.result
              .transaction('jiraConnections')
              .objectStore('jiraConnections')
              .getAll();
            all.onsuccess = () => resolve(all.result.length);
          };
        }),
    );
    if (count > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const saved = await panel.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => {
          const all = request.result.transaction('jiraConnections').objectStore('jiraConnections').getAll();
          all.onsuccess = () => resolve(all.result.length);
        };
      }),
  );
  check('the connection is stored', saved === 1, `rows=${saved}`);

  // Configure the folder: the folder's Jira button starts as "connect".
  // Row actions only exist while the row is hovered, and a lost pointer event
  // after the dialog closes leaves them unmounted; retry instead of assuming.
  const folderTitles = async () =>
    panel.evaluate(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes('Проект Atlas'),
      );
      return [...(row?.querySelectorAll('.row-actions button') ?? [])].map((b) => b.title);
    });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const titles = await folderTitles();
    if (titles.includes('Подключить JQL-запрос Jira')) break;
    const point = await panel.evaluate(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes('Проект Atlas'),
      );
      if (!row) return null;
      const box = row.getBoundingClientRect();
      return { x: box.x + 40, y: box.y + box.height / 2 };
    });
    if (!point) break;
    // Two moves: one leaves the previous position, one enters the row.
    await panel.mouse.move(point.x - 30, point.y + 40);
    await panel.mouse.move(point.x, point.y);
    await new Promise((r) => setTimeout(r, 200));
  }
  const configured = await folderTitles();
  check(
    'a folder offers a JQL query',
    configured.includes('Подключить JQL-запрос Jira'),
    configured.join(' | '),
  );

  /*
   * An attached folder must show a drawn icon and keep both entry points.
   *
   * Two bugs lived here: `Icon` accepted any string (`IconName` had widened to
   * `string` through a `Record<string, string>` annotation), so `name="refresh"`
   * rendered an empty `<path>`; and the single button turned from "attach" into
   * "refresh", which made the query impossible to edit afterwards.
   */
  await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Проект Atlas'),
    );
    row?.setAttribute('data-probe', 'jira-folder');
  });
  await panel.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => {
          const tx = request.result.transaction('nodes', 'readwrite');
          const store = tx.objectStore('nodes');
          const all = store.getAll();
          all.onsuccess = () => {
            const folder = all.result.find((n) => n.title.includes('Проект Atlas'));
            if (!folder) return resolve(false);
            folder.jira = { connectionId: 'jira-1', jql: 'project = ATLAS', maxResults: 50 };
            store.put(folder);
            tx.oncomplete = () => resolve(true);
          };
        };
      }),
  );
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 400));

  // Hover, then read the buttons and whether the refresh glyph has a path.
  const probe = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Проект Atlas'),
    );
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  if (probe) {
    await panel.mouse.move(probe.x - 20, probe.y + 30);
    await panel.mouse.move(probe.x, probe.y);
    await new Promise((r) => setTimeout(r, 300));
  }
  const attached = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Проект Atlas'),
    );
    const buttons = [...(row?.querySelectorAll('.row-actions button') ?? [])];
    return {
      titles: buttons.map((b) => b.title),
      paths: buttons.map((b) => b.querySelector('path')?.getAttribute('d') ?? ''),
    };
  });
  check(
    'an attached folder offers both refresh and settings',
    attached.titles.includes('Обновить из Jira') &&
      attached.titles.includes('Настройки запроса Jira'),
    attached.titles.join(' | '),
  );
  const refreshIndex = attached.titles.indexOf('Обновить из Jira');
  check(
    'the refresh icon is actually drawn',
    refreshIndex >= 0 && (attached.paths[refreshIndex] ?? '').length > 10,
    JSON.stringify(attached.paths[refreshIndex]?.slice(0, 20)),
  );

  /*
   * The block brackets its own rows.
   *
   * Both faults here were visible only on screen: the separator was emitted before
   * the folder's children, so it claimed the block started above the notes, and the
   * closing line was emitted after every child, so a note the user keeps below the
   * issues ended up inside the block. The rows are written straight into the
   * database — the shape is what matters, not how it got there.
   */
  await panel.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('nodes', 'readwrite');
          const store = tx.objectStore('nodes');
          const all = store.getAll();
          all.onsuccess = () => {
            const folder = all.result.find((n) => n.title.includes('Проект Atlas'));
            if (!folder) return resolve(false);
            const now = Date.now();
            const put = (order, fields) =>
              store.put({
                id: crypto.randomUUID(),
                workspaceId: folder.workspaceId,
                parentId: folder.id,
                collapsed: false,
                createdAt: now,
                updatedAt: now,
                ...fields,
                order,
              });
            // A note above the block, one issue, and a note the user keeps below.
            put('z1', { type: 'doc', title: 'Заметка над блоком' });
            put('z2', {
              type: 'tab',
              title: 'AT-1 — issue',
              url: 'https://jira.example.com/browse/AT-1',
              tabState: 'saved',
              lockUrl: true,
              status: 'todo',
              jiraIssue: { key: 'AT-1', folderNodeId: folder.id },
            });
            put('z3', { type: 'doc', title: 'Заметка под блоком' });
            tx.oncomplete = () => resolve(true);
          };
        };
      }),
  );
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 400));

  const block = await panel.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const folder = rows.find((r) => r.textContent.includes('Проект Atlas'));
    const order = [
      ...document.querySelectorAll(
        '.app__tree .tree-row, .app__tree .jira-bundle-sep, .app__tree .jira-bundle-end',
      ),
    ].map((el) => {
        if (el.classList.contains('jira-bundle-sep')) return 'SEP';
        if (el.classList.contains('jira-bundle-end')) return 'END';
        return el.textContent.includes('AT-') ? 'ISSUE' : 'ROW';
      });
    const sepEl = document.querySelector('.jira-bundle-sep');
    const endEl = document.querySelector('.jira-bundle-end');
    const sepBox = sepEl?.getBoundingClientRect();
    const folderBox = folder?.getBoundingClientRect();
    const left = (el) => (el ? +el.getBoundingClientRect().left.toFixed(1) : null);
    // The twisty the user aims at: the folder's own caret, and the block's.
    const caret = (row) =>
      [...(row?.children ?? [])].find((c) => (c.getAttribute('class') || '').includes('row-caret'));
    const sepAt = order.indexOf('SEP');
    const endAt = order.indexOf('END');
    return {
      order,
      // The band opens immediately before the first issue and closes right after
      // the last one, so nothing hand-made can sit inside it.
      sepBeforeFirstIssue: sepAt >= 0 && order[sepAt + 1] === 'ISSUE',
      endAfterLastIssue: endAt > 0 && order[endAt - 1] === 'ISSUE',
      firstIssueBeforeEnd: sepAt >= 0 && endAt > sepAt,
      sepLeft: sepBox?.left ?? null,
      folderLeft: folderBox?.left ?? null,
      endLeft: left(endEl),
      sepCaret: left(sepEl?.firstElementChild),
      folderCaret: left(caret(folder)),
      sepBg: sepEl ? getComputedStyle(sepEl).backgroundColor : null,
      endHeight: endEl ? +endEl.getBoundingClientRect().height.toFixed(1) : null,
    };
  });
  check(
    'the band opens before the first issue and closes after the last',
    block.sepBeforeFirstIssue && block.endAfterLastIssue && block.firstIssueBeforeEnd,
    block.order.join(','),
  );
  check(
    'both bands start at the folder they belong to',
    block.sepLeft !== null && block.endLeft !== null && Math.abs(block.sepLeft - block.endLeft) < 1,
    `sep=${block.sepLeft} end=${block.endLeft}`,
  );
  check(
    "the block's twisty sits under the folder's twisty",
    block.sepCaret !== null &&
      block.folderCaret !== null &&
      Math.abs(block.sepCaret - block.folderCaret) <= 1,
    `sepTwisty=${block.sepCaret} folderTwisty=${block.folderCaret}`,
  );
  check(
    'the opening band is a hairline, not a filled row',
    block.sepBg === 'rgba(0, 0, 0, 0)',
    String(block.sepBg),
  );
  check('the closing line is drawn', block.endHeight === 1, `h=${block.endHeight}`);

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  server.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
