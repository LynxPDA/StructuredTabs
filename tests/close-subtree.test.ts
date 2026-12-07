/**
 * Closing a branch as a whole.
 *
 * The order is the point: an unpinned row leaves the tree when its tab closes,
 * lifting its children to the grandparent. Closing parents first would re-home
 * rows that are about to be closed anyway and, for a nested pair, could leave a
 * child outside the set of ids the caller collected.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser } from './fake-browser';
import type { TreeNode } from '@/lib/types';

const fake = new FakeBrowser();

let db: typeof import('@/lib/db')['db'];
let actions: typeof import('@/lib/actions');
let workspaceId: string;

beforeAll(async () => {
  fake.install();
  db = (await import('@/lib/db')).db;
  actions = await import('@/lib/actions');
});

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  await Promise.all([
    db.nodes.clear(),
    db.docs.clear(),
    db.workspaces.clear(),
    db.bindings.clear(),
  ]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

/** Creates a tab node bound to a live fake tab. */
async function liveTab(
  title: string,
  parentId: string | null,
  options: { locked?: boolean } = {},
): Promise<TreeNode> {
  const node = await actions.createNode({
    workspaceId,
    parentId,
    type: 'tab',
    title,
    url: `https://example.com/${title}`,
  });
  const tab = fake.seedTab({
    windowId: 1,
    url: `https://example.com/${title}`,
    title,
    active: false,
  });
  await actions.bindTab(tab.id, node.id, { ...tab } as never);
  if (options.locked) await actions.setLockUrl(node.id, true);
  return (await db.nodes.get(node.id)) as TreeNode;
}

async function folder(title: string, parentId: string | null = null): Promise<TreeNode> {
  return actions.createNode({ workspaceId, parentId, type: 'folder', title });
}

describe('closeSubtree', () => {
  it('closes every live tab in the branch and reports the count', async () => {
    const root = await folder('Root');
    await liveTab('a', root.id);
    await liveTab('b', root.id);

    expect(await actions.closeSubtree(root.id)).toBe(2);
    expect(fake.tabs.size).toBe(0);
  });

  it('closes nested rows without stranding a child outside the branch', async () => {
    const root = await folder('Root');
    const inner = await folder('Inner', root.id);
    await liveTab('deep', inner.id);
    await liveTab('shallow', root.id);

    await actions.closeSubtree(root.id);

    expect(fake.tabs.size).toBe(0);
    // An unpinned row leaves the tree; its children are lifted, then closed in
    // their own turn. Nothing may survive the branch.
    const left = await db.nodes.toArray();
    expect(left.filter((node) => node.type === 'tab')).toHaveLength(0);
  });

  it('keeps a pinned row in the tree, greyed out, with no live tab', async () => {
    const root = await folder('Root');
    const pinned = await liveTab('bookmark', root.id, { locked: true });

    await actions.closeSubtree(root.id);

    const stored = await db.nodes.get(pinned.id);
    expect(stored).toBeDefined();
    expect(stored?.tabState).not.toBe('active');
    expect(fake.tabs.size).toBe(0);
  });

  it('counts only rows that have a live tab', async () => {
    const root = await folder('Root');
    await folder('empty inner', root.id);
    await liveTab('a', root.id);

    expect(await actions.closeSubtree(root.id)).toBe(1);
  });

  it('returns zero for a folder with nothing open', async () => {
    const root = await folder('Root');
    await folder('inner', root.id);
    expect(await actions.closeSubtree(root.id)).toBe(0);
  });

  it('returns zero for an id that no longer exists', async () => {
    expect(await actions.closeSubtree('missing')).toBe(0);
  });
});

describe('subtreeIds', () => {
  it('lists the node before its children, which the close then reverses', async () => {
    const root = await folder('Root');
    const a = await folder('A', root.id);
    const b = await folder('B', root.id);
    const nodes = await db.nodes.toArray();

    const ids = actions.subtreeIds(root.id, nodes);
    // The root leads, so reversing it puts the root last — that ordering is the
    // contract the close relies on, not the order of two sibling folders.
    expect(ids[0]).toBe(root.id);
    expect(new Set(ids)).toEqual(new Set([root.id, a.id, b.id]));
  });

  it('ignores rows from another branch', async () => {
    const root = await folder('Root');
    await folder('Other');
    const nodes = await db.nodes.toArray();

    expect(actions.subtreeIds(root.id, nodes)).toEqual([root.id]);
  });
});
