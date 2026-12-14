/**
 * Quick filter chips. Each predicate is checked against the node shapes the
 * seed produces, because "sleeping" must not match a folder that merely has a
 * sleeping child.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createNode, updateNode } from '@/lib/actions';
import { matchesQuickFilter, matchingFilterIds, quickFilterLabel } from '@/lib/useData';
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
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'saved' }), 'closed')).toBe(true);
    expect(matchesQuickFilter(node({ id: 'a', tabState: 'discarded' }), 'closed')).toBe(true);
  });

  it('does not treat a folder as a tab', () => {
    expect(matchesQuickFilter(node({ id: 'f', type: 'folder' }), 'active')).toBe(false);
    expect(matchesQuickFilter(node({ id: 'f', type: 'folder' }), 'closed')).toBe(false);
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

  it('matches overdue only before today and outside done', () => {
    const today = '2026-01-20';
    expect(matchesQuickFilter(node({ id: 'a', dueDate: '2026-01-19', status: 'todo' }), 'overdue', today)).toBe(true);
    expect(matchesQuickFilter(node({ id: 'b', dueDate: '2026-01-20', status: 'todo' }), 'overdue', today)).toBe(false);
    expect(matchesQuickFilter(node({ id: 'c', dueDate: '2026-01-21', status: 'todo' }), 'overdue', today)).toBe(false);
    expect(matchesQuickFilter(node({ id: 'd', dueDate: '2026-01-19', status: 'done' }), 'overdue', today)).toBe(false);
    expect(matchesQuickFilter(node({ id: 'e', status: 'todo' }), 'overdue', today)).toBe(false);
    expect(matchesQuickFilter(node({ id: 'f' }), 'overdue', today)).toBe(false);
    expect(
      matchesQuickFilter(
        node({
          id: 'g',
          dueDate: '2026-01-19',
          status: 'done',
          jiraIssue: {
            key: 'K-1',
            folderNodeId: 'folder',
            remoteStatusName: 'Done',
            remoteStatusCategory: 'done',
            remoteStatusColor: 'green',
          },
        }),
        'overdue',
        today,
      ),
    ).toBe(false);
  });

  it('labels every filter', () => {
    for (const filter of ['active', 'closed', 'docs', 'todo', 'overdue'] as const) {
      expect(quickFilterLabel(filter)).toBeTruthy();
    }
  });
});

describe('matchingFilterIds', () => {
  const today = '2026-01-20';
  const nodes: TreeNode[] = [
    node({ id: 'folder', type: 'folder', color: 'blue' }),
    node({ id: 'child', parentId: 'folder', dueDate: '2026-01-19', status: 'in_progress' }),
    node({ id: 'done', parentId: 'folder', dueDate: '2026-01-19', status: 'done' }),
    node({ id: 'future', parentId: 'folder', dueDate: '2026-01-21', status: 'todo' }),
    node({ id: 'plain', parentId: 'folder' }),
    node({ id: 'warm', type: 'folder', color: 'red' }),
    node({ id: 'warm-child', parentId: 'warm', color: 'green' }),
  ];

  it('returns null when no filter is active', () => {
    expect(matchingFilterIds(nodes, new Set(), null, { today })).toBeNull();
  });

  it('keeps overdue rows and their ancestors only', () => {
    const visible = matchingFilterIds(nodes, new Set(['overdue']), null, { today });
    expect([...(visible ?? [])].sort()).toEqual(['child', 'folder']);
  });

  it('matches the effective colour on the folder and its inherited descendants', () => {
    const visible = matchingFilterIds(nodes, new Set(), 'blue');
    expect([...(visible ?? [])].sort()).toEqual([
      'child',
      'done',
      'folder',
      'future',
      'plain',
    ]);
  });

  it('does not match a row whose inherited colour is overridden', () => {
    const visible = matchingFilterIds(nodes, new Set(), 'red');
    expect([...(visible ?? [])].sort()).toEqual(['warm']);
  });

  it('combines the colour with a quick filter by AND', () => {
    const visible = matchingFilterIds(nodes, new Set(['overdue']), 'blue', { today });
    expect([...(visible ?? [])].sort()).toEqual(['child', 'folder']);
    expect(matchingFilterIds(nodes, new Set(['active']), 'blue', { today })?.size).toBe(0);
  });

  it('returns an empty set when nothing matches the selected colour', () => {
    expect(matchingFilterIds(nodes, new Set(), 'purple', { today })?.size).toBe(0);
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
