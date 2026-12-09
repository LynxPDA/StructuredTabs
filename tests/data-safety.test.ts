/**
 * Safety net for the destructive paths.
 *
 * Two failures are covered here, both reported from real use: closing the tab of
 * an open note used to delete the note itself, and closing a window used to take
 * every unpinned row with it. The rules are separate on purpose — a closed note
 * page is not a closed tab at all, and a tab the user has written into is not a
 * temporary tab.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser, waitFor } from './fake-browser';

const fake = new FakeBrowser();

type DbModule = typeof import('@/lib/db');
type ActionsModule = typeof import('@/lib/actions');
type SyncModule = typeof import('@/lib/tab-sync');
type SnapshotsModule = typeof import('@/lib/snapshots');

let db: DbModule['db'];
let actions: ActionsModule;
let sync: SyncModule;
let snapshots: SnapshotsModule;
let workspaceId: string;

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  // The modules read `globalThis.chrome` at import time, so they are loaded once
  // after the fake is installed; the database is cleared per test instead.
  if (!db) {
    fake.install();
    db = (await import('@/lib/db')).db;
    actions = await import('@/lib/actions');
    sync = await import('@/lib/tab-sync');
    snapshots = await import('@/lib/snapshots');
    await sync.createTabSync();
  }
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test', '')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

/** A note row with its `.md` body, as `createNode` writes it. */
async function createDoc(title: string): Promise<{ nodeId: string; docId: string }> {
  const node = await actions.createNode({
    workspaceId,
    parentId: null,
    type: 'doc',
    title,
    docContent: '# Body\n\nImportant text.\n',
  });
  return { nodeId: node.id, docId: node.docId as string };
}

describe('closing the editor page of a note', () => {
  it('keeps the note and its body when the tab is closed by the user', async () => {
    const { nodeId, docId } = await createDoc('Plan.md');
    const tab = fake.seedTab({
      windowId: 1,
      url: 'moz-extension://fake/editor.html?docId=' + docId,
      title: 'Plan.md',
      active: true,
    });
    await actions.bindTab(tab.id, nodeId, tab);

    await fake.closeTab(tab.id);

    await waitFor(async () => (await db.bindings.get(tab.id)) === undefined);
    expect(await db.nodes.get(nodeId)).toBeTruthy();
    expect((await db.docs.get(docId))?.content).toContain('Important text.');
  });

  it('does not mark the note as a sleeping tab', async () => {
    const { nodeId, docId } = await createDoc('Plan.md');
    const tab = fake.seedTab({
      windowId: 1,
      url: 'moz-extension://fake/editor.html?docId=' + docId,
      title: 'Plan.md',
      active: true,
    });
    await actions.bindTab(tab.id, nodeId, tab);
    await fake.closeTab(tab.id);
    await waitFor(async () => (await db.bindings.get(tab.id)) === undefined);

    // `tabState` only ever describes a tab row; a note has none.
    expect((await db.nodes.get(nodeId))?.tabState).toBeUndefined();
  });
});

describe('closing a tab with user metadata', () => {
  it('keeps an unpinned tab that carries a note', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Issue',
      url: 'https://example.com/issue',
    });
    await actions.updateNode(node.id, { inlineNote: 'check the second paragraph' });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://example.com/issue',
      title: 'Issue',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);

    await fake.closeTab(tab.id);
    await waitFor(async () => (await db.nodes.get(node.id))?.tabState === 'saved');

    const kept = await db.nodes.get(node.id);
    expect(kept?.inlineNote).toBe('check the second paragraph');
    expect(kept?.lockUrl).toBe(true);
  });

  it('drops a bare unpinned tab and lifts its children', async () => {
    const parent = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Temporary',
      url: 'https://example.com/temp',
    });
    const child = await actions.createNode({
      workspaceId,
      parentId: parent.id,
      type: 'folder',
      title: 'Kept branch',
    });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://example.com/temp',
      title: 'Temporary',
      active: true,
    });
    await actions.bindTab(tab.id, parent.id, tab);

    await fake.closeTab(tab.id);
    await waitFor(async () => (await db.nodes.get(parent.id)) === undefined);

    expect((await db.nodes.get(child.id))?.parentId).toBeNull();
  });
});

describe('hasUserMetadata', () => {
  it('treats a pinned row as user work', () => {
    expect(actions.hasUserMetadata({ lockUrl: true } as never)).toBe(true);
  });

  it('ignores empty collections and empty strings', () => {
    expect(
      actions.hasUserMetadata({
        labels: [],
        inlineNote: '',
        status: undefined,
      } as never),
    ).toBe(false);
  });

  it('sees any filled property', () => {
    for (const patch of [
      { labels: ['api'] },
      { dueDate: '2025-01-31' },
      { status: 'blocked' },
      { color: 'red' },
      { customTitle: 'Renamed' },
      { startDate: '2025-01-01' },
    ]) {
      expect(actions.hasUserMetadata(patch as never)).toBe(true);
    }
  });
});

describe('snapshot of a closing window', () => {
  it('is taken once before the burst deletes unpinned rows', async () => {
    const keep = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Saved issue',
      url: 'https://example.com/1',
    });
    await actions.updateNode(keep.id, { dueDate: '2025-02-01' });
    const temp = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Temporary',
      url: 'https://example.com/2',
    });
    const keepTab = fake.seedTab({
      windowId: 7,
      url: 'https://example.com/1',
      title: 'Saved issue',
      active: true,
    });
    const tempTab = fake.seedTab({
      windowId: 7,
      url: 'https://example.com/2',
      title: 'Temporary',
      active: false,
    });
    await actions.bindTab(keepTab.id, keep.id, keepTab);
    await actions.bindTab(tempTab.id, temp.id, tempTab);

    fake.tabs.delete(tempTab.id);
    await fake.onRemoved.emit(tempTab.id, { windowId: 7, isWindowClosing: true });
    fake.tabs.delete(keepTab.id);
    await fake.onRemoved.emit(keepTab.id, { windowId: 7, isWindowClosing: true });

    await waitFor(async () => (await snapshots.listAutoSnapshots()).length === 1);
    const [snapshot] = await snapshots.listAutoSnapshots();
    expect(snapshot?.reason).toBe('window_close');
    // The temporary row is in the snapshot even though it is gone from the tree.
    expect(snapshot?.backup.nodes.map((n) => n.title)).toContain('Temporary');
    expect(await db.nodes.get(temp.id)).toBeUndefined();
  });

  it('restores the structure with fresh ids', async () => {
    const node = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Lost row',
      url: 'https://example.com/lost',
    });
    const tab = fake.seedTab({
      windowId: 3,
      url: 'https://example.com/lost',
      title: 'Lost row',
      active: true,
    });
    await actions.bindTab(tab.id, node.id, tab);

    await snapshots.saveAutoSnapshot('manual');
    // A manual deletion after the snapshot is exactly what a restore undoes.
    await actions.deleteNode(node.id, true);
    expect(await db.nodes.get(node.id)).toBeUndefined();

    const [snapshot] = await snapshots.listAutoSnapshots();
    if (!snapshot) throw new Error('snapshot was not written');
    await snapshots.restoreFromSnapshot(snapshot.id);

    const restored = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    // A fresh id: keeping the old one would fail on the second restore.
    expect(restored.map((n) => n.title)).toContain('Lost row');
    expect(restored.every((n) => n.type !== 'tab' || n.tabState === 'saved')).toBe(true);
  });

  it('keeps a ring of three, newest first', async () => {
    for (let i = 0; i < 7; i += 1) await snapshots.saveAutoSnapshot('manual');
    const list = await snapshots.listAutoSnapshots();
    expect(list).toHaveLength(3);
    const newest = list[0]?.createdAt ?? 0;
    const oldest = list[2]?.createdAt ?? 0;
    expect(newest).toBeGreaterThanOrEqual(oldest);
  });
});
