/**
 * Selection is pure state, so the click rules are tested without rendering:
 * a plain click replaces, Ctrl/Cmd toggles, Shift takes a contiguous run.
 */
import { describe, expect, it } from 'vitest';
import { applySelection, flattenNodeIds } from '@/lib/useData';
import type { TreeNode } from '@/lib/types';

const order = ['a', 'b', 'c', 'd'];
const ids = (...values: string[]) => new Set(values);

describe('applySelection', () => {
  it('replaces the selection on a plain click', () => {
    const next = applySelection({ ids: ids('a', 'b'), anchor: 'b' }, 'c', order);
    expect([...next.ids]).toEqual(['c']);
    expect(next.anchor).toBe('c');
  });

  it('adds and removes with Ctrl-click', () => {
    const added = applySelection({ ids: ids('a'), anchor: 'a' }, 'c', order, { additive: true });
    expect([...added.ids].sort()).toEqual(['a', 'c']);
    const removed = applySelection(added, 'a', order, { additive: true });
    expect([...removed.ids]).toEqual(['c']);
    expect(removed.anchor).toBe('a');
  });

  it('selects the run between the anchor and the click on Shift-click', () => {
    const next = applySelection({ ids: ids('a'), anchor: 'a' }, 'c', order, { range: true });
    expect([...next.ids]).toEqual(['a', 'b', 'c']);
  });

  it('selects backwards when the click is above the anchor', () => {
    const next = applySelection({ ids: ids('d'), anchor: 'd' }, 'b', order, { range: true });
    expect([...next.ids]).toEqual(['b', 'c', 'd']);
  });

  it('falls back to a single click when the anchor left the tree', () => {
    const next = applySelection({ ids: ids('gone'), anchor: 'gone' }, 'b', order, { range: true });
    expect([...next.ids]).toEqual(['b']);
  });
});

describe('flattenNodeIds', () => {
  const node = (id: string, parentId: string | null, orderValue: string): TreeNode => ({
    id,
    workspaceId: 'w',
    parentId,
    type: 'folder',
    order: orderValue,
    title: id,
    collapsed: false,
    createdAt: 0,
    updatedAt: 0,
  });

  it('walks depth-first so ranges follow what the panel shows', () => {
    const nodes = [
      node('root2', null, 'a1'),
      node('root1', null, 'a0'),
      node('child-b', 'root1', 'a1'),
      node('child-a', 'root1', 'a0'),
    ];
    expect(flattenNodeIds(nodes)).toEqual(['root1', 'child-a', 'child-b', 'root2']);
  });
});
