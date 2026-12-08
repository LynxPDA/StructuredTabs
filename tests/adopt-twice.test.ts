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
