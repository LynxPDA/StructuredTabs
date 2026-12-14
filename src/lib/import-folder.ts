/**
 * Importing an existing folder of markdown from disk.
 *
 * The File System Access API would allow two-way sync, but Firefox does not
 * implement it, and the sidebar has to work there first. `<input webkitdirectory>`
 * exists in both engines, so a one-way import is what ships: the archive shape
 * matches the ZIP export, which makes export → edit → import a usable round trip.
 */
import { unzipSync } from 'fflate';
import { countTasks, db, newOrder, uid } from './db';
import { createWorkspace } from './actions';
import { broadcastChange } from './sync-channel';
import { t } from './i18n';
import { STATUS_ORDER, type DocRecord, type NodeStatus, type TreeNode } from './types';
import {
  WORKSPACE_FORMAT,
  WORKSPACE_MANIFEST,
  WORKSPACE_VERSION,
  type WorkspaceArchive,
} from './export-zip';

export interface ImportedFile {
  /** Path relative to the picked folder, e.g. "Проект/План.md". */
  path: string;
  content: string;
}

export interface ImportPlan {
  /**
   * Nodes in creation order: every parent appears before its children.
   *
   * Ids are placeholders derived from the file path, so parents can reference
   * children before any uid exists. `applyImport` replaces them with uids.
   */
  nodes: Array<Omit<TreeNode, 'workspaceId' | 'createdAt' | 'updatedAt'>>;
  docs: Array<Omit<DocRecord, 'workspaceId' | 'updatedAt'>>;
  notes: number;
}

/**
 * Reads the YAML front matter this project writes, and nothing else.
 *
 * A full YAML parser would be a dependency for five keys. The exporter emits a
 * fixed shape — `start`, `due`, `status`, `labels` — so the importer reads that
 * shape and ignores unknown keys, which is also what keeps a hand-written note
 * with its own front matter from breaking the import.
 */
export function parseFrontMatter(content: string): {
  body: string;
  props: Pick<TreeNode, 'startDate' | 'dueDate' | 'status' | 'labels'>;
} {
  const props: Pick<TreeNode, 'startDate' | 'dueDate' | 'status' | 'labels'> = {};
  if (!content.startsWith('---')) return { body: content, props };
  const end = content.indexOf('\n---', 3);
  if (end === -1) return { body: content, props };

  const header = content.slice(3, end);
  /*
   * The body starts after the closing delimiter and the blank line the exporter
   * writes — both newlines, not one. `end + 4` stops right behind the dashes,
   * where the delimiter line's own newline begins; keeping only one newline
   * here left the blank line at the top of every round-tripped note, so each
   * export → import cycle added another empty line.
   */
  const body = content.slice(end + 4).replace(/^(?:\r?\n){1,2}/, '');

  const isoDate = (value: string): string | undefined =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

  for (const raw of header.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    // The exporter only ever writes `key: value` lines. A non-empty line
    // without a colon means this is not our block but the note's own text: a
    // horizontal rule opened at the top of the file. The whole block stays
    // where it belongs — in the body, one character at a time.
    if (colon === -1) return { body: content, props: {} };
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === 'start') {
      const date = isoDate(value);
      if (date) props.startDate = date;
    } else if (key === 'due') {
      const date = isoDate(value);
      if (date) props.dueDate = date;
    } else if (key === 'status') {
      if ((STATUS_ORDER as readonly string[]).includes(value)) props.status = value as NodeStatus;
    } else if (key === 'labels') {
      // The exporter writes `["a", "b"]`; a bare list is accepted as well.
      const inner = value.replace(/^\[/, '').replace(/\]$/, '');
      const labels = inner
        .split(',')
        .map((part) => part.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      if (labels.length) props.labels = labels;
    }
  }
  return { body, props };
}

/** Reads a `.url` shortcut written by the exporter or by Windows. */
export function parseUrlShortcut(content: string): string | null {
  const match = /^URL=(.+)$/im.exec(content);
  return match?.[1]?.trim() || null;
}

/** Strips the `.md` extension; every other file is ignored. */
function noteName(fileName: string): string | null {
  return /\.md$/i.test(fileName) ? fileName.replace(/\.md$/i, '') : null;
}

/** Drops empty segments and refuses to walk out of the chosen folder. */
function segments(path: string): string[] {
  return path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== '.' && part !== '..');
}

/**
 * Creates the folder chain for a path and returns the deepest folder's id.
 *
 * Shared by notes, `.url` shortcuts and `.gitkeep` markers: an empty folder has
 * no other row to create its parents, and a shortcut outside a note would
 * otherwise land at the root.
 */
function ensureFolders(
  parts: string[],
  folderId: Map<string, string>,
  nodes: ImportPlan['nodes'],
  lastOrder: Map<string | null, string>,
): string | null {
  let parentId: string | null = null;
  let prefix = '';
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part;
    let id = folderId.get(prefix);
    if (!id) {
      id = `folder:${prefix}`;
      folderId.set(prefix, id);
      const order = newOrder(lastOrder.get(parentId) ?? null, null);
      lastOrder.set(parentId, order);
      nodes.push({
        id,
        parentId,
        type: 'folder',
        order,
        title: part,
        collapsed: false,
      });
    }
    parentId = id;
  }
  return parentId;
}

/**
 * Builds a tree from relative paths without touching the database.
 *
 * Folders that only contain notes are still created, because the folder names
 * are the structure the user built. A folder that also has a note of the same
 * name gets both: the directory and the `Name.md` file.
 */
export function planImport(files: ImportedFile[]): ImportPlan {
  const nodes: ImportPlan['nodes'] = [];
  const docs: ImportPlan['docs'] = [];
  // Path prefix → id of the folder node, keyed by the joined path.
  const folderId = new Map<string, string>();
  // Fractional index of the last sibling per parent, so new rows append.
  const lastOrder = new Map<string | null, string>();

  for (const file of files) {
    const parts = segments(file.path);
    const fileName = parts.pop();
    if (!fileName) continue;

    // `.gitkeep` marks an empty folder: the directory matters, the file does not.
    if (/^\.gitkeep$/i.test(fileName)) {
      ensureFolders(parts, folderId, nodes, lastOrder);
      continue;
    }

    if (/\.url$/i.test(fileName)) {
      const url = parseUrlShortcut(file.content);
      // `about:blank` and extension pages are placeholders, not bookmarks.
      if (!url || /^(about|moz-extension|chrome|data):/i.test(url)) continue;
      const parentId = ensureFolders(parts, folderId, nodes, lastOrder);
      const order = newOrder(lastOrder.get(parentId) ?? null, null);
      lastOrder.set(parentId, order);
      nodes.push({
        id: `url:${file.path}`,
        parentId,
        type: 'tab',
        order,
        title: fileName.replace(/\.url$/i, ''),
        url,
        lockUrl: true,
        tabState: 'saved',
        collapsed: false,
      });
      continue;
    }

    const title = noteName(fileName);
    if (title === null) continue;
    const { body, props } = parseFrontMatter(file.content);

    const parentId = ensureFolders(parts, folderId, nodes, lastOrder);
    const order = newOrder(lastOrder.get(parentId) ?? null, null);
    lastOrder.set(parentId, order);
    const docId = `doc:${file.path}`;
    const counts = countTasks(body);
    nodes.push({
      id: `note:${file.path}`,
      parentId,
      type: 'doc',
      order,
      title,
      collapsed: false,
      docId,
      tasksTotal: counts.total,
      tasksDone: counts.done,
      ...props,
    });
    docs.push({ id: docId, title, content: body });
  }

  return { nodes, docs, notes: docs.length };
}

/**
 * File names `planImport` can actually use.
 *
 * Checked before the file is read, not after: a picked Obsidian vault carries
 * images, PDFs and videos, and `await file.text()` decodes every one of them into
 * a string the planner then throws away. A single large video was enough to stall
 * the panel for seconds and spike its memory.
 */
const IMPORTABLE = /\.(md|url|gitkeep)$/i;

/** Reads every `.md` file from a directory input, flattened to relative paths. */
export async function readDirectoryFiles(list: FileList): Promise<ImportedFile[]> {
  const files: ImportedFile[] = [];
  for (const file of Array.from(list)) {
    // A directory picker prefixes every path with the folder the user chose;
    // dropping that first segment makes the tree start at the folder's content.
    // Without a picker prefix (a plain FileList) the name is already relative.
    const raw = file.webkitRelativePath;
    const relative = raw ? segments(raw).slice(1).join('/') : file.name;
    if (!relative) continue;
    const name = relative.split('/').at(-1) ?? relative;
    if (!IMPORTABLE.test(name)) continue;
    files.push({ path: relative, content: await file.text() });
  }
  return files;
}

export interface ApplyImportResult {
  workspaceId: string;
  nodes: number;
  docs: number;
}

/**
 * Writes a plan into a new workspace.
 *
 * Placeholder ids are rewritten to uids in one pass before anything is written,
 * so parent links stay valid and the database never sees a half-imported tree.
 * An existing workspace is never touched: importing into a new one keeps a
 * failed import from damaging the current structure.
 */
export async function applyImport(
  plan: ImportPlan,
  workspaceName: string,
): Promise<ApplyImportResult> {
  const workspace = await createWorkspace(workspaceName);
  const now = Date.now();
  const idMap = new Map<string, string>();
  for (const node of plan.nodes) idMap.set(node.id, uid());
  for (const doc of plan.docs) idMap.set(doc.id, uid());

  const nodes: TreeNode[] = plan.nodes.map((node) => ({
    ...node,
    id: idMap.get(node.id) as string,
    workspaceId: workspace.id,
    parentId: node.parentId ? (idMap.get(node.parentId) ?? null) : null,
    docId: node.docId ? idMap.get(node.docId) : undefined,
    createdAt: now,
    updatedAt: now,
  }));
  const docs: DocRecord[] = plan.docs.map((doc) => ({
    ...doc,
    id: idMap.get(doc.id) as string,
    workspaceId: workspace.id,
    updatedAt: now,
  }));

  await db.transaction('rw', db.nodes, db.docs, async () => {
    await db.nodes.bulkAdd(nodes);
    await db.docs.bulkAdd(docs);
  });
  broadcastChange();

  return { workspaceId: workspace.id, nodes: nodes.length, docs: docs.length };
}

/** Reads a `.zip` from disk into the same shape `planImport` already accepts. */
export async function readZipFiles(file: File): Promise<ImportedFile[]> {
  const buffer = new Uint8Array(await file.arrayBuffer());
  const entries = unzipSync(buffer);
  const decoder = new TextDecoder();
  const files: ImportedFile[] = [];
  for (const [path, bytes] of Object.entries(entries)) {
    // Directories have no bytes; their existence is implied by the files inside.
    if (!bytes.length && path.endsWith('/')) continue;
    files.push({ path, content: decoder.decode(bytes) });
  }
  return files;
}

/** True when the archive carries a workspace manifest rather than loose notes. */
export function isWorkspaceArchive(files: ImportedFile[]): boolean {
  return files.some((file) => file.path === WORKSPACE_MANIFEST);
}

/**
 * Adds a workspace archive as a *new* workspace.
 *
 * Nothing existing is deleted or overwritten: ids are remapped, so importing the
 * same archive twice yields two independent workspaces instead of a half-merged
 * one. That is the difference between this and a full backup restore, which does
 * replace the database.
 */
export async function importWorkspaceFromZip(files: ImportedFile[]): Promise<ApplyImportResult> {
  const manifestFile = files.find((file) => file.path === WORKSPACE_MANIFEST);
  if (!manifestFile) throw new Error(t('workspace.importNoManifest'));

  let archive: WorkspaceArchive;
  try {
    archive = JSON.parse(manifestFile.content) as WorkspaceArchive;
  } catch {
    throw new Error(t('workspace.importNoManifest'));
  }
  if (archive.format !== WORKSPACE_FORMAT) throw new Error(t('workspace.importNoManifest'));
  if (typeof archive.version !== 'number' || archive.version > WORKSPACE_VERSION) {
    // A newer file may carry fields this build would drop on the floor.
    throw new Error(t('workspace.importNewer'));
  }
  if (!Array.isArray(archive.nodes) || !Array.isArray(archive.docs)) {
    throw new Error(t('workspace.importNoManifest'));
  }

  const workspace = await createWorkspace(archive.workspace?.name ?? t('workspace.importFallbackName'));
  const now = Date.now();
  const idMap = new Map<string, string>();
  for (const node of archive.nodes) if (node?.id) idMap.set(node.id, uid());
  for (const doc of archive.docs) if (doc?.id) idMap.set(doc.id, uid());

  const nodes: TreeNode[] = [];
  for (const row of archive.nodes) {
    const id = idMap.get(row.id);
    if (!id) continue;
    nodes.push({
      ...row,
      id,
      workspaceId: workspace.id,
      parentId: row.parentId ? (idMap.get(row.parentId) ?? null) : null,
      docId: row.docId ? idMap.get(row.docId) : undefined,
      createdAt: row.createdAt ?? now,
      updatedAt: now,
      // A moved workspace has no bindings, so every tab row is sleeping here —
      // an `active` state from the archive would claim a tab that does not exist.
      ...(row.type === 'tab' ? { tabState: 'saved' as const } : {}),
    } as TreeNode);
  }
  const docs: DocRecord[] = [];
  for (const row of archive.docs) {
    const id = idMap.get(row.id);
    if (!id) continue;
    docs.push({ ...row, id, workspaceId: workspace.id, updatedAt: now });
  }

  await db.transaction('rw', db.nodes, db.docs, async () => {
    await db.nodes.bulkAdd(nodes);
    await db.docs.bulkAdd(docs);
  });
  broadcastChange();

  return { workspaceId: workspace.id, nodes: nodes.length, docs: docs.length };
}
