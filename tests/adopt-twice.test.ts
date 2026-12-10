/**
 * Filing the same tab twice.
 *
 * Reported from real use: pressing "pin the current tab here" twice produced two
 * rows for one tab, and unpinning both then closing the tab left one row behind
 * forever. The cause is that `bindings` is keyed by `tabId` — one row per tab —
 * so the second node took over the single binding and the first node became
 * unbound. An unbound row never sees its tab close, so it can never go grey and
 * never disappear.
 *
 * The fix is to refuse the second adoption and point at the row that already
 * exists. These tests hold both halves of that: the refusal, and the invariant
 * that one tab can only ever own one row.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser } from './fake-browser';

const fake = new FakeBrowser();

type DbModule = typeof import('@/lib/db');
type ActionsModule = typeof import('@/lib/actions');

let db: DbModule['db'];
let actions: ActionsModule;
let workspaceId: string;

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  if (!db) {
    fake.install();
    db = (await import('@/lib/db')).db;
    actions = await import('@/lib/actions');
  }
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test', '')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

describe('adopting the same tab twice', () => {
  it('refuses the second adoption and names the row that already owns it', async () => {
    const tab = fake.seedTab({ windowId: 1, url: 'https://example.com/doc', title: 'Doc', active: true });

    const first = await actions.adoptInboxTab(tab.id, workspaceId, null);
    await expect(actions.adoptInboxTab(tab.id, workspaceId, null)).rejects.toBeInstanceOf(
      actions.TabAlreadyFiledError,
    );

    // The original row keeps the tab, and the error carries its id so the panel
    // can select it instead of showing a dead end.
    const error = await actions
      .adoptInboxTab(tab.id, workspaceId, null)
      .catch((error_: unknown) => error_ as InstanceType<typeof actions.TabAlreadyFiledError>);
    expect(error).toBeInstanceOf(actions.TabAlreadyFiledError);
    expect((error as { nodeId: string }).nodeId).toBe(first.id);
  });

  it('leaves exactly one row for the tab', async () => {
    const tab = fake.seedTab({ windowId: 1, url: 'https://example.com/doc', title: 'Doc', active: true });

    await actions.adoptInboxTab(tab.id, workspaceId, null);
    await actions.adoptInboxTab(tab.id, workspaceId, null).catch(() => {});

    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    expect(rows).toHaveLength(1);
    expect(await db.bindings.get(tab.id)).toBeTruthy();
  });

  it('still adopts a different tab', async () => {
    const one = fake.seedTab({ windowId: 1, url: 'https://example.com/one', title: 'One', active: false });
    const two = fake.seedTab({ windowId: 1, url: 'https://example.com/two', title: 'Two', active: false });

    await actions.adoptInboxTab(one.id, workspaceId, null);
    await actions.adoptInboxTab(two.id, workspaceId, null);

    expect(await db.bindings.get(one.id)).toBeTruthy();
    expect(await db.bindings.get(two.id)).toBeTruthy();
  });

  it('adopts again once the tab has been released', async () => {
    const tab = fake.seedTab({ windowId: 1, url: 'https://example.com/doc', title: 'Doc', active: true });
    const first = await actions.adoptInboxTab(tab.id, workspaceId, null);

    await actions.unbindTab(tab.id);
    const second = await actions.adoptInboxTab(tab.id, workspaceId, null);

    expect(second.id).not.toBe(first.id);
    expect(await db.bindings.get(tab.id)).toBeTruthy();
  });
});

/*
 * A batch from the Inbox is one gesture, so it has to behave like one: the rows
 * arrive in the order they were shown, land together at the target, and a tab
 * that is already filed or already gone is skipped rather than breaking the run
 * in the middle and leaving half the batch on the tree.
 */
describe('adoptInboxTabs', () => {
  it('files a batch in order and keeps the grabbed position', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Gemini',
    });
    const first = fake.seedTab({ windowId: 1, url: 'https://a.example/', title: 'A', active: false });
    const second = fake.seedTab({ windowId: 1, url: 'https://b.example/', title: 'B', active: false });
    const third = fake.seedTab({ windowId: 1, url: 'https://c.example/', title: 'C', active: false });

    const filed = await actions.adoptInboxTabs([first.id, second.id, third.id], workspaceId, {
      parentId: folder.id,
    });

    expect(filed.map((node) => node.title)).toEqual(['A', 'B', 'C']);
    const rows = await db.nodes.where('parentId').equals(folder.id).toArray();
    expect(rows).toHaveLength(3);
    // Same parent, strictly increasing order, and every tab bound exactly once.
    expect(new Set(rows.map((row) => row.parentId))).toEqual(new Set([folder.id]));
    const sorted = [...rows].sort((a, b) => (a.order < b.order ? -1 : 1));
    expect(sorted.map((row) => row.title)).toEqual(['A', 'B', 'C']);
    for (const tab of [first, second, third]) {
      expect(await db.bindings.get(tab.id)).toBeDefined();
    }
  });

  it('skips a tab that is already filed and one that no longer exists', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Gemini',
    });
    const filedTab = fake.seedTab({ windowId: 1, url: 'https://a.example/', title: 'A', active: false });
    await actions.adoptInboxTabs([filedTab.id], workspaceId, { parentId: null });
    const fresh = fake.seedTab({ windowId: 1, url: 'https://b.example/', title: 'B', active: false });

    const filed = await actions.adoptInboxTabs([filedTab.id, 9999, fresh.id], workspaceId, {
      parentId: folder.id,
    });

    // One row for the one tab that could be filed; the earlier row is untouched.
    expect(filed.map((node) => node.title)).toEqual(['B']);
    const inFolder = await db.nodes.where('parentId').equals(folder.id).toArray();
    expect(inFolder).toHaveLength(1);
    // The tab filed before the batch kept its original row and did not move.
    expect(await db.nodes.where('parentId').equals(folder.id).count()).toBe(1);
  });
});
