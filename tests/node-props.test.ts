/**
 * Row properties: the searchable fields, the short note becoming a doc, and the
 * backup guard that keeps a corrupt file from wiping the database.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBrowser } from './fake-browser';
import { matchingNodeIds } from '@/lib/useData';
import { parseBackup } from '@/lib/backup';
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
  await Promise.all([db.nodes.clear(), db.docs.clear(), db.workspaces.clear(), db.bindings.clear()]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('Test')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
});

function node(id: string, over: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    workspaceId: 'ws',
    parentId: null,
    type: 'tab',
    title: id,
    order: 'a1',
    tabState: 'saved',
    collapsed: false,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

describe('search over new fields', () => {
  const nodes = [
    node('folder', { type: 'folder', title: 'Работа' }),
    node('a', { parentId: 'folder', title: 'Atlas', labels: ['backend', 'urgent'] }),
    node('b', { parentId: 'folder', title: 'Docs', inlineNote: 'прочитать про IndexedDB' }),
  ];

  it('finds a node by a label', () => {
    const found = matchingNodeIds(nodes, 'backend');
    expect(found?.has('a')).toBe(true);
    expect(found?.has('b')).toBe(false);
    // The ancestor is kept so the match stays reachable in the tree.
    expect(found?.has('folder')).toBe(true);
  });

  it('finds a node by its inline note', () => {
    expect(matchingNodeIds(nodes, 'indexeddb')?.has('b')).toBe(true);
  });

  it('treats an empty query as "no filter"', () => {
    expect(matchingNodeIds(nodes, '   ')).toBeNull();
  });
});

describe('promoteInlineNoteToDoc', () => {
  it('turns the short note into a doc and consumes the field', async () => {
    const created = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Заметка',
      url: 'https://example.com/',
    });
    await actions.updateNode(created.id, { inlineNote: 'Ссылка пригодится' });

    const docId = await actions.promoteInlineNoteToDoc(created.id);

    expect(docId).toBeTruthy();
    const doc = await db.docs.get(docId!);
    expect(doc?.content).toContain('Ссылка пригодится');
    const stored = await db.nodes.get(created.id);
    expect(stored?.type).toBe('doc');
    expect(stored?.docId).toBe(docId);
    expect(stored?.inlineNote).toBeUndefined();
    expect(stored?.url).toBeUndefined();
  });

  it('does nothing for a node without a note', async () => {
    const created = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'Пустая',
      url: 'https://example.com/',
    });
    expect(await actions.promoteInlineNoteToDoc(created.id)).toBeNull();
  });
});

describe('dates and labels', () => {
  it('stores and clears them through updateNode', async () => {
    const created = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Спринт',
    });
    await actions.updateNode(created.id, {
      startDate: '2026-01-05',
      dueDate: '2026-01-19',
      labels: ['release'],
    });
    let stored = await db.nodes.get(created.id);
    expect(stored?.startDate).toBe('2026-01-05');
    expect(stored?.labels).toEqual(['release']);

    await actions.updateNode(created.id, { dueDate: undefined, labels: undefined });
    stored = await db.nodes.get(created.id);
    expect(stored?.dueDate).toBeUndefined();
    expect(stored?.labels).toBeUndefined();
  });
});

describe('backup guard', () => {
  const envelope = (nodeOver: Record<string, unknown>) => ({
    format: 'structuredtabs-backup',
    version: 1,
    exportedAt: 0,
    workspaces: [
      {
        id: 'ws',
        name: 'W',
        icon: '',
        order: 'a1',
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    nodes: [
      {
        id: 'n',
        workspaceId: 'ws',
        parentId: null,
        type: 'tab',
        order: 'a1',
        title: 'T',
        collapsed: false,
        createdAt: 0,
        updatedAt: 0,
        ...nodeOver,
      },
    ],
    docs: [],
  });

  it('accepts valid properties', () => {
    expect(() => parseBackup(envelope({ labels: ['a'], dueDate: '2026-01-01' }))).not.toThrow();
  });

  it('rejects labels that are not a list of strings', () => {
    expect(() => parseBackup(envelope({ labels: 'a,b' }))).toThrow(/лейблы/i);
  });

  it('rejects a non-string date', () => {
    expect(() => parseBackup(envelope({ dueDate: 20260101 }))).toThrow(/dueDate/i);
  });
});
