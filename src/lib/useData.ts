import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSettings } from './db';
import { resolveAccents, type AccentKey, type NodeAccent } from './colors';
import { isOverdue, todayIso } from './dates';
import { t } from './i18n';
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

export type QuickFilter =
  | 'active'
  | 'closed'
  | 'docs'
  | 'todo'
  | 'in_progress'
  | 'blocked'
  | 'done'
  | 'overdue';

/** Translated chip label; resolved on every render so a language switch renames it. */
export function quickFilterLabel(filter: QuickFilter): string {
  if (
    filter === 'active' ||
    filter === 'closed' ||
    filter === 'docs' ||
    filter === 'overdue'
  ) {
    return t(`filter.${filter}`);
  }
  return t(`status.${filter}`);
}

/** True when the node itself satisfies the quick filter. */
export function matchesQuickFilter(
  node: TreeNode,
  filter: QuickFilter,
  today?: string,
): boolean {
  switch (filter) {
    case 'active':
      return node.type === 'tab' && node.tabState === 'active';
    case 'closed':
      return node.type === 'tab' && node.tabState !== 'active';
    case 'docs':
      return node.type === 'doc';
    case 'overdue':
      return isOverdue(node, today);
    default:
      return node.status === filter;
  }
}

/** Adds a matching row and all of its ancestors to the visible set. */
function addWithAncestors(
  result: Set<string>,
  node: TreeNode,
  byId: Map<string, TreeNode>,
): void {
  let current: TreeNode | undefined = node;
  while (current) {
    if (result.has(current.id)) break;
    result.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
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
    addWithAncestors(result, node, byId);
  }
  return result;
}

export interface FilterOptions {
  /** Pre-resolved accents from the tree panel, to avoid a second pass. */
  accents?: Map<string, NodeAccent>;
  /** Override for tests so "today" does not depend on the wall clock. */
  today?: string;
}

/**
 * Ids visible under the quick filters and the accent filter, plus ancestors.
 *
 * Filters combine by AND and compare the effective (inherited) accent colour,
 * because that is the stripe the user sees on the row. Returns `null` when no
 * filter is active.
 */
export function matchingFilterIds(
  nodes: TreeNode[],
  filters: ReadonlySet<QuickFilter>,
  accentFilter: AccentKey | null,
  options: FilterOptions = {},
): Set<string> | null {
  if (filters.size === 0 && accentFilter == null) return null;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const accents = options.accents ?? resolveAccents(nodes);
  const today = options.today ?? todayIso();
  const wanted = [...filters];
  const result = new Set<string>();
  for (const node of nodes) {
    if (accentFilter != null && accents.get(node.id)?.effective !== accentFilter) continue;
    if (!wanted.every((filter) => matchesQuickFilter(node, filter, today))) continue;
    addWithAncestors(result, node, byId);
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

