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
            status: {
              name: 'In Progress',
              statusCategory: { key: 'indeterminate', colorName: 'inprogress' },
            },
            labels: ['e2e'],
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
            // Valid fractional-index keys (`a7`..`a9`) so real drag-and-drop can
            // generate keys between them without throwing.
            put('a7', { type: 'doc', title: 'Заметка над блоком' });
            put('a8', {
              type: 'tab',
              title: 'AT-1 — issue',
              url: 'https://jira.example.com/browse/AT-1',
              tabState: 'saved',
              lockUrl: true,
              status: 'in_progress',
              jiraIssue: {
                key: 'AT-1',
                folderNodeId: folder.id,
                remoteStatusName: 'In Progress',
                remoteStatusColor: 'blue',
              },
            });
            put('a9', { type: 'doc', title: 'Заметка под блоком' });
            tx.oncomplete = () => resolve(true);
          };
        };
      }),
  );
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 400));

  /*
   * The dot of a synced row follows Jira's own colour rather than the local four
   * states: 260 workflow columns cannot be named by four dots, and the category's
   * colour is what every installation reports. Measured as the painted colour, so
   * a missing rule cannot pass by having the right class name.
   */
  const dot = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('AT-1'),
    );
    const el = row?.querySelector('.row-status');
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      className: el.className,
      color: style.backgroundColor,
      cursor: style.cursor,
      label: el.getAttribute('aria-label'),
    };
  });
  check('a synced row paints the dot in Jira\'s colour', dot?.color === 'rgb(47, 111, 235)', String(dot?.color));

  /*
   * A row synced before colours were read carries no `remoteStatusColor`, and a
   * restored backup can carry any string at all.
   *
   * A synced row shows Jira's answer or nothing. Falling back to the local status
   * painted it red on a guess, and the same guess kept overriding the board's own
   * grey for names like "On Hold". Neutral is the honest answer when Jira did not
   * say. Checked by rewriting the stored value and reloading, which is the same
   * state an older build leaves behind.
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
            const row = all.result.find((n) => n.title.includes('AT-1'));
            if (!row) return resolve(false);
            row.status = 'blocked';
            row.jiraIssue.blocked = true;
            row.jiraIssue.remoteStatusName = 'Blocked';
            delete row.jiraIssue.remoteStatusColor;
            store.put(row);
            tx.oncomplete = () => resolve(true);
          };
        };
      }),
  );
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 300));
  const fallbackDot = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('AT-1'),
    );
    const el = row?.querySelector('.row-status');
    return el ? { className: el.className, color: getComputedStyle(el).backgroundColor } : null;
  });
  check(
    'a synced row with no Jira colour stays neutral, not red',
    fallbackDot?.className.includes('row-status--jira-gray') === true &&
      fallbackDot?.color === 'rgb(92, 102, 114)',
    JSON.stringify(fallbackDot),
  );

  /*
   * The block is a ring, not a repaint. The fill must still be Jira's grey, so the
   * two are measured separately: a rule that tinted the fill would pass a check
   * that only looked for the ring.
   */
  check(
    'a blocked row keeps Jira\'s colour inside a red ring',
    fallbackDot?.className.includes('is-blocked') === true,
    JSON.stringify(fallbackDot),
  );
  const ring = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('AT-1'),
    );
    const el = row?.querySelector('.row-status');
    const style = el ? getComputedStyle(el) : null;
    return {
      fill: style?.backgroundColor,
      shadow: style?.boxShadow,
      label: el?.getAttribute('aria-label'),
    };
  });
  check(
    'the ring is drawn around the fill, not over it',
    typeof ring?.shadow === 'string' && ring.shadow.includes('rgb(209, 36, 47)'),
    String(ring?.shadow),
  );
  check(
    'a blocked row says so in the label',
    ring?.label === 'Заблокировано в Jira: Blocked',
    String(ring?.label),
  );
  check('the synced dot is an indicator, not a toggle', dot?.cursor === 'default', String(dot?.cursor));
  check(
    'the dot names the real Jira status',
    dot?.label === 'Статус в Jira: In Progress',
    String(dot?.label),
  );

  const block = await panel.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const folder = rows.find((r) => r.textContent.includes('Проект Atlas'));
    const tree = document.querySelector('.app__tree');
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
    const endBox = endEl?.getBoundingClientRect();
    const left = (el) => (el ? +el.getBoundingClientRect().left.toFixed(1) : null);
    const folderIcon = folder?.querySelector('.row-type-icon');
    const sepAt = order.indexOf('SEP');
    const endAt = order.indexOf('END');
    return {
      order,
      panelRight: tree ? +tree.getBoundingClientRect().right.toFixed(1) : null,
      // The band opens immediately before the first issue and closes right after
      // the last one, so nothing hand-made can sit inside it.
      sepBeforeFirstIssue: sepAt >= 0 && order[sepAt + 1] === 'ISSUE',
      endAfterLastIssue: endAt > 0 && order[endAt - 1] === 'ISSUE',
      firstIssueBeforeEnd: sepAt >= 0 && endAt > sepAt,
      sepLeft: sepBox ? +sepBox.left.toFixed(1) : null,
      sepRight: sepBox ? +sepBox.right.toFixed(1) : null,
      endLeft: endBox ? +endBox.left.toFixed(1) : null,
      endRight: endBox ? +endBox.right.toFixed(1) : null,
      sepCaret: left(sepEl?.firstElementChild),
      folderIconLeft: left(folderIcon),
      sepBg: sepEl ? getComputedStyle(sepEl).backgroundColor : null,
      /*
       * The closing rule is painted by `::after` inside a taller grab strip, so
       * the hairline's own thickness comes from the pseudo-element, not from the
       * element's box. The rule is a border rather than a 1px background, because
       * only a border is snapped to the device grid: a 1px background centred in a
       * flex line lands on a half pixel and is painted across two device rows at
       * fractional scales, which made this line look twice as thick as the
       * opening one. So the thickness is the border width plus the box height.
       */
      endHeight: endEl
        ? +(
            (parseFloat(getComputedStyle(endEl, '::after').height) || 0) +
            (parseFloat(getComputedStyle(endEl, '::after').borderTopWidth) || 0)
          ).toFixed(1)
        : null,
      endLineWidth: endEl
        ? +(parseFloat(getComputedStyle(endEl, '::after').width) || 0).toFixed(1)
        : null,
      endStripHeight: endBox ? +endBox.height.toFixed(1) : null,
      // The opening rule is painted the same way: a border on `::after`.
      sepRuleHeight: sepEl
        ? +(
            (parseFloat(getComputedStyle(sepEl, '::after').height) || 0) +
            (parseFloat(getComputedStyle(sepEl, '::after').borderTopWidth) || 0)
          ).toFixed(1)
        : null,
    };
  });
  check(
    'the band opens before the first issue and closes after the last',
    block.sepBeforeFirstIssue && block.endAfterLastIssue && block.firstIssueBeforeEnd,
    block.order.join(','),
  );
  check(
    'both bands align with the folder icon and stop short of the panel edge',
    block.sepLeft !== null &&
      block.endLeft !== null &&
      block.folderIconLeft !== null &&
      block.panelRight !== null &&
      Math.abs(block.sepLeft - block.folderIconLeft) <= 1 &&
      Math.abs(block.endLeft - block.folderIconLeft) <= 1 &&
      block.panelRight - block.sepRight >= 10 &&
      Math.abs(block.sepRight - block.endRight) <= 1,
    `icon=${block.folderIconLeft} sep=[${block.sepLeft},${block.sepRight}] end=[${block.endLeft},${block.endRight}] panel=${block.panelRight}`,
  );
  check(
    "the block's twisty sits under the folder's icon",
    block.sepCaret !== null &&
      block.folderIconLeft !== null &&
      block.sepCaret >= block.folderIconLeft &&
      block.sepCaret - block.folderIconLeft <= 3,
    `sepTwisty=${block.sepCaret} folderIcon=${block.folderIconLeft}`,
  );
  check(
    'the opening band is a hairline, not a filled row',
    block.sepBg === 'rgba(0, 0, 0, 0)',
    String(block.sepBg),
  );
  check('the closing line is drawn', block.endHeight === 1, `h=${block.endHeight}`);
  /*
   * Both rules must be the same weight.
   *
   * They were: 1px of `--border-strong` each. What differed was where the paint
   * landed. The opening rule was a 1px background centred in a flex line, so at a
   * fractional scale it fell on a half pixel and was spread over two device rows,
   * while the closing rule started from a whole pixel and stayed one row. On a
   * 1.25 display the opening line was literally twice as thick. Comparing the two
   * computed thicknesses here keeps them from drifting apart again.
   */
  check(
    'both rules are the same weight',
    block.sepRuleHeight !== null && Math.abs(block.sepRuleHeight - block.endHeight) < 0.01,
    `top=${block.sepRuleHeight} bottom=${block.endHeight}`,
  );
  check(
    'the closing line spans the block, not the panel',
    block.endLineWidth !== null &&
      Math.abs(block.endLineWidth - (block.endRight - block.endLeft)) <= 1,
    `line=${block.endLineWidth} strip=[${block.endLeft},${block.endRight}]`,
  );

  // Even when `.app__tree` overflows vertically, `flex: 0 0 auto` keeps the 1px
  // closing line from collapsing to 0px.
  await panel.setViewport({ width: 380, height: 260 });
  await new Promise((r) => setTimeout(r, 150));
  const overflowEndHeight = await panel.evaluate(() => {
    const tree = document.querySelector('.app__tree');
    const end = document.querySelector('.jira-bundle-end');
    return {
      overflows: tree ? tree.scrollHeight > tree.clientHeight : false,
      height: end
        ? +(
            (parseFloat(getComputedStyle(end, '::after').height) || 0) +
            (parseFloat(getComputedStyle(end, '::after').borderTopWidth) || 0)
          ).toFixed(1)
        : null,
    };
  });
  check(
    'the closing line stays 1px tall when the tree overflows',
    overflowEndHeight.overflows && overflowEndHeight.height === 1,
    JSON.stringify(overflowEndHeight),
  );
  await panel.setViewport({ width: 380, height: 760 });
  await new Promise((r) => setTimeout(r, 150));

  /*
   * The other direction has to work too: the closing line is a drop target for
   * "below the answers", so a note dragged from above the block can be parked
   * under it. Aimed at the middle of the strip, which is what a user sees.
   */
  const belowPoints = await panel.evaluate(() => {
    const note = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Заметка над блоком'),
    );
    const end = document.querySelector('.jira-bundle-end');
    if (!note || !end) return null;
    const nb = note.getBoundingClientRect();
    const eb = end.getBoundingClientRect();
    return {
      from: { x: nb.left + 80, y: nb.top + nb.height / 2 },
      to: { x: eb.left + 60, y: eb.top + eb.height / 2 },
      stripH: eb.height,
    };
  });
  let belowHover = false;
  if (belowPoints) {
    await panel.mouse.move(belowPoints.from.x, belowPoints.from.y);
    await panel.mouse.down();
    for (let step = 1; step <= 15; step += 1) {
      await panel.mouse.move(
        belowPoints.from.x + ((belowPoints.to.x - belowPoints.from.x) * step) / 15,
        belowPoints.from.y + ((belowPoints.to.y - belowPoints.from.y) * step) / 15,
      );
      await new Promise((r) => setTimeout(r, 20));
    }
    // React paints the highlight on the next frame, not inside the move loop.
    await new Promise((r) => setTimeout(r, 120));
    belowHover = await panel.evaluate(() =>
      document.querySelector('.jira-bundle-end')?.classList.contains('is-drop-after'),
    );
    await panel.mouse.up();
    await new Promise((r) => setTimeout(r, 300));
  }
  const afterDownDrag = await panel.evaluate(() => {
    const items = [
      ...document.querySelectorAll('.app__tree .tree-row, .app__tree .jira-bundle-sep'),
    ].map((el) =>
      el.classList.contains('jira-bundle-sep')
        ? 'SEP'
        : el.querySelector('.row-title')?.textContent?.trim(),
    );
    const noteAt = items.findIndex((t) => t?.startsWith('Заметка над блоком'));
    const lastIssueAt = items.findLastIndex((t) => /^[A-Z]+-\d+/.test(t ?? ''));
    return { items, noteBelowBlock: noteAt > lastIssueAt && lastIssueAt >= 0 };
  });
  check(
    'the closing line lights up as a drop target',
    belowHover === true,
    String(belowHover),
  );
  check(
    'a row can be dragged below the Jira block',
    afterDownDrag.noteBelowBlock,
    afterDownDrag.items.join(' | '),
  );

  // Fold the Jira block shut and drag the note onto `.jira-bundle-sep` to move
  // it above the collapsed block.
  await panel.click('.jira-bundle-sep');
  await new Promise((r) => setTimeout(r, 200));
  const dragPoints = await panel.evaluate(() => {
    const note = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Заметка под блоком'),
    );
    const sep = document.querySelector('.jira-bundle-sep');
    if (!note || !sep) return null;
    const nb = note.getBoundingClientRect();
    const sb = sep.getBoundingClientRect();
    return {
      from: { x: nb.left + 80, y: nb.top + nb.height / 2 },
      to: { x: sb.left + 40, y: sb.top + sb.height / 2 },
    };
  });
  if (dragPoints) {
    await panel.mouse.move(dragPoints.from.x, dragPoints.from.y);
    await panel.mouse.down();
    for (let step = 1; step <= 15; step += 1) {
      await panel.mouse.move(
        dragPoints.from.x + ((dragPoints.to.x - dragPoints.from.x) * step) / 15,
        dragPoints.from.y + ((dragPoints.to.y - dragPoints.from.y) * step) / 15,
      );
      await new Promise((r) => setTimeout(r, 20));
    }
    await panel.mouse.up();
    await new Promise((r) => setTimeout(r, 300));
  }
  const afterCollapseDrag = await panel.evaluate(() => {
    const items = [
      ...document.querySelectorAll('.app__tree .tree-row, .app__tree .jira-bundle-sep'),
    ].map((el) =>
      el.classList.contains('jira-bundle-sep')
        ? 'SEP'
        : el.querySelector('.row-title')?.textContent?.trim(),
    );
    const noteAt = items.findIndex((t) => t?.startsWith('Заметка под блоком'));
    const sepAt = items.indexOf('SEP');
    return { items, noteAboveSep: noteAt >= 0 && sepAt > noteAt };
  });
  check(
    'a row can be dragged above a collapsed Jira block',
    afterCollapseDrag.noteAboveSep,
    afterCollapseDrag.items.join(' | '),
  );


  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  server.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
