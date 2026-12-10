import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db, getSettings } from './db';
import { t } from './i18n';
import { contextualIdentities, type ContextualIdentity } from './browser-api';
import type { JiraConnection } from './jira-client';
import type { DocRecord, Settings, TreeNode, Workspace } from './types';

export function useSettings(): Settings | undefined {
  return useLiveQuery<Settings | undefined>(() => getSettings(), []);
}

export function useWorkspaces(): Workspace[] {
  return useLiveQuery<Workspace[]>(() => db.workspaces.orderBy('order').toArray(), []) ?? [];
}

/**
 * Jira connections.
 *
 * Loaded lazily by the dialogs rather than held in context: they carry tokens,
 * and a sync needs one row, not the whole table.
 */
export function useJiraConnections(): JiraConnection[] {
  return useLiveQuery<JiraConnection[]>(() => db.jiraConnections.toArray(), []) ?? [];
}

/**
 * How many folders across every workspace mirror a JQL query.
 *
 * Shown when a connection is deleted: the address and token go away, and the
 * count is what tells the user how much stops refreshing because of it.
 */
export function useJiraFolderCount(): number {
  return (
    useLiveQuery<number>(
      async () => (await db.nodes.toArray()).filter((node) => node.jira).length,
      [],
    ) ?? 0
  );
}

export function useWorkspaceNodes(workspaceId: string | null | undefined): TreeNode[] {
  const nodes = useLiveQuery<TreeNode[] | undefined>(
    async () =>
      workspaceId ? db.nodes.where('workspaceId').equals(workspaceId).toArray() : [],
    [workspaceId],
  );
  return nodes ?? [];
}

export function useDoc(docId: string | null | undefined): DocRecord | undefined {
  return useLiveQuery<DocRecord | undefined>(
    async () => (docId ? db.docs.get(docId) : undefined),
    [docId],
  );
}

/** Ids of notes whose body contains the query, matched case-insensitively.
 *
 * Note bodies live in a separate table precisely so the tree query stays cheap,
 * so the text search is a separate scan, debounced by the caller and only run
 * for queries long enough to be meaningful.
 */
export function useNoteMatches(
  workspaceId: string | null | undefined,
  query: string,
): Set<string> {
  const trimmed = query.trim().toLowerCase();
  const ids = useLiveQuery<string[] | undefined>(
    async () => {
      // A single character matches almost every note and scans every body.
      if (!workspaceId || trimmed.length < 2) return [];
      const docs = await db.docs.where('workspaceId').equals(workspaceId).toArray();
      return docs.filter((doc) => doc.content.toLowerCase().includes(trimmed)).map((doc) => doc.id);
    },
    [workspaceId, trimmed],
  );
  return new Set(ids ?? []);
}

/**
 * The node a live tab is filed under, or null.
 *
 * A single row by primary key: the panel needs this for the active tab on every
 * activation, and loading the whole table to answer it made a sidebar with a few
 * thousand bindings do tens of milliseconds of work per click.
 */
export function useBoundNodeId(tabId: number | null | undefined): string | null {
  return (
    useLiveQuery<string | null>(
      async () =>
        tabId == null ? null : ((await db.bindings.get(tabId))?.nodeId ?? null),
      [tabId],
    ) ?? null
  );
}

export interface TreeModel {
  roots: TreeNode[];
  childrenOf: (parentId: string | null) => TreeNode[];
}

export function buildTree(nodes: TreeNode[]): TreeModel {
  const byParent = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const bucket = byParent.get(node.parentId) ?? [];
    bucket.push(node);
    byParent.set(node.parentId, bucket);
  }
  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }
  return {
    roots: byParent.get(null) ?? [],
    childrenOf: (parentId) => byParent.get(parentId) ?? [],
  };
}

export type QuickFilter = 'active' | 'closed' | 'docs' | 'todo' | 'in_progress' | 'blocked' | 'done';

/** Translated chip label; resolved on every render so a language switch renames it. */
export function quickFilterLabel(filter: QuickFilter): string {
  if (filter === 'active' || filter === 'closed' || filter === 'docs') {
    return t(`filter.${filter}`);
  }
  return t(`status.${filter}`);
}

/** True when the node itself satisfies the quick filter. */
export function matchesQuickFilter(node: TreeNode, filter: QuickFilter): boolean {
  switch (filter) {
    case 'active':
      return node.type === 'tab' && node.tabState === 'active';
    case 'closed':
      return node.type === 'tab' && node.tabState !== 'active';
    case 'docs':
      return node.type === 'doc';
    default:
      return node.status === filter;
  }
}

/**
 * Ids of nodes matching the query plus all of their ancestors.
 *
 * `docMatches` carries the ids of notes whose body matched, so a search reaches
 * note text as well as titles and URLs.
 */
export function matchingNodeIds(
  nodes: TreeNode[],
  query: string,
  docMatches?: Set<string>,
): Set<string> | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const result = new Set<string>();
  for (const node of nodes) {
    // Labels and the short note are as searchable as the title: they are how
    // the user names things the title does not say.
    const haystack = [
      node.title,
      node.customTitle ?? '',
      node.url ?? '',
      node.inlineNote ?? '',
      (node.labels ?? []).join(' '),
    ]
      .join(' ')
      .toLowerCase();
    const bodyMatches = node.docId ? docMatches?.has(node.docId) === true : false;
    if (!haystack.includes(q) && !bodyMatches) continue;
    let current: TreeNode | undefined = node;
    while (current) {
      if (result.has(current.id)) break;
      result.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
  }
  return result;
}

/** Ids in depth-first render order, used for Shift-click range selection. */
export function flattenNodeIds(nodes: TreeNode[]): string[] {
  const tree = buildTree(nodes);
  const out: string[] = [];
  const walk = (node: TreeNode) => {
    out.push(node.id);
    for (const child of tree.childrenOf(node.id)) walk(child);
  };
  for (const root of tree.roots) walk(root);
  return out;
}

export interface SelectionState {
  ids: Set<string>;
  anchor: string | null;
}

/**
 * Applies a click to the current selection.
 *
 * A plain click replaces the selection, Ctrl/Cmd-click toggles one row, and
 * Shift-click takes the contiguous run between the anchor and the clicked row
 * in tree order. Range selection falls back to a single click when the anchor
 * is no longer part of the tree, so a stale anchor cannot select a random gap.
 */
export function applySelection(
  current: SelectionState,
  clickedId: string,
  order: string[],
  modifiers: { additive?: boolean; range?: boolean } = {},
): SelectionState {
  if (modifiers.range) {
    const from = current.anchor ? order.indexOf(current.anchor) : -1;
    const to = order.indexOf(clickedId);
    if (from >= 0 && to >= 0) {
      const [start, end] = from <= to ? [from, to] : [to, from];
      return { ids: new Set(order.slice(start, end + 1)), anchor: clickedId };
    }
  }
  if (modifiers.additive) {
    const ids = new Set(current.ids);
    if (ids.has(clickedId)) ids.delete(clickedId);
    else ids.add(clickedId);
    return { ids, anchor: clickedId };
  }
  return { ids: new Set([clickedId]), anchor: clickedId };
}

/**
 * Firefox containers, or an empty list where they do not exist.
 *
 * The API is Firefox-only, so a missing namespace is the normal Chromium case
 * rather than an error: the UI simply hides the container section.
 */
export function useContainers(): ContextualIdentity[] {
  const [containers, setContainers] = useState<ContextualIdentity[]>([]);
  useEffect(() => {
    const api = contextualIdentities();
    if (!api) return;
    let cancelled = false;
    /*
     * `query()` with no argument throws *synchronously* in Firefox ("Incorrect
     * argument types"), before a promise exists — so a `.catch()` never sees it,
     * and an uncaught throw inside an effect unmounts the whole panel. That is
     * exactly what an empty tree looked like: a blank sidebar. The call takes an
     * explicit empty filter and sits inside `try`.
     */
    try {
      void api
        .query({})
        .then((list) => {
          if (!cancelled) setContainers(list);
        })
        .catch(() => {
          // Containers may be disabled by preference; an empty list is enough.
          if (!cancelled) setContainers([]);
        });
    } catch {
      setContainers([]);
    }
    return () => {
      cancelled = true;
    };
  }, []);
  return containers;
}
