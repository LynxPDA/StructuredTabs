/**
 * Rows that came back from a backup, and what happens when they are clicked.
 *
 * Two complaints from real use of a restored backup: pressing a pinned row opened
 * a *second* tab on the same address instead of focusing the one already there,
 * so a single click produced two identical tabs. The row itself was grey
 * ("closed") because `restoreBackup` marks every restored tab `saved`, which is
 * correct — nothing is bound to them yet — but it stayed grey after a successful
 * click, which reads as "the address did not open".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser, waitFor } from './fake-browser';

const fake = new FakeBrowser();

let db: typeof import('@/lib/db')['db'];
let actions: typeof import('@/lib/actions');
let sync: typeof import('@/lib/tab-sync');
let backup: typeof import('@/lib/backup');
let workspaceId: string;

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  if (!db) {
    fake.install();
    db = (await import('@/lib/db')).db;
    actions = await import('@/lib/actions');
    sync = await import('@/lib/tab-sync');
    backup = await import('@/lib/backup');
    await sync.createTabSync();
  }
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test', '')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

/** A pinned row in a fresh database, as a restored backup leaves it. */
async function restoredRow(url: string, title: string): Promise<string> {
  const node = await actions.createNode({ workspaceId, parentId: null, type: 'tab', title, url });
  await db.nodes.update(node.id, { tabState: 'saved', lockUrl: true });
  return node.id;
}

const rows = () => db.nodes.where('workspaceId').equals(workspaceId).toArray();

describe('a row restored from a backup', () => {
  it('focuses the tab that is already open on its address', async () => {
    const nodeId = await restoredRow('https://example.com/a', 'Pinned');
    const open = fake.seedTab({ url: 'https://example.com/a', title: 'Pinned', active: false, windowId: 1 });

    await actions.openNodeTab(nodeId);

    expect(fake.tabs.size).toBe(1);
    expect(fake.tabs.get(open.id)?.active).toBe(true);
  });

  it('opens one tab, not two, when pressed', async () => {
    const nodeId = await restoredRow('https://example.com/b', 'Pinned');
    fake.seedTab({ url: 'https://example.com/b', title: 'Pinned', active: false, windowId: 1 });

    await actions.openNodeTab(nodeId);
    await actions.openNodeTab(nodeId);

    const same = [...fake.tabs.values()].filter((tab) => tab.url === 'https://example.com/b');
    expect(same).toHaveLength(1);
  });

  /*
   * The row has to stop looking closed. Otherwise the user sees the page open and
   * the tree still claiming it is not, and presses again.
   */
  it('marks the row live once its page is open', async () => {
    const nodeId = await restoredRow('https://example.com/c', 'Pinned');
    expect((await db.nodes.get(nodeId))?.tabState).toBe('saved');

    await actions.openNodeTab(nodeId);

    await waitFor(async () => (await db.nodes.get(nodeId))?.tabState === 'active');
    expect((await db.nodes.get(nodeId))?.tabState).toBe('active');
  });

  it('adds no duplicate row for the tab it adopted', async () => {
    const nodeId = await restoredRow('https://example.com/d', 'Pinned');
    fake.seedTab({ url: 'https://example.com/d', title: 'Pinned', active: false, windowId: 1 });

    await actions.openNodeTab(nodeId);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(await rows()).toHaveLength(1);
  });

  /*
   * A tab that already belongs to another row must not be taken over: that row
   * would be left pointing at a page it no longer shows.
   */
  it('does not steal a tab that another row already owns', async () => {
    const first = await restoredRow('https://example.com/e', 'First');
    const second = await restoredRow('https://example.com/e', 'Second');
    await actions.openNodeTab(first);
    const owned = (await db.bindings.toArray()).find((binding) => binding.nodeId === first);
    expect(owned).toBeDefined();

    await actions.openNodeTab(second);

    expect([...fake.tabs.values()]).toHaveLength(2);
    const stillFirst = await db.bindings.where('nodeId').equals(first).first();
    expect(stillFirst?.tabId).toBe(owned?.tabId);
  });

  /*
   * Restoring deliberately forces every tab row to `saved`: nothing is bound yet,
   * and showing them as live before reconcile would be a lie. This stays.
   */
  it('comes back marked saved after a restore', async () => {
    const nodeId = await restoredRow('https://example.com/f', 'Pinned');
    const file = await backup.createBackup();

    await backup.restoreBackup(file);

    const restored = (await db.nodes.toArray()).find((node) => node.url === 'https://example.com/f');
    expect(restored?.tabState).toBe('saved');
    expect(restored?.id).toBe(nodeId);
  });

  /*
   * The address is compared without the fragment: a bookmark saved as
   * `.../docs` matches the tab the browser restored as `.../docs#intro`.
   */
  it('matches its page even when only the fragment differs', async () => {
    const nodeId = await restoredRow('https://example.com/docs', 'Docs');
    fake.seedTab({ url: 'https://example.com/docs#intro', title: 'Docs', active: false, windowId: 1 });

    await actions.openNodeTab(nodeId);

    expect(fake.tabs.size).toBe(1);
  });
});

describe('restoring a backup into a window that already has those pages', () => {
  /*
   * The reported symptom: after importing, pinned rows showed as closed ("grey")
   * and pressing one opened yet another tab. The pages were open the whole time.
   */
  it('shows rows as live when their pages are already open', async () => {
    const nodeId = await restoredRow('https://example.com/g', 'Pinned');
    const file = await backup.createBackup();

    fake.seedTab({ url: 'https://example.com/g', title: 'Pinned', active: false, windowId: 1 });
    await backup.restoreBackup(file);
    const attached = await sync.attachRestoredRows();

    expect(attached).toBe(1);
    expect((await db.nodes.get(nodeId))?.tabState).toBe('active');
    expect(fake.tabs.size).toBe(1);
  });

  it('presses settle on the open tab instead of opening a second one', async () => {
    const nodeId = await restoredRow('https://example.com/h', 'Pinned');
    const file = await backup.createBackup();
    fake.seedTab({ url: 'https://example.com/h', title: 'Pinned', active: false, windowId: 1 });

    await backup.restoreBackup(file);
    await sync.attachRestoredRows();
    await actions.openNodeTab(nodeId);

    expect([...fake.tabs.values()].filter((tab) => tab.url === 'https://example.com/h')).toHaveLength(1);
  });

  /*
   * Two rows with one address cannot be matched to one tab without guessing, and a
   * wrong guess binds the wrong row. `reconcileBindings` owns those, so this pass
   * leaves them alone rather than picking the first.
   */
  it('leaves an ambiguous address to the reconcile pass', async () => {
    await restoredRow('https://example.com/i', 'One');
    await restoredRow('https://example.com/i', 'Two');
    const file = await backup.createBackup();
    fake.seedTab({ url: 'https://example.com/i', title: 'One', active: false, windowId: 1 });

    await backup.restoreBackup(file);
    const attached = await sync.attachRestoredRows();

    expect(attached).toBe(0);
    expect(await db.bindings.toArray()).toHaveLength(0);
  });

  /*
   * The binding is written *after* the restore, and it has to be: a restore clears
   * the `bindings` table, so a binding that existed beforehand is gone by the time
   * this pass runs. The guard is still worth its own test, because the pass can be
   * called on its own and must not capture a tab another row already shows.
   */
  it('does not take a tab another row already owns', async () => {
    const nodeId = await restoredRow('https://example.com/j', 'Pinned');
    const file = await backup.createBackup();

    const owned = fake.seedTab({ url: 'https://example.com/j', title: 'Pinned', active: false, windowId: 1 });
    await backup.restoreBackup(file);
    await db.bindings.put({
      tabId: owned.id,
      windowId: 1,
      nodeId: 'someone-else',
      lastKnownUrl: 'https://example.com/j',
    });

    const attached = await sync.attachRestoredRows();

    expect(attached).toBe(0);
    expect((await db.nodes.get(nodeId))?.tabState).toBe('saved');
  });
});

/**
 * A workspace that travels between browsers.
 *
 * Firefox stamps `firefox-default` onto every tab it captures, so a node exported
 * there carries that id. Chromium rejects `cookieStoreId` by throwing
 * synchronously from `tabs.create` — before a promise exists — which left every
 * row pressed after such a move doing nothing at all.
 */
describe('a container id that came from another browser', () => {
  /*
   * Firefox stamps `firefox-default` onto every tab it captures, so an exported
   * node carries that id. It names no container, and handing it to `tabs.create`
   * in Chromium throws synchronously — before a promise exists — which is why
   * pressing such a row there did nothing at all.
   */
  it('ignores the default store instead of passing it on', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'From Firefox',
      url: 'https://example.com/container',
    });
    await db.nodes.update(node.id, {
      tabState: 'saved',
      lockUrl: true,
      cookieStoreId: 'firefox-default',
    });

    const tabId = await actions.openNodeTab(node.id);

    expect(tabId).not.toBeNull();
    expect(fake.tabs.get(tabId!)?.url).toBe('https://example.com/container');
  });

  /*
   * The engine that does throw is the one Chromium-side: validation fails
   * synchronously, so `.catch()` on the returned value never runs and the
   * fallback prepared in the caller is skipped.
   */
  it('falls back when the engine throws synchronously on the payload', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Strict engine',
      url: 'https://example.com/strict',
    });
    await db.nodes.update(node.id, { tabState: 'saved', cookieStoreId: 'firefox-container-1' });

    const create = fake.api.tabs.create;
    // Containers exist here, so the id is attached; the create call then rejects it.
    const withContainers = fake.api as { contextualIdentities?: unknown };
    withContainers.contextualIdentities = { query: async () => [] };
    let calls = 0;
    fake.api.tabs.create = ((props: Record<string, unknown>) => {
      calls += 1;
      if ('cookieStoreId' in props) throw new Error('Unexpected property: cookieStoreId');
      return create(props as never);
    }) as typeof create;
    try {
      const tabId = await actions.openNodeTab(node.id);
      expect(tabId).not.toBeNull();
      expect(calls).toBe(2);
      expect(fake.tabs.get(tabId!)?.url).toBe('https://example.com/strict');
      // The dead container is dropped, so the next open does not retry it.
      expect((await db.nodes.get(node.id))?.cookieStoreId).toBeUndefined();
    } finally {
      fake.api.tabs.create = create;
      delete withContainers.contextualIdentities;
    }
  });
});
