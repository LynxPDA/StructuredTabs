import { browser } from 'wxt/browser';
import {
  childrenOf,
  compareOrder,
  countTasks,
  db,
  getSettings,
  isDescendant,
  newOrder,
  orderForManualAppend,
  saveSettings,
  uid,
} from './db';
import { t, type TranslationKey } from './i18n';
import type { JiraConnection } from './jira-client';
import type { DocRecord, JiraFolderConfig, NodeStatus, NodeType, TreeNode, Workspace } from './types';
import { sessionsTabValues } from './browser-api';
import { broadcastChange } from './sync-channel';

export interface BrowserTab {
  id?: number;
  windowId: number;
  /** Zero-based position in the strip; kept on the binding for restart matching. */
  index?: number;
  url?: string;
  /**
   * Where the tab is heading when `url` is still empty.
   *
   * Chromium reports a tab a middle click just created with `url: ""` and the
   * real address in `pendingUrl`, and only for a moment. Every row written from
   * such a tab used to lose the address: the row was created, `onUpdated` never
   * recognised it as belonging to that URL, and the second update made a second
   * row.
   */
  pendingUrl?: string;
  title?: string;
  favIconUrl?: string;
  active: boolean;
  discarded?: boolean;
  audible?: boolean;
  pinned?: boolean;
}

export const isFirefox: boolean =
  import.meta.env.FIREFOX === true || navigator.userAgent.includes('Firefox');

const NODE_KEY = 'structuredNodeId';

/** ---------- Workspaces ---------- */

export async function createWorkspace(name: string, icon = ''): Promise<Workspace> {
  const rows = await db.workspaces.orderBy('order').toArray();
  const last = rows[rows.length - 1]?.order ?? null;
  const now = Date.now();
  const ws: Workspace = {
    id: uid(),
    name,
    icon,
    order: newOrder(last, null),
    createdAt: now,
    updatedAt: now,
  };
  await db.workspaces.put(ws);
  await saveSettings({ activeWorkspaceId: ws.id });
  return ws;
}

export async function renameWorkspace(
  id: string,
  patch: Partial<Pick<Workspace, 'name' | 'icon' | 'color'>>,
) {
  await db.workspaces.update(id, { ...patch, updatedAt: Date.now() });
}

export async function deleteWorkspace(id: string): Promise<void> {
  const nodes = await db.nodes.where('workspaceId').equals(id).toArray();
  const docIds = nodes.filter((n) => n.docId).map((n) => n.docId!) as string[];
  await db.transaction('rw', db.nodes, db.docs, db.bindings, db.workspaces, async () => {
    await db.nodes.bulkDelete(nodes.map((n) => n.id));
    if (docIds.length) await db.docs.bulkDelete(docIds);
    const bindings = await db.bindings.toArray();
    const nodeIds = new Set(nodes.map((n) => n.id));
    await db.bindings.bulkDelete(bindings.filter((b) => nodeIds.has(b.nodeId)).map((b) => b.tabId));
    await db.workspaces.delete(id);
  });
  const remaining = await db.workspaces.orderBy('order').toArray();
  if (remaining.length === 0) {
    await createWorkspace(t('workspace.defaultName'), '');
  }
  const settings = await getSettings();
  if (settings.activeWorkspaceId === id) {
    await saveSettings({ activeWorkspaceId: remaining[0]?.id ?? null });
  }
}

/** ---------- Nodes ---------- */

export interface CreateNodeInput {
  workspaceId: string;
  parentId: string | null;
  type: NodeType;
  title?: string;
  url?: string;
  favIconUrl?: string;
  order?: string;
  docContent?: string;
}

const DEFAULT_TITLE_KEYS: Record<NodeType, TranslationKey> = {
  folder: 'node.defaultFolder',
  doc: 'node.defaultDoc',
  tab: 'node.defaultTab',
};

/**
 * The nearest ancestor that may hold hand-made rows.
 *
 * An issue row is a card for a Jira issue, and its children belong to the query.
 * Handing back its parent is the same redirection the drop targets and the create
 * buttons already apply, done once here so no caller can put a row inside the
 * block by passing the wrong id.
 */
async function folderParentFor(parentId: string): Promise<string | null> {
  const parent = await db.nodes.get(parentId);
  if (!parent) return null;
  return parent.jiraIssue ? parent.parentId : parent.id;
}

export async function createNode(input: CreateNodeInput): Promise<TreeNode> {
  const now = Date.now();
  /*
   * Rows live in a folder's own zone or at the root, never inside an issue.
   *
   * The block mirrors the query in composition *and* order, so a hand-made row
   * under an issue has no honest position: a refresh would keep rewriting the
   * order around it, and an issue leaving the query would drag the row out with
   * it. Every caller already resolves the spot to the folder — this is the
   * guard that keeps a new path from reintroducing the case.
   */
  const parentId = input.parentId ? await folderParentFor(input.parentId) : null;
  /*
   * A folder that mirrors a query keeps its hand-made rows above the Jira block,
   * so a new row goes in front of the first issue rather than under the list.
   */
  const order = input.order ?? (await orderForManualAppend(input.workspaceId, parentId));

  const node: TreeNode = {
    id: uid(),
    workspaceId: input.workspaceId,
    parentId,
    type: input.type,
    order,
    title: input.title ?? t(DEFAULT_TITLE_KEYS[input.type]),
    collapsed: false,
    createdAt: now,
    updatedAt: now,
  };

  if (input.type === 'tab') {
    node.url = input.url ?? 'about:blank';
    node.favIconUrl = input.favIconUrl;
    node.tabState = 'saved';
  }

  if (input.type === 'doc') {
    const doc: DocRecord = {
      id: uid(),
      workspaceId: input.workspaceId,
      title: node.title,
      content: input.docContent ?? `# ${node.title.replace(/\.md$/, '')}\n\n`,
      updatedAt: now,
    };
    await db.docs.put(doc);
    node.docId = doc.id;
    const { total, done } = countTasks(doc.content);
    node.tasksTotal = total;
    node.tasksDone = done;
  }

  await db.nodes.put(node);
  return node;
}

export async function updateNode(id: string, patch: Partial<TreeNode>): Promise<void> {
  const node = await db.nodes.get(id);
  if (!node) return;
  const next = withPinnedMetadata(node, patch);
  await db.nodes.update(id, { ...next, updatedAt: Date.now() });
}

/**
 * Collapses every folder of a workspace except the ancestors of `targetNodeId`,
 * which are opened. Passing `null` collapses the whole workspace for the Inbox.
 * Only rows whose `collapsed` value actually changes are written.
 */
export async function isolateFolderPath(
  workspaceId: string,
  targetNodeId: string | null,
): Promise<void> {
  await db.transaction('rw', db.nodes, async () => {
    const rows = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
    const keepOpen = new Set<string>();
    if (targetNodeId) {
      const byId = new Map(rows.map((node) => [node.id, node]));
      const seen = new Set<string>();
      let current = byId.get(targetNodeId);
      while (current) {
        if (seen.has(current.id)) break;
        seen.add(current.id);
        if (current.parentId) keepOpen.add(current.parentId);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
    }
    const changed: Array<{ node: TreeNode; collapsed: boolean }> = [];
    for (const node of rows) {
      if (node.type !== 'folder') continue;
      const collapsed = keepOpen.has(node.id) === false;
      if (node.collapsed === collapsed) continue;
      changed.push({ node, collapsed });
    }
    if (changed.length === 0) return;
    const now = Date.now();
    await db.nodes.bulkUpdate(
      changed.map(({ node, collapsed }) => ({
        key: node.id,
        changes: { collapsed, updatedAt: now },
      })),
    );
  });
  broadcastChange();
}

/** Stores the single Jira connection, replacing any previous rows atomically. */
export async function saveJiraConnection(connection: JiraConnection): Promise<void> {
  await db.transaction('rw', db.jiraConnections, async () => {
    await db.jiraConnections.clear();
    await db.jiraConnections.put(connection);
  });
}

/**
 * Saves a folder's query, keeping the state that belongs to earlier runs.
 *
 * The dialog sends the fields it edits and nothing else, so a plain overwrite
 * would drop `lastError` and the timestamps and the row would look like a fresh
 * query that never ran. Reading the stored row here, rather than trusting the
 * panel's copy, also keeps the merge correct when two documents disagree.
 */
export async function saveFolderJira(folderId: string, config: JiraFolderConfig): Promise<void> {
  const folder = await db.nodes.get(folderId);
  if (!folder) return;
  const existing = folder.jira;
  await db.nodes.update(folderId, {
    jira: {
      ...config,
      lastError: existing?.lastError,
      lastSyncedAt: existing?.lastSyncedAt,
      lastTotal: existing?.lastTotal,
    },
    updatedAt: Date.now(),
  });
}

/** What happens to the issues a folder brought in when it is detached. */
export type DetachMode = 'keep' | 'removeIssues';

/**
 * Detaches a folder from its query.
 *
 * `keep` is the forgiving answer: the issues become ordinary pinned bookmarks,
 * with every note, date and colour the user put on them. `removeIssues` is the
 * cleanup answer: the query was a mistake, so the rows it created go away —
 * but only those. Anything the user made inside the folder (notes, subfolders,
 * plain tabs) survives, and a hand-made child of an issue is lifted to the
 * folder rather than taken down with its parent.
 *
 * One transaction either way, because a detached folder with half its rows still
 * marked as synced is worse than either end state: those rows would show a Jira
 * badge for a query that no longer exists, and a refresh could never clear it.
 * Reading the rows from the database also means a stale panel copy cannot miss
 * rows created by a refresh a moment earlier.
 */
export async function detachFolderJira(folderId: string, mode: DetachMode = 'keep'): Promise<void> {
  const folder = await db.nodes.get(folderId);
  if (!folder?.jira) return;
  const rows = await db.nodes.where('workspaceId').equals(folder.workspaceId).toArray();
  const doomed = rows.filter((node) => node.jiraIssue?.folderNodeId === folderId);
  const doomedIds = new Set(doomed.map((node) => node.id));
  const now = Date.now();

  if (mode === 'keep') {
    await db.transaction('rw', db.nodes, async () => {
      await db.nodes.update(folderId, { jira: undefined, updatedAt: now });
      for (const node of doomed) {
        await db.nodes.update(node.id, { jiraIssue: undefined, updatedAt: now });
      }
    });
    broadcastChange();
    return;
  }

  /*
   * A row the user made inside the folder is not part of the query. It is either
   * outside the issue subtree entirely, or nested under an issue — and then the
   * subtree is going away, so the row is lifted to the folder instead of being
   * deleted with a card the user never asked to keep.
   */
  const keep = rows.filter((node) => !doomedIds.has(node.id));
  /*
   * `nodes` carries `&[workspaceId+parentId+order]`, so moving a row up a level
   * with its old `order` collides with whatever already sits at that position in
   * the folder — mutation fails with ConstraintError, before anything is deleted.
   * Lifted rows are appended instead; their relative order is preserved because
   * they are visited in it.
   */
  let liftOrder = rows
    .filter((node) => node.parentId === folderId)
    .map((node) => node.order)
    .sort(compareOrder)
    .at(-1);
  const lifted = keep
    .filter((node) => node.parentId && doomedIds.has(node.parentId))
    .map((node) => {
      liftOrder = newOrder(liftOrder, null);
      return { id: node.id, order: liftOrder };
    });

  const bindings = await db.bindings.where('nodeId').anyOf([...doomedIds]).toArray();
  const docIds = doomed.filter((node) => node.docId).map((node) => node.docId as string);
  await db.transaction('rw', db.nodes, db.docs, db.bindings, async () => {
    await db.nodes.update(folderId, { jira: undefined, updatedAt: now });
    for (const row of lifted) {
      await db.nodes.update(row.id, { parentId: folderId, order: row.order, updatedAt: now });
    }
    if (docIds.length) await db.docs.bulkDelete(docIds);
    if (bindings.length) await db.bindings.bulkDelete(bindings.map((binding) => binding.tabId));
    await db.nodes.bulkDelete([...doomedIds]);
  });
  // Rows first, then the tabs: `tabs.onRemoved` looks up a binding and must not
  // find one for a row this call already deleted.
  for (const binding of bindings) {
    try {
      await browser.tabs.remove(binding.tabId);
    } catch {
      /* the tab is already closed */
    }
  }
  broadcastChange();
}

/** Fields only the user fills in: they mark a row as work, not as a live tab. */
const METADATA_KEYS = [
  'customTitle',
  'inlineNote',
  'status',
  'startDate',
  'dueDate',
  'labels',
  'color',
] as const;

/**
 * True when the user has attached something of their own to a row.
 *
 * Such a node must survive its browser tab closing even without a pin: the tab
 * was only the surface, while the title, dates and note are the work. Rows with
 * nothing on them are still thrown away with their tab, which is what keeps a
 * tree of temporary tabs from turning into a graveyard of grey lines.
 */
export function hasUserMetadata(node: TreeNode): boolean {
  if (node.lockUrl) return true;
  for (const key of METADATA_KEYS) {
    const value = node[key];
    if (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '') return true;
  }
  return false;
}

/**
 * Pins a tab row as soon as the user gives it properties.
 *
 * Filling in a card is a statement that the row is meant to last, and a row that
 * silently disappears with its tab right after that is the one surprise this
 * project cannot afford. `lockUrl` captures nothing here: `bindTab` and
 * `setLockUrl` already keep the address in step.
 */
function withPinnedMetadata(node: TreeNode, patch: Partial<TreeNode>): Partial<TreeNode> {
  if (node.type !== 'tab' || node.lockUrl) return patch;
  if (!METADATA_KEYS.some((key) => key in patch)) return patch;
  return { ...patch, lockUrl: true };
}

/**
 * Re-keys the children of a row that is about to go away.
 *
 * Carrying the old keys over is not an option: `nodes` is unique on
 * `[workspaceId+parentId+order]`, and a child's key almost always collides with
 * a row already sitting at that position under the new parent — the update then
 * throws `ConstraintError` and the whole delete is abandoned halfway. The lifted
 * rows are appended to the hand-made zone instead, in their original order, so a
 * note never lands between the rows of a Jira block.
 */
async function liftChildren(
  workspaceId: string,
  children: TreeNode[],
  newParentId: string | null,
): Promise<Array<{ id: string; order: string }>> {
  if (!children.length) return [];
  const siblings = await childrenOf(workspaceId, newParentId);
  const firstIssue = siblings.findIndex((node) => node.jiraIssue);
  const upper = firstIssue === -1 ? null : (siblings[firstIssue]?.order ?? null);
  let cursor =
    firstIssue === -1
      ? (siblings.at(-1)?.order ?? null)
      : (siblings[firstIssue - 1]?.order ?? null);
  const lifted: Array<{ id: string; order: string }> = [];
  for (const child of [...children].sort((a, b) => compareOrder(a.order, b.order))) {
    cursor = newOrder(cursor, upper);
    lifted.push({ id: child.id, order: cursor });
  }
  return lifted;
}

export async function deleteNode(id: string, cascade: boolean): Promise<void> {
  const node = await db.nodes.get(id);
  if (!node) return;
  const all = await db.nodes.where('workspaceId').equals(node.workspaceId).toArray();
  const byParent = new Map<string | null, TreeNode[]>();
  for (const n of all) {
    const arr = byParent.get(n.parentId) ?? [];
    arr.push(n);
    byParent.set(n.parentId, arr);
  }
  const collected: TreeNode[] = [];
  const walk = (n: TreeNode) => {
    collected.push(n);
    for (const child of byParent.get(n.id) ?? []) walk(child);
  };
  if (cascade) walk(node);
  else collected.push(node);
  const lifted = cascade
    ? []
    : await liftChildren(node.workspaceId, byParent.get(node.id) ?? [], node.parentId);

  const bindings = await db.bindings.where('nodeId').anyOf(collected.map((n) => n.id)).toArray();

  await db.transaction('rw', db.nodes, db.docs, db.bindings, async () => {
    const now = Date.now();
    for (const row of lifted) {
      await db.nodes.update(row.id, { parentId: node.parentId, order: row.order, updatedAt: now });
    }
    await db.nodes.bulkDelete(collected.map((n) => n.id));
    const docs = collected.filter((n) => n.docId).map((n) => n.docId!) as string[];
    if (docs.length) await db.docs.bulkDelete(docs);
    if (bindings.length) await db.bindings.bulkDelete(bindings.map((b) => b.tabId));
  });
  // Rows go first: the `tabs.onRemoved` listener looks up a binding, and it must
  // not find one and start rewriting a node this call is already deleting.
  for (const binding of bindings) {
    try {
      await browser.tabs.remove(binding.tabId);
    } catch {
      /* tab already closed */
    }
  }
  broadcastChange();
}

/**
 * Moves a node to a new parent / position.
 *
 * Delegates to `moveNodes` so single-row and multi-row moves obey one set of
 * placement rules — in particular the Jira block boundary and the upper-bound
 * key check.
 */
export async function moveNode(
  nodeId: string,
  newParentId: string | null,
  beforeId?: string | null,
  afterId?: string | null,
): Promise<void> {
  await moveNodes([nodeId], newParentId, beforeId, afterId);
}

/**
 * Moves a whole selection in one transaction.
 *
 * A selection is not a list of independent rows: dragging a folder takes its
 * subtree with it, so rows nested inside another selected row are dropped from
 * the batch instead of being moved twice. What remains keeps the tree order of
 * the selection, so the batch does not arrive shuffled, and each row gets a
 * fresh fractional index in that order.
 *
 * A batch that would land inside itself is refused outright: a folder cannot
 * become its own grandchild, and half-applying it would strand the rest.
 */
export async function moveNodes(
  nodeIds: readonly string[],
  newParentId: string | null,
  beforeId?: string | null,
  afterId?: string | null,
): Promise<number> {
  const ids = [...new Set(nodeIds)];
  if (!ids.length) return 0;
  const rows = (await db.nodes.where('id').anyOf(ids).toArray()).sort((a, b) =>
    compareOrder(a.order, b.order),
  );
  const first = rows[0];
  if (!first) return 0;
  const picked = new Set(rows.map((row) => row.id));

  // Drop rows whose ancestor is also moving: they travel inside it.
  const workspaceId = first.workspaceId;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const all = await db.nodes.where('workspaceId').equals(workspaceId).toArray();
  for (const row of all) byId.set(row.id, row);
  const parentOf = (id: string) => byId.get(id)?.parentId ?? null;
  const nested = new Set<string>();
  for (const row of rows) {
    let parent = parentOf(row.id);
    while (parent) {
      if (picked.has(parent)) {
        nested.add(row.id);
        break;
      }
      parent = parentOf(parent);
    }
  }
  const roots = rows.filter((row) => !nested.has(row.id));
  if (!roots.length) return 0;

  const targetParentId = newParentId ? await folderParentFor(newParentId) : null;

  // A drop into any moving branch would put the branch inside itself.
  for (const row of roots) {
    if (targetParentId === row.id) return 0;
    if (targetParentId && (await isDescendant(targetParentId, row.id))) return 0;
  }

  const siblings = (await childrenOf(workspaceId, targetParentId)).filter(
    (node) => !picked.has(node.id),
  );
  const start = placeAdopt(siblings, { parentId: targetParentId, beforeId, afterId });
  const orders: string[] = [];
  let order = start.order;
  for (let index = 0; index < roots.length; index += 1) {
    orders.push(order);
    order = newOrder(order, start.bound);
  }

  await db.transaction('rw', db.nodes, async () => {
    for (const [index, row] of roots.entries()) {
      await db.nodes.update(row.id, {
        parentId: targetParentId,
        order: orders[index],
        updatedAt: Date.now(),
      });
    }
  });
  broadcastChange();
  return roots.length;
}

/** ---------- Docs ---------- */

export async function updateDocContent(docId: string, content: string): Promise<void> {
  await db.transaction('rw', db.docs, db.nodes, async () => {
    const doc = await db.docs.get(docId);
    if (!doc) return;
    const { total, done } = countTasks(content);
    const updatedAt = Date.now();
    await db.docs.put({ ...doc, content, updatedAt });
    const nodes = await db.nodes.where('docId').equals(docId).toArray();
    for (const node of nodes) {
      await db.nodes.update(node.id, { tasksTotal: total, tasksDone: done, updatedAt });
    }
  });
}

export async function renameDoc(docId: string, title: string): Promise<void> {
  await db.transaction('rw', db.docs, db.nodes, async () => {
    const doc = await db.docs.get(docId);
    if (!doc) return;
    const updatedAt = Date.now();
    await db.docs.put({ ...doc, title, updatedAt });
    const nodes = await db.nodes.where('docId').equals(docId).toArray();
    for (const node of nodes) {
      await db.nodes.update(node.id, { title, updatedAt });
    }
  });
}

/** ---------- Tab bindings ---------- */

/** Binding row for a tab, as the browser describes it right now. */
function bindingFor(tabId: number, nodeId: string, node: TreeNode, info: BrowserTab | null) {
  return {
    tabId,
    windowId: info?.windowId ?? -1,
    nodeId,
    lastKnownUrl: info?.url || info?.pendingUrl || node.url || '',
    lastKnownTitle: info?.title ?? node.title,
    lastKnownFavIconUrl: info?.favIconUrl ?? node.favIconUrl,
    ...(typeof info?.index === 'number' ? { lastKnownIndex: info.index } : {}),
  };
}

/**
 * Node fields that follow the live tab.
 *
 * `tabState` describes a tab row only: a note whose editor page is open is not a
 * tab, and giving it `active` used to make the tree claim a tab that does not
 * exist in the strip.
 *
 * The address and the icon are the tab's own, so they are written for tab rows
 * only — a `doc` row's browser tab is this extension's note page, and copying its
 * address onto the note would make a sleeping note reopen somebody else's page.
 */
function nodeFieldsForTab(node: TreeNode, info: BrowserTab | null): Partial<TreeNode> {
  const isTab = node.type === 'tab';
  // A tab that is still loading reports `url: ''` while the address sits in
  // `pendingUrl`. Writing the empty string erased the address the row was just
  // created with, and the next update could no longer pair the two.
  const url = info?.url || info?.pendingUrl || node.url;
  return {
    ...(isTab ? { tabState: 'active' as const } : {}),
    // The address is the tab's, pinned or not: a pin keeps the row alive, not the
    // page it was pointing at when the user pressed the lock.
    ...(isTab
      ? {
          url,
          favIconUrl: info?.favIconUrl ?? node.favIconUrl,
          ...(info?.favIconUrl ? { lastKnownFavIconUrl: info.favIconUrl } : {}),
        }
      : {}),
    lastAccessedAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export async function bindTab(tabId: number, nodeId: string, tab?: BrowserTab): Promise<void> {
  const node = await db.nodes.get(nodeId);
  if (!node) return;
  const info = tab ?? (await browser.tabs.get(tabId).catch(() => null));
  /*
   * A restored session or a tab adopted from the Inbox arrives here with a title
   * and a URL but no icon: the caller is `reconcileBindings` or `adoptInboxTab`,
   * which build their input from a `tabs.query` result that may predate the icon.
   * Ask the browser once rather than leaving the row on its globe fallback.
   */
  const favIconUrl =
    info?.favIconUrl ?? (await browser.tabs.get(tabId).catch(() => null))?.favIconUrl;
  const withIcon = info ? ({ ...info, favIconUrl } as BrowserTab) : null;
  /*
   * One node ↔ one live tab is an invariant, not an accident of ordering: the
   * read of the node's old rows, their eviction, the write of the new one and
   * the row update all happen inside one rw transaction. As separate operations
   * they let a second binder — the panel and the worker both bind, and two
   * browser events can arrive in one millisecond — pass the "does this node
   * already have a tab" check before the first finished, and one node ended up
   * with two tabs: the first binding reappeared after the second pass.
   */
  await db.transaction('rw', db.bindings, db.nodes, async () => {
    const stale = await db.bindings.where('nodeId').equals(nodeId).toArray();
    for (const row of stale) {
      if (row.tabId !== tabId) await db.bindings.delete(row.tabId);
    }
    await db.bindings.put(bindingFor(tabId, nodeId, node, withIcon));
    await db.nodes.update(nodeId, nodeFieldsForTab(node, withIcon));
  });
  /*
   * `bindTab` is the one place every binding passes through, so this is the one
   * place that can tell the panel a tab stopped being free. Without it the Inbox
   * kept showing a dragged tab until some unrelated browser event happened to
   * trigger a refresh — the row stayed on screen for as long as nothing else
   * moved, which read as "the drop did not work".
   */
  broadcastChange();
  if (isFirefox) {
    try {
      await sessionsTabValues()?.setTabValue?.(tabId, NODE_KEY, nodeId);
    } catch {
      /* sessions API unavailable */
    }
  }
}

export async function unbindTab(tabId: number): Promise<string | null> {
  const binding = await db.bindings.get(tabId);
  if (!binding) return null;
  await db.bindings.delete(tabId);
  return binding.nodeId;
}

export async function markTabSaved(nodeId: string): Promise<void> {
  await db.nodes.update(nodeId, { tabState: 'saved', updatedAt: Date.now() });
}

/**
 * Creates a tab without letting the engine's validation error escape.
 *
 * Chromium rejects a payload it does not recognise by throwing *synchronously*
 * from `tabs.create`, before a promise exists — so `.catch()` on the result never
 * runs and the caller loses the fallback it had prepared. `await` inside `try`
 * covers both shapes.
 */
async function createTab(payload: {
  url: string;
  active: boolean;
  windowId?: number;
}): Promise<BrowserTab | null> {
  try {
    return (await browser.tabs.create(payload)) as BrowserTab;
  } catch {
    return null;
  }
}

/**
 * A URL reduced to the part that identifies the page.
 *
 * The fragment is dropped and a trailing slash on the path is ignored, so a row
 * stored as `https://example.com/docs` still matches the tab the browser restored
 * as `https://example.com/docs/#intro`. Query strings stay: `?page=2` is a
 * different page.
 */
function comparableUrl(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.toString().replace(/\/(?=\?|$)/, '');
  } catch {
    return url;
  }
}

/** Opens (or focuses) a tab for the given node. */
export async function openNodeTab(nodeId: string, options?: { active?: boolean }): Promise<number | null> {
  const node = await db.nodes.get(nodeId);
  if (!node || node.type !== 'tab' || !node.url) return null;
  const active = options?.active ?? true;
  const binding = await db.bindings.where('nodeId').equals(nodeId).first();
  if (binding) {
    // Ask the browser whether the tab still exists instead of trusting the row.
    // A service worker that slept through `onRemoved` leaves a binding behind,
    // and `tabs.update` would then just throw, leaving the row grey and dead.
    const alive = await browser.tabs.get(binding.tabId).catch(() => null);
    if (alive) {
      await browser.tabs.update(binding.tabId, { active });
      // Focusing the window is best effort: a sidebar panel does it on its own,
      // and some window managers refuse the call while the tab is already active.
      if (alive.windowId != null) {
        await browser.windows.update(alive.windowId, { focused: true }).catch(() => undefined);
      }
      return binding.tabId;
    }
    await db.bindings.delete(binding.tabId);
  }

  /*
   * A row restored from a backup has no binding, but its page may well be open
   * already — that is the ordinary case when the backup came from another profile
   * or another machine where the user had those tabs. Without this lookup the
   * click opens a *second* tab on the same address, so pressing a restored row
   * once yields two identical tabs and nothing looks focused.
   *
   * Only an unbound tab is taken: one that already belongs to another row is that
   * row's, and stealing it would leave the other row showing a dead address.
   */
  const boundTabIds = new Set((await db.bindings.toArray()).map((b) => b.tabId));
  const wanted = comparableUrl(node.url);
  const existing = (await browser.tabs.query({})).find(
    (tab) =>
      tab.id != null &&
      !boundTabIds.has(tab.id) &&
      comparableUrl(tab.url ?? undefined) === wanted &&
      wanted !== '',
  );
  if (existing?.id != null) {
    await bindTab(existing.id, nodeId, existing as BrowserTab);
    await browser.tabs.update(existing.id, { active }).catch(() => undefined);
    if (existing.windowId != null) {
      await browser.windows.update(existing.windowId, { focused: true }).catch(() => undefined);
    }
    return existing.id;
  }

  const current = await browser.tabs.query({ active: true, currentWindow: true });
  const windowId = current[0]?.windowId;
  // `windowId: undefined` fails schema validation in Firefox, so the key is
  // only present when the browser actually reported a window.
  const base = { url: node.url, active, ...(windowId == null ? {} : { windowId }) };
  const tab = await createTab(base);
  if (tab?.id != null) {
    await bindTab(tab.id, nodeId, tab as BrowserTab);
    return tab.id;
  }
  return null;
}

/**
 * Closes a node's browser tab, keeping or dropping the row.
 *
 * A row the user has touched — pinned, renamed, dated, annotated — is a
 * bookmark: closing its tab leaves the row in place so it can be reopened from
 * the address it remembers. A bare tab was only ever a live tab, so the row goes
 * with it; otherwise every closed tab would pile up as a dead grey line.
 */
export async function closeNodeTab(nodeId: string): Promise<void> {
  const node = await db.nodes.get(nodeId);
  if (!node || node.type !== 'tab') return;

  const bindings = await db.bindings.where('nodeId').equals(nodeId).toArray();
  if (!bindings.length) return;
  // Unbind first: `tabs.onRemoved` must not see a row it would turn into a
  // sleeping bookmark while this call is removing it.
  await db.bindings.bulkDelete(bindings.map((binding) => binding.tabId));
  for (const binding of bindings) {
    try {
      await browser.tabs.remove(binding.tabId);
    } catch {
      /* already closed */
    }
  }

  if (hasUserMetadata(node)) {
    await markTabSaved(node.id);
  } else {
    await dropUnpinnedNode(node);
  }
  broadcastChange();
}

/**
 * Removes a node whose tab closed while it had no pin.
 *
 * Children are lifted rather than deleted: a pinned tab or a note nested under
 * a temporary tab is user work, and losing it because a parent tab closed would
 * be silent data loss.
 */
export async function dropUnpinnedNode(node: TreeNode): Promise<void> {
  // Same reasoning as `returnNodeToInbox`: a query row is not ours to drop.
  if (node.jiraIssue) return;
  const all = await db.nodes.where('workspaceId').equals(node.workspaceId).toArray();
  const children = all.filter((row) => row.parentId === node.id);
  // Lifted before the delete, with fresh keys: see `liftChildren`.
  const lifted = await liftChildren(node.workspaceId, children, node.parentId);
  await db.transaction('rw', db.nodes, db.docs, async () => {
    const now = Date.now();
    for (const row of lifted) {
      await db.nodes.update(row.id, { parentId: node.parentId, order: row.order, updatedAt: now });
    }
    await db.nodes.delete(node.id);
    if (node.docId) await db.docs.delete(node.docId);
  });
}

/**
 * Ids of a subtree in depth-first order, the node itself included.
 *
 * Takes the workspace rows when the caller already loaded them, because every
 * bulk action on a folder needs both the subtree and the surrounding rows.
 */
export function subtreeIds(nodeId: string, nodes: TreeNode[]): string[] {
  const children = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const bucket = children.get(node.parentId) ?? [];
    bucket.push(node);
    children.set(node.parentId, bucket);
  }
  const ids: string[] = [];
  const walk = (id: string) => {
    ids.push(id);
    for (const child of children.get(id) ?? []) walk(child.id);
  };
  walk(nodeId);
  return ids;
}

/**
 * Closes every open tab in a node's subtree (folders included).
 *
 * Children close before parents: closing an unpinned row lifts its children up
 * to the grandparent, so a parent-first walk would keep re-homing tabs that are
 * about to be closed anyway — and, for a nested unpinned chain, would move a
 * child out of a subtree the caller still holds ids for. `subtreeIds` is
 * pre-order, so walking it backwards gives the post-order we need.
 */
export async function closeSubtree(nodeId: string, nodes?: TreeNode[]): Promise<number> {
  const root = await db.nodes.get(nodeId);
  if (!root) return 0;
  const all =
    nodes ?? (await db.nodes.where('workspaceId').equals(root.workspaceId).toArray());
  let closed = 0;
  for (const id of subtreeIds(nodeId, all).toReversed()) {
    const bindings = await db.bindings.where('nodeId').equals(id).toArray();
    if (!bindings.length) continue;
    await closeNodeTab(id);
    closed += 1;
  }
  return closed;
}

/**
 * Opens every sleeping tab of a subtree.
 *
 * The natural pair of `closeSubtree`, and the reason a folder of pinned URLs is
 * worth keeping at all: one click restores the working set of a project. Open
 * tabs are left alone, so running it twice does not double anything.
 */
export async function openSubtree(nodeId: string, nodes?: TreeNode[]): Promise<number> {
  const root = await db.nodes.get(nodeId);
  if (!root) return 0;
  const all = nodes ?? (await db.nodes.where('workspaceId').equals(root.workspaceId).toArray());
  const byId = new Map(all.map((row) => [row.id, row]));
  let opened = 0;
  // Pre-order, parents first: a child tab opens next to the tab it belongs to.
  for (const id of subtreeIds(nodeId, all)) {
    const node = byId.get(id);
    if (!node || node.type !== 'tab' || !node.url) continue;
    const binding = await db.bindings.where('nodeId').equals(id).first();
    if (binding) continue;
    // Only the first tab takes focus; the rest load in the background.
    const tabId = await openNodeTab(id, { active: opened === 0 });
    if (tabId != null) opened += 1;
  }
  broadcastChange();
  return opened;
}

/**
 * Pins a tab row, or releases it.
 *
 * A pin is about the row outliving its tab: closing the browser tab leaves a grey
 * row that reopens where the tab had got to. It deliberately does **not** hold the
 * address still — that made a Mattermost tab pinned on one channel keep claiming
 * that channel, and put a "back" link next to a page the user had no reason to
 * leave. The address follows the tab, and the close copies the last one onto the
 * row so the bookmark still knows where it was.
 */
export async function setLockUrl(nodeId: string, locked: boolean): Promise<void> {
  const node = await db.nodes.get(nodeId);
  if (!node || node.type !== 'tab') return;
  if (!locked) {
    await db.nodes.update(nodeId, { lockUrl: false, updatedAt: Date.now() });
    broadcastChange();
    return;
  }
  // Prefer the live tab's address: the node may be pointing somewhere else.
  const binding = await db.bindings.where('nodeId').equals(nodeId).first();
  const live = binding ? await browser.tabs.get(binding.tabId).catch(() => null) : null;
  await db.nodes.update(nodeId, {
    lockUrl: true,
    url: live?.url ?? node.url,
    ...(live?.title && !node.customTitle ? { title: live.title } : {}),
    updatedAt: Date.now(),
  });
  broadcastChange();
}

/** ---------- Inbox ---------- */

/**
 * Takes a node and its whole subtree out of the tree and puts their browser tabs
 * back in the Inbox.
 *
 * A folder is a unit here. Sending it to the Inbox used to lift its children one
 * level and leave them in the tree, which read as "the folder went away, the
 * contents stayed" — the opposite of what dropping the folder asked for. Every
 * tab in the subtree is unbound instead, so all of them reappear under Unsorted,
 * folders at any depth disappear with them, and notes go with their folder
 * because a note has no browser tab to return.
 */
export async function returnNodeToInbox(nodeId: string): Promise<void> {
  const node = await db.nodes.get(nodeId);
  if (!node) return;
  /*
   * A block row belongs to the query: sending it to the Inbox would delete it
   * here and re-create it on the next refresh, which reads as the action silently
   * failing. The query is the way out, and it is one dialog away.
   */
  if (node.jiraIssue) return;
  const all = await db.nodes.where('workspaceId').equals(node.workspaceId).toArray();
  const doomed = subtreeIds(nodeId, all).filter((id) => all.some((n) => n.id === id));
  const doomedSet = new Set(doomed);
  if (!doomedSet.has(nodeId)) doomed.push(nodeId);

  const bindings = await db.bindings.where('nodeId').anyOf(doomed).toArray();
  for (const binding of bindings) {
    await db.bindings.delete(binding.tabId);
    // Firefox stores the mapping in the session; clear it or the reconcile pass
    // would bind the tab straight back into the tree.
    try {
      await sessionsTabValues()?.removeTabValue?.(binding.tabId, NODE_KEY);
    } catch {
      /* sessions API unavailable */
    }
  }

  const rows = all.filter((n) => doomedSet.has(n.id));
  const docIds = rows.filter((n) => n.docId).map((n) => n.docId as string);
  await db.transaction('rw', db.nodes, db.docs, async () => {
    if (docIds.length > 0) await db.docs.bulkDelete(docIds);
    await db.nodes.bulkDelete(rows.map((n) => n.id));
  });
  broadcastChange();
}

/**
 * Raised when the tab is already filed under a row of its own.
 *
 * `bindings` is keyed by `tabId`, so a second adoption cannot even coexist with
 * the first: the new node would take over the single binding and the older row
 * would be left permanently unbound — it would never notice its tab closing and
 * would sit in the tree as a duplicate. Refusing here is the only place that can
 * tell the two apart.
 */
export class TabAlreadyFiledError extends Error {
  constructor(readonly nodeId: string) {
    super('tab already filed');
    this.name = 'TabAlreadyFiledError';
  }
}

/** Where a filed tab lands when it is dragged out of the Inbox. */
export interface AdoptTarget {
  parentId: string | null;
  /** The row it was dropped next to, if it was dropped between rows. */
  beforeId?: string | null;
  afterId?: string | null;
  /**
   * A key the caller already computed.
   *
   * "Pin the active tab" works out the creation spot before calling, and that
   * spot knows the exact neighbour it was measured against; recomputing here
   * would lose the half-step between two equal orders.
   */
  order?: string;
}

/**
 * A computed insertion point: the key itself plus the neighbour it must stay
 * above. `bound` is what keeps a batch of dropped rows from running into the
 * row below it; `null` means the end of the list.
 */
interface Spot {
  order: string;
  bound: string | null;
}

/**
 * Builds the order key for a tab about to be filed at `target`.
 *
 * The siblings are read once per call so a batch arrives in one order; the
 * anchor lookups mirror `moveNode`, which is the other path that writes these
 * keys. `bound` is the neighbour the batch must stay above, and `null` means
 * the end of the list.
 */
async function orderForAdopt(workspaceId: string, target: AdoptTarget): Promise<Spot> {
  if (target.order) return { order: target.order, bound: null };
  const siblings = await childrenOf(workspaceId, target.parentId);
  return placeAdopt(siblings, target);
}

/**
 * Where the first row of a dropped batch goes, and what it must stay above.
 *
 * The bound is the whole point. A batch appends with `newOrder(cursor, null)`,
 * which happily hands out a key equal to the neighbour's — `generateKeyBetween
 * ('a0', null)` is `a1`, and `a1` is exactly the row below — and `nodes` has a
 * unique index on `[workspaceId+parentId+order]`, so the insert failed with
 * ConstraintError and the drop appeared to do nothing.
 *
 * Dropping *after* a block row is a real request: a note under the query's
 * answer reads as a separate remark, and `writeBlock` keeps such rows below the
 * block instead of pulling them up. So only a drop with no row at all under the
 * anchor is redirected to the hand-made zone above the block.
 */
function placeAdopt(siblings: TreeNode[], target: AdoptTarget): Spot {
  const anchorId = target.afterId ?? target.beforeId;
  const index = anchorId ? siblings.findIndex((node) => node.id === anchorId) : -1;
  const anchor = index >= 0 ? siblings[index] : undefined;
  if (!anchor) return appendSpot(siblings);

  if (target.afterId) {
    /*
     * Dropping after a block row means "after the whole block": the query owns
     * the order between two issues, and landing in it would be undone by the
     * next refresh.
     */
    if (anchor.jiraIssue) return afterBlockSpot(siblings);
    const next = siblings[index + 1];
    if (!next) {
      /*
       * The anchor is the last row. If the block sits above it, the end of the
       * folder is below the block — that is what the user pointed at, so the row
       * belongs after the anchor. Only a folder with no block above the anchor
       * falls back to the hand-made zone.
       */
      if (siblings.some((node, at) => node.jiraIssue && at < index)) {
        return { order: newOrder(anchor.order, null), bound: null };
      }
      return appendSpot(siblings);
    }
    return { order: newOrder(anchor.order, next.order), bound: next.order };
  }
  return {
    order: newOrder(siblings[index - 1]?.order ?? null, anchor.order),
    bound: anchor.order,
  };
}

/**
 * The gap between the last issue and whatever follows it.
 *
 * A hand-made row below the block is a real place in a folder — a remark about
 * the result rather than an input to it — so the closing line is a drop target
 * and this is where such a drop lands.
 */
function afterBlockSpot(siblings: TreeNode[]): Spot {
  const last = siblings.findLastIndex((node) => node.jiraIssue);
  if (last === -1) return appendSpot(siblings);
  const anchor = siblings[last];
  const trailing = siblings[last + 1];
  if (!anchor) return appendSpot(siblings);
  if (!trailing) return { order: newOrder(anchor.order, null), bound: null };
  return { order: newOrder(anchor.order, trailing.order), bound: trailing.order };
}

/**
 * The end of the list, or the gap above the response block in a query folder.
 *
 * A plain append there would drop the row *below* the block, where it reads as
 * part of the answer. "Append" as a gesture means "into this folder", and the
 * folder's own zone is above its query; landing under the answer is what the
 * explicit "after the last issue" target is for.
 */
function appendSpot(siblings: TreeNode[]): Spot {
  const firstIssue = siblings.findIndex((node) => node.jiraIssue);
  if (firstIssue === -1) {
    return { order: newOrder(siblings.at(-1)?.order ?? null, null), bound: null };
  }
  const upper = siblings[firstIssue]?.order ?? null;
  return { order: newOrder(siblings[firstIssue - 1]?.order ?? null, upper), bound: upper };
}

/**
 * Files one Inbox tab at an exact spot in the tree.
 *
 * Filing by hand means "keep this": the row is pinned, so it survives its tab
 * closing. That is what the gesture asked for, since the tab was dragged out of
 * the list of unfiled things.
 */
export async function adoptInboxTab(
  tabId: number,
  workspaceId: string,
  target: AdoptTarget | string | null,
): Promise<TreeNode> {
  const existing = await db.bindings.get(tabId);
  if (existing) throw new TabAlreadyFiledError(existing.nodeId);

  const rawSpot: AdoptTarget =
    typeof target === 'string' || target === null ? { parentId: target } : target;
  const parentId = rawSpot.parentId ? await folderParentFor(rawSpot.parentId) : null;
  const spot: AdoptTarget = { ...rawSpot, parentId };
  const tab = (await browser.tabs.get(tabId)) as BrowserTab;
  const node = await createNode({
    workspaceId,
    parentId,
    type: 'tab',
    title: tab.title || tab.url || t('node.fallbackTab'),
    url: tab.url,
    favIconUrl: tab.favIconUrl,
    order: (await orderForAdopt(workspaceId, spot)).order,
  });
  await db.nodes.update(node.id, { lockUrl: true, updatedAt: Date.now() });
  node.lockUrl = true;
  await bindTab(tabId, node.id, tab);
  return node;
}

/**
 * Files a whole Inbox selection in one go.
 *
 * A multi-row drag is one gesture, so it is one transaction: half a batch filed
 * and half of it thrown away is the state that reads as a bug. The tabs keep the
 * order the Inbox showed them in, and a tab that is somehow already filed is
 * skipped rather than aborting the rest.
 */
export async function adoptInboxTabs(
  tabIds: readonly number[],
  workspaceId: string,
  target: AdoptTarget | string | null,
): Promise<TreeNode[]> {
  const rawSpot: AdoptTarget =
    typeof target === 'string' || target === null ? { parentId: target } : target;
  const parentId = rawSpot.parentId ? await folderParentFor(rawSpot.parentId) : null;
  const spot: AdoptTarget = { ...rawSpot, parentId };
  const filed: TreeNode[] = [];
  /*
   * `bound` is the neighbour the batch must stay above. Appending with a `null`
   * upper bound hands out the neighbour's own key once the half-steps run out,
   * and the unique index rejects the insert.
   */
  const start = await orderForAdopt(workspaceId, spot);
  let order = start.order;
  const bound = start.bound;
  for (const tabId of tabIds) {
    if (await db.bindings.get(tabId)) continue;
    const tab = (await browser.tabs.get(tabId).catch(() => null)) as BrowserTab | null;
    if (!tab) continue;
    const now = Date.now();
    const node: TreeNode = {
      id: uid(),
      workspaceId,
      parentId,
      type: 'tab',
      order,
      title: tab.title || tab.url || t('node.fallbackTab'),
      url: tab.url,
      favIconUrl: tab.favIconUrl,
      collapsed: false,
      tabState: 'saved',
      lockUrl: true,
      createdAt: now,
      updatedAt: now,
    };
    await db.nodes.put(node);
    // The next row of the batch goes after this one, so the Inbox order holds.
    order = newOrder(order, bound);
    await bindTab(tabId, node.id, tab);
    filed.push(node);
  }
  if (filed.length) broadcastChange();
  return filed;
}

export async function setNodeStatus(nodeId: string, status: NodeStatus | undefined): Promise<void> {
  await updateNode(nodeId, { status });
}

/**
 * Sets or clears the accent hue of a node.
 *
 * Clearing stores no field at all rather than a sentinel string, so the
 * inheritance walk in `lib/colors.ts` stays a plain "is there a value" check.
 */
export async function setNodeColor(nodeId: string, color: string | undefined): Promise<void> {
  await updateNode(nodeId, { color });
}

/**
 * Opens a browser tab the way the browser's own "+" would, and files it at once.
 *
 * The point is the browser's new-tab page, not `about:blank`: users set that page
 * in their own settings (a dashboard, a search engine, a blank sheet), and a tree
 * that opens something *else* would be a second, disagreeing notion of "new tab".
 * So the tab is created with no URL at all — exactly what pressing "+" does — and
 * whatever the browser shows is what the row starts as.
 *
 * The row is created *before* the tab can be reported, because `tab-sync` sees
 * every new tab through `tabs.onCreated` and files it according to
 * `newTabPlacement`. Without this reservation the same tab would get a second row
 * at the default spot, and the user would find two lines for one tab. The
 * reservation is consumed by `attachNewTab`, which returns early when the tab
 * already has a binding.
 */
export async function openNewTabInTree(input: {
  workspaceId: string;
  parentId: string | null;
  order?: string;
}): Promise<TreeNode> {
  const node = await createNode({
    workspaceId: input.workspaceId,
    parentId: input.parentId,
    type: 'tab',
    title: t('node.defaultTab'),
    ...(input.order ? { order: input.order } : {}),
  });

  /*
   * The window is passed explicitly: with two windows open, a sidebar in one and
   * a click in the other's strip, a bare `tabs.create({})` puts the new tab in
   * whichever window the browser considers current — not the one the panel is in.
   */
  const current = await browser.tabs.query({ active: true, currentWindow: true });
  const windowId = current[0]?.windowId;
  const payload = { ...(windowId == null ? {} : { windowId }) };
  const tab = await createTabLike(payload);
  if (tab?.id == null) {
    // The browser refused to open a tab, so the reserved row has nothing to show:
    // leaving it behind would put a dead `about:blank` line under the cursor.
    await db.nodes.delete(node.id);
  } else {
    await bindTab(tab.id, node.id, tab as BrowserTab);
  }
  broadcastChange();
  return node;
}

/**
 * `browser.tabs.create` reduced to "did it work".
 *
 * Chromium validates the payload synchronously and throws before a promise exists,
 * so `.catch()` on the result never runs; `await` inside `try` covers both shapes.
 */
async function createTabLike(payload: Record<string, unknown>): Promise<BrowserTab | null> {
  try {
    // SAFETY: the generated signature accepts a narrower object than the browser
    // does (`windowId`), so the payload is widened for the call.
    const create = browser.tabs.create as unknown as (
      props: Record<string, unknown>,
    ) => Promise<BrowserTab>;
    return await create(payload);
  } catch {
    return null;
  }
}
