import { db } from './db';
import type { TreeNode } from './types';

/** A request for the tree or the Inbox to bring one row into view and focus it. */
export type RevealRequest =
  | { token: number; kind: 'node'; nodeId: string; workspaceId: string }
  | { token: number; kind: 'inbox'; tabId: number };

/** Where the active tab belongs right now, according to the database. */
export type LocateTarget =
  | { kind: 'node'; node: TreeNode }
  | { kind: 'inbox'; tabId: number };

/**
 * Resolves the active tab against the database rather than the panel's cached
 * state. A binding whose node was deleted counts as unbound, exactly like a tab
 * that was never filed.
 */
export async function resolveActiveTabTarget(
  tabId: number | null,
): Promise<LocateTarget | null> {
  if (tabId == null) return null;
  const binding = await db.bindings.get(tabId);
  const node = binding ? await db.nodes.get(binding.nodeId) : undefined;
  if (node) return { kind: 'node', node };
  return { kind: 'inbox', tabId };
}
