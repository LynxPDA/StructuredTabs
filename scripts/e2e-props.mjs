/**
 * End-to-end check: the row properties card edits the live database.
 *
 *   npm run build:chrome && node scripts/e2e-props.mjs
 */
import path from 'node:path';
import puppeteer from 'puppeteer';
import { seed } from './seed.mjs';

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
  await seed(panel);
  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row');
  await new Promise((r) => setTimeout(r, 700));

  /*
   * A coloured row and a plain row of the same depth must share the title's x.
   * The stripe occupies a fixed slot in every row; an inherited hue only fades.
   */
  const titleLeft = (label) =>
    panel.evaluate((text) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes(text),
      );
      const title = row?.querySelector('.row-title');
      return title ? title.getBoundingClientRect().left : null;
    }, label);
  const alignedAtRest = {
    colored: await titleLeft('Проект Atlas'),
    plain: await titleLeft('Почитать позже'),
    inherited: await titleLeft('Atlas — тех. задание'),
    nestedPlain: await titleLeft('IndexedDB в расширениях'),
  };
  check(
    'coloured and plain rows share the title x',
    alignedAtRest.colored != null &&
      alignedAtRest.plain != null &&
      Math.abs(alignedAtRest.colored - alignedAtRest.plain) < 0.5,
    JSON.stringify({ colored: alignedAtRest.colored, plain: alignedAtRest.plain }),
  );
  check(
    'inherited and plain child rows share the title x',
    alignedAtRest.inherited != null &&
      alignedAtRest.nestedPlain != null &&
      Math.abs(alignedAtRest.inherited - alignedAtRest.nestedPlain) < 0.5,
    JSON.stringify({ inherited: alignedAtRest.inherited, plain: alignedAtRest.nestedPlain }),
  );
  const hoverPoint = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('Проект Atlas'),
    );
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return { x: box.x + 60, y: box.y + box.height / 2 };
  });
  let alignedOnHover = null;
  if (hoverPoint) {
    await panel.mouse.move(hoverPoint.x, hoverPoint.y);
    await new Promise((r) => setTimeout(r, 300));
    alignedOnHover = { colored: await titleLeft('Проект Atlas'), plain: await titleLeft('Почитать позже') };
  }
  check(
    'hovering keeps the title x aligned',
    alignedOnHover != null && Math.abs(alignedOnHover.colored - alignedOnHover.plain) < 0.5,
    JSON.stringify(alignedOnHover),
  );

  /** Hovers a row so its action buttons render, then opens the card. */
  const openCard = async (title) => {
    const point = await panel.evaluate((label) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes(label),
      );
      if (!row) return null;
      const box = row.getBoundingClientRect();
      return { x: box.x + 40, y: box.y + box.height / 2 };
    }, title);
    if (!point) return false;
    await panel.mouse.move(point.x, point.y);
    await new Promise((r) => setTimeout(r, 300));
    return panel.evaluate((label) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) =>
        r.textContent.includes(label),
      );
      const button = row?.querySelector('[title="Свойства"]');
      button?.click();
      return Boolean(button);
    }, title);
  };

  const nodeOf = (title) =>
    panel.evaluate(
      (label) =>
        new Promise((resolve) => {
          const request = indexedDB.open('structuredtabs');
          request.onsuccess = () => {
            const all = request.result.transaction('nodes').objectStore('nodes').getAll();
            all.onsuccess = () => {
              const node = all.result.find((n) => n.title === label);
              resolve(
                node
                  ? {
                      status: node.status,
                      startDate: node.startDate,
                      dueDate: node.dueDate,
                      labels: node.labels,
                      inlineNote: node.inlineNote,
                      type: node.type,
                    }
                  : null,
              );
            };
          };
        }),
      title,
    );

  check('the properties card opens', await openCard('План спринта'));
  await new Promise((r) => setTimeout(r, 400));
  const drawer = await panel.evaluate(() => ({
    open: Boolean(document.querySelector('.props-drawer')),
    segments: document.querySelectorAll('.props-segment').length,
    dates: document.querySelectorAll('.props-input--date').length,
    // The palette moved out of the card: the row's accent stripe is the control.
    colors: document.querySelectorAll('.props-drawer .props-color').length,
    stripe: Boolean(document.querySelector('.tree-row.has-accent .row-accent')),
  }));
  check('the card shows status segments', drawer.segments === 4, `segments=${drawer.segments}`);
  check('the card shows two date fields', drawer.dates === 2);
  check('the card no longer duplicates the palette', drawer.colors === 0, `colors=${drawer.colors}`);
  // A card wider than the panel would be unusable in the sidebar.
  const fits = await panel.evaluate(() => {
    const card = document.querySelector('.props-drawer')?.getBoundingClientRect();
    return Boolean(card) && card.right <= window.innerWidth && card.width > 200;
  });
  check('the card fits inside the panel', fits);

  // Status.
  await panel.evaluate(() => {
    [...document.querySelectorAll('.props-segment')]
      .find((b) => b.textContent === 'In Progress')
      ?.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  check('a status segment is saved', (await nodeOf('План спринта'))?.status === 'in_progress');

  // Dates are typed day-first and committed on Enter or blur. Real typing is
  // used here: a synthetic `blur` does not reach React, which delegates
  // `onBlur` through `focusout`, so the commit would never run.
  for (const [index, text] of [
    [0, '05.01.2026'],
    [1, '19.01.2026'],
  ]) {
    await panel.evaluate((i) => {
      document.querySelectorAll('.props-input--date')[i]?.focus();
    }, index);
    await panel.keyboard.type(text, { delay: 12 });
    await panel.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 500));
  const dated = await nodeOf('План спринта');
  check('the start date is saved', dated?.startDate === '2026-01-05', dated?.startDate);
  check('the due date is saved', dated?.dueDate === '2026-01-19', dated?.dueDate);

  /*
   * The labels field is gone, and gone is what gets checked.
   *
   * Removing a promise without checking it stayed removed is how it comes back:
   * the property still exists on the node, so a stray re-render or a merge that
   * resurrects the old block would be silent.
   */
  check(
    'the labels field is gone from the card',
    (await panel.evaluate(() => ({
      chips: document.querySelectorAll('.props-chip').length,
      input: document.querySelectorAll('.props-input--label').length,
      row: document.querySelectorAll('.props-labels').length,
    }))).input === 0,
    await panel.evaluate(() => document.querySelector('.props-drawer')?.textContent?.includes('Лейблы')),
  );

  // The note is debounced; wait past it.
  await panel.evaluate(() => {
    const area = document.querySelector('.props-textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, 'Свериться с командой');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 900));
  check(
    'the short note is saved',
    (await nodeOf('План спринта'))?.inlineNote === 'Свериться с командой',
  );

  const pills = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) =>
      r.textContent.includes('План спринта'),
    );
    return [...(row?.querySelectorAll('.row-pill') ?? [])].map((p) => p.textContent);
  });
  check('the row shows a day-first due pill', pills.some((p) => p.includes('19.01')), pills.join(' | '));
  /*
   * No label pill either: the row used to show the first label next to the
   * title, and that was the second place labels appeared. A pill that outlived
   * the field would be a label the user cannot see, edit or remove.
   */
  check(
    'the row shows no label pill',
    !pills.some((p) => p.includes('release')),
    pills.join(' | '),
  );

  // Searching by a label must find the row. The search row is behind the
  // filter toggle now, so it has to be revealed first.
  await panel.evaluate(() => {
    const button = [...document.querySelectorAll('.icon-button')].find(
      (b) => b.getAttribute('title') === 'Фильтр и поиск',
    );
    button?.click();
  });
  await panel.waitForSelector('.search input');
  await panel.evaluate(() => {
    const input = document.querySelector('.search input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'release');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 600));
  const found = await panel.evaluate(() =>
    [...document.querySelectorAll('.tree-row')].map((r) => r.textContent),
  );
  /*
   * Search no longer matches a label, because nothing can set one any more. The
   * check is inverted rather than deleted: it documents that the label stopped
   * being a way to find a row, which is the visible half of removing it.
   */
  check(
    'a label is no longer searchable',
    !found.some((t) => t.includes('План спринта')),
    `${found.length} rows`,
  );

  /*
   * The card belongs to the selected row. It used to stay open on a row the user
   * had navigated away from, so the card described one row while the highlight and
   * the row actions described another.
   */
  const cardsOpen = () => panel.evaluate(() => document.querySelectorAll('.props-drawer').length);
  const selectedTitles = () =>
    panel.evaluate(() =>
      [...document.querySelectorAll('.tree-row.is-selected')].map((r) => r.textContent),
    );
  const clickRow = async (title, modifiers = {}) => {
    await panel.evaluate(
      ({ label, mods }) => {
        const row = [...document.querySelectorAll('.tree-row')].find((r) =>
          r.textContent.includes(label),
        );
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...mods }));
      },
      { label: title, mods: modifiers },
    );
    await new Promise((r) => setTimeout(r, 300));
  };

  /*
   * Clear the filter first: the check above left "release" in the search box, so
   * the tree held no rows and nothing to click.
   */
  await panel.evaluate(() => {
    const input = document.querySelector('.search input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await panel.waitForFunction(() => document.querySelectorAll('.tree-row').length > 1);
  await new Promise((r) => setTimeout(r, 400));

  /*
   * `openCard` toggles, and earlier checks leave the card open on this very row, so
   * an unconditional open would close it. Close it through its own button first.
   */
  await panel.evaluate(() => {
    const wrap = document.querySelector('.props-drawer')?.closest('.tree-row-wrap');
    // An open card renames the button: it is a toggle, and the label says so.
    wrap?.querySelector('[title="Свернуть свойства"], [title="Свойства"]')?.click();
  });
  await new Promise((r) => setTimeout(r, 300));
  check(
    'the card closes from its button',
    (await panel.evaluate(() => document.querySelectorAll('.props-drawer').length)) === 0,
  );

  await openCard('План спринта');
  const afterOpen = await selectedTitles();
  check('the card selects its own row', afterOpen.some((t) => t.includes('План спринта')));

  await clickRow('MDN');
  check('clicking another row closes the card', (await cardsOpen()) === 0);

  await openCard('План спринта');
  await clickRow('MDN', { ctrlKey: true });
  check('a multi-row selection closes the card', (await cardsOpen()) === 0);

  await openCard('План спринта');
  await new Promise((r) => setTimeout(r, 250));
  check('the card stays while its row is the selection', (await cardsOpen()) === 1);

  /*
   * The dashed strip below the last row appends to the root.
   *
   * It lit up on hover but dropped nothing: `isRoot` compared the drop target's
   * element against the column, while the strip is a different element that writes
   * `root: true` into its payload. The empty workspace worked — there the column
   * *is* the target — which is why this needed a tree with rows on screen. The
   * gesture is replayed with the real mouse: a synthetic DragEvent never reaches
   * Pragmatic DnD.
   */
  const depthOf = (pad) => (pad - 4) / 14;
  const rowDepths = () =>
    panel.evaluate(() =>
      [...document.querySelectorAll('.tree-row')].map((r) => ({
        text: r.textContent.replace(/\s+/g, ' ').trim().slice(0, 24),
        depth: Number.parseInt(r.style.paddingLeft) || 0,
      })),
    );

  const deepRow = await panel.evaluate(() => {
    const rows = [...document.querySelectorAll('.tree-row')];
    const deep = rows.filter((r) => (Number.parseInt(r.style.paddingLeft) || 0) >= 24);
    const source = deep[deep.length - 1] ?? rows[rows.length - 1];
    const tail = document.querySelector('.tree-tail');
    if (!source || !tail) return null;
    const from = source.getBoundingClientRect();
    const to = tail.getBoundingClientRect();
    return {
      text: source.textContent.replace(/\s+/g, ' ').trim().slice(0, 24),
      pad: Number.parseInt(source.style.paddingLeft) || 0,
      from: { x: from.x + 80, y: from.y + from.height / 2 },
      to: { x: to.x + to.width / 2, y: to.y + 12 },
    };
  });

  if (deepRow) {
    const before = await rowDepths();
    await panel.mouse.move(deepRow.from.x, deepRow.from.y);
    await panel.mouse.down();
    for (let step = 1; step <= 18; step += 1) {
      await panel.mouse.move(
        deepRow.from.x + ((deepRow.to.x - deepRow.from.x) * step) / 18,
        deepRow.from.y + ((deepRow.to.y - deepRow.from.y) * step) / 18,
      );
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, 300));
    await panel.mouse.up();
    await new Promise((r) => setTimeout(r, 900));

    const after = await rowDepths();
    const moved = after.find((r) => r.text === deepRow.text);
    check('a nested row dropped on the tail moves to the root', moved !== undefined && depthOf(moved.depth) === 0, `pad ${deepRow.pad} -> ${moved?.depth}`);
    check('and the tree keeps every row', after.length === before.length, `${before.length} -> ${after.length}`);
    check('the row lands last', after[after.length - 1]?.text === deepRow.text);
  } else {
    check('a nested row was available to drag', false);
  }

  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
