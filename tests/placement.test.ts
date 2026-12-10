/**
 * Where a new folder, tab or note is inserted.
 *
 * The bug these tests pin down: the open browser tab used to be a fallback anchor,
 * so with nothing selected every new folder was created inside whichever tab
 * happened to be active. Once one folder existed it stayed selected forever —
 * there was no way to deselect — and a second root folder became unreachable.
 */
import { describe, expect, it } from 'vitest';
import { creationSpotFor } from '@/lib/placement';
import type { TreeNode } from '@/lib/types';

function node(id: string, overrides: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    workspaceId: 'w1',
    parentId: null,
    type: 'folder',
    order: 'a0',
    title: id,
    collapsed: false,
    ...overrides,
  } as TreeNode;
}

const nodes = [
  node('folder-root'),
  node('folder-child', { parentId: 'folder-root' }),
  node('tab-a', { parentId: 'folder-child', type: 'tab', url: 'https://a.example' }),
  node('note-b', { parentId: 'folder-root', type: 'doc' }),
];

describe('creationSpotFor', () => {
  it('creates at the root when nothing is selected', () => {
    expect(creationSpotFor(nodes, new Set())).toEqual({ parentId: null });
  });

  it('creates inside the one selected folder', () => {
    expect(creationSpotFor(nodes, new Set(['folder-root']))).toEqual({
      parentId: 'folder-root',
    });
    expect(creationSpotFor(nodes, new Set(['folder-child']))).toEqual({
      parentId: 'folder-child',
    });
  });

  it('creates beside a selected tab or note, in the same parent', () => {
    expect(creationSpotFor(nodes, new Set(['tab-a']))).toEqual({
      parentId: 'folder-child',
      afterId: 'tab-a',
    });
    expect(creationSpotFor(nodes, new Set(['note-b']))).toEqual({
      parentId: 'folder-root',
      afterId: 'note-b',
    });
  });

  /*
   * A multi-row selection is a batch, not an anchor. Guessing one row would file
   * the new row into a folder the user never pointed at, and the row would appear
   * somewhere they were not looking.
   */
  it('falls back to the root for a batch selection', () => {
    expect(creationSpotFor(nodes, new Set(['folder-root', 'tab-a']))).toEqual({
      parentId: null,
    });
  });

  it('ignores selection ids that no longer exist', () => {
    expect(creationSpotFor(nodes, new Set(['deleted-node']))).toEqual({ parentId: null });
  });

  /*
   * The regression itself: an active browser tab that is not selected must not be
   * an anchor. `creationSpotFor` cannot see it at all, which is the guarantee.
   */
  it('never anchors on a node that is merely open in the browser', () => {
    expect(creationSpotFor(nodes, new Set())).toEqual({ parentId: null });
  });

  /*
   * A block row is a card for a Jira issue: its children belong to the query, and
   * a hand-made row dropped "beside this issue" would sit inside the response
   * between two rows the next refresh reorders.
   */
  it('sends a new row to the folder, never into an issue', () => {
    const withIssue = [
      node('jira-folder'),
      node('issue-1', {
        parentId: 'jira-folder',
        type: 'tab',
        url: 'https://jira.example/browse/AT-1',
        jiraIssue: { key: 'AT-1', folderNodeId: 'jira-folder' },
      }),
    ];
    expect(creationSpotFor(withIssue, new Set(['issue-1']))).toEqual({
      parentId: 'jira-folder',
    });
  });
});
