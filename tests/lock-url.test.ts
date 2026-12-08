/**
 * Pinned ("bookmark") tabs and waking a folder.
 *
 * The point of a pin is that following links inside the tab must not rewrite
 * the stored address, and that a slept branch can be brought back in one action.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser } from './fake-browser';
import type { TreeNode } from '@/lib/types';

const fake = new FakeBrowser();

type DbModule = typeof import('@/lib/db');
let db: DbModule['db'];
let actions: typeof import('@/lib/actions');
let sync: typeof import('@/lib/tab-sync');
let workspaceId: string;

beforeAll(async () => {
  // `wxt/browser` binds the global once, so the fake must exist first.
  fake.install();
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
  workspaceId = (await actions.createWorkspace('Test')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

/** Creates a tab node bound to a live fake tab. */
async function liveTabNode(title: string, url: string): Promise<TreeNode> {
  const node = await actions.createNode({
    workspaceId,
    parentId: null,
    type: 'tab',
    title,
    url,
  });
  const tab = fake.seedTab({ windowId: 1, url, title, active: false });
  await actions.bindTab(tab.id, node.id, { ...tab } as never);
  return (await db.nodes.get(node.id)) as TreeNode;
}

describe('lockUrl', () => {
  it('keeps the pinned address when the tab navigates', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    await actions.setLockUrl(node.id, true);

    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    fake.tabs.get(binding!.tabId)!.url = 'https://elsewhere.example/';
    await fake.onUpdated.emit(binding!.tabId, { url: 'https://elsewhere.example/', title: 'Elsewhere' }, {
      ...fake.tabs.get(binding!.tabId)!,
      url: 'https://elsewhere.example/',
      title: 'Elsewhere',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const stored = await db.nodes.get(node.id);
    expect(stored?.url).toBe('https://docs.example/start');
    /*
     * The title, unlike the address, follows the tab. It used to be frozen with
     * the pin, and the cost was visible from real use: a tab filed while it showed
     * an error page kept the error as its name after the page finally loaded.
     */
    expect(stored?.title).toBe('Elsewhere');
    // The binding still knows where the live tab actually is; that mismatch is
    // what surfaces the "return" affordance in the sidebar.
    const after = await db.bindings.where('nodeId').equals(node.id).first();
    expect(after?.lastKnownUrl).toBe('https://elsewhere.example/');
  });

  it('lets an unpinned tab follow its navigation', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    await fake.onUpdated.emit(binding!.tabId, { url: 'https://docs.example/next', title: 'Next page' }, {
      ...fake.tabs.get(binding!.tabId)!,
      url: 'https://docs.example/next',
      title: 'Next page',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const stored = await db.nodes.get(node.id);
    expect(stored?.url).toBe('https://docs.example/next');
    expect(stored?.title).toBe('Next page');
  });

  it('captures the live address when pinning, not the stale node value', async () => {
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    // The node lags behind the live tab, e.g. right after a navigation.
    await db.nodes.update(node.id, { url: 'https://docs.example/start' });
    fake.tabs.get(binding!.tabId)!.url = 'https://docs.example/chapter-2';

    await actions.setLockUrl(node.id, true);
    const stored = await db.nodes.get(node.id);
    expect(stored?.lockUrl).toBe(true);
    expect(stored?.url).toBe('https://docs.example/chapter-2');
  });

  it('sends a drifted tab back to the pinned address', async () => {
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    fake.tabs.get(binding!.tabId)!.url = 'https://elsewhere.example/';

    expect(await actions.returnToLockedUrl(node.id)).toBe(true);
    expect(fake.tabs.get(binding!.tabId)?.url).toBe('https://docs.example/start');
  });

  it('reopens the pinned address after the tab was closed', async () => {
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();
    await fake.onRemoved.emit(binding!.tabId);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await db.nodes.update(node.id, { url: 'https://mutated.example/' });

    expect(await actions.returnToLockedUrl(node.id)).toBe(true);
  });

  it('ignores locking on a folder', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'F',
    });
    await actions.setLockUrl(folder.id, true);
    expect((await db.nodes.get(folder.id))?.lockUrl).toBeUndefined();
  });
});

describe('closeSubtree', () => {
  it('closes every live tab below the folder and keeps pinned rows', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Epic',
    });
    const inner = await actions.createNode({
      workspaceId,
      parentId: folder.id,
      type: 'folder',
      title: 'Inner',
    });
    const a = await actions.createNode({
      workspaceId,
      parentId: inner.id,
      type: 'tab',
      title: 'A',
      url: 'https://a.example/',
    });
    const b = await actions.createNode({
      workspaceId,
      parentId: folder.id,
      type: 'tab',
      title: 'B',
      url: 'https://b.example/',
    });
    await actions.createNode({
      workspaceId,
      parentId: folder.id,
      type: 'doc',
      title: 'Notes',
    });
    // Pinned: closing keeps the row so it can be reopened from its address.
    await db.nodes.update(a.id, { lockUrl: true });
    // Unpinned: closing drops the row entirely.
    const tabA = fake.seedTab({
      windowId: 1,
      url: 'https://a.example/',
      title: 'A',
      active: false,
    });
    const tabB = fake.seedTab({
      windowId: 1,
      url: 'https://b.example/',
      title: 'B',
      active: false,
    });
    await actions.bindTab(tabA.id, a.id, tabA);
    await actions.bindTab(tabB.id, b.id, tabB);

    await actions.closeSubtree(folder.id);

    expect(fake.tabs.has(tabA.id)).toBe(false);
    expect(fake.tabs.has(tabB.id)).toBe(false);
    expect((await db.nodes.get(a.id))?.tabState).toBe('saved');
    expect(await db.nodes.get(b.id)).toBeUndefined();
    expect((await db.nodes.toArray()).filter((node) => node.type === 'doc')).toHaveLength(1);
  });

  it('does nothing when no tab in the folder is open', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Epic',
    });
    expect(await actions.closeSubtree(folder.id)).toBe(0);
    expect(fake.tabs.size).toBe(0);
  });
});

/**
 * A pinned row is a bookmark of a *place*, not a snapshot of a moment.
 *
 * Reported from real use: a tab filed while it showed an error page (no network)
 * kept the error's title and globe after the page loaded for real. The cause was
 * `lockUrl` freezing both fields, plus Firefox omitting `favIconUrl` from
 * `changeInfo` — the icon was read from the diff instead of from the tab.
 */
describe('a pinned row keeps up with its tab', () => {
  it('takes the new title when a pinned tab finally loads', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Проблема с загрузкой', 'https://example.com/');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();

    await fake.onUpdated.emit(
      binding!.tabId,
      { title: 'Example Domain' },
      { ...fake.tabs.get(binding!.tabId)!, title: 'Example Domain' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect((await db.nodes.get(node.id))?.title).toBe('Example Domain');
    // The pin itself is untouched: this is about the name, not the bookmark.
    expect((await db.nodes.get(node.id))?.lockUrl).toBe(true);
  });

  it('takes the icon from the tab when `changeInfo` has none', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Example', 'https://example.com/');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();

    // Firefox reports no `favIconUrl` in `changeInfo`: only the tab carries it.
    await fake.onUpdated.emit(
      binding!.tabId,
      { title: 'Example Domain' },
      { ...fake.tabs.get(binding!.tabId)!, favIconUrl: 'https://example.com/favicon.ico' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    const stored = await db.nodes.get(node.id);
    expect(stored?.favIconUrl).toBe('https://example.com/favicon.ico');
    expect(stored?.lastKnownFavIconUrl).toBe('https://example.com/favicon.ico');
  });

  it('lets a custom title win over the tab, pinned or not', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Example', 'https://example.com/');
    await actions.updateNode(node.id, { customTitle: 'Моё имя' });
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();

    await fake.onUpdated.emit(
      binding!.tabId,
      { title: 'Something Else' },
      { ...fake.tabs.get(binding!.tabId)!, title: 'Something Else' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect((await db.nodes.get(node.id))?.title).toBe('Example');
  });
});
