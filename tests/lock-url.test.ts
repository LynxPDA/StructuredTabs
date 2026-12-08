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
  it('lets the address follow the tab while the pin keeps the row', async () => {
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
    /*
     * Both follow the tab now. The pin used to freeze the address too, which made
     * a Mattermost tab pinned on one channel keep claiming it, and put a red
     * "back" next to a link the user had no reason to press. What the pin still
     * means is that the row outlives its tab, and keeps the last address for that.
     */
    expect(stored?.url).toBe('https://elsewhere.example/');
    expect(stored?.title).toBe('Elsewhere');
    expect(stored?.lockUrl).toBe(true);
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

  it('follows the tab to a new address instead of holding it still', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();

    await fake.onUpdated.emit(
      binding!.tabId,
      { url: 'https://docs.example/chapter-2' },
      { ...fake.tabs.get(binding!.tabId)!, url: 'https://docs.example/chapter-2' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));

    /*
     * The address is the tab's, not the pin's. Holding it still is what made a
     * Mattermost tab pinned on one channel keep claiming that channel while the
     * user worked in others, and it offered a "back" link that would have thrown
     * them out of wherever they were.
     */
    expect((await db.nodes.get(node.id))?.url).toBe('https://docs.example/chapter-2');
    expect((await db.nodes.get(node.id))?.lockUrl).toBe(true);
  });

  it('remembers the last address when the tab closes', async () => {
    await sync.createTabSync();
    const node = await liveTabNode('Docs', 'https://docs.example/start');
    await actions.setLockUrl(node.id, true);
    const binding = await db.bindings.where('nodeId').equals(node.id).first();

    // The user is on another page of the same site when they close the tab.
    await fake.onUpdated.emit(
      binding!.tabId,
      { url: 'https://docs.example/chapter-9' },
      { ...fake.tabs.get(binding!.tabId)!, url: 'https://docs.example/chapter-9' },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    await fake.onRemoved.emit(binding!.tabId);
    await new Promise((resolve) => setTimeout(resolve, 60));

    /*
     * This is the half of a pin that has to survive: the tab is gone, so the row
     * has to remember where it left off on its own. Reopening it goes back to the
     * chapter the user was reading, not to the address they pinned days ago.
     */
    const stored = await db.nodes.get(node.id);
    expect(stored?.tabState).toBe('saved');
    expect(stored?.url).toBe('https://docs.example/chapter-9');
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
describe('a labelled row without a pin', () => {
  /*
   * The labels field left the properties card in this iteration. The property
   * stayed, and so did its meaning: a labelled row is work the user means to
   * keep, so closing the tab must not take the row with it. This is the check
   * that removing the editor did not remove the protection.
   */
  it('survives its tab closing on the strength of a label alone', async () => {
    await sync.createTabSync();
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Labelled',
      url: 'https://labelled.example/',
    });
    await actions.updateNode(node.id, { labels: ['kept'] });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://labelled.example/',
      title: 'Labelled',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);
    await fake.onRemoved.emit(tab.id);
    await new Promise((resolve) => setTimeout(resolve, 60));

    /*
     * Touching a property pins the row on purpose (`withPinnedMetadata`), so a
     * label alone already guarantees a saved row and this check would pass with
     * the protection removed. Clearing the pin first is what makes it a check of
     * `hasUserMetadata`: the label is all that is left holding the row.
     */
    await db.nodes.update(node.id, { lockUrl: false });

    const stored = await db.nodes.get(node.id);
    expect(stored?.labels).toEqual(['kept']);
    expect(stored?.tabState).toBe('saved');
    expect(stored?.lockUrl).toBe(false);
  });
});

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
