/**
 * Background-script behaviour against an in-memory browser: opening, closing and
 * restoring tabs must keep the tree consistent and never lose a node.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser, waitFor } from './fake-browser';
import type { TreeNode } from '@/lib/types';

const fake = new FakeBrowser();

type DbModule = typeof import('@/lib/db');
type ActionsModule = typeof import('@/lib/actions');
type SyncModule = typeof import('@/lib/tab-sync');

let db: DbModule['db'];
let actions: ActionsModule;
let sync: SyncModule;
let workspaceId: string;

beforeAll(async () => {
  fake.install();
  // Modules read `globalThis.chrome` on import, so they load only after install.
  const dbModule = await import('@/lib/db');
  db = dbModule.db;
  actions = await import('@/lib/actions');
  sync = await import('@/lib/tab-sync');
});

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = await actions.createWorkspace('Test', '🧪').then((ws) => ws.id);
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

async function startSync(): Promise<void> {
  await sync.createTabSync();
}

describe('events that arrive while the worker is still booting', () => {
  /*
   * Chromium wakes a sleeping service worker *because* of a tab event, so the
   * first event after a wake lands while `reconcileBindings` is still running.
   *
   * It has to be the first block in this file and it must not call `startSync()`:
   * the module-level promise has to still be in flight for the window to exist at
   * all. Every later block awaits the singleton first, which closes it.
   */
  it('still closes the row of a tab removed during the boot pass', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Temporary',
      url: 'https://boot.example/',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://boot.example/',
      title: 'Temporary',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);

    // Neither awaited on purpose: the removal is fired inside the boot window.
    const booting = sync.createTabSync();
    const closing = fake.closeTab(tab.id);
    await booting;
    await closing;
    await waitFor(async () => (await db.nodes.get(node.id)) === undefined);
  });
});

describe('reconcile pass serialisation', () => {
  /*
   * A pass reads the tab list once and trusts that snapshot through the whole
   * matching. Two passes running concurrently meant the second worked from a
   * stale list: the same free tab got bound to a second row, silently
   * overwriting the first binding. Passes now queue on a single chain.
   *
   * The gate shows it: the browser's tab list stays frozen while the first
   * pass waits inside, and the count of passes that reached the browser is
   * checked while the startup event arrives in the middle.
   */
  it('runs a second reconcile pass only after the first has finished', async () => {
    await startSync();
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bound',
      url: 'https://serial.example/',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://serial.example/',
      title: 'Bound',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);

    const realQuery = fake.api.tabs.query;
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.api.tabs.query = async (query: Parameters<typeof realQuery>[0]) => {
      reads += 1;
      if (reads === 1) await gate;
      return realQuery(query);
    };
    try {
      const boot = sync.reconcileBindings();
      // The same event the browser fires on startup; its handler must not
      // start a pass of its own while the queued one is still inside.
      const startup = fake.onStartup.emit();
      // A macrotask later every microtask chain has run through: if the
      // startup handler could still start its own pass, it has arrived here.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reads).toBe(1);
      release();
      await Promise.all([boot, startup]);
      expect(reads).toBe(2);
      // The end state: one binding for the one tab, and its row is alive.
      const rows = await db.bindings.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.nodeId).toBe(node.id);
      expect((await db.nodes.get(node.id))?.tabState).toBe('active');
    } finally {
      fake.api.tabs.query = realQuery;
    }
  });
});

describe('tab lifecycle', () => {
  it('does not create nodes for tabs that stay in the Inbox', async () => {
    await startSync();
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://news.example/',
      title: 'News',
      active: true,
    });
    await fake.onCreated.emit({ ...tab });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await db.nodes.count()).toBe(0);
    expect(await db.bindings.count()).toBe(0);
  });

  it('nests a tab opened from a structured tab under it', async () => {
    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://parent.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://parent.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);
    await startSync();

    const childTab = fake.seedTab({
      windowId: 1,
      url: 'https://child.example/',
      title: 'Child',
      active: true,
      openerTabId: parentTab.id,
    });
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://child.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    /*
     * The binding, not the row count: the row is written first and `bindTab`
     * follows, so waiting for two rows leaves a window where the row exists and
     * its binding does not. CI lost that coin toss; the assertion below read
     * `undefined`.
     */
    await waitFor(async () => (await db.bindings.get(childTab.id)) != null);

    const nodes = await db.nodes.toArray();
    const child = nodes.find((node: TreeNode) => node.url === 'https://child.example/');
    expect(child?.parentId).toBe(parentNode.id);
    expect((await db.bindings.get(childTab.id))?.nodeId).toBe(child?.id);
  });

  it('keeps a pinned row when its tab closes, remembering url/title', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Docs',
      url: 'https://docs.example/guide',
    });
    await actions.updateNode(node.id, { lockUrl: true });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://docs.example/guide',
      title: 'Docs',
      active: false,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await startSync();

    await fake.closeTab(tab.id);
    await waitFor(async () => (await db.nodes.get(node.id))?.tabState === 'saved');

    const stored = await db.nodes.get(node.id);
    expect(stored?.url).toBe('https://docs.example/guide');
    expect(stored?.title).toBe('Docs');
    expect(await db.bindings.get(tab.id)).toBeUndefined();
  });

  it('drops an unpinned row when its tab closes', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Temporary',
      url: 'https://temp.example/',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://temp.example/',
      title: 'Temporary',
      active: false,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await startSync();

    await fake.closeTab(tab.id);
    await waitFor(async () => (await db.nodes.get(node.id)) === undefined);
  });

  it('updates url and title on navigation even when the url is locked', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Start',
      url: 'https://start.example/',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://start.example/',
      title: 'Start',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await startSync();

    await fake.onUpdated.emit(
      tab.id,
      { url: 'https://start.example/next', title: 'Next' },
      { ...tab, url: 'https://start.example/next', title: 'Next' },
    );
    await waitFor(async () => (await db.nodes.get(node.id))?.url === 'https://start.example/next');

    await actions.updateNode(node.id, { lockUrl: true });
    await fake.onUpdated.emit(
      tab.id,
      { url: 'https://elsewhere.example/' },
      { ...tab, url: 'https://elsewhere.example/' },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    /*
     * The pin no longer freezes the address. A Mattermost tab pinned on one
     * channel kept claiming that channel while the user talked in others, and the
     * panel offered a "back" link that would have thrown them out of the page.
     * The pin keeps the row alive and remembers the last address for that.
     */
    expect((await db.nodes.get(node.id))?.url).toBe('https://elsewhere.example/');
    expect((await db.nodes.get(node.id))?.lockUrl).toBe(true);
  });
});

describe('a note row and its page', () => {
  /*
   * A `doc` row is bound to the note page the extension itself opens, so its
   * browser tab has a title — the note's name — and copying that title back
   * produced the strangest bug of the iteration: a note called "План спринта"
   * showed "StructuredTabs" in its header, because the page had loaded before the
   * note and its `document.title` was still the extension's placeholder. The
   * note's name belongs to the user, and the page only reads it.
   */
  it('does not take its name from the note page tab', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'План спринта',
      docContent: '# План спринта\n',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: `moz-extension://test/editor.html?docId=${node.docId}`,
      title: 'StructuredTabs',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await startSync();

    await fake.onUpdated.emit(
      tab.id,
      { title: 'StructuredTabs' },
      { ...tab, title: 'StructuredTabs' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect((await db.nodes.get(node.id))?.title).toBe('План спринта');
  });

  /*
   * `tabState` describes tab rows only. The browser tab of a note row is this
   * extension's own page, and it used to write `discarded` onto the note the
   * moment the page was thrown out of memory: the field was there, but it
   * lied, and every consumer had to remember which rows it really describes.
   */
  it('does not mark a note row sleeping when its editor tab was discarded', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Заметка',
      docContent: '# Заметка\n',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: `moz-extension://test/editor.html?docId=${node.docId}`,
      title: 'Заметка',
      active: true,
      discarded: true,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await startSync();

    await fake.onUpdated.emit(tab.id, { status: 'complete' }, { ...tab });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect((await db.nodes.get(node.id))?.tabState).toBeUndefined();
  });
});

describe('restart reconciliation', () => {
  it('rebinds open tabs by url and marks the rest as sleeping', async () => {
    const openNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Still open',
      url: 'https://open.example/page',
    });
    const closedNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Closed before restart',
      url: 'https://closed.example/',
    });
    // Simulate pre-restart state: both nodes looked awake, bindings are gone.
    await actions.updateNode(openNode.id, { tabState: 'active' });
    await actions.updateNode(closedNode.id, { tabState: 'active' });

    const restored = fake.seedTab({
      windowId: 1,
      url: 'https://open.example/page#section',
      title: 'Still open',
      active: true,
    });

    await sync.reconcileBindings();

    const openStored = await db.nodes.get(openNode.id);
    expect(openStored?.tabState).toBe('active');
    const binding = await db.bindings.where('nodeId').equals(openNode.id).first();
    expect(binding?.tabId).toBe(restored.id);

    expect((await db.nodes.get(closedNode.id))?.tabState).toBe('saved');
  });

  it('wakes a sleeping node into the restored tab instead of duplicating it', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Sleeping',
      url: 'https://sleep.example/',
    });
    // A bookmark: the row survives its tab, so a restored tab on the same
    // address is the user reopening it.
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });
    const restored = fake.seedTab({
      windowId: 1,
      url: 'https://sleep.example/',
      title: 'Sleeping',
      active: true,
    });

    await sync.createTabSync();
    await fake.onCreated.emit(fake.tabs.get(restored.id));
    await waitFor(async () => (await db.bindings.get(restored.id)) != null);

    expect((await db.nodes.get(node.id))?.tabState).toBe('active');
    expect(await actions.openNodeTab(node.id)).toBe(restored.id);
  });

  it('drops stale bindings for tabs that no longer exist', async () => {    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Gone',
      url: 'https://gone.example/',
    });
    await actions.bindTab(999, node.id, {
      id: 999,
      windowId: 1,
      url: 'https://gone.example/',
      title: 'Gone',
      active: false,
    });

    await sync.reconcileBindings();

    expect(await db.bindings.get(999)).toBeUndefined();
    expect((await db.nodes.get(node.id))?.tabState).toBe('saved');
  });

  /*
   * The same sweep used to settle note rows too: an editor tab that died while
   * the worker slept left its binding behind, and the pass marked the note
   * itself sleeping. A note row is not a live tab — losing the editor page is
   * losing the binding and nothing else.
   */
  it('drops a note binding without making the note row sleeping', async () => {
    await startSync();
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Note.md',
      docContent: 'text',
    });
    await db.bindings.put({
      tabId: 998,
      windowId: 1,
      nodeId: node.id,
      lastKnownUrl: `moz-extension://test/editor.html?docId=${node.docId}`,
    });

    await sync.reconcileBindings();

    expect(await db.bindings.get(998)).toBeUndefined();
    expect((await db.nodes.get(node.id))?.tabState).toBeUndefined();
  });
});

describe('close helpers', () => {
  it('closeNodeTab keeps a pinned node and drops an unpinned one', async () => {
    const pinned = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Pinned',
      url: 'https://pinned.example/',
    });
    const pinnedTab = fake.seedTab({
      windowId: 1,
      url: 'https://pinned.example/',
      title: 'Pinned',
      active: false,
    });
    await actions.bindTab(pinnedTab.id, pinned.id, pinnedTab);
    await actions.setLockUrl(pinned.id, true);

    await actions.closeNodeTab(pinned.id);

    expect(fake.tabs.has(pinnedTab.id)).toBe(false);
    expect((await db.nodes.get(pinned.id))?.tabState).toBe('saved');

    const loose = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Loose',
      url: 'https://loose.example/',
    });
    const looseTab = fake.seedTab({
      windowId: 1,
      url: 'https://loose.example/',
      title: 'Loose',
      active: false,
    });
    await actions.bindTab(looseTab.id, loose.id, looseTab);

    await actions.closeNodeTab(loose.id);

    expect(fake.tabs.has(looseTab.id)).toBe(false);
    expect(await db.nodes.get(loose.id)).toBeUndefined();
  });

  it('deleting a node closes its tab whether or not children go with it', async () => {
    const keep = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Keep tab',
      url: 'https://keep.example/',
    });
    const keepTab = fake.seedTab({
      windowId: 1,
      url: 'https://keep.example/',
      title: 'Keep tab',
      active: false,
    });
    await actions.bindTab(keepTab.id, keep.id, keepTab);

    // Deleting from the structure means "get this out of my tree", so the tab
    // goes too; a lone delete only differs in what it does to the children.
    await actions.deleteNode(keep.id, false);
    expect(fake.tabs.has(keepTab.id)).toBe(false);

    const drop = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Drop tab',
      url: 'https://drop.example/',
    });
    const dropTab = fake.seedTab({
      windowId: 1,
      url: 'https://drop.example/',
      title: 'Drop tab',
      active: false,
    });
    await actions.bindTab(dropTab.id, drop.id, dropTab);

    await actions.deleteNode(drop.id, true);
    expect(fake.tabs.has(dropTab.id)).toBe(false);
  });

  it('re-binding a node evicts the previous tab row', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Rebind',
      url: 'https://rebind.example/',
    });
    const first = fake.seedTab({
      windowId: 1,
      url: 'https://rebind.example/',
      title: 'Rebind',
      active: false,
    });
    await actions.bindTab(first.id, node.id, first);

    const second = fake.seedTab({
      windowId: 1,
      url: 'https://rebind.example/',
      title: 'Rebind again',
      active: true,
    });
    await actions.bindTab(second.id, node.id, second);

    expect(await db.bindings.get(first.id)).toBeUndefined();
    expect((await db.bindings.get(second.id))?.nodeId).toBe(node.id);
  });

  /*
   * "One node ↔ one live tab" has to hold when two binders race, not only
   * when they take turns. Both used to read "does this node already have a
   * tab?" before either wrote, both heard "no", and both wrote their binding;
   * the whole body of `bindTab` is one rw transaction now, so IndexedDB
   * serialises the second behind the first and its eviction sees the row.
   */
  it('keeps one binding per node when two bind calls race', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Race',
      url: 'https://race.example/',
    });
    const first = fake.seedTab({
      windowId: 1,
      url: 'https://race.example/',
      title: 'A',
      active: true,
    });
    const second = fake.seedTab({
      windowId: 1,
      url: 'https://race.example/',
      title: 'B',
      active: false,
    });

    await Promise.all([
      actions.bindTab(first.id, node.id, first),
      actions.bindTab(second.id, node.id, second),
    ]);

    const rows = await db.bindings.where('nodeId').equals(node.id).toArray();
    expect(rows).toHaveLength(1);
  });

  it('closing then reopening a pinned node keeps a single binding', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Cycle',
      url: 'https://cycle.example/',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://cycle.example/',
      title: 'Cycle',
      active: false,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await actions.setLockUrl(node.id, true);
    await actions.closeNodeTab(node.id);
    expect((await db.nodes.get(node.id))?.tabState).toBe('saved');

    const woke = await actions.openNodeTab(node.id);
    expect(woke).not.toBeNull();
    expect(await db.bindings.where('nodeId').equals(node.id).count()).toBe(1);
    expect((await db.nodes.get(node.id))?.tabState).toBe('active');
  });
});

describe('new tab placement', () => {
  async function seedParent() {
    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://parent.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://parent.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);
    await startSync();
    return { parentNode, parentTab };
  }

  async function openChild(openerTabId: number) {
    const childTab = fake.seedTab({
      windowId: 1,
      url: 'https://child.example/',
      title: 'Child',
      active: true,
      openerTabId,
    });
    // A real in-page link also fires this; `openerTabId` alone is not evidence.
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: openerTabId,
      tabId: childTab.id,
      url: 'https://child.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    // The binding is the last write, so it is what proves the row is complete.
    await waitFor(async () => (await db.bindings.get(childTab.id)) != null);
    const nodes = await db.nodes.toArray();
    return {
      childTab,
      child: nodes.find((node: TreeNode) => node.url === 'https://child.example/'),
    };
  }

  it('nests the new tab under its opener by default', async () => {
    const { parentNode, parentTab } = await seedParent();
    const { child } = await openChild(parentTab.id);
    expect(child?.parentId).toBe(parentNode.id);
  });

  it('places the new tab right after its opener in sibling mode', async () => {
    await db.meta.put({
      key: 'settings',
      value: { activeWorkspaceId: workspaceId, newTabPlacement: 'sibling' },
    });
    const { parentNode, parentTab } = await seedParent();
    const { child } = await openChild(parentTab.id);

    // Same parent as the opener, ordered after it.
    expect(child?.parentId).toBe(parentNode.parentId);
    expect(child && child.order > parentNode.order).toBe(true);
  });

  it('keeps the tab in the Inbox in inbox mode', async () => {
    await db.meta.put({
      key: 'settings',
      value: { activeWorkspaceId: workspaceId, newTabPlacement: 'inbox' },
    });
    const { parentTab } = await seedParent();
    const childTab = fake.seedTab({
      windowId: 1,
      url: 'https://child.example/',
      title: 'Child',
      active: true,
      openerTabId: parentTab.id,
    });
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://child.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await db.nodes.count()).toBe(1);
    expect(await db.bindings.count()).toBe(1);
  });

  it('files a tab that was created before its URL resolved', async () => {
    const { parentNode, parentTab } = await seedParent();

    // Browsers fire onCreated with about:blank while the real URL is pending.
    const childTab = fake.seedTab({
      windowId: 1,
      url: 'about:blank',
      title: '',
      active: true,
      openerTabId: parentTab.id,
    });
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://late.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await db.nodes.count()).toBe(1);

    // The URL finally arrives; the deferred opener must still be honoured.
    const resolved = { ...childTab, url: 'https://late.example/', title: 'Late' };
    fake.tabs.set(childTab.id, resolved);
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://late.example/',
    });
    // Row first, binding second: wait for the write that finishes the pair.
    await waitFor(async () => (await db.bindings.get(childTab.id)) != null);

    const child = await db.nodes.toCollection().filter((n) => n.url === 'https://late.example/').first();
    expect(child?.parentId).toBe(parentNode.id);
    expect((await db.bindings.get(childTab.id))?.nodeId).toBe(child?.id);
  });
});

describe('moving a row', () => {
  it('leaves the browser strip untouched: the panel and the strip are separate', async () => {
    const first = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'First',
      url: 'https://first.example/',
    });
    const second = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Second',
      url: 'https://second.example/',
    });
    const firstTab = fake.seedTab({
      windowId: 1,
      url: 'https://first.example/',
      title: 'First',
      active: true,
    });
    const secondTab = fake.seedTab({
      windowId: 1,
      url: 'https://second.example/',
      title: 'Second',
      active: false,
    });
    await actions.bindTab(firstTab.id, first.id, firstTab);
    await actions.bindTab(secondTab.id, second.id, secondTab);

    // Drag the second node above the first in the tree.
    await actions.moveNode(second.id, null, first.id);
    await new Promise((resolve) => setTimeout(resolve, 30));

    // The tree changed, the strip did not: there is no tab-order syncing left.
    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    const ordered = rows.sort((a, b) => (a.order < b.order ? -1 : 1));
    expect(ordered[0]?.id).toBe(second.id);
    expect(fake.tabOrder(1)).toEqual([firstTab.id, secondTab.id]);
  });

  /*
   * The parked opener lives in memory, and a stopped service worker loses it. The
   * write-through to `storage.session` is what lets the late `onUpdated` still
   * file the tab where it belongs.
   */
  it('remembers a parked opener across a worker restart', async () => {
    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://parent.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://parent.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);

    const childTab = fake.seedTab({
      windowId: 1,
      url: 'about:blank',
      title: '',
      active: true,
      openerTabId: parentTab.id,
    });
    // The park is written by the navigation-target event, not by `onCreated`:
    // `openerTabId` alone also arrives when another application launches a URL.
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://late.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    await waitFor(() => fake.sessionStorage.size > 0);

    // The real worker is gone; what it wrote to `storage.session` is not.
    const stored = [...fake.sessionStorage.values()].at(0) as Record<string, unknown>;
    expect(Object.keys(stored)).toContain(String(childTab.id));
  });

  /*
   * A bookmark opened from the address bar never went through `onCreated` with a
   * usable URL and has no opener, so only `onUpdated` can recognise it.
   */
  it('wakes a sleeping row when its address arrives through onUpdated', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bookmark',
      url: 'https://bookmark.example/',
    });
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });

    const tab = fake.seedTab({
      windowId: 1,
      url: 'about:blank',
      title: '',
      active: true,
    });
    await startSync();
    await fake.onUpdated.emit(
      tab.id,
      { url: 'https://bookmark.example/' },
      { ...tab, url: 'https://bookmark.example/', title: 'Bookmark' },
    );

    await waitFor(async () => (await db.bindings.where('nodeId').equals(node.id).count()) === 1);
  });

  /*
   * The address of a note row belongs to the note, not to the page the editor tab
   * happened to navigate to — otherwise a sleeping note reopens somebody's site.
   */
  it('never rewrites the address of a note row from its editor tab', async () => {
    const doc = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Plan.md',
      docContent: '# Plan\n',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: `moz-extension://fake/editor.html?docId=${doc.docId}`,
      title: 'Plan.md',
      active: true,
    });
    await actions.bindTab(tab.id, doc.id, tab);
    await startSync();

    await fake.onUpdated.emit(
      tab.id,
      { url: 'https://elsewhere.example/page' },
      { ...tab, url: 'https://elsewhere.example/page', title: 'Elsewhere' },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    const after = await db.nodes.get(doc.id);
    expect(after?.url).toBeUndefined();
    expect(after?.title).toBe('Plan.md');
  });
});

describe('a link opened from a page', () => {
  /**
   * A tab that a middle click or "open link in new tab" just created.
   *
   * Chromium reports it with `url: ""` and a real `pendingUrl`, then fires two
   * or three `onUpdated` events in the same millisecond. `tab.url ?? tab.pendingUrl`
   * returned the empty string, the tab was parked, and two handlers then raced
   * through `await` and created two rows for one tab — the second with no binding
   * at all, so it outlived its tab as a grey ghost.
   */
  it('creates exactly one row when two updates race', async () => {
    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://race.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://race.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);
    await startSync();

    /*
     * A `window.open()` with no address yet: the navigation target fires and is
     * parked, but there is nothing to file. The row can only be created once the
     * real address arrives, through `onUpdated` — plural, because the browser
     * sends url, title and favicon as separate updates in the same millisecond.
     */
    const childTab = fake.seedTab({
      windowId: 1,
      url: '',
      pendingUrl: '',
      title: '',
      active: false,
      openerTabId: parentTab.id,
    });
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: '',
    });
    await fake.onCreated.emit({ ...childTab });

    const resolved = { ...childTab, url: 'https://child.example/', title: 'Child' };
    fake.tabs.set(childTab.id, resolved);
    // Not awaited one after the other: both handlers enter before either finishes.
    await Promise.all([
      fake.onUpdated.emit(childTab.id, { url: 'https://child.example/' }, resolved),
      fake.onUpdated.emit(childTab.id, { title: 'Child' }, resolved),
    ]);

    await waitFor(async () => (await db.bindings.get(childTab.id)) != null);
    const nodes = await db.nodes.toArray();
    const children = nodes.filter((node: TreeNode) => node.id !== parentNode.id);
    expect(children).toHaveLength(1);
    expect((await db.bindings.get(childTab.id))?.nodeId).toBe(children[0]?.id);
  });

  /**
   * Another application launching a URL is not a child of the tab in front.
   *
   * Chrome sets `openerTabId` on those tabs too, which is why the same link
   * behaved differently depending on which program opened it. There is no
   * `onCreatedNavigationTarget` for them, and that absence is the whole signal.
   */
  it('is not filed under a row when no navigation target fired', async () => {
    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://external.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://external.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);
    await startSync();

    // An external launch: opener present, no navigation-target event.
    const launched = fake.seedTab({
      windowId: 1,
      url: 'https://from-telegram.example/',
      title: 'From Telegram',
      active: true,
      openerTabId: parentTab.id,
    });
    await fake.onCreated.emit({ ...launched });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(await db.nodes.count()).toBe(1);
    expect(await db.bindings.count()).toBe(1);
  });

  it('still wakes a sleeping bookmark launched by another application', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Saved',
      url: 'https://saved.example/',
    });
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });
    await startSync();

    const launched = fake.seedTab({
      windowId: 1,
      url: 'https://saved.example/',
      title: 'Saved',
      active: true,
    });
    await fake.onCreated.emit({ ...launched });

    await waitFor(async () => (await db.bindings.get(launched.id)) != null);
    expect((await db.nodes.get(node.id))?.tabState).toBe('active');
  });
});

describe('a link that points at a sleeping bookmark', () => {
  /**
   * The bookmark wins, and no row is left behind.
   *
   * `tabs.onCreated` no longer files from `openerTabId`, so the bookmark check
   * could not run before the navigation-target event had already created a row.
   * The row was bound to nothing — the tab belonged to the bookmark — and it
   * outlived its tab as a grey line nobody could explain.
   */
  it('wakes the bookmark instead of adding a second row beside it', async () => {
    const bookmark = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Saved child',
      url: 'https://booked.example/',
    });
    await db.nodes.update(bookmark.id, { lockUrl: true, tabState: 'saved' });

    const parentNode = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Parent',
      url: 'https://parent.example/',
    });
    const parentTab = fake.seedTab({
      windowId: 1,
      url: 'https://parent.example/',
      title: 'Parent',
      active: true,
    });
    await actions.bindTab(parentTab.id, parentNode.id, parentTab);
    await startSync();

    const childTab = fake.seedTab({
      windowId: 1,
      url: 'https://booked.example/',
      title: 'Child',
      active: true,
      openerTabId: parentTab.id,
    });
    await fake.onCreatedNavigationTarget.emit({
      sourceTabId: parentTab.id,
      tabId: childTab.id,
      url: 'https://booked.example/',
    });
    await fake.onCreated.emit({ ...childTab });
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(await db.nodes.count()).toBe(2);
    const nodes = await db.nodes.toArray();
    expect(nodes.some((node: TreeNode) => node.parentId === parentNode.id)).toBe(false);
    expect((await db.bindings.get(childTab.id))?.nodeId).toBe(bookmark.id);
    expect((await db.nodes.get(bookmark.id))?.tabState).toBe('active');
  });
});
