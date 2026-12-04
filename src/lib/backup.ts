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
import type { DocRecord, TreeNode, Workspace } from './types';

export const BACKUP_VERSION = 1;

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

function fail(message: string): never {
  throw new Error(message);
}

/** Checks the envelope before any array is touched. */
function assertEnvelope(raw: unknown): asserts raw is Record<string, unknown> {
  if (!isRecord(raw)) fail('Файл не похож на резервную копию: ожидался объект.');
  if (raw.format !== 'structuredtabs-backup') {
    fail('Неизвестный формат файла: это не резервная копия StructuredTabs.');
  }
  const version = typeof raw.version === 'number' ? raw.version : 0;
  if (version > BACKUP_VERSION) {
    fail(`Копия сделана более новой версией расширения (${version} > ${BACKUP_VERSION}).`);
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
      fail('Повреждённая копия: пространство без идентификатора.');
    }
    wsIds.add(ws.id);
  }
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== 'string') {
      fail('Повреждённая копия: узел без идентификатора.');
    }
    if (typeof node.workspaceId !== 'string' || !wsIds.has(node.workspaceId)) {
      fail('Повреждённая копия: узел ссылается на несуществующее пространство.');
    }
  }
}

/** Parent links must resolve inside the same file, or the tree is unbuildable. */
function assertParentLinks(nodes: unknown[]): void {
  const ids = new Set(
    nodes.flatMap((node) => (isRecord(node) && typeof node.id === 'string' ? [node.id] : [])),
  );
  for (const node of nodes) {
    const parentId = isRecord(node) ? node.parentId : null;
    if (parentId != null && (typeof parentId !== 'string' || !ids.has(parentId))) {
      fail('Повреждённая копия: узел ссылается на несуществующего родителя.');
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
        fail(`Повреждённая копия: поле «${key}» должно быть строкой.`);
      }
    }
    if (node.inlineNote !== undefined && typeof node.inlineNote !== 'string') {
      fail('Повреждённая копия: заметка узла должна быть строкой.');
    }
    if (node.labels !== undefined) {
      const labels = node.labels;
      if (!Array.isArray(labels) || labels.some((label) => typeof label !== 'string')) {
        fail('Повреждённая копия: лейблы должны быть списком строк.');
      }
    }
  }
}

function assertDocs(docs: unknown[]): void {
  for (const doc of docs) {
    if (!isRecord(doc) || typeof doc.id !== 'string' || typeof doc.content !== 'string') {
      fail('Повреждённая копия: заметка без идентификатора или текста.');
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
    fail('Повреждённая копия: нет списка пространств, узлов или заметок.');
  }
  assertWorkspacesAndNodes(workspaces, nodes);
  assertParentLinks(nodes);
  assertNodeProps(nodes);
  assertDocs(docs);

  return {
    format: 'structuredtabs-backup',
    version: raw.version as number,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
    workspaces: workspaces as Workspace[],
    nodes: nodes as TreeNode[],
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
 * `saved` on every restored node, because no browser tab is bound to them after
 * a restore. Without that, the tree would show live tabs that do not exist
 * until the next reconcile pass flips them.
 */
export async function restoreBackup(backup: BackupFile): Promise<RestoreResult> {
  const nodes = backup.nodes.map((node) => ({
    ...node,
    tabState: node.type === 'tab' ? ('saved' as const) : node.tabState,
  }));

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

/** Suggested file name for a downloaded backup. */
export function backupFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10);
  return `structuredtabs-${stamp}.json`;
}
