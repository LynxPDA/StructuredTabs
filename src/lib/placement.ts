import type { TreeNode } from './types';

/** Where a new row is inserted: inside `parentId` (null = root), optionally after `afterId`. */
export interface CreationSpot {
  parentId: string | null;
  afterId?: string;
}

/**
 * Decides where a new folder, tab or note goes, from the selection alone.
 *
 * The rule is the one the UI implies: one selected folder means "inside it",
 * one selected tab or note means "beside it, in the same folder", and anything
 * else means the root. Nothing else may act as an anchor — the open browser tab
 * used to be a fallback here, so with an empty selection every new folder landed
 * inside whichever tab happened to be open and a second root folder could not be
 * created at all.
 *
 * A row that mirrors a Jira issue is never an anchor either. Its children are
 * the query's, so "beside this issue" would put a hand-made row inside the
 * response block, between two issues the next refresh reorders — and inside the
 * issue itself is worse. Such a row stands for its folder: the new row goes to
 * the folder's own zone, above the block.
 */
export function creationSpotFor(
  nodes: readonly TreeNode[],
  selectedIds: ReadonlySet<string>,
): CreationSpot {
  const selected = nodes.filter((node) => selectedIds.has(node.id));
  // More than one selected row is a batch, not an anchor: guessing one of them
  // would silently file the new row into a folder the user did not point at.
  const anchor = selected.length === 1 ? selected[0] : undefined;
  if (!anchor) return { parentId: null };
  if (anchor.type === 'folder') return { parentId: anchor.id };
  if (anchor.jiraIssue) return { parentId: anchor.parentId };
  return { parentId: anchor.parentId, afterId: anchor.id };
}
