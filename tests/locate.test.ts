/**
 * Reveal-current-tab logic without a browser: availability is a pure check, the
 * database target falls back to the Inbox for missing bindings or deleted rows,
 * and collapsing a workspace path touches only folders whose state changes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { isolateFolderPath } from '@/lib/actions';
import { resolveActiveTabTarget } from '@/lib/locate';
import { canRevealActiveTab } from '@/lib/types';
import type { TreeNode } from '@/lib/types';

let orderSeq = 0;

function node(over: Partial<TreeNode> & { id: string; workspaceId: string }): TreeNode {
  orderSeq += 1;
  return {
    parentId: null,
    type: 'folder',
    order: `a${String(orderSeq).padStart(4, '0')}`,
    title: over.id,
    collapsed: false,
    createdAt: 100,
    updatedAt: 100,
    ...over,
  };
}

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.bindings.clear()]);
});

describe('canRevealActiveTab', () => {
  it('refuses without an active tab', () => {
    expect(canRevealActiveTab(null, new Set([1]), new Set([1]))).toBe(false);
  });

  it('allows an unbound tab that the Inbox shows', () => {
    expect(canRevealActiveTab(7, new Set([7]), new Set())).toBe(true);
  });

  it('allows a tab bound to an existing node even when it is filtered out', () => {
    expect(canRevealActiveTab(7, new Set(), new Set([7]))).toBe(true);
  });

  it('refuses an internal or empty tab that is neither bound nor visible', () => {
    expect(canRevealActiveTab(7, new Set([8, 9]), new Set([8]))).toBe(false);
  });
});

describe('resolveActiveTabTarget', () => {
  it('returns the bound node from the database', async () => {
    const target = node({ id: 'n-target', workspaceId: 'w1', type: 'tab' });
    await db.nodes.put(target);
    await db.bindings.put({
      tabId: 41,
      windowId: 1,
      nodeId: target.id,
      lastKnownUrl: 'https://example.com/',
    });
    const result = await resolveActiveTabTarget(41);
    expect(result?.kind).toBe('node');
    if (result?.kind === 'node') expect(result.node.id).toBe(target.id);
  });

  it('treats a missing binding as Inbox', async () => {
    expect(await resolveActiveTabTarget(99)).toEqual({ kind: 'inbox', tabId: 99 });
  });

  it('treats a binding whose node was deleted as Inbox', async () => {
    await db.bindings.put({
      tabId: 42,
      windowId: 1,
      nodeId: 'n-gone',
      lastKnownUrl: 'https://example.com/gone',
    });
    expect(await resolveActiveTabTarget(42)).toEqual({ kind: 'inbox', tabId: 42 });
  });

  it('returns null without an active tab', async () => {
    expect(await resolveActiveTabTarget(null)).toBeNull();
  });
});

describe('isolateFolderPath', () => {
  it('opens only the ancestors of the target and collapses other folders', async () => {
    const nodes = [
      node({ id: 'root', workspaceId: 'w1', collapsed: true }),
      node({ id: 'branch', workspaceId: 'w1', parentId: 'root' }),
      node({ id: 'deep', workspaceId: 'w1', parentId: 'branch' }),
      node({ id: 'other-child', workspaceId: 'w1', parentId: 'root', collapsed: false }),
      node({ id: 'other-root', workspaceId: 'w1', collapsed: true }),
      node({ id: 'target', workspaceId: 'w1', parentId: 'deep', type: 'tab' }),
      node({ id: 'sheet', workspaceId: 'w1', parentId: 'branch', type: 'doc' }),
    ];
    await db.nodes.bulkPut(nodes);

    await isolateFolderPath('w1', 'target');

    const stored = new Map((await db.nodes.toArray()).map((row) => [row.id, row]));
    expect(stored.get('root')?.collapsed).toBe(false);
    expect(stored.get('root')?.updatedAt).toBeGreaterThan(100);
    // Already open before the call: not written again.
    expect(stored.get('branch')?.collapsed).toBe(false);
    expect(stored.get('branch')?.updatedAt).toBe(100);
    expect(stored.get('deep')?.collapsed).toBe(false);
    // Already closed before the call: not written again.
    expect(stored.get('other-root')?.collapsed).toBe(true);
    expect(stored.get('other-root')?.updatedAt).toBe(100);
    // Open sibling collapses.
    expect(stored.get('other-child')?.collapsed).toBe(true);
    expect(stored.get('other-child')?.updatedAt).toBeGreaterThan(100);
    // Non-folders are never touched.
    expect(stored.get('target')?.updatedAt).toBe(100);
    expect(stored.get('sheet')?.updatedAt).toBe(100);
  });

  it('collapses every folder of the workspace for an Inbox target', async () => {
    await db.nodes.bulkPut([
      node({ id: 'a', workspaceId: 'w1' }),
      node({ id: 'b', workspaceId: 'w1', parentId: 'a' }),
      node({ id: 'other', workspaceId: 'w2' }),
    ]);
    await isolateFolderPath('w1', null);
    expect((await db.nodes.get('a'))?.collapsed).toBe(true);
    expect((await db.nodes.get('b'))?.collapsed).toBe(true);
    expect((await db.nodes.get('other'))?.collapsed).toBe(false);
  });

  it('leaves another workspace untouched when the target lives there', async () => {
    await db.nodes.bulkPut([
      node({ id: 'w1-folder', workspaceId: 'w1' }),
      node({ id: 'w2-root', workspaceId: 'w2', collapsed: true }),
      node({ id: 'w2-target', workspaceId: 'w2', parentId: 'w2-root', type: 'tab' }),
    ]);
    await isolateFolderPath('w2', 'w2-target');
    expect((await db.nodes.get('w1-folder'))?.collapsed).toBe(false);
    expect((await db.nodes.get('w1-folder'))?.updatedAt).toBe(100);
    expect((await db.nodes.get('w2-root'))?.collapsed).toBe(false);
  });
});
