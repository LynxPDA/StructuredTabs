/**
 * Reattaching rows to tabs after a restart.
 *
 * Chromium has no `sessions.setTabValue`, so the URL is the only link back to a
 * row — and a URL is not unique: two `localhost:3000` tabs, two pull requests
 * opened from the same search, two Google Docs. The matcher therefore also uses
 * the address the tab was last seen on and its position in the strip.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser } from './fake-browser';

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
  db = (await import('@/lib/db')).db;
  actions = await import('@/lib/actions');
  sync = await import('@/lib/tab-sync');
});

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test', '')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

describe('reconcileBindings', () => {
  it('pairs two tabs with the same URL to their own rows by strip index', async () => {
    const first = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Docs A',
      url: 'https://docs.example/page',
    });
    const second = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Docs B',
      url: 'https://docs.example/page',
    });
    // Both tabs sit on the same address but at different positions.
    const firstTab = fake.seedTab({
      windowId: 1,
      url: 'https://docs.example/page',
      title: 'Docs A',
      active: true,
    });
    fake.moveTab(firstTab.id, 2);
    const secondTab = fake.seedTab({
      windowId: 1,
      url: 'https://docs.example/page',
      title: 'Docs B',
      active: false,
    });
    fake.moveTab(secondTab.id, 9);
    await actions.bindTab(firstTab.id, first.id, { ...firstTab, index: 2 });
    await actions.bindTab(secondTab.id, second.id, { ...secondTab, index: 9 });

    const before = await db.bindings.toArray();
    expect(before.find((b) => b.nodeId === first.id)?.lastKnownIndex).toBe(2);

    // Restart: new tab ids, same strip layout.
    fake.tabs.clear();
    await db.bindings.clear();
    const a = fake.seedTab({
      windowId: 1,
      url: 'https://docs.example/page',
      title: 'Docs A',
      active: true,
    });
    fake.moveTab(a.id, 2);
    const b = fake.seedTab({
      windowId: 1,
      url: 'https://docs.example/page',
      title: 'Docs B',
      active: false,
    });
    fake.moveTab(b.id, 9);
    // `reconcileBindings` reads the old rows to recover the previous positions,
    // so the cleared bindings are restored under their old tab ids.
    for (const row of before) await db.bindings.put(row);

    await sync.reconcileBindings();

    const bound = await db.bindings.toArray();
    const firstBinding = bound.find((row) => row.nodeId === first.id);
    const secondBinding = bound.find((row) => row.nodeId === second.id);
    expect(firstBinding).toBeTruthy();
    expect(secondBinding).toBeTruthy();
    // A and B must not have swapped: A keeps its tab even though both match.
    expect(firstBinding?.lastKnownTitle).toBe('Docs A');
    expect(secondBinding?.lastKnownTitle).toBe('Docs B');
    expect(firstBinding?.tabId).not.toBe(secondBinding?.tabId);
  });

  it('keeps a pinned row bound after the tab navigated away before the restart', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Issue',
      url: 'https://tracker.example/ISSUE-1',
    });
    await actions.setLockUrl(node.id, true);
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://tracker.example/ISSUE-1',
      title: 'Issue',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);
    // The live tab follows a link inside the site; the row keeps its own address.
    await db.bindings.update(tab.id, { lastKnownUrl: 'https://tracker.example/ISSUE-1/comments' });

    fake.tabs.clear();
    await db.bindings.clear();
    const restored = fake.seedTab({
      windowId: 1,
      url: 'https://tracker.example/ISSUE-1/comments',
      title: 'Comments',
      active: true,
    });
    // The previous binding is still on disk in the real flow; here its row is
    // recreated so the matcher can consult `lastKnownUrl`.
    await db.bindings.put({
      tabId: restored.id + 500,
      windowId: 1,
      nodeId: node.id,
      lastKnownUrl: 'https://tracker.example/ISSUE-1/comments',
      lastKnownTitle: 'Comments',
    });

    await sync.reconcileBindings();

    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    expect(binding?.tabId).toBe(restored.id);
    /*
     * The row is reattached by the address it was last seen on, so that address is
     * where it now points. A pin keeps the row from dying with its tab; it is not a
     * snapshot of the page the user pressed the lock on.
     */
    expect((await db.nodes.get(node.id))?.url).toBe('https://tracker.example/ISSUE-1/comments');
  });

  it('wakes a sleeping bookmark when the user opens its address again', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bookmark',
      url: 'https://saved.example/page',
    });
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });

    const reopened = fake.seedTab({
      windowId: 1,
      url: 'https://saved.example/page',
      title: 'Bookmark',
      active: true,
    });
    // No opener and no binding: this is the tab-created path, not a reconcile.
    await sync.createTabSync();
    const reopenedTab = fake.tabs.get(reopened.id);
    await fake.onCreated.emit(reopenedTab);
    await new Promise((resolve) => setTimeout(resolve, 40));

    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    expect(binding?.tabId).toBe(reopened.id);
    expect((await db.nodes.get(node.id))?.tabState).toBe('active');
  });

  /*
   * A restored session is the case the lifecycle never sees: the tab is
   * already complete before the woken worker registers its listeners, so
   * neither `onCreated` nor `onUpdated` ever delivers the pair. Measured in a
   * real browser, the bookmark stayed grey while its own page sat unbound in
   * the Inbox — the boot pass is the only observer left.
   */
  it('wakes a locked bookmark whose restored tab was already loaded', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bookmark',
      url: 'https://restored.example/one',
    });
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });
    const restored = fake.seedTab({
      windowId: 1,
      url: 'https://restored.example/one',
      title: 'Bookmark',
      active: true,
    });

    // No events fired at all — that is the whole point of a restored tab.
    await sync.reconcileBindings();

    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    expect(binding?.tabId).toBe(restored.id);
    expect((await db.nodes.get(node.id))?.tabState).toBe('active');
  });

  it('wakes the locked bookmark even when an unlocked sleeping row shares the address', async () => {
    const locked = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bookmark',
      url: 'https://saved.example/mixed',
    });
    const unlocked = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Ordinary tab',
      url: 'https://saved.example/mixed',
    });
    await db.nodes.update(locked.id, { lockUrl: true, tabState: 'saved' });
    await db.nodes.update(unlocked.id, { tabState: 'saved' });
    const restored = fake.seedTab({
      windowId: 1,
      url: 'https://saved.example/mixed',
      title: 'Mixed',
      active: true,
    });

    await sync.reconcileBindings();

    const binding = await db.bindings.where('nodeId').equals(locked.id).first();
    expect(binding?.tabId).toBe(restored.id);
    expect((await db.nodes.get(locked.id))?.tabState).toBe('active');
    expect(await db.bindings.where('nodeId').equals(unlocked.id).first()).toBeUndefined();
    expect((await db.nodes.get(unlocked.id))?.tabState).toBe('saved');
  });

  it('leaves the tab unbound when two sleeping rows share the address', async () => {
    for (const title of ['First', 'Second']) {
      const node = await actions.createNode({
        workspaceId,
        parentId: null,
        type: 'tab',
        title,
        url: 'https://saved.example/dup',
      });
      await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });
    }
    fake.seedTab({
      windowId: 1,
      url: 'https://saved.example/dup',
      title: 'dup',
      active: true,
    });

    await sync.reconcileBindings();

    // Guessing would wake the wrong bookmark, so neither is bound.
    expect(await db.bindings.count()).toBe(0);
  });

  it('does not wake bookmarks when autoBindOnRestore is off', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Bookmark',
      url: 'https://saved.example/page',
    });
    await db.nodes.update(node.id, { lockUrl: true, tabState: 'saved' });
    await db.meta.put({
      key: 'settings',
      value: { activeWorkspaceId: workspaceId, autoBindOnRestore: false },
    });
    fake.seedTab({
      windowId: 1,
      url: 'https://saved.example/page',
      title: 'Bookmark',
      active: true,
    });

    await sync.reconcileBindings();

    expect(await db.bindings.count()).toBe(0);
    expect((await db.nodes.get(node.id))?.tabState).toBe('saved');
  });
});
