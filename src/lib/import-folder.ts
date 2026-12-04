/**
 * Importing an existing folder of markdown from disk.
 *
 * The File System Access API would allow two-way sync, but Firefox does not
 * implement it, and the sidebar has to work there first. `<input webkitdirectory>`
 * exists in both engines, so a one-way import is what ships: the archive shape
 * matches the ZIP export, which makes export → edit → import a usable round trip.
 */
import { countTasks, db, newOrder, uid } from './db';
import { createWorkspace } from './actions';
import { broadcastChange } from './sync-channel';
import type { DocRecord, TreeNode } from './types';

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
    const title = noteName(fileName);
    if (title === null) continue;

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

    const order = newOrder(lastOrder.get(parentId) ?? null, null);
    lastOrder.set(parentId, order);
    const docId = `doc:${file.path}`;
    const counts = countTasks(file.content);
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
    });
    docs.push({ id: docId, title, content: file.content });
  }

  return { nodes, docs, notes: docs.length };
}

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
