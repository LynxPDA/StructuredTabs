/**
 * Archives: one branch, one workspace, or the whole database.
 *
 * Three sizes of the same idea, because they answer three different questions.
 * A folder ZIP is what you hand to Obsidian. A workspace ZIP is one project moved
 * between machines, and it carries a `structuredtabs-workspace.json` beside the
 * readable `.md` tree so the import can restore colours, pins and nesting that a
 * folder of markdown cannot express. A full backup ZIP holds every workspace and
 * the same manifest shape as the JSON backup, so the old format still opens.
 *
 * The readable tree is never a second source of truth: the manifest is what an
 * import reads, and the `.md` files are there for the user, not for the code.
 */
import { zipSync, type Zippable } from 'fflate';
import { db } from './db';
import { t } from './i18n';
import {
  childrenIndex,
  extensionFor,
  renderTreeFiles,
  safeName,
  uniqueChildren,
} from './export-tree';
import type { DocRecord, TreeNode, Workspace } from './types';

export { frontMatter, safeName } from './export-tree';

export interface ZipExport {
  /** Archive bytes, ready for a download. */
  data: Uint8Array;
  /** Number of notes and links inside the archive. */
  files: number;
}

/** Manifest inside a workspace archive; its presence is what makes it one. */
export const WORKSPACE_MANIFEST = 'structuredtabs-workspace.json';
/** Manifest inside a full backup archive; the same payload as the JSON backup. */
export const BACKUP_MANIFEST = 'structuredtabs-backup.json';
export const WORKSPACE_FORMAT = 'structuredtabs-workspace';
export const WORKSPACE_VERSION = 1;

export interface WorkspaceArchive {
  format: typeof WORKSPACE_FORMAT;
  version: number;
  exportedAt: string;
  workspace: Omit<Workspace, 'id'>;
  nodes: Array<Omit<TreeNode, 'workspaceId'>>;
  docs: Array<Omit<DocRecord, 'workspaceId'>>;
}

/** Encodes the readable tree plus an optional manifest into one archive. */
function pack(files: Record<string, string>, manifest?: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const zippable: Zippable = {};
  for (const [path, content] of Object.entries(files)) {
    // A `folder/` entry is an explicit directory, not an empty file.
    zippable[path] = content === '' && path.endsWith('/') ? new Uint8Array(0) : encoder.encode(content);
  }
  for (const [path, content] of Object.entries(manifest ?? {})) {
    zippable[path] = encoder.encode(content);
  }
  return zipSync(zippable, { level: 6 });
}

/** Builds an archive from one node and everything below it. */
export async function buildFolderZip(nodeId: string): Promise<ZipExport> {
  const root = await db.nodes.get(nodeId);
  if (!root) throw new Error(t('export.nodeMissing'));

  const all = await db.nodes.where('workspaceId').equals(root.workspaceId).toArray();
  const docRows = await db.docs.where('workspaceId').equals(root.workspaceId).toArray();
  const { files, count } = renderTreeFiles({
    root,
    children: childrenIndex(all),
    docs: new Map(docRows.map((doc) => [doc.id, doc])),
  });
  return { data: pack(files), files: count };
}

/**
 * Builds an archive for a whole workspace.
 *
 * The manifest is what makes importing this file non-destructive: it names the
 * workspace and carries the rows exactly as stored, so the import can create a
 * *second* workspace instead of replacing the database the user already has.
 */
export async function buildWorkspaceZip(workspaceId: string): Promise<ZipExport> {
  const workspace = await db.workspaces.get(workspaceId);
  if (!workspace) throw new Error(t('export.nodeMissing'));

  const [all, docRows] = await Promise.all([
    db.nodes.where('workspaceId').equals(workspaceId).toArray(),
    db.docs.where('workspaceId').equals(workspaceId).toArray(),
  ]);
  const docs = new Map(docRows.map((doc) => [doc.id, doc]));
  const { files, count } = renderTreeFiles({
    root: null,
    roots: uniqueChildren(all),
    children: childrenIndex(all),
    docs,
  });

  const archive: WorkspaceArchive = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    workspace: {
      name: workspace.name,
      icon: workspace.icon,
      ...(workspace.color ? { color: workspace.color } : {}),
      // A container id only means something on the machine that made it.
      order: workspace.order,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    },
    nodes: all.map(({ workspaceId: _ignored, ...node }) => node),
    docs: docRows.map(({ workspaceId: _ignored, ...doc }) => doc),
  };

  return { data: pack(files, { [WORKSPACE_MANIFEST]: JSON.stringify(archive, null, 2) }), files: count };
}

/**
 * Builds the whole-database archive.
 *
 * It is the JSON backup plus the readable tree of every workspace, so one file is
 * both restorable and inspectable. The manifest keeps the `structuredtabs-backup`
 * format, which means an archive restored by an older build — or opened as plain
 * JSON — still parses.
 */
export async function buildBackupZip(): Promise<ZipExport> {
  const [workspaces, all, docs] = await Promise.all([
    db.workspaces.orderBy('order').toArray(),
    db.nodes.toArray(),
    db.docs.toArray(),
  ]);
  const { createBackup } = await import('./backup');
  const backup = await createBackup();

  const files: Record<string, string> = {};
  const used = new Set<string>();
  const docMap = new Map(docs.map((doc) => [doc.id, doc]));
  for (const workspace of workspaces) {
    const rows = all.filter((node) => node.workspaceId === workspace.id);
    if (!rows.length) continue;
    // Workspace directories are siblings, so they share one name pool.
    const folder = uniqueNameIn(used, safeName(workspace.name));
    const rendered = renderTreeFiles({
      root: null,
      roots: uniqueChildren(rows),
      children: childrenIndex(rows),
      docs: docMap,
      prefix: folder,
    });
    Object.assign(files, rendered.files);
  }

  const manifest = { [BACKUP_MANIFEST]: JSON.stringify(backup, null, 2) };
  return { data: pack(files, manifest), files: Object.keys(files).length };
}

/** Local copy of the sibling-name rule for workspace directories. */
function uniqueNameIn(used: Set<string>, desired: string): string {
  let candidate = desired;
  for (let i = 2; used.has(candidate.toLowerCase()); i += 1) candidate = `${desired} (${i})`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Suggested file name for a workspace archive. */
export function workspaceZipFileName(workspace: Workspace, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10);
  return `${safeName(workspace.name)}-${stamp}.zip`;
}

/** Suggested file name for the whole-database archive. */
export function backupZipFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10);
  return `structuredtabs-${stamp}.zip`;
}

export { extensionFor };
