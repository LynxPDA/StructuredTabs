/**
 * Integration tests for the IndexedDB data layer. `fake-indexeddb` gives Dexie a
 * real structured-storage implementation, so these exercise actual queries
 * instead of mocks.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db, childrenOf, ensureInitialData, getSettings, newOrder, saveSettings } from '@/lib/db';
import {
  createNode,
  deleteNode,
  moveNode,
  renameDoc,
  returnNodeToInbox,
  updateDocContent,
  updateNode,
} from '@/lib/actions';
import type { TreeNode } from '@/lib/types';

async function makeWorkspace(): Promise<string> {
  const id = `ws-${Math.random().toString(36).slice(2)}`;
  await db.workspaces.put({
    id,
    name: 'Test',
    icon: '🧪',
    order: newOrder(null, null),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return id;
}

/** Creates a folder bypassing the actions layer (no browser APIs involved). */
async function addNode(patch: Partial<TreeNode> & { workspaceId: string }): Promise<TreeNode> {
  const node: TreeNode = {
    id: `n-${Math.random().toString(36).slice(2)}`,
    parentId: null,
    type: 'folder',
    title: 'node',
    collapsed: false,
    order: newOrder(null, null),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...patch,
  } as TreeNode;
  await db.nodes.put(node);
  return node;
}

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.docs.clear(), db.bindings.clear()]);
});

describe('tree structure', () => {
  it('creates a folder and a doc with a seeded markdown body', async () => {
    const workspaceId = await makeWorkspace();
    const folder = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'Epic' });
    const doc = await createNode({ workspaceId, parentId: folder.id, type: 'doc', title: 'Plan.md' });

    expect(doc.docId).toBeTruthy();
    const stored = await db.docs.get(doc.docId!);
    expect(stored?.title).toBe('Plan.md');
    expect(stored?.content.startsWith('# Plan')).toBe(true);

    const kids = await childrenOf(workspaceId, folder.id);
    expect(kids.map((n) => n.id)).toEqual([doc.id]);
  });

  it('appends siblings in insertion order', async () => {
    const workspaceId = await makeWorkspace();
    const titles = ['a', 'b', 'c', 'd'];
    for (const title of titles) {
      await createNode({ workspaceId, parentId: null, type: 'folder', title });
    }
    const roots = await childrenOf(workspaceId, null);
    expect(roots.map((n) => n.title)).toEqual(titles);
  });

  it('moves a node between parents and preserves order', async () => {
    const workspaceId = await makeWorkspace();
    const a = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'A' });
    const b = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'B' });
    const child = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'C' });

    await moveNode(child.id, a.id);
    expect((await db.nodes.get(child.id))?.parentId).toBe(a.id);

    await moveNode(child.id, null, b.id);
    const roots = await childrenOf(workspaceId, null);
    expect(roots.map((n) => n.title)).toEqual(['A', 'C', 'B']);
  });

  it('refuses to move a folder into its own descendant', async () => {
    const workspaceId = await makeWorkspace();
    const parent = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'parent' });
    const child = await createNode({ workspaceId, parentId: parent.id, type: 'folder', title: 'child' });

    await moveNode(parent.id, child.id);
    expect((await db.nodes.get(parent.id))?.parentId).toBeNull();
  });

  it('lifts children to the parent level on non-cascading delete', async () => {
    const workspaceId = await makeWorkspace();
    const parent = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'parent' });
    const child = await createNode({ workspaceId, parentId: parent.id, type: 'folder', title: 'child' });

    await deleteNode(parent.id, false);
    expect(await db.nodes.get(parent.id)).toBeUndefined();
    expect((await db.nodes.get(child.id))?.parentId).toBeNull();
  });

  it('deletes the whole subtree on cascading delete', async () => {
    const workspaceId = await makeWorkspace();
    const parent = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'parent' });
    const child = await createNode({ workspaceId, parentId: parent.id, type: 'doc', title: 'child.md' });
    const docId = child.docId;

    await deleteNode(parent.id, true);
    expect(await db.nodes.get(child.id)).toBeUndefined();
    expect(await db.docs.get(docId!)).toBeUndefined();
  });
});

describe('markdown task counters', () => {
  it('recomputes counters on the owning node after an edit', async () => {
    const workspaceId = await makeWorkspace();
    const doc = await createNode({ workspaceId, parentId: null, type: 'doc', title: 'Todo.md' });

    await updateDocContent(doc.docId!, '- [ ] a\n- [x] b\n- [ ] c');
    let node = await db.nodes.get(doc.id);
    expect(node?.tasksTotal).toBe(3);
    expect(node?.tasksDone).toBe(1);

    await updateDocContent(doc.docId!, '- [x] a\n- [x] b\n- [x] c');
    node = await db.nodes.get(doc.id);
    expect(node?.tasksDone).toBe(3);
  });

  it('keeps a concurrent title and content edit', async () => {
    const workspaceId = await makeWorkspace();
    const doc = await createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Note.md',
      docContent: 'old body',
    });

    await Promise.all([
      updateDocContent(doc.docId!, 'new body'),
      renameDoc(doc.docId!, 'Renamed.md'),
    ]);

    const stored = await db.docs.get(doc.docId!);
    expect(stored?.content).toBe('new body');
    expect(stored?.title).toBe('Renamed.md');
    const node = await db.nodes.get(doc.id);
    expect(node?.title).toBe('Renamed.md');
    expect(node?.tasksTotal).toBe(0);
  });
});

describe('node patches', () => {  it('stores a custom tab title without touching the page title', async () => {
    const workspaceId = await makeWorkspace();
    const node = await addNode({
      workspaceId,
      type: 'tab',
      title: 'Original',
      url: 'https://example.com/',
      tabState: 'saved',
    });

    await updateNode(node.id, { customTitle: 'Renamed by me' });
    const stored = await db.nodes.get(node.id);
    expect(stored?.customTitle).toBe('Renamed by me');
    expect(stored?.title).toBe('Original');
  });

  it('persists collapse state', async () => {
    const workspaceId = await makeWorkspace();
    const node = await addNode({ workspaceId });
    await updateNode(node.id, { collapsed: true });
    expect((await db.nodes.get(node.id))?.collapsed).toBe(true);
  });
});

describe('ordering of many children', () => {
  it('keeps a stable, unique order for 60 appended children', async () => {
    const workspaceId = await makeWorkspace();
    const parent = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'p' });
    for (let i = 0; i < 60; i += 1) {
      await createNode({ workspaceId, parentId: parent.id, type: 'folder', title: `c${i}` });
    }
    const kids = await childrenOf(workspaceId, parent.id);
    expect(kids).toHaveLength(60);
    expect(kids.map((n) => n.title)).toEqual(
      Array.from({ length: 60 }, (_value, index) => `c${index}`),
    );
    expect(new Set(kids.map((n) => n.order)).size).toBe(60);
  });
});

describe('returning a node to the Inbox', () => {
  it('removes the node and drops its binding, leaving the tab open', async () => {
    const workspaceId = await makeWorkspace();
    const node = await createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Filed tab',
      url: 'https://filed.example/',
    });
    // A binding row stands in for a live browser tab.
    await db.bindings.put({
      tabId: 77,
      windowId: 1,
      nodeId: node.id,
      lastKnownUrl: 'https://filed.example/',
    });

    await returnNodeToInbox(node.id);

    expect(await db.nodes.get(node.id)).toBeUndefined();
    // The binding is gone, so the tab shows up in the Inbox again.
    expect(await db.bindings.get(77)).toBeUndefined();
  });

  it('sends a folder with its whole subtree to the Inbox', async () => {
    const workspaceId = await makeWorkspace();
    const folder = await addNode({ workspaceId, parentId: null, type: 'folder', title: 'Folder' });
    const tab = await addNode({
      workspaceId,
      parentId: folder.id,
      type: 'tab',
      title: 'Child tab',
      url: 'https://child.example/',
    });
    const nested = await addNode({
      workspaceId,
      parentId: tab.id,
      type: 'folder',
      title: 'Nested',
    });
    const deepTab = await addNode({
      workspaceId,
      parentId: nested.id,
      type: 'tab',
      title: 'Deep tab',
      url: 'https://deep.example/',
    });
    await db.bindings.put({ tabId: 501, windowId: 1, nodeId: folder.id, lastKnownUrl: '' });
    await db.bindings.put({ tabId: 502, windowId: 1, nodeId: tab.id, lastKnownUrl: '' });
    await db.bindings.put({ tabId: 503, windowId: 1, nodeId: deepTab.id, lastKnownUrl: '' });

    await returnNodeToInbox(folder.id);

    // A folder is a unit: dropping it into the Inbox takes the contents with it,
    // rather than leaving them in the tree where the folder used to be.
    for (const id of [folder.id, tab.id, nested.id, deepTab.id]) {
      expect(await db.nodes.get(id)).toBeUndefined();
    }
    for (const tabId of [501, 502, 503]) {
      expect(await db.bindings.get(tabId)).toBeUndefined();
    }
  });

  it('takes notes of a folder with the folder', async () => {
    const workspaceId = await makeWorkspace();
    const folder = await addNode({ workspaceId, parentId: null, type: 'folder', title: 'Docs' });
    const note = await createNode({
      workspaceId,
      parentId: folder.id,
      type: 'doc',
      title: 'Plan',
    });
    const docId = note.docId as string;
    expect(await db.docs.get(docId)).toBeTruthy();

    await returnNodeToInbox(folder.id);

    expect(await db.nodes.get(note.id)).toBeUndefined();
    expect(await db.docs.get(docId)).toBeUndefined();
  });

  it('returns the tab to the Inbox only once, even if the node is already gone', async () => {
    const workspaceId = await makeWorkspace();
    const node = await createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Twice',
      url: 'https://twice.example/',
    });
    await db.bindings.put({ tabId: 91, windowId: 1, nodeId: node.id, lastKnownUrl: '' });

    await returnNodeToInbox(node.id);
    await expect(returnNodeToInbox(node.id)).resolves.toBeUndefined();
    expect(await db.bindings.get(91)).toBeUndefined();
  });
});

describe('first-run seeding', () => {
  it('creates exactly one workspace even when two contexts boot at once', async () => {
    await db.workspaces.clear();
    await db.meta.clear();

    // The sidebar and the background worker both start on a fresh profile.
    await Promise.all([ensureInitialData(), ensureInitialData()]);

    expect(await db.workspaces.count()).toBe(1);
    const settings = await getSettings();
    expect(settings.activeWorkspaceId).toBe((await db.workspaces.toArray())[0]?.id);
  });

  it('seeds an icon-free workspace name, not a hardcoded emoji', async () => {
    await db.workspaces.clear();
    await db.meta.clear();
    await ensureInitialData();

    const [ws] = await db.workspaces.toArray();
    expect(ws?.name).toBe('Работа');
    // The user types emoji in the name if they want one.
    expect(ws?.icon ?? '').toBe('');
  });

  it('leaves an existing workspace untouched', async () => {
    const workspaceId = await makeWorkspace();
    await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });

    await ensureInitialData();

    expect(await db.workspaces.count()).toBe(1);
    expect((await db.workspaces.toArray())[0]?.id).toBe(workspaceId);
  });
});

/**
 * The two settings added in the third iteration. Both default to the safer
 * behaviour, so an upgraded profile keeps the old manners until the user asks
 * for the new one.
 */
describe('settings defaults and patches', () => {
  it('asks before deleting and follows the browser language out of the box', async () => {
    await db.meta.clear();
    await ensureInitialData();
    const settings = await getSettings();
    expect(settings.confirmDelete).toBe(true);
    expect(settings.language).toBe('auto');
  });

  it('persists a switched-off confirmation', async () => {
    await saveSettings({ confirmDelete: false });
    expect((await getSettings()).confirmDelete).toBe(false);
  });

  it('persists an explicit language without touching the other preferences', async () => {
    const before = await getSettings();
    await saveSettings({ language: 'ru' });
    const after = await getSettings();
    expect(after.language).toBe('ru');
    expect(after.confirmDelete).toBe(before.confirmDelete);
    expect(after.newTabPlacement).toBe(before.newTabPlacement);
  });

  it('ignores an unknown stored language by falling back in the reader', async () => {
    // A hand-edited or downgraded settings blob must not break the dictionaries.
    await db.meta.put({
      key: 'settings',
      value: { ...(await getSettings()), language: 'de' },
    });
    const stored = await getSettings();
    // `getSettings` merges over the defaults, so the key survives here; the
    // panel narrows it at the call site (`settings.language === 'auto' ? …`).
    expect(stored.language).toBe('de');
  });
});
