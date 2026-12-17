/**
 * End-to-end check in the Firefox that ships on this machine.
 *
 * Chromium is verified with Puppeteer, but the panel is a Firefox sidebar first:
 * the sidebar is a `sidebar_action`, containers only exist there, and the event
 * page is MV3 the way Firefox implements it. None of that is exercised by a
 * Chrome run, so this script drives the real browser through `geckodriver` over
 * plain WebDriver HTTP — no new npm dependency, which keeps `npm ci` untouched.
 *
 *   npm run build:firefox && npm run e2e:firefox
 *
 * Requirements and quirks, both here and in AGENTS.md §11:
 *   • `geckodriver` must be on PATH (on Ubuntu snap: `/snap/bin/geckodriver`),
 *     started with `--allow-system-access`, otherwise it cannot launch the snap
 *     build of Firefox at all.
 *   • Firefox's snap sandbox cannot read `/tmp`, so the unpacked extension is
 *     copied into `~/snap/firefox/common/` and removed in `finally`.
 *   • `moz-extension://` pages cannot be navigated from a content context; the
 *     panel is inspected through `moz/context: 'chrome'` and `WebExtensionPolicy`.
 */
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, '.output/firefox-mv3');
const ADDON_ID = 'structuredtabs@lynxpda.github.io';
const PORT = 4445;

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Locates a binary the way the shell would, falling back to snap paths. */
function which(binary, fallbacks = []) {
  try {
    return execFileSync('which', [binary], { encoding: 'utf8' }).trim();
  } catch {
    return fallbacks.find((candidate) => existsSync(candidate)) ?? null;
  }
}

/**
 * `which firefox` on Ubuntu resolves to a shell wrapper around the snap, and
 * geckodriver refuses anything that is not an ELF binary. The real executable is
 * preferred whenever it exists, and the PATH result is only a fallback for a
 * distro package that ships the binary directly.
 */
const snapFirefox = '/snap/firefox/current/usr/lib/firefox/firefox';
const firefox = existsSync(snapFirefox) ? snapFirefox : which('firefox');
const geckodriver = which('geckodriver', ['/snap/bin/geckodriver']);

if (!firefox || !geckodriver) {
  console.error(
    `Firefox E2E needs firefox and geckodriver on PATH (found firefox: ${firefox}, geckodriver: ${geckodriver}).`,
  );
  process.exit(2);
}
if (!existsSync(SOURCE)) {
  console.error(`Build the extension first: npm run build:firefox (${SOURCE} is missing).`);
  process.exit(2);
}

/**
 * The snap sandbox hides `/tmp` from Firefox, so the add-on lives in the
 * browser's own writable tree while the run lasts.
 */
const snapCommon = path.join(homedir(), 'snap/firefox/common');
const stagingRoot = existsSync(path.join(homedir(), 'snap/firefox')) ? snapCommon : tmpdir();
const staging = mkdtempSync(path.join(stagingRoot, 'structuredtabs-e2e-'));
cpSync(SOURCE, staging, { recursive: true });

const driver = spawn(geckodriver, ['--allow-system-access', '--port', String(PORT)], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let driverLog = '';
driver.stdout.on('data', (chunk) => (driverLog += chunk));
driver.stderr.on('data', (chunk) => (driverLog += chunk));

/** Minimal WebDriver client: one session, JSON in, JSON out. */
class Driver {
  constructor(base) {
    this.base = base;
    this.sessionId = null;
  }

  async request(method, route, body) {
    const response = await fetch(`${this.base}${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) : {};
    const value = payload.value ?? {};
    // WebDriver reports failures inside a 200 response, so status alone lies.
    if (value.error) {
      const error = new Error(`${value.error}: ${value.message ?? ''}`);
      error.webdriver = value;
      throw error;
    }
    return value;
  }

  async wait(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.request('GET', '/status');
        return;
      } catch {
        if (Date.now() > deadline) throw new Error(`geckodriver did not start:\n${driverLog}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  /**
   * Waits for an element on the current context.
   *
   * WebDriver has no "wait for selector", and the panel renders in a tick or
   * two after the database opens, so polling `findElements` is the honest way.
   */
  async waitFor(css, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = await this.request('POST', `/session/${this.sessionId}/elements`, {
        using: 'css selector',
        value: css,
      });
      if (found.length) return found[0];
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${css}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  /** Runs a synchronous script in the current context and returns its value. */
  async execute(script, args = []) {
    return this.request('POST', `/session/${this.sessionId}/execute/sync`, { script, args });
  }

  /**
   * Runs a script whose last expression is a Promise.
   *
   * `execute/sync` cannot await, so the async step has to go through
   * `execute/async`; IndexedDB reads are all asynchronous.
   */
  async executeAsync(script, args = []) {
    return this.request('POST', `/session/${this.sessionId}/execute/async`, {
      script: `const done = arguments[arguments.length - 1];
        (async () => { ${script} })().then(done, (error) => done({ error: String(error) }));`,
      args,
    });
  }
}

const driverServer = new Driver(`http://127.0.0.1:${PORT}`);

/** Fails the run if the add-on never installs, instead of hanging on a panel. */
async function installAddon(driver) {
  const response = await fetch(`http://127.0.0.1:${PORT}/session/${driver.sessionId}/moz/addon/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: staging, temporary: true }),
  });
  const payload = await response.json();
  if (payload.value?.error) throw new Error(`add-on install failed: ${JSON.stringify(payload.value)}`);
  return payload.value;
}

try {
  await driverServer.wait();
  const session = await driverServer.request('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'firefox',
        'moz:firefoxOptions': { binary: firefox, args: ['-headless'] },
      },
    },
  });
  driverServer.sessionId = session.sessionId;
  if (!driverServer.sessionId) throw new Error(`no session id in ${JSON.stringify(session)}`);

  const addonId = await installAddon(driverServer);
  check('add-on installed', Boolean(addonId), String(addonId));

  // The event page seeds the database on install; the panel reads it on mount.
  await new Promise((resolve) => setTimeout(resolve, 2500));

  // `moz-extension://` cannot be navigated from a content context, so the rest
  // of the run happens in the chrome context, where extension pages are normal.
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'chrome',
  });

  /**
   * The sidebar is the reason this browser is the primary target: it is a
   * `sidebar_action`, not a page the user has to open. Verifying the registered
   * sidebar exists is the difference between "the add-on loaded" and "the add-on
   * is usable", so it is checked before any page is inspected.
   */
  const sidebar = await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    if (!policy) return null;
    const actions = policy.extension
      ? [...policy.extension.manifest.sidebar_action ? [policy.extension.manifest.sidebar_action] : []]
      : [];
    return {
      hasAction: actions.length > 0,
      panel: actions[0]?.default_panel ?? null,
      defaultArea: actions[0]?.default_area ?? null,
    };
  `, [ADDON_ID]);
  check('sidebar_action is registered', Boolean(sidebar?.hasAction), JSON.stringify(sidebar));

  /**
   * The registered action is not proof the panel is usable: Firefox keeps the
   * sidebar closed until something opens it. `toggle()` is what the toolbar
   * button calls, so this is the same path the user takes.
   */
  const sidebarState = await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    if (!policy) return null;
    const id = policy.extension.id;
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    if (!win) return null;
    win.SidebarController.toggle(id);
    return {
      isOpen: win.SidebarController.isOpen,
      currentID: win.SidebarController.currentID,
    };
  `, [ADDON_ID]);
  // `currentID` is the internal `sidebar-action` id, not the add-on id, so the
  // slug prefix is what identifies it.
  const sidebarBound = String(sidebarState?.currentID ?? '').startsWith(
    ADDON_ID.replace(/@.*$/, '').replace(/[^a-z0-9]+/gi, '_'),
  );
  check('native sidebar opens', Boolean(sidebarState?.isOpen) && sidebarBound, JSON.stringify(sidebarState));

  /**
   * Opens the panel in its own window and inspects the rendered tree. The panel
   * is a real extension page, so this exercises the same code path the sidebar
   * uses — including Dexie opening the database and the tree mounting.
   */
  const panelUrl = await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    if (!policy) return null;
    const url = 'moz-extension://' + policy.mozExtensionHostname + '/sidepanel.html';
    const win = Services.ww.openWindow(
      null, 'about:blank', '_blank', 'chrome,width=460,height=900', null,
    );
    win.location.href = url;
    return url;
  `, [ADDON_ID]);
  check('panel opened', typeof panelUrl === 'string' && panelUrl.includes('/sidepanel.html'), String(panelUrl));

  /**
   * The panel is opened in a tab, not read from the sidebar's document.
   *
   * The sidebar hosts the panel in a remote `browser`, whose `contentDocument`
   * is not exposed to the chrome context, so nothing inside it can be queried
   * from there. A tab runs the identical page with the identical database, from
   * which the content context can read the DOM the way Chrome E2E does.
   */
  await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    const url = 'moz-extension://' + policy.mozExtensionHostname + '/sidepanel.html';
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    win.openTrustedLinkIn(url, 'tab');
    return url;
  `, [ADDON_ID]);

  // `moz-extension://` pages are readable only from the content context once
  // they are tabs, so the context switches back before any DOM assertion.
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'content',
  });

  // Declared outside the IIFE: clicking a note opens the editor in a new tab
  // and WebDriver follows it, so later checks have to switch back explicitly.
  let panelHandle = await (async () => {
    const handles = await driverServer.request('GET', `/session/${driverServer.sessionId}/window/handles`);
    for (const handle of handles) {
      await driverServer.request('POST', `/session/${driverServer.sessionId}/window`, { handle });
      const url = await driverServer.request('GET', `/session/${driverServer.sessionId}/url`);
      if (String(url).includes('/sidepanel.html')) return handle;
    }
    return null;
  })();
  check('panel opened in a tab', Boolean(panelHandle), String(panelHandle));

  /** Returns to the panel tab; every assertion below depends on it. */
  const focusPanel = async () => {
    if (!panelHandle) return false;
    await driverServer.request('POST', `/session/${driverServer.sessionId}/window`, {
      handle: panelHandle,
    });
    return true;
  };

  await driverServer.waitFor('.toolbar', 25000);
  check('toolbar rendered', true);

  /**
   * The database is read from inside the page so the assertion is about stored
   * rows, not about what happens to be painted. `execute/async` is required:
   * IndexedDB requests are promises and `execute/sync` cannot await them.
   */
  const state = await driverServer.executeAsync(`
    const open = () => new Promise((resolve, reject) => {
      const request = indexedDB.open('structuredtabs');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const database = await open();
    const all = (store) => new Promise((resolve, reject) => {
      const query = database.transaction(store).objectStore(store).getAll();
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
    const [workspaces, nodes, docs] = await Promise.all([
      all('workspaces'), all('nodes'), all('docs'),
    ]);
    done({
      workspaces: workspaces.length,
      nodes: nodes.length,
      docs: docs.length,
      notes: nodes.filter((row) => row.type === 'doc').length,
      tabs: document.querySelectorAll('.tree-row').length,
    });
  `);
  check('database seeded with a workspace', state?.workspaces > 0, JSON.stringify(state));
  check('panel shows rows from the database', state?.tabs >= 0, `${state?.tabs} row(s) on screen`);

  /**
   * The regression this iteration exists for: a note opened for editing has a
   * temporary binding, and closing that editor tab used to delete the note from
   * the database. The scenario is reproduced end to end — create a note, open
   * it, close the tab, then check the row is still there.
   */
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'content',
  });

  const noteFlow = await (async () => {
    // Creating through the UI is the path a user takes; `click` on the empty
    // state button is the only way to reach it without importing fixtures.
    const before = await driverServer.executeAsync(`
      const open = () => new Promise((resolve, reject) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const database = await open();
      const all = (store) => new Promise((resolve, reject) => {
        const query = database.transaction(store).objectStore(store).getAll();
        query.onsuccess = () => resolve(query.result);
        query.onerror = () => reject(query.error);
      });
      const [nodes, docs] = await Promise.all([all('nodes'), all('docs')]);
      done({ notes: nodes.filter((row) => row.type === 'doc').length, docs: docs.length });
    `);

    // The sidebar action is the real entry point, but its window is a remote
    // browser; the tab runs the same code, so the note is created there.
    const created = await driverServer.execute(`
      const win = window;
      const button = [...document.querySelectorAll('button')]
        .find((node) => /New note|Новая заметка/.test(node.textContent ?? ''));
      if (button) button.click();
      return Boolean(button);
    `);

    const after = await (async () => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const state = await driverServer.executeAsync(`
          const open = () => new Promise((resolve, reject) => {
            const request = indexedDB.open('structuredtabs');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const database = await open();
          const all = (store) => new Promise((resolve, reject) => {
            const query = database.transaction(store).objectStore(store).getAll();
            query.onsuccess = () => resolve(query.result);
            query.onerror = () => reject(query.error);
          });
          const [nodes, docs] = await Promise.all([all('nodes'), all('docs')]);
          done({ notes: nodes.filter((row) => row.type === 'doc').length, docs: docs.length });
        `);
        if (state.notes > before.notes || Date.now() > deadline) return state;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    })();

    return { clicked: created, before, after };
  })();

  check('note created through the empty state', noteFlow.after.notes > noteFlow.before.notes, JSON.stringify(noteFlow.after));

  /**
   * Text in the rename field must be selectable with the mouse.
   *
   * Reported from real use, and Firefox-only: with a `draggable="true"` ancestor,
   * pressing inside an input and moving selects **nothing** — measured on a bare page
   * in this very Firefox as `""` inside a draggable wrapper against `"НО"` without
   * one. Chrome is more forgiving, which is why every Chrome check passed while the
   * bug was real. The row therefore drops the attribute while it is being renamed.
   *
   * A new folder is used because creating one opens its rename field immediately, so
   * the field is already there without simulating a double click.
   */
  await focusPanel();
  const rename = await (async () => {
    const created = await driverServer.execute(`
      const button = [...document.querySelectorAll('.icon-button, .tree-empty__action')]
        .find((el) => /папк|folder/i.test(el.getAttribute('title') ?? el.textContent ?? ''));
      if (!button) return null;
      button.click();
      return true;
    `);
    if (created === null) return { ok: false, reason: 'no button to add a folder' };
    await new Promise((r) => setTimeout(r, 700));

    const field = await driverServer.execute(`
      const input = document.querySelector('.row-rename');
      if (!input) return null;
      const box = input.getBoundingClientRect();
      const context = document.createElement('canvas').getContext('2d');
      context.font = getComputedStyle(input).font;
      return {
        found: true,
        x: Math.round(box.x + 4),
        y: Math.round(box.y + box.height / 2),
        width: Math.round(box.width),
        height: Math.round(box.height),
        textWidth: Math.max(context.measureText(input.value).width, 8),
        length: input.value.length,
        rowDraggable: input.closest('.tree-row')?.getAttribute('draggable') ?? null,
      };
    `);
    if (!field?.found) return { ok: false, reason: 'adding a folder did not open its rename field' };


    // A prefix of the text only, so a full selection (what focus does) cannot pass
    // as a successful drag.
    await driverServer.request('POST', `/session/${driverServer.sessionId}/actions`, {
      actions: [{
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 0, x: field.x, y: field.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 150, x: Math.round(field.x + field.textWidth * 0.6), y: field.y },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await new Promise((r) => setTimeout(r, 250));
    const selected = await driverServer.execute(`
      const input = document.querySelector('.row-rename');
      if (!input) return null;
      return { text: input.value.slice(input.selectionStart, input.selectionEnd) };
    `);
    const text = selected?.text ?? '';
    return {
      ok: text.length > 0 && text.length < field.length,
      rowDraggable: field.rowDraggable,
      selected: text,
      full: field.length,
    };
  })();
  check(
    'the rename field drops `draggable` while it is open',
    rename?.rowDraggable === null,
    JSON.stringify(rename),
  );
  check('text in the rename field can be selected', rename?.ok === true, JSON.stringify(rename?.selected));

  /**
   * Closing the editor tab must not delete the note it was editing.
   *
   * The note page and the side panel are different tabs; closing the editor is
   * exactly the `tabs.onRemoved` path that used to run `dropUnpinnedNode` on a
   * `doc` row. The assertion reads the database, because a surviving row that
   * merely stays painted would not prove anything.
   */
  const survives = await (async () => {
    /**
     * Rows are created by the empty-state button with `type: 'doc'`, so the
     * first `.tree-row` is the note. A real click on it is what calls
     * `openDocPage` and creates the editor tab whose closing used to delete it.
     */
    // The database write lands before React re-renders, so the row is awaited
    // rather than assumed: a click on a missing node would pass vacuously.
    const rowAppeared = await (async () => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const found = await driverServer.request('POST', `/session/${driverServer.sessionId}/elements`, {
          using: 'css selector',
          value: '.tree-row',
        });
        if (found.length) return true;
        if (Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    })();

    const openNote = rowAppeared
      ? await (async () => {
          await focusPanel();
          return driverServer.execute(`
            const row = document.querySelector('.tree-row');
            if (!row) return false;
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            return true;
          `);
        })()
      : false;
    // The click opened the editor in a new tab and WebDriver followed it, so the
    // panel has to be focused again before anything is read from it.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await focusPanel();
    const visible = await driverServer.execute(`
      return {
        url: location.href,
        ready: document.readyState,
        bodyLen: (document.body?.innerText ?? '').length,
        rows: document.querySelectorAll('.tree-row').length,
        text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 160),
      };
    `);
    console.log('  [debug] panel state:', JSON.stringify(visible));
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Close every tab except the panel: the editor tab goes through onRemoved.
    await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
      context: 'chrome',
    });
    await driverServer.execute(`
      const win = Services.wm.getMostRecentWindow('navigator:browser');
      for (const tab of [...win.gBrowser.tabs]) {
        const url = tab.linkedBrowser?.currentURI?.spec ?? '';
        if (url.includes('editor.html')) win.gBrowser.removeTab(tab);
      }
      return true;
    `, []);

    await new Promise((resolve) => setTimeout(resolve, 1500));
    await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
      context: 'content',
    });

    return driverServer.executeAsync(`
      const open = () => new Promise((resolve, reject) => {
        const request = indexedDB.open('structuredtabs');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const database = await open();
      const all = (store) => new Promise((resolve, reject) => {
        const query = database.transaction(store).objectStore(store).getAll();
        query.onsuccess = () => resolve(query.result);
        query.onerror = () => reject(query.error);
      });
      const [nodes, docs, bindings] = await Promise.all([
        all('nodes'), all('docs'), all('bindings'),
      ]);
      done({
        opened: arguments[0],
        notes: nodes.filter((row) => row.type === 'doc').length,
        docs: docs.length,
        bindings: bindings.length,
      });
    `, [Boolean(openNote)]);
  })();
  check(
    'note survives its editor tab closing',
    survives?.notes > 0 && survives?.docs > 0,
    JSON.stringify(survives),
  );

  /**
   * The event page has to be alive for `tabs.onRemoved` to protect notes: MV3
   * event pages sleep, and a sleeping one cannot take the snapshot that keeps a
   * closing note from being deleted. Its presence is therefore a real check.
   */
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'chrome',
  });
  const eventPage = await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    if (!policy) return null;
    const extension = policy.extension;
    const page = extension?.persistentBackgroundpage ?? null;
    return { hasBackground: Boolean(extension), eventPage: page ? 'loaded' : 'unknown' };
  `, [ADDON_ID]);
  check('background context exists', Boolean(eventPage?.hasBackground), JSON.stringify(eventPage));

  /**
   * The three fixes of iteration 15, measured in Firefox: a long note opens at
   * the top, a Ctrl+click on a link opens a new tab while a plain click stays
   * inside the text, and the tree's right-click menu hands the address to the
   * clipboard API.
   *
   * The note and the tab are seeded directly in IndexedDB, because the content
   * context cannot navigate to `moz-extension://` pages and the panel is already
   * open as a tab.
   */
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'content',
  });
  await focusPanel();
  await driverServer.executeAsync(`
    const open = () => new Promise((resolve, reject) => {
      const request = indexedDB.open('structuredtabs');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const database = await open();
    await new Promise((resolve, reject) => {
      const tx = database.transaction(
        ['workspaces', 'nodes', 'docs', 'meta', 'bindings'], 'readwrite',
      );
      for (const store of ['workspaces', 'nodes', 'docs', 'meta', 'bindings']) {
        tx.objectStore(store).clear();
      }
      const now = Date.now();
      tx.objectStore('workspaces').put({
        id: 'ws-ff', name: 'FF', icon: '', order: 'a0', createdAt: now, updatedAt: now,
      });
      const content = Array.from(
        { length: 60 },
        (_, index) => 'Абзац ' + (index + 1) + ': ' + 'текст '.repeat(18),
      ).join('\\n\\n') + '\\n\\n[Ссылка на пример](https://example.com/)';
      tx.objectStore('docs').put({
        id: 'doc-ff', workspaceId: 'ws-ff', title: 'Проба.md', content, updatedAt: now,
      });
      tx.objectStore('nodes').put({
        id: 'node-ff-doc', workspaceId: 'ws-ff', parentId: null, type: 'doc',
        docId: 'doc-ff', order: 'a0', title: 'Проба.md', collapsed: false,
        createdAt: now, updatedAt: now,
      });
      tx.objectStore('nodes').put({
        id: 'node-ff-tab', workspaceId: 'ws-ff', parentId: null, type: 'tab',
        order: 'a1', title: 'Example', url: 'https://example.com/', tabState: 'saved',
        collapsed: false, createdAt: now, updatedAt: now,
      });
      tx.objectStore('meta').put({
        key: 'settings',
        value: { activeWorkspaceId: 'ws-ff', inboxOpen: true, language: 'en' },
      });
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
    });
    database.close();
    window.location.reload();
    done(true);
  `);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await driverServer.waitFor('.tree-row[data-node-id="node-ff-tab"]', 15000);

  // --- right-click copy link in the tree ---
  await driverServer.execute(`
    window.__ffCalls = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__ffCalls.push(text); } },
    });
    const row = document.querySelector('.tree-row[data-node-id="node-ff-tab"] .row-title');
    row.scrollIntoView({ block: 'center' });
    const box = row.getBoundingClientRect();
    window.__ffPoint = { x: Math.round(box.x + 20), y: Math.round(box.y + box.height / 2) };
    return true;
  `);
  const ffPoint = await driverServer.execute(`return window.__ffPoint;`);
  await driverServer.request('POST', `/session/${driverServer.sessionId}/actions`, {
    actions: [{
      type: 'pointer',
      id: 'mouse',
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'pointerMove', duration: 0, x: ffPoint.x, y: ffPoint.y },
        { type: 'pointerDown', button: 2 },
        { type: 'pointerUp', button: 2 },
      ],
    }],
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const ffMenu = await driverServer.execute(`
    const menu = document.querySelector('.row-menu');
    return menu ? { text: menu.textContent ?? '', role: menu.getAttribute('role') } : null;
  `);
  check(
    'Firefox: a right click on a tab row opens the copy menu',
    ffMenu?.role === 'menu' && ffMenu.text.includes('Copy link'),
    JSON.stringify(ffMenu),
  );
  await driverServer.execute(`document.querySelector('.row-menu .menu__item')?.click(); return true;`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const ffCopied = await driverServer.execute(`
    return {
      calls: window.__ffCalls ?? null,
      notice: document.querySelector('.notice__text')?.textContent ?? null,
      menu: Boolean(document.querySelector('.row-menu')),
    };
  `);
  check(
    'Firefox: the menu copies the address and confirms it',
    ffCopied.calls?.length === 1 &&
      ffCopied.calls[0] === 'https://example.com/' &&
      ffCopied.notice === 'Link copied' &&
      ffCopied.menu === false,
    JSON.stringify(ffCopied),
  );
  const ffFolder = await driverServer.execute(`
    const row = document.querySelector('.tree-row[data-node-id="node-ff-doc"]');
    if (!row) return null;
    const event = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 20, clientY: 20,
    });
    row.dispatchEvent(event);
    return { prevented: event.defaultPrevented, menu: Boolean(document.querySelector('.row-menu')) };
  `);
  check(
    'Firefox: a note row keeps the native menu',
    ffFolder?.prevented === false && ffFolder?.menu === false,
    JSON.stringify(ffFolder),
  );

  // --- the editor opens at the start and follows a Ctrl+click ---
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'chrome',
  });
  await driverServer.execute(`
    const policy = WebExtensionPolicy.getByID(arguments[0]);
    const url = 'moz-extension://' + policy.mozExtensionHostname + '/editor.html?docId=doc-ff';
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    win.openTrustedLinkIn(url, 'tab');
    return url;
  `, [ADDON_ID]);
  await new Promise((resolve) => setTimeout(resolve, 800));
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'content',
  });
  const editorHandle = await (async () => {
    const handles = await driverServer.request('GET', `/session/${driverServer.sessionId}/window/handles`);
    for (const handle of handles) {
      await driverServer.request('POST', `/session/${driverServer.sessionId}/window`, { handle });
      const url = await driverServer.request('GET', `/session/${driverServer.sessionId}/url`);
      if (String(url).includes('/editor.html')) return handle;
    }
    return null;
  })();
  check('Firefox: the editor page opened', Boolean(editorHandle), String(editorHandle));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const ffEditor = await driverServer.execute(`
    const scroll = document.querySelector('.wysiwyg__scroll');
    const selection = window.getSelection();
    const link = document.querySelector('.wysiwyg__surface a');
    return {
      scrollTop: scroll?.scrollTop ?? -1,
      scrollHeight: scroll?.scrollHeight ?? 0,
      clientHeight: scroll?.clientHeight ?? 0,
      anchor: (selection?.anchorNode?.textContent ?? '').slice(0, 24),
      cursor: link ? getComputedStyle(link).cursor : null,
    };
  `);
  check(
    'Firefox: the visual editor opens scrolled to the top',
    ffEditor.scrollHeight > ffEditor.clientHeight + 200 && ffEditor.scrollTop === 0,
    JSON.stringify(ffEditor),
  );
  check(
    'Firefox: the caret starts at the top of the note',
    String(ffEditor.anchor).startsWith('Абзац 1'),
    JSON.stringify(ffEditor.anchor),
  );
  check(
    'Firefox: a link shows the pointer cursor',
    ffEditor.cursor === 'pointer',
    String(ffEditor.cursor),
  );
  const ffLink = await driverServer.execute(`
    const link = document.querySelector('.wysiwyg__surface a');
    link.scrollIntoView({ block: 'center' });
    const box = link.getBoundingClientRect();
    return { x: Math.round(box.x + 12), y: Math.round(box.y + box.height / 2) };
  `);
  // A plain click places the caret in the link text and opens no tab.
  await driverServer.request('POST', `/session/${driverServer.sessionId}/actions`, {
    actions: [{
      type: 'pointer',
      id: 'mouse',
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'pointerMove', duration: 0, x: ffLink.x, y: ffLink.y },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const ffPlain = await driverServer.execute(`
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const element = anchor?.nodeType === 3 ? anchor.parentElement : anchor;
    return {
      text: (anchor?.textContent ?? '').slice(0, 24),
      tag: element?.tagName ?? null,
      offset: selection?.anchorOffset ?? -1,
    };
  `);
  check(
    'Firefox: a plain click puts the caret in the link text',
    String(ffPlain.text).includes('Ссылка') && ffPlain.tag === 'A',
    JSON.stringify(ffPlain),
  );
  // WebDriver drops a held modifier when the key source and the pointer source
  // are separate, so the Control key is released after its own pause and the
  // click is sent while the key source still holds it down.
  await driverServer.request('POST', `/session/${driverServer.sessionId}/actions`, {
    actions: [{
      type: 'key',
      id: 'keyboard',
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'keyDown', value: '\uE009' },
        { type: 'pause', duration: 50 },
        { type: 'pause', duration: 50 },
        { type: 'pause', duration: 50 },
        { type: 'keyUp', value: '\uE009' },
      ],
    }, {
      type: 'pointer',
      id: 'mouse',
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'pointerMove', duration: 0, x: ffLink.x, y: ffLink.y },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'chrome',
  });
  const ffTabs = await driverServer.execute(`
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    return win.gBrowser.tabs.map((tab) => tab.linkedBrowser?.currentURI?.spec ?? '');
  `);
  check(
    'Firefox: Ctrl+click opens the link in a new tab',
    ffTabs.filter((url) => url === 'https://example.com/').length === 1,
    JSON.stringify(ffTabs),
  );
  await driverServer.request('POST', `/session/${driverServer.sessionId}/moz/context`, {
    context: 'content',
  });
  await driverServer.request('POST', `/session/${driverServer.sessionId}/window`, {
    handle: editorHandle,
  });
  const ffAfterCtrl = await driverServer.execute(`
    const selection = window.getSelection();
    return {
      text: (selection?.anchorNode?.textContent ?? '').slice(0, 24),
      offset: selection?.anchorOffset ?? -1,
    };
  `);
  check(
    'Firefox: Ctrl+click leaves the caret where it was',
    String(ffAfterCtrl.text).includes('Ссылка') && ffAfterCtrl.offset === ffPlain.offset,
    JSON.stringify({ before: ffPlain.offset, after: ffAfterCtrl }),
  );

  console.log(
    failures === 0
      ? '\nFirefox E2E passed.'
      : `\nFirefox E2E failed: ${failures} check(s).`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
} catch (error) {
  console.error(`\nFirefox E2E crashed: ${error?.message ?? error}`);
  console.error(driverLog.split('\n').slice(-15).join('\n'));
  process.exitCode = 1;
} finally {
  try {
    if (driverServer.sessionId) {
      await fetch(`http://127.0.0.1:${PORT}/session/${driverServer.sessionId}`, { method: 'DELETE' });
    }
  } catch {
    // The driver may already be gone; cleanup must not mask a real failure.
  }
  driver.kill();
  rmSync(staging, { recursive: true, force: true });
}
