/**
 * Quick filter chips. Each predicate is checked against the node shapes the
 * seed produces, because "sleeping" must not match a folder that merely has a
 * sleeping child.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createNode, updateNode } from '@/lib/actions';
import { matchesQuickFilter, QUICK_FILTER_LABELS } from '@/lib/useData';
import type { TreeNode } from '@/lib/types';

const node = (over: Partial<TreeNode> & { id: string }): TreeNode => ({
  workspaceId: 'w',
  parentId: null,
  type: 'tab',
  order: 'a0',
  title: over.id,
  collapsed: false,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.docs.clear(), db.bindings.clear()]);
  await db.meta.clear();
});

describe('matchesQuickFilter', () => {
  it('separates live tabs from sleeping ones', () => {
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'active' }), 'active')).toBe(true);
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'saved' }), 'active')).toBe(false);
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'saved' }), 'sleeping')).toBe(true);
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'discarded' }), 'sleeping')).toBe(true);
  });

  it('does not treat a folder as a tab', () => {
    expect(matchesQuickFilter(node({ id: 'f', type: 'folder' }), 'active')).toBe(false);
    expect(matchesQuickFilter(node({ id: 'f', type: 'folder' }), 'sleeping')).toBe(false);
  });

  it('matches notes only by type', () => {
    expect(matchesQuickFilter(node({ id: 'd', type: 'doc' }), 'docs')).toBe(true);
    expect(matchesQuickFilter(node({ id: 't', type: 'tab' }), 'docs')).toBe(false);
  });

  it('matches a status exactly', () => {
    const blocked = node({ id: 'b', status: 'blocked' });
    expect(matchesQuickFilter(blocked, 'blocked')).toBe(true);
    expect(matchesQuickFilter(blocked, 'done')).toBe(false);
    expect(matchesQuickFilter(node({ id: 'none' }), 'todo')).toBe(false);
  });

  it('labels every filter', () => {
    for (const filter of ['active', 'sleeping', 'docs', 'todo'] as const) {
      expect(QUICK_FILTER_LABELS[filter]).toBeTruthy();
    }
  });
});

describe('filters against stored nodes', () => {
  it('finds a status set through the action layer', async () => {
    await db.workspaces.put({
      id: 'w',
      name: 'W',
      icon: '',
      order: 'a0',
      createdAt: 0,
      updatedAt: 0,
    });
    const created = await createNode({ workspaceId: 'w', parentId: null, type: 'tab', title: 'T' });
    await updateNode(created.id, { status: 'in_progress' });
    const stored = await db.nodes.get(created.id);
    expect(stored && matchesQuickFilter(stored, 'in_progress')).toBe(true);
  });
});
