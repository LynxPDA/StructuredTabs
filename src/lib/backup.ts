/**
 * Whole-database backup and restore.
 *
 * A backup is a plain JSON file with every workspace, node and note body, so a
 * restore does not depend on this extension's internals beyond the record
 * shapes in `types.ts`. Runtime data — the `bindings` table, which ties rows to
 * live browser tab ids — is deliberately excluded: those ids are meaningless
 * after a restart or on another machine, and the reconcile pass rebuilds them.
 */
import { db, saveSettings } from './db';
import { broadcastChange } from './sync-channel';
import { t } from './i18n';
import type { DocRecord, TreeNode, Workspace } from './types';

/**
 * Archive format version.
 *
 * Not the extension version. It rises only when a stored field is removed,
 * renamed, or changes meaning — version 2 dropped the Firefox container ids,
 * because the workspace container setting is gone and a restored file must not
 * carry a field the code no longer reads.
 */
export const BACKUP_VERSION = 2;

export interface BackupFile {
  format: 'structuredtabs-backup';
  version: number;
  exportedAt: string;
  workspaces: Workspace[];
  nodes: TreeNode[];
  docs: DocRecord[];
}

/** Collects every workspace, node and note into a serialisable object. */
export async function createBackup(): Promise<BackupFile> {
  const [workspaces, nodes, docs] = await Promise.all([
    db.workspaces.toArray(),
    db.nodes.toArray(),
    db.docs.toArray(),
  ]);
  return {
    format: 'structuredtabs-backup',
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    workspaces,
    nodes,
    docs,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Normalises one stored row from an older archive.
 *
 * Version 2 removed the container ids: a workspace could name a Firefox
 * container for its tabs, and a tab row remembered the one it was captured in.
 * Both settings are gone, so a file written by an older build is read without
 * them rather than carrying a field nothing consults any more.
 */
function dropContainerId<T extends object>(row: T): T {
  if (!('cookieStoreId' in row)) return row;
  const { cookieStoreId: _dropped, ...rest } = row as T & { cookieStoreId?: string };
  return rest as T;
}

function fail(message: string): never {
  throw new Error(message);
}

/** Checks the envelope before any array is touched. */
function assertEnvelope(raw: unknown): asserts raw is Record<string, unknown> {
  if (!isRecord(raw)) fail(t('backup.error.notObject'));
  if (raw.format !== 'structuredtabs-backup') {
    fail(t('backup.error.foreign'));
  }
  const version = typeof raw.version === 'number' ? raw.version : 0;
  if (version > BACKUP_VERSION) {
    fail(t('backup.error.newer', { version, current: BACKUP_VERSION }));
  }
}

/** Every workspace needs an id; nodes must point at an existing workspace. */
function assertWorkspacesAndNodes(
  workspaces: unknown[],
  nodes: unknown[],
): void {
  const wsIds = new Set<string>();
  for (const ws of workspaces) {
    if (!isRecord(ws) || typeof ws.id !== 'string') {
      fail(t('backup.error.workspaceId'));
    }
    wsIds.add(ws.id);
  }
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== 'string') {
      fail(t('backup.error.nodeId'));
    }
    if (typeof node.workspaceId !== 'string' || !wsIds.has(node.workspaceId)) {
      fail(t('backup.error.workspaceRef'));
    }
  }
}

/** Parent links must resolve inside the same file, or the tree is unbuildable. */
function assertParentLinks(nodes: unknown[]): void {
  const parents = new Map<string, string | null>();
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== 'string') continue;
    const parentId = node.parentId;
    parents.set(node.id, typeof parentId === 'string' ? parentId : null);
  }
  for (const [id, parentId] of parents) {
    if (parentId != null && !parents.has(parentId)) {
      fail(t('backup.error.parentRef'));
    }
    /*
     * A loop is worse than a missing parent: the row exists, so every check
     * passes, and the tree walk either hangs the panel or silently drops the
     * branch. `isDescendant` already guards itself; the file is refused instead.
     */
    const seen = new Set<string>([id]);
    let cursor = parentId;
    while (cursor != null) {
      if (seen.has(cursor)) fail(t('backup.error.parentCycle'));
      seen.add(cursor);
      cursor = parents.get(cursor) ?? null;
    }
  }
}

/**
 * Checks the free-form node properties.
 *
 * These fields are optional, so an unknown shape is a corrupt file rather than
 * an old backup: a `labels` string would break every later `.join()` and a
 * non-string date would silently compare wrong against today.
 */
function assertNodeProps(nodes: unknown[]): void {
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    for (const key of ['startDate', 'dueDate']) {
      const value = node[key];
      if (value !== undefined && typeof value !== 'string') {
        fail(t('backup.error.date', { field: key }));
      }
    }
    if (node.inlineNote !== undefined && typeof node.inlineNote !== 'string') {
      fail(t('backup.error.note'));
    }
    if (node.labels !== undefined) {
      const labels = node.labels;
      if (!Array.isArray(labels) || labels.some((label) => typeof label !== 'string')) {
        fail(t('backup.error.labels'));
      }
    }
  }
}

function assertDocs(docs: unknown[]): void {
  for (const doc of docs) {
    if (!isRecord(doc) || typeof doc.id !== 'string' || typeof doc.content !== 'string') {
      fail(t('backup.error.doc'));
    }
  }
}

/**
 * Validates a parsed backup before anything is written.
 *
 * A restore replaces the whole database, so a file that is merely *shaped* like
 * a backup must be rejected here rather than half-imported: a missing
 * `workspaces` array would otherwise wipe the user's data.
 */
export function parseBackup(raw: unknown): BackupFile {
  assertEnvelope(raw);
  const { workspaces, nodes, docs } = raw;
  if (!Array.isArray(workspaces) || !Array.isArray(nodes) || !Array.isArray(docs)) {
    fail(t('backup.error.arrays'));
  }
  assertWorkspacesAndNodes(workspaces, nodes);
  assertParentLinks(nodes);
  assertNodeProps(nodes);
  assertDocs(docs);

  return {
    format: 'structuredtabs-backup',
    version: raw.version as number,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
    workspaces: workspaces.map(dropContainerId) as Workspace[],
    nodes: nodes.map(dropContainerId) as TreeNode[],
    docs: docs as DocRecord[],
  };
}

export interface RestoreResult {
  workspaces: number;
  nodes: number;
  docs: number;
}

/**
 * Replaces the current database with the backup.
 *
 * Nodes keep their ids so parent links stay valid; `tabState` is forced to
 * `saved` on every restored tab, because no browser tab is bound to them after
 * a restore. Without that, the tree would show live tabs that do not exist
 * until the next reconcile pass flips them. A legacy `tabState` on a non-tab
 * row is dropped: such a row is never open or sleeping.
 */
export async function restoreBackup(backup: BackupFile): Promise<RestoreResult> {
  const nodes: TreeNode[] = backup.nodes.map((node) => {
    if (node.type === 'tab') return { ...node, tabState: 'saved' as const };
    const { tabState: _legacy, ...rest } = node;
    return rest;
  });

  await db.transaction('rw', db.workspaces, db.nodes, db.docs, db.bindings, async () => {
    await Promise.all([db.bindings.clear(), db.nodes.clear(), db.docs.clear(), db.workspaces.clear()]);
    await db.workspaces.bulkPut(backup.workspaces);
    await db.nodes.bulkPut(nodes);
    await db.docs.bulkPut(backup.docs);
  });

  // The active workspace may have been removed by the restore.
  const first = await db.workspaces.orderBy('order').first();
  if (first) await saveSettings({ activeWorkspaceId: first.id });
  broadcastChange();

  return {
    workspaces: backup.workspaces.length,
    nodes: backup.nodes.length,
    docs: backup.docs.length,
  };
}
