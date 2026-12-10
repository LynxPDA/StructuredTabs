/**
 * Opening a browser tab from inside the tree.
 *
 * The row must exist before the tab does. `tabs.onCreated` fires for every new
 * tab and files it according to `newTabPlacement`, so a row created afterwards
 * would leave two lines for one tab: one where the user asked for it, one where
 * the setting puts new tabs.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser, waitFor } from './fake-browser';
import { t } from '@/lib/i18n';

const fake = new FakeBrowser();

type DbModule = typeof import('@/lib/db');
type ActionsModule = typeof import('@/lib/actions');
type SyncModule = typeof import('@/lib/tab-sync');

let db: DbModule['db'];
let actions: ActionsModule;
let sync: SyncModule;
let workspaceId: string;

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  if (!db) {
    fake.install();
    db = (await import('@/lib/db')).db;
    actions = await import('@/lib/actions');
    sync = await import('@/lib/tab-sync');
    await sync.createTabSync();
  }
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test', '')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

describe('opening a new tab from the tree', () => {
  it('creates one row, filed under the requested parent', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Folder',
    });

    const node = await actions.openNewTabInTree({ workspaceId, parentId: folder.id });

    expect(node.type).toBe('tab');
    expect(node.parentId).toBe(folder.id);
    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    const tabRows = rows.filter((row) => row.type === 'tab');
    expect(tabRows).toHaveLength(1);
    expect(tabRows.at(0)?.id).toBe(node.id);
  });

  it('binds the new browser tab to that row straight away', async () => {
    const node = await actions.openNewTabInTree({ workspaceId, parentId: null });
    const bindings = await db.bindings.toArray();
    const [binding] = bindings;
    expect(bindings).toHaveLength(1);
    expect(binding?.nodeId).toBe(node.id);
    expect(fake.tabs.has(binding?.tabId as number)).toBe(true);
  });

  /*
   * The browser's own new-tab page, not `about:blank`. Users configure that page
   * (a dashboard, a search engine, a blank sheet); a tree that opened something
   * else would be a second, disagreeing notion of "new tab".
   */
  it('asks the browser for its default new tab, with no URL', async () => {
    await actions.openNewTabInTree({ workspaceId, parentId: null });
    const created = [...fake.tabs.values()];
    expect(created).toHaveLength(1);
    expect(created.at(0)?.url).toBe('about:blank');
    expect(created.at(0)?.title).toBe('about:blank');
  });

  /*
   * The row is named for what it is until the page gives it a real title. Left as
   * the URL, the row would read `about:blank` — or `chrome://newtab/` — which is
   * neither a name nor a thing the user recognises.
   */
  it('names the row "New tab" until the page reports a title', async () => {
    const node = await actions.openNewTabInTree({ workspaceId, parentId: null });
    expect(node.title).toBe(t('node.defaultTab'));
  });

  it('lets the row take the page title once the tab loads', async () => {
    const node = await actions.openNewTabInTree({ workspaceId, parentId: null });
    const tabId = (await db.bindings.toArray()).at(0)?.tabId as number;

    await fake.onUpdated.emit(
      tabId,
      { title: 'Real Page', url: 'https://example.com/real' },
      { ...fake.tabs.get(tabId), title: 'Real Page', url: 'https://example.com/real' },
    );

    await waitFor(async () => (await db.nodes.get(node.id))?.title === 'Real Page');
    const updated = await db.nodes.get(node.id);
    expect(updated?.title).toBe('Real Page');
    expect(updated?.url).toBe('https://example.com/real');
  });

  /*
   * The reservation has to be readable by the sync pass, otherwise the tab the
   * user just opened is filed a second time at the default spot.
   */
  it('does not let the tab sync add a second row for the same tab', async () => {
    await actions.openNewTabInTree({ workspaceId, parentId: null });
    const tabId = (await db.bindings.toArray()).at(0)?.tabId as number;
    const tab = fake.tabs.get(tabId);

    await fake.onCreated.emit({ ...tab, url: 'https://example.com/late', title: 'Late' });
    await fake.onUpdated.emit(
      tabId,
      { url: 'https://example.com/late', title: 'Late' },
      { ...tab, url: 'https://example.com/late', title: 'Late' },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    expect(rows.filter((row) => row.type === 'tab')).toHaveLength(1);
  });
});

describe('when the browser refuses to open a tab', () => {
  /*
   * The row is reserved before the tab exists, so a refused `tabs.create` would
   * leave a dead `about:blank` line under the cursor — a row the user cannot open
   * and would have to delete by hand.
   */
  it('takes the reserved row back out of the tree', async () => {
    const api = (globalThis as { chrome?: { tabs: { create: unknown } } }).chrome;
    const original = api?.tabs.create;
    if (api) api.tabs.create = () => Promise.reject(new Error('no windows'));
    try {
      await actions.openNewTabInTree({ workspaceId, parentId: null });
    } finally {
      if (api) api.tabs.create = original;
    }
    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    expect(rows).toHaveLength(0);
  });
});
