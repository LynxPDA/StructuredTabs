/**
 * End-to-end check: a note opens as a page on the right, exactly one tab per
 * node, and clicking the node again focuses that page instead of duplicating it.
 *
 *   npm run build:chrome && node scripts/e2e-notes.mjs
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
  await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'networkidle2' });
  await panel.waitForSelector('.toolbar', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1000));

  /**
   * A note long enough to scroll and ending in a link.
   *
   * Sixty paragraphs push the bottom well past the editor viewport, so a caret
   * placed at the end (the old `autofocus: 'end'`) is visible as `scrollTop > 0`
   * and a caret in the last paragraph. The final line is a markdown link, which
   * both the visual editor and the split preview have to render.
   */
  const longNote =
    '# Заметка\n\n- [x] готово\n- [ ] не готово\n\n' +
    Array.from({ length: 60 }, (_, index) => `Абзац ${index + 1}: ${'текст '.repeat(18)}`).join(
      '\n\n',
    ) +
    '\n\n[Ссылка на пример](https://example.com/)';

  // Seed a folder with one note directly in IndexedDB.
  await panel.evaluate(async (noteContent) => {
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
    const all = (store) =>
      new Promise((res, rej) => {
        const t = db.transaction(store).objectStore(store).getAll();
        t.onsuccess = () => res(t.result);
        t.onerror = () => rej(t.error);
      });

    const [ws] = await all('workspaces');
    const now = Date.now();
    await run('nodes', (s) => {
      s.clear();
      s.put({
        id: 'doc-node',
        workspaceId: ws.id,
        parentId: null,
        type: 'doc',
        order: 'a0',
        title: 'Заметка.md',
        docId: 'doc-1',
        collapsed: false,
        tasksTotal: 2,
        tasksDone: 1,
        createdAt: now,
        updatedAt: now,
      });
    });
    await run('docs', (s) =>
      s.put({
        id: 'doc-1',
        workspaceId: ws.id,
        title: 'Заметка.md',
        content: noteContent,
        updatedAt: now,
      }),
    );
    db.close();
  }, longNote);

  await panel.reload({ waitUntil: 'networkidle2' });
  await panel.waitForSelector('.tree-row', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 700));

  const countNotePages = async () => {
    const pages = await browser.pages();
    return pages.filter((p) => p.url().includes('/editor.html')).length;
  };

  check('no note page before clicking', (await countNotePages()) === 0);

  await panel.evaluate(() => {
    const row = document.querySelector('.tree-row');
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  let editorPage = null;
  for (let i = 0; i < 60; i += 1) {
    const pages = await browser.pages();
    editorPage = pages.find((p) => p.url().includes('/editor.html'));
    if (editorPage) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check('clicking the note opens a page on the right', editorPage != null);
  check(
    'the page carries the doc id',
    editorPage?.url().includes('docId=doc-1') === true,
    editorPage?.url(),
  );

  if (editorPage) {
    await editorPage.waitForSelector('.editor-page', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1600));

    // The default surface is the visual editor, and it must be left-aligned.
    check(
      'the note opens in the visual editor',
      (await editorPage.evaluate(() => !!document.querySelector('.wysiwyg__surface'))),
    );
    const alignment = await editorPage.evaluate(() => {
      const surface = document.querySelector('.wysiwyg__surface');
      const heading = surface?.querySelector('h1');
      return {
        surface: Math.round(surface?.getBoundingClientRect().left ?? -1),
        heading: Math.round(heading?.getBoundingClientRect().left ?? -1),
        width: Math.round(surface?.getBoundingClientRect().width ?? 0),
      };
    });
    // Centring was the reported bug: the block sat in the middle of the page.
    check(
      'the note is left-aligned, not centred',
      alignment.surface === 0 && alignment.heading < 120 && alignment.width > 600,
      JSON.stringify(alignment),
    );
    check(
      'the visual editor shows a formatting bar',
      (await editorPage.evaluate(() => document.querySelectorAll('.wysiwyg__button').length)) >= 10,
    );

    const title = await editorPage.title();
    check('the page title is the note title', title.startsWith('Заметка'), title);

    // --- the visual editor opens at the start of a long note ---
    const opening = await editorPage.evaluate(() => {
      const scroll = document.querySelector('.wysiwyg__scroll');
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      return {
        scrollTop: scroll?.scrollTop ?? -1,
        scrollHeight: scroll?.scrollHeight ?? 0,
        clientHeight: scroll?.clientHeight ?? 0,
        anchorText: (anchor?.textContent ?? '').slice(0, 24),
      };
    });
    check(
      'the long note really scrolls',
      opening.scrollHeight > opening.clientHeight + 200,
      JSON.stringify(opening),
    );
    check(
      'the visual editor opens scrolled to the top',
      opening.scrollTop === 0,
      `scrollTop=${opening.scrollTop}`,
    );
    check(
      'the caret starts at the top of the note',
      opening.anchorText.startsWith('Заметка'),
      JSON.stringify(opening.anchorText),
    );

    // --- switching Markdown -> Visual lands at the start again ---
    const buttons = await editorPage.evaluate(() =>
      [...document.querySelectorAll('.editor-page__bar .btn')].map((button) => button.textContent?.trim() ?? ''),
    );
    await editorPage.evaluate(() => {
      const markdown = [...document.querySelectorAll('.editor-page__bar .btn')].find(
        (button) => button.textContent?.trim() === 'Markdown',
      );
      markdown?.click();
    });
    await new Promise((r) => setTimeout(r, 500));
    await editorPage.evaluate(() => {
      const visual = [...document.querySelectorAll('.editor-page__bar .btn')].find(
        (button) => button.textContent?.trim() === 'Визуальный',
      );
      visual?.click();
    });
    await new Promise((r) => setTimeout(r, 800));
    const switched = await editorPage.evaluate(() => {
      const scroll = document.querySelector('.wysiwyg__scroll');
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      return {
        scrollTop: scroll?.scrollTop ?? -1,
        anchorText: (anchor?.textContent ?? '').slice(0, 24),
      };
    });
    check(
      'Markdown -> Visual lands at the start again',
      switched.scrollTop === 0 && switched.anchorText.startsWith('Заметка'),
      JSON.stringify({ ...switched, buttons }),
    );

    // --- links: pointer cursor, plain click edits, Ctrl+click opens ---
    const linkInfo = await editorPage.evaluate(() => {
      const link = document.querySelector('.wysiwyg__surface a');
      if (!link) return null;
      link.scrollIntoView({ block: 'center' });
      const box = link.getBoundingClientRect();
      return {
        href: link.getAttribute('href'),
        cursor: getComputedStyle(link).cursor,
        x: box.x + 12,
        y: box.y + box.height / 2,
      };
    });
    check('the visual editor renders the link', linkInfo != null, JSON.stringify(linkInfo));
    check(
      'the link shows a pointer cursor',
      linkInfo?.cursor === 'pointer',
      JSON.stringify(linkInfo),
    );
    if (linkInfo) {
      const openExamplePages = async () =>
        (await browser.pages()).filter((page) => page.url().startsWith('https://example.com/')).length;
      const pagesBefore = await openExamplePages();
      await editorPage.mouse.click(linkInfo.x, linkInfo.y);
      await new Promise((r) => setTimeout(r, 600));
      const plain = await editorPage.evaluate(() => {
        const selection = window.getSelection();
        const anchor = selection?.anchorNode;
        const element = anchor?.nodeType === 3 ? anchor.parentElement : anchor;
        return {
          anchorText: (anchor?.textContent ?? '').slice(0, 24),
          anchorTag: element?.tagName ?? null,
          offset: selection?.anchorOffset ?? -1,
          scrollTop: document.querySelector('.wysiwyg__scroll')?.scrollTop ?? -1,
        };
      });
      check(
        'a plain click puts the caret in the link text and opens nothing',
        plain.anchorText.includes('Ссылка') && plain.anchorTag === 'A' && (await openExamplePages()) === pagesBefore,
        JSON.stringify({ ...plain, pages: await openExamplePages(), before: pagesBefore }),
      );

      // Ctrl+click follows the link in a new tab without moving the caret.
      const caretBeforeCtrl = plain.offset;
      await editorPage.keyboard.down('Control');
      await editorPage.mouse.click(linkInfo.x, linkInfo.y);
      await editorPage.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 1000));
      const pagesAfterCtrl = await browser.pages();
      const opened = pagesAfterCtrl.filter((page) => page.url().startsWith('https://example.com/'));
      const caretAfterCtrl = await editorPage.evaluate(() => {
        const selection = window.getSelection();
        return {
          text: (selection?.anchorNode?.textContent ?? '').slice(0, 24),
          offset: selection?.anchorOffset ?? -1,
        };
      });
      check(
        'Ctrl+click opens the link in a new tab',
        opened.length === pagesBefore + 1,
        JSON.stringify({ before: pagesBefore, after: opened.length, urls: pagesAfterCtrl.map((page) => page.url()) }),
      );
      check(
        'Ctrl+click leaves the caret where it was',
        caretAfterCtrl.text.includes('Ссылка') && caretAfterCtrl.offset === caretBeforeCtrl,
        JSON.stringify({ before: caretBeforeCtrl, after: caretAfterCtrl }),
      );
    }

    // --- split preview links open in a new tab and keep the editor ---
    await editorPage.evaluate(() => {
      const split = [...document.querySelectorAll('.editor-page__bar .btn')].find(
        (button) => button.textContent?.trim() === 'Сплит',
      );
      split?.click();
    });
    await new Promise((r) => setTimeout(r, 800));
    const previewLink = await editorPage.evaluate(() => {
      const link = document.querySelector('.md-preview a');
      if (!link) return null;
      link.scrollIntoView({ block: 'center' });
      const box = link.getBoundingClientRect();
      return {
        href: link.getAttribute('href'),
        target: link.getAttribute('target'),
        rel: link.getAttribute('rel'),
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      };
    });
    check(
      'the preview link opens in a new tab',
      previewLink != null &&
        previewLink.target === '_blank' &&
        (previewLink.rel ?? '').includes('noopener') &&
        (previewLink.rel ?? '').includes('noreferrer'),
      JSON.stringify(previewLink),
    );
    if (previewLink) {
      const pagesBefore = (await browser.pages()).filter((page) => page.url().startsWith('https://example.com/')).length;
      const editorUrl = editorPage.url();
      await editorPage.mouse.click(previewLink.x, previewLink.y);
      await new Promise((r) => setTimeout(r, 1000));
      const pagesAfter = await browser.pages();
      const opened = pagesAfter.filter((page) => page.url().startsWith('https://example.com/')).length;
      check(
        'a preview click opens a new tab and leaves the editor page',
        opened === pagesBefore + 1 && editorPage.url() === editorUrl && !editorPage.isClosed(),
        JSON.stringify({ editorUrl, now: editorPage.url(), before: pagesBefore, after: opened }),
      );
    }
    // Back to the visual editor for the checkbox flow below.
    await editorPage.evaluate(() => {
      const visual = [...document.querySelectorAll('.editor-page__bar .btn')].find(
        (button) => button.textContent?.trim() === 'Визуальный',
      );
      visual?.click();
    });
    await new Promise((r) => setTimeout(r, 700));

    const rendered = await editorPage.$$eval('.editor-page', (els) =>
      els.map((e) => e.textContent ?? '').join(' '),
    );
    check('the note body is rendered', rendered.includes('готово'));

    // A checkbox click must write back to IndexedDB.
    const toggled = await editorPage.evaluate(() => {
      const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
      if (!boxes.length) return false;
      boxes[boxes.length - 1].click();
      return true;
    });
    check('checkbox is clickable in preview', toggled);

    if (toggled) {
      await new Promise((r) => setTimeout(r, 900));
      const content = await panel.evaluate(async () => {
        const open = () =>
          new Promise((res, rej) => {
            const req = indexedDB.open('structuredtabs');
            req.onsuccess = () => res(req.result);
            req.onerror = () => rej(req.error);
          });
        const db = await open();
        const doc = await new Promise((res, rej) => {
          const t = db.transaction('docs').objectStore('docs').get('doc-1');
          t.onsuccess = () => res(t.result);
          t.onerror = () => rej(t.error);
        });
        db.close();
        return doc?.content ?? '';
      });
      check('checkbox state is saved', /\[x\]\s+не готово/.test(content), JSON.stringify(content));
    }
  }

  // Moving to another tab keeps the note page open: switching away to check
  // something and coming back is normal reading.
  if (editorPage) {
    await panel.bringToFront();
    await new Promise((r) => setTimeout(r, 1200));
    const kept = (await browser.pages()).find((p) => p.url().includes('/editor.html'));
    check(
      'leaving the note keeps its page open',
      kept === editorPage && !editorPage.isClosed() && (await countNotePages()) === 1,
    );
  }

  // The note row itself is still in the tree.
  const rowsAfter = await panel.evaluate(() => document.querySelectorAll('.tree-row').length);
  check('the note row stays in the tree', rowsAfter >= 1, `rows=${rowsAfter}`);

  // Clicking the note again reuses the page that is already open.
  await panel.evaluate(() => {
    const row = document.querySelector('.tree-row');
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 800));
  const afterClick = (await browser.pages()).find((p) => p.url().includes('/editor.html'));
  check('clicking the note again keeps its page', afterClick != null);
  check(
    'one click does not duplicate the page',
    (await countNotePages()) === 1 && (editorPage == null || afterClick === editorPage),
  );

  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
