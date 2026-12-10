import Dexie, { type EntityTable } from 'dexie';
import { generateKeyBetween } from 'fractional-indexing';
import { t } from './i18n';
import type { JiraConnection } from './jira-client';
import {
  DEFAULT_SETTINGS,
  type DocRecord,
  type MetaRecord,
  type Settings,
  type TabBinding,
  type TreeNode,
  type Workspace,
} from './types';

export class StructuredTabsDb extends Dexie {
  workspaces!: EntityTable<Workspace, 'id'>;
  nodes!: EntityTable<TreeNode, 'id'>;
  docs!: EntityTable<DocRecord, 'id'>;
  bindings!: EntityTable<TabBinding, 'tabId'>;
  meta!: EntityTable<MetaRecord, 'key'>;
  jiraConnections!: EntityTable<JiraConnection, 'id'>;

  constructor() {
    super('structuredtabs');
    this.version(1).stores({
      workspaces: 'id, order',
      nodes: 'id, workspaceId, parentId, docId, &[workspaceId+parentId+order], [workspaceId+type]',
      docs: 'id, workspaceId',
      bindings: 'tabId, &nodeId, windowId',
      meta: 'key',
    });
    // A node must map to exactly one live tab, but the index itself cannot
    // enforce it: re-binding (tab closed, reopened, session restored) inserts
    // the new row before the old one is removed. `bindTab()` drops stale rows
    // for the same node, so the invariant lives in code, not in the index.
    this.version(2).stores({
      bindings: 'tabId, nodeId, windowId',
    });
    // Jira connections live in their own table so a backup can drop them: they
    // hold tokens, and a copy of the database should not carry credentials.
    this.version(3).stores({
      jiraConnections: 'id',
    });
    // The user-and-password mode is gone, and the fields go with it: a stored
    // password that nothing reads is a credential kept for no reason, and the
    // profile would carry it forever. A connection that used the mode falls back
    // to the browser session, which is what such an install normally wants; if
    // that is wrong the next sync reports a 401 and points at the settings.
    this.version(4)
      .stores({ jiraConnections: 'id' })
      .upgrade(async (tx) => {
        await tx
          .table('jiraConnections')
          .toCollection()
          .modify((row: Record<string, unknown>) => {
            delete row.basicUser;
            delete row.basicSecret;
            if (row.authMode === 'basic') row.authMode = 'session';
          });
      });
  }
}

export const db = new StructuredTabsDb();

export const uid = (): string =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function newOrder(prev?: string | null, next?: string | null): string {
  return generateKeyBetween(prev ?? null, next ?? null);
}

export async function orderForAppend(workspaceId: string, parentId: string | null): Promise<string> {
  const siblings = await childrenOf(workspaceId, parentId);
  const last = siblings.at(-1)?.order ?? null;
  return newOrder(last, null);
}

/**
 * Order key for a row the user makes inside a folder that mirrors a query.
 *
 * Such a folder has two zones: hand-made rows on top, the Jira block below. A
 * plain append would drop a new note under the block, where it reads as part of
 * the query's output and gets separated from its neighbours on every refresh.
 * The new row goes immediately before the first issue instead.
 */
export async function orderForManualAppend(
  workspaceId: string,
  parentId: string | null,
): Promise<string> {
  const siblings = await childrenOf(workspaceId, parentId);
  const firstIssue = siblings.findIndex((node) => node.jiraIssue);
  if (firstIssue === -1) return newOrder(siblings.at(-1)?.order ?? null, null);
  const prev = siblings[firstIssue - 1]?.order ?? null;
  return newOrder(prev, siblings[firstIssue]?.order ?? null);
}

/**
 * Order key that places a node immediately after `anchorId` among the children
 * of `parentId`, sharing the anchor's parent. Used for `sibling` placement of
 * tabs opened from a structured tab.
 *
 * When the row immediately below `anchorId` belongs to a Jira block, the upper
 * bound is that issue's key so the new row stays above the block — and when
 * `anchorId` itself is inside the block, the call falls back to the end of the
 * folder's hand-made zone.
 */
export async function orderAfterNode(
  workspaceId: string,
  parentId: string | null,
  anchorId: string,
): Promise<string> {
  const siblings = await childrenOf(workspaceId, parentId);
  const index = siblings.findIndex((n) => n.id === anchorId);
  const anchor = index >= 0 ? siblings[index] : undefined;
  if (!anchor || anchor.jiraIssue) return orderForManualAppend(workspaceId, parentId);
  const prev = anchor.order;
  const next = siblings[index + 1]?.order ?? null;
  return newOrder(prev, next);
}

export async function childrenOf(
  workspaceId: string,
  parentId: string | null,
): Promise<TreeNode[]> {
  const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
  return rows
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => compareOrder(a.order, b.order));
}

/**
 * Fractional-index keys are base62 and must be compared by code unit, not by
 * locale collation (which interleaves upper/lower case and breaks ordering).
 */
export function compareOrder(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export async function allNodesOf(workspaceId: string): Promise<TreeNode[]> {
  return db.nodes.where('workspaceId').equals(workspaceId).toArray();
}

/**
 * How many of the given nodes have a live tab right now.
 *
 * Counts through the `nodeId` index instead of loading the table. The panel used
 * to `toArray()` every binding and filter it, which is fine for ten rows and a
 * few tens of milliseconds for a few thousand — on every click of close/open, to
 * answer one number.
 */
export async function countBoundNodes(ids: readonly string[]): Promise<number> {
  if (!ids.length) return 0;
  return db.bindings.where('nodeId').anyOf(ids as string[]).count();
}

/** Returns the node and all of its descendants. */
export async function subtreeOf(nodeId: string): Promise<TreeNode[]> {
  const root = await db.nodes.get(nodeId);
  if (!root) return [];
  const all = await allNodesOf(root.workspaceId);
  const byParent = new Map<string | null, TreeNode[]>();
  for (const node of all) {
    const key = node.parentId;
    const arr = byParent.get(key) ?? [];
    arr.push(node);
    byParent.set(key, arr);
  }
  const out: TreeNode[] = [];
  const walk = (id: string) => {
    const node = all.find((n) => n.id === id);
    if (!node) return;
    out.push(node);
    for (const child of byParent.get(id) ?? []) walk(child.id);
  };
  walk(root.id);
  return out;
}

export async function isDescendant(candidateId: string, ancestorId: string): Promise<boolean> {
  let current = await db.nodes.get(candidateId);
  const guard = new Set<string>();
  while (current?.parentId) {
    if (guard.has(current.parentId)) return false;
    guard.add(current.parentId);
    if (current.parentId === ancestorId) return true;
    current = await db.nodes.get(current.parentId);
  }
  return false;
}

export async function getSettings(): Promise<Settings> {
  const row = await db.meta.get('settings');
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<Settings>) ?? {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await db.meta.put({ key: 'settings', value: next });
  return next;
}

export async function ensureInitialData(): Promise<void> {
  await requestPersistentStorage();
  const count = await db.workspaces.count();
  if (count > 0) {
    await ensureSettings();
    return;
  }
  if (seeding) {
    await seeding;
    await ensureSettings();
    return;
  }
  // The sidebar and the background worker both boot on a fresh profile and would
  // otherwise each pass the `count === 0` check and create a "Work" of their
  // own. A transaction makes the check-and-create atomic across contexts.
  seeding = db.transaction('rw', db.workspaces, db.meta, async () => {
    const inside = await db.workspaces.count();
    if (inside > 0) return;
    const now = Date.now();
    const ws: Workspace = {
      id: uid(),
      name: t('workspace.defaultName'),
      icon: '',
      order: newOrder(null, null),
      createdAt: now,
      updatedAt: now,
    };
    await db.workspaces.put(ws);
    await saveSettings({ activeWorkspaceId: ws.id });
  });
  try {
    await seeding;
  } finally {
    seeding = null;
  }
  await ensureSettings();
}

/** In-flight first-run seed, shared by every context that boots at once. */
let seeding: Promise<void> | null = null;

/**
 * Asks the browser to keep this origin's storage out of automatic eviction.
 *
 * `unlimitedStorage` raises the quota but, in Firefox, leaves the store in the
 * default `best-effort` bucket — the browser may still clear it under disk
 * pressure. The call is what moves it to `persistent`, and with the permission in
 * place it resolves without a prompt. It is best effort by design: a profile
 * that refuses the request must not stop the panel from booting, and the whole
 * `storage` namespace is missing under a plain Node test runner.
 */
async function requestPersistentStorage(): Promise<void> {
  try {
    const manager = globalThis.navigator?.storage;
    if (typeof manager?.persist !== 'function') return;
    if (await manager.persisted?.()) return;
    await manager.persist();
  } catch {
    /* storage manager unavailable or refused */
  }
}

async function ensureSettings(): Promise<void> {
  const row = await db.meta.get('settings');
  if (!row) {
    const first = await db.workspaces.orderBy('order').first();
    await saveSettings({ activeWorkspaceId: first?.id ?? null });
  }
}

export function countTasks(content: string): { total: number; done: number } {
  const matches = content.match(/^\s*[-*+]\s+\[( |x|X)\]/gm) ?? [];
  const done = matches.filter((m) => /\[[xX]\]/.test(m)).length;
  return { total: matches.length, done };
}
