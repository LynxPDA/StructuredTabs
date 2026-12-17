import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { Toolbar } from './Toolbar';
import { TreePanel } from './TreePanel';
import { InboxPanel } from './InboxPanel';
import {
  adoptInboxTab,
  adoptInboxTabs,
  TabAlreadyFiledError,
  type AdoptTarget,
  bindTab,
  createNode,
  createWorkspace,
  isolateFolderPath,
  deleteNode,
  detachFolderJira,
  type DetachMode,
  deleteWorkspace,
  moveNode,
  moveNodes,
  saveFolderJira,
  openNewTabInTree,
  openNodeTab,
  openSubtree,
  renameDoc,
  renameWorkspace,
  saveJiraConnection,
  returnNodeToInbox,
  setLockUrl,
  closeNodeTab,
  closeSubtree,
  setNodeColor,
  subtreeIds,
  updateNode,
} from '@/lib/actions';
import { countBoundNodes, db, ensureInitialData, orderAfterNode, saveSettings } from '@/lib/db';
import { resolveLanguage, setLanguage, t, useLanguage } from '@/lib/i18n';
import {
  BACKUP_MANIFEST,
  backupZipFileName,
  buildBackupZip,
  buildFolderZip,
  buildWorkspaceZip,
  safeName,
  workspaceZipFileName,
} from '@/lib/export-zip';
import {
  applyImport,
  importWorkspaceFromZip,
  planImport,
  readDirectoryFiles,
  readZipFiles,
} from '@/lib/import-folder';
import { type BackupFile, parseBackup, restoreBackup } from '@/lib/backup';
import {
  applySelection,
  flattenNodeIds,
  type QuickFilter,
  type SelectionState,
  useBoundNodeId,
  useJiraConnections,
  useJiraFolderCount,
  useSettings,
  useWorkspaceNodes,
  useWorkspaces,
} from '@/lib/useData';
import { attachRestoredRows } from '@/lib/tab-sync';
import { creationSpotFor } from '@/lib/placement';
import { useLiveTabs } from '@/lib/useLiveTabs';
import type { AccentKey } from '@/lib/colors';
import { JiraConnectionModal, JiraFolderModal } from './JiraModal';
import { Dialog, Notice, useDialog } from './Dialog';
import { syncJiraFolder, type SyncOutcome } from '@/lib/jira-sync';
import type { JiraConnection } from '@/lib/jira-client';
import type { JiraFolderConfig } from '@/lib/types';
import { canPinActiveTab, canRevealActiveTab, type RevealActiveTab } from '@/lib/types';
import type { NodeStatus, Settings, TreeNode, Workspace } from '@/lib/types';
import { resolveActiveTabTarget, type RevealRequest } from '@/lib/locate';
import { copyText } from '@/lib/clipboard';

/** Hands bytes to the browser as a download without touching host permissions. */
function downloadBytes(data: Uint8Array, fileName: string, type = 'application/zip'): void {
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoking synchronously can cancel the download in Firefox.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens a file picker and resolves with the chosen file, or null. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    // A cancelled picker fires no `change` event in every engine.
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/**
 * Pulls the backup manifest out of either a `.zip` or a plain `.json` file.
 *
 * The archive wraps the same `structuredtabs-backup` payload the JSON format
 * uses, so both paths converge on one parser and one restore routine.
 */
async function readBackupFromFile(file: File): Promise<unknown> {
  if (!/\.zip$/i.test(file.name)) return JSON.parse(await file.text());
  const files = await readZipFiles(file);
  const manifest = files.find((entry) => entry.path.endsWith(BACKUP_MANIFEST));
  if (!manifest) throw new Error(t('backup.error.foreign'));
  return JSON.parse(manifest.content);
}

function editorUrl(docId: string): string {
  return browser.runtime.getURL(
    `/editor.html?docId=${encodeURIComponent(docId)}` as `/editor.html${string}`,
  );
}

export function App() {
  // Subscribes this tree to language switches; every child re-renders with it.
  useLanguage();
  const settings = useSettings();
  const workspaces = useWorkspaces();
  const { tabs, boundTabIds, activeTabId } = useLiveTabs();
  // One row by primary key, not the whole bindings table: this is read on every
  // tab activation just to highlight one tree row.
  const activeTabNodeId = useBoundNodeId(activeTabId);
  const visibleTabIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<ReadonlySet<QuickFilter>>(new Set());
  const [accentFilter, setAccentFilter] = useState<AccentKey | null>(null);
  const [revealRequest, setRevealRequest] = useState<RevealRequest | null>(null);
  const revealTokenRef = useRef(0);
  const finishReveal = useCallback((token: number) => {
    setRevealRequest((current) => (current?.token === token ? null : current));
  }, []);
  const toggleFilter = useCallback((filter: QuickFilter) => {
    setFilters((current) => {
      const next = new Set(current);
      if (next.has(filter)) next.delete(filter);
      else next.add(filter);
      return next;
    });
  }, []);
  const dialog = useDialog();
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * A row that was created a moment ago and should open its rename field.
   *
   * A new folder arrives with a placeholder title; without this the user had to
   * double-click it to name it, every single time. Only one row can be pending:
   * creating a second folder moves the flag, which is also what stops the first
   * from reopening after it was cancelled.
   */
  const [renameId, setRenameId] = useState<string | null>(null);
  const notify = useCallback((text: string) => setNotice(text), []);
  /** Copies an address and confirms the outcome in the shared notice. */
  const handleCopyLink = useCallback(
    (url: string) => {
      void copyText(url).then((ok) => {
        notify(ok ? t('common.linkCopied') : t('common.linkCopyFailed'));
      });
    },
    [notify],
  );
  const [selection, setSelection] = useState<SelectionState>({ ids: new Set(), anchor: null });
  const selectOnly = useCallback(
    (id: string | null) =>
      setSelection({ ids: id ? new Set([id]) : new Set(), anchor: id }),
    [],
  );

  const activeWorkspace = useMemo<Workspace | undefined>(() => {
    if (!workspaces.length) return undefined;
    return (
      workspaces.find((ws) => ws.id === settings?.activeWorkspaceId) ?? workspaces[0]
    );
  }, [workspaces, settings?.activeWorkspaceId]);

  const workspaceId = activeWorkspace?.id ?? null;
  const nodes = useWorkspaceNodes(workspaceId);

  // Tree order is needed for Shift-click ranges, so it is derived once here.
  const treeOrder = useMemo(() => flattenNodeIds(nodes), [nodes]);

  /* ------------------------------ settings ------------------------------ */

  const patchSettings = useCallback(async (patch: Partial<Settings>) => {
    await saveSettings(patch);
  }, []);

  useEffect(() => {
    if (!activeWorkspace) return;
    if (settings && settings.activeWorkspaceId !== activeWorkspace.id) {
      void saveSettings({ activeWorkspaceId: activeWorkspace.id });
    }
  }, [activeWorkspace, settings]);

  // The background script may not be the first context to boot on a fresh
  // profile; the shared seed keeps both from creating a workspace of their own.
  useEffect(() => {
    void ensureInitialData();
  }, []);

  // `auto` follows the browser, an explicit choice wins, and both are applied
  // to the live document so `lang` attributes and the spellchecker agree.
  useEffect(() => {
    setLanguage(resolveLanguage(settings?.language));
  }, [settings]);

  /* ------------------------------- helpers ------------------------------ */

  /** Notes open as a full page on the right, not in a sheet inside the panel. */
  const openDocPage = useCallback(async (docId: string, nodeId?: string): Promise<void> => {
    const url = editorUrl(docId);
    // Callers that just created a note pass the id: the live query may not have
    // re-rendered yet, and a stale `nodes` would open an unbound tab.
    const node =
      nodes.find((n) => n.id === nodeId || n.docId === docId) ??
      (nodeId ? await db.nodes.get(nodeId) : undefined) ??
      (await db.nodes.where('docId').equals(docId).first());
    if (!node) {
      await browser.tabs.create({ url });
      return;
    }
    const existing = await db.bindings.where('nodeId').equals(node.id).first();
    if (existing) {
      try {
        const tab = await browser.tabs.update(existing.tabId, { active: true });
        if (tab?.windowId != null) await browser.windows.update(tab.windowId, { focused: true });
        return;
      } catch {
        // The bound tab is gone; fall through and open a fresh one.
        await db.bindings.delete(existing.tabId);
      }
    }
    const current = await browser.tabs.query({ active: true, currentWindow: true });
    const windowId = current[0]?.windowId;
    // `windowId: undefined` fails schema validation in Firefox, so the key is
    // only present when the browser actually reported a window.
    const tab = await browser.tabs.create({
      url,
      active: true,
      ...(windowId == null ? {} : { windowId }),
    });
    // Binding the editor tab to the node keeps the tree's active-tab highlight
    // working and lets a second click focus the page instead of opening it twice.
    if (tab?.id != null) await bindTab(tab.id, node.id, tab as never);
  }, [nodes]);

  const handleOpenNode = useCallback(
    (node: TreeNode) => {
      if (node.type === 'doc' && node.docId) {
        void openDocPage(node.docId);
        return;
      }
      if (node.type === 'tab') {
        void openNodeTab(node.id);
        return;
      }
      void updateNode(node.id, { collapsed: !node.collapsed });
    },
    [openDocPage],
  );

  const handleDelete = useCallback(
    async (node: TreeNode) => {
      const hasChildren = nodes.some((n) => n.parentId === node.id);
      // A user who deletes often can switch the question off; the default keeps
      // it, because deleting a folder closes browser tabs as well.
      if (settings?.confirmDelete !== false) {
        const ok = await dialog.confirm({
          title: t('tree.confirmDeleteTitle'),
          message: hasChildren
            ? t('tree.confirmDeleteSubtree', { title: node.title })
            : t('tree.confirmDeleteRow', { title: node.title }),
          confirmLabel: t('common.delete'),
          danger: true,
        });
        if (!ok) return;
      }
      await deleteNode(node.id, true);
    },
    [dialog, nodes, settings?.confirmDelete],
  );

  const handleToggleCollapse = useCallback(async (node: TreeNode) => {
    await updateNode(node.id, { collapsed: !node.collapsed });
  }, []);

  const handleToggleStatus = useCallback(async (node: TreeNode, status: string | undefined) => {
    await updateNode(node.id, { status: status as NodeStatus | undefined });
  }, []);

  const handleRename = useCallback(async (node: TreeNode, title: string) => {
    if (node.type === 'tab') {
      await updateNode(node.id, { customTitle: title });
      return;
    }
    if (node.type === 'doc' && node.docId) {
      const withExt = title.endsWith('.md') ? title : `${title}.md`;
      await updateNode(node.id, { title: withExt });
      await renameDoc(node.docId, withExt);
      return;
    }
    await updateNode(node.id, { title });
  }, []);

  /**
   * Moves one row, or the whole selection when a selected row was dragged.
   *
   * `moveNodes` keeps the batch in tree order and drops rows nested inside
   * another moving row, so a folder and one of its children travel as the folder.
   */
  const handleMoveNode = useCallback(
    (input: {
      nodeIds: string[];
      parentId: string | null;
      beforeId?: string | null;
      afterId?: string | null;
    }) => {
      if (input.nodeIds.length <= 1) {
        const only = input.nodeIds[0];
        if (only) void moveNode(only, input.parentId, input.beforeId, input.afterId);
        return;
      }
      void moveNodes(input.nodeIds, input.parentId, input.beforeId, input.afterId);
    },
    [],
  );

  /**
   * Files a live tab into the tree.
   *
   * A tab that is already filed is not filed twice: `bindings` holds one row per
   * tab, so the second adoption would steal the binding and orphan the first
   * row, which then survives its tab closing forever. Instead the existing row is
   * selected, so the answer to a repeated click is to show what it already did.
   */
  const adoptTab = useCallback(
    async (tabId: number, target: AdoptTarget) => {
      if (!workspaceId) return;
      try {
        const node = await adoptInboxTab(tabId, workspaceId, target);
        selectOnly(node.id);
      } catch (error) {
        if (!(error instanceof TabAlreadyFiledError)) throw error;
        selectOnly(error.nodeId);
        notify(t('tree.alreadyFiled'));
      }
    },
    [selectOnly, workspaceId],
  );

  /**
   * Files a whole Inbox selection at the spot it was dropped on.
   *
   * One transaction for the batch: a half-filed selection is the state that
   * looks like a bug. The tabs arrive in the Inbox's own order.
   */
  const handleAdoptTabs = useCallback(
    async (
      tabIds: readonly number[],
      target: { parentId: string | null; beforeId?: string | null; afterId?: string | null },
    ) => {
      if (!workspaceId || !tabIds.length) return;
      const filed = await adoptInboxTabs(tabIds, workspaceId, target);
      const first = filed[0];
      if (first) selectOnly(first.id);
    },
    [selectOnly, workspaceId],
  );

  const handleAdoptTab = adoptTab;

  const jiraConnections = useJiraConnections();
  const jiraFolderCount = useJiraFolderCount();

  /** Jira dialog state: a folder config, a bare connection, or closed. */
  const [jiraDialog, setJiraDialog] = useState<
    | { kind: 'connection' }
    | { kind: 'folder'; node: TreeNode }
    | null
  >(null);

  /*
   * There is one Jira connection, and the table keeps it alone. The modal and
   * `resolveConnection` already behave as if it were the only one — a second
   * row left over from an old profile would be silently invisible in the UI
   * while folders kept pointing at it. Saving replaces, never adds.
   */
  const handleSaveJiraConnection = useCallback(async (connection: JiraConnection) => {
    await saveJiraConnection(connection);
  }, []);

  /**
   * Folder ids whose Jira refresh is in flight.
   *
   * A refresh is a network round trip, so the button has to show that the click
   * landed — otherwise the natural reaction is to click again, and the second
   * click used to start a second search that created every issue twice.
   */
  const [syncingJiraIds, setSyncingJiraIds] = useState<ReadonlySet<string>>(new Set());

  const syncOneJiraFolder = useCallback(
    async (folderId: string): Promise<SyncOutcome> => {
      setSyncingJiraIds((current) => new Set(current).add(folderId));
      try {
        return await syncJiraFolder(folderId);
      } finally {
        setSyncingJiraIds((current) => {
          const next = new Set(current);
          next.delete(folderId);
          return next;
        });
      }
    },
    [],
  );

  /** Refreshes one folder and reports the outcome in one settled message. */
  const runJiraSync = useCallback(
    async (folderId: string) => {
      const outcome = await syncOneJiraFolder(folderId);
      if (!outcome.ok) {
        if (outcome.message) notify(outcome.message);
        return outcome;
      }
      notify(
        outcome.created || outcome.updated
          ? t('tree.jiraSummary', {
              total: outcome.total,
              created: outcome.created,
              updated: outcome.updated,
            })
          : t('tree.jiraSummarySame', { total: outcome.total }),
      );
      return outcome;
    },
    [notify, syncOneJiraFolder],
  );

  const handleSaveJiraFolder = useCallback(
    async (folderId: string, config: JiraFolderConfig) => {
      // The merge lives in `saveFolderJira`: it reads the stored row, so a
      // closed dialog cannot resurrect a stale `dismissedKeys` list.
      await saveFolderJira(folderId, config);
      // The first save of a query triggers a sync, so the folder is not empty.
      await runJiraSync(folderId);
    },
    [runJiraSync],
  );

  const handleRefreshJira = useCallback(
    (node: TreeNode) => {
      void runJiraSync(node.id);
    },
    [runJiraSync],
  );

  const handleConfigureJira = useCallback((node: TreeNode) => {
    setJiraDialog({ kind: 'folder', node });
  }, []);

  /** The connection dialog, opened from the folder one when a server is missing. */
  const handleOpenConnection = useCallback(() => {
    setJiraDialog({ kind: 'connection' });
  }, []);

  /**
   * Refreshes every Jira folder of the active workspace.
   *
   * Sequentially rather than in parallel: an on-prem Jira is often behind a
   * single slow proxy, and ten concurrent searches there are slower than ten in
   * a row — besides, each refresh repaints the tree.
   */
  const handleRefreshAllJira = useCallback(async () => {
    const folders = nodes.filter((node) => node.jira);
    if (!folders.length) {
      notify(t('tree.jiraAllNone'));
      return;
    }
    let created = 0;
    let done = 0;
    const failures: string[] = [];
    for (const folder of folders) {
      const outcome = await syncOneJiraFolder(folder.id);
      if (outcome.ok) {
        done += 1;
        created += outcome.created;
      } else if (outcome.message) {
        failures.push(`${folder.title}: ${outcome.message}`);
      }
    }
    notify(
      failures.length
        ? failures.join(' · ')
        : t('tree.jiraAllSummary', { folders: done, created }),
    );
  }, [nodes, notify, syncOneJiraFolder]);

  /**
   * Detaches a folder from its query.
   *
   * Two answers, because both happen in real use: the query was a mistake and
   * the rows it brought in are noise, or the sprint is over and the same rows are
   * now a record worth keeping. A yes/no box would have had to call one of them
   * "cancel", so the question offers both outcomes by name.
   */
  const handleDetachJira = useCallback(
    async (folderId: string) => {
      const mode = await dialog.choice({
        title: t('jira.detachTitle'),
        message: t('jira.detachMessage'),
        options: [
          { value: 'keep', label: t('jira.detachKeep') },
          { value: 'removeIssues', label: t('jira.detachRemove'), danger: true },
        ],
      });
      if (!mode) return;
      const detachMode: DetachMode = mode === 'removeIssues' ? 'removeIssues' : 'keep';
      await detachFolderJira(folderId, detachMode);
      setJiraDialog(null);
      notify(
        detachMode === 'keep' ? t('jira.detachedKept') : t('jira.detachedRemoved'),
      );
    },
    [dialog, notify],
  );

  const handleRemoveJiraConnection = useCallback(async () => {
    const ok = await dialog.confirm({
      title: t('jira.removeConnectionTitle'),
      message: t('jira.removeConnectionMessage'),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const [first] = await db.jiraConnections.toArray();
    if (first) await db.jiraConnections.delete(first.id);
    setJiraDialog(null);
    notify(t('jira.connectionRemoved'));
  }, [dialog, notify]);

  /** Which row has its properties card open; only one at a time. */
  const [expandedId, setExpandedId] = useState<string | null>(null);

  /*
   * The card belongs to the row the user is looking at, so it closes when the
   * selection moves on. Without this it stayed open on a row that was no longer
   * selected: the card sat under its own row while the highlight and the actions
   * described a different one, and the user could not tell which row the card was
   * about.
   *
   * The rule is one sentence: the card is open while its row is the selection. That
   * covers switching to another row and also building a multi-row selection, where
   * the batch bar takes over and a single-row card beside it would disagree about
   * what the next button affects. There is one place to check because every path —
   * a click, a range, a keyboard action, a batch clean-up — ends in `selection`.
   *
   * Opening the card selects its row (see `handleToggleExpand`), so the effect never
   * races it.
   */
  useEffect(() => {
    if (!expandedId) return;
    if (selection.ids.size !== 1 || !selection.ids.has(expandedId)) setExpandedId(null);
  }, [selection.ids, expandedId]);

  const handleToggleExpand = useCallback(
    (node: TreeNode) => {
      if (expandedId === node.id) {
        setExpandedId(null);
        return;
      }
      /*
       * Opening the card selects its row, which is what keeps the effect above from
       * closing it on the spot: the card describes the selection, so the two arrive
       * together. Before this the button opened a card on a row that nothing
       * highlighted, and the next click anywhere took the card away while the row it
       * spoke about was never marked.
       */
      selectOnly(node.id);
      setExpandedId(node.id);
    },
    [expandedId, selectOnly],
  );

  const handlePatchNode = useCallback(async (node: TreeNode, patch: Partial<TreeNode>) => {
    await updateNode(node.id, patch);
  }, []);

  const handlePickColor = useCallback(async (node: TreeNode, color: AccentKey | undefined) => {
    await setNodeColor(node.id, color);
  }, []);

  // The inline note is a field of the row, not a note: it is edited in the card
  // and never becomes a `.md` document by itself.
  const handleToggleLock = useCallback(
    async (node: TreeNode) => {
      await setLockUrl(node.id, !node.lockUrl);
    },
    [],
  );

  /**
   * Closes every open tab in a folder.
   *
   * A pinned row survives and turns grey; an unpinned one leaves the tree. The
   * count is measured first so a large branch can be confirmed, and so a folder
   * with nothing open does not ask a pointless question.
   */
  const handleCloseSubtree = useCallback(
    async (node: TreeNode) => {
      const ids = subtreeIds(node.id, nodes);
      const open = await countBoundNodes(ids);
      if (open === 0) return;
      if (open > 8) {
        const ok = await dialog.confirm({
          title: t('tree.confirmCloseTitle'),
          message: t('tree.confirmClose', { count: open, title: node.title }),
          confirmLabel: t('tree.confirmCloseLabel'),
        });
        if (!ok) return;
      }
      await closeSubtree(node.id, nodes);
    },
    [dialog, nodes],
  );

  /**
   * Reopens every sleeping tab of a folder.
   *
   * The same threshold as closing: a branch of twenty tabs is a surprise worth
   * one question, a branch of three is not.
   */
  const handleOpenSubtree = useCallback(
    async (node: TreeNode) => {
      const ids = new Set(subtreeIds(node.id, nodes));
      const open = await countBoundNodes([...ids]);
      const sleeping = nodes.filter(
        (row) => ids.has(row.id) && row.type === 'tab' && row.url,
      ).length;
      const toOpen = Math.max(sleeping - open, 0);
      if (toOpen === 0) return;
      if (toOpen > 8) {
        const ok = await dialog.confirm({
          title: t('tree.confirmOpenTitle'),
          message: t('tree.confirmOpen', { count: toOpen, title: node.title }),
          confirmLabel: t('tree.confirmOpenLabel'),
        });
        if (!ok) return;
      }
      await openSubtree(node.id, nodes);
    },
    [dialog, nodes],
  );

  /** Takes a node out of the tree and returns its tab to the Inbox. */
  const handleSendToInbox = useCallback(async (nodeIds: readonly string[]) => {
    /*
     * A whole selection leaves in one gesture, so every dragged row goes. Rows
     * that are gone, are Jira block rows, or sit inside another selected row are
     * skipped: the parent already takes its subtree with it, and touching the
     * child afterwards would run against a row that no longer exists.
     */
    const doomed = new Set<string>();
    for (const id of nodeIds) {
      const node = nodes.find((row) => row.id === id);
      if (!node || node.jiraIssue) continue;
      let nested = false;
      for (let parent = node.parentId; parent; ) {
        if (doomed.has(parent)) {
          nested = true;
          break;
        }
        parent = nodes.find((row) => row.id === parent)?.parentId ?? null;
      }
      if (!nested) doomed.add(node.id);
    }
    for (const id of doomed) await returnNodeToInbox(id);
    if (doomed.size) selectOnly(null);
  }, [nodes, selectOnly]);

  /**
   * Batch actions for the multi-row selection.
   *
   * Only the selected nodes themselves are touched: a folder acts as a single
   * row here, because its subtree already follows it for sleep and for return
   * to the Inbox. Deleting is the exception and asks once for the whole batch.
   */
  const selectedNodes = useMemo(
    () => nodes.filter((node) => selection.ids.has(node.id)),
    [nodes, selection.ids],
  );

  /** Closes the open tabs among the selected rows, one level deep per row. */
  const handleCloseSelected = useCallback(async () => {
    if (!selectedNodes.length) return;
    for (const node of selectedNodes) {
      if (node.type === 'tab') {
        await closeNodeTab(node.id);
        continue;
      }
      await closeSubtree(node.id, nodes);
    }
    selectOnly(null);
  }, [nodes, selectOnly, selectedNodes]);

  /*
   * Rows of a Jira block are not deletable, so a mixed selection deletes what it
   * can instead of refusing as a whole: the user pointed at their own notes and
   * happened to include a synced issue. A selection of nothing but block rows
   * does nothing, which is what the missing bin on the row already promises.
   */
  const deletableNodes = useMemo(
    () => selectedNodes.filter((node) => !node.jiraIssue),
    [selectedNodes],
  );

  const handleDeleteSelected = useCallback(async () => {
    if (!deletableNodes.length) return;
    const only = deletableNodes.length === 1 ? deletableNodes[0] : undefined;
    const label = only
      ? `«${only.title}»`
      : t('tree.confirmDeleteMany', { count: deletableNodes.length });
    // One switch decides for the whole panel: asking here but not on a single
    // row would be the more surprising of the two behaviours.
    if (settings?.confirmDelete !== false) {
      const ok = await dialog.confirm({
        title: t('tree.confirmDeleteTitle'),
        message: t('tree.confirmDeleteBatch', { label }),
        confirmLabel: t('common.delete'),
        danger: true,
      });
      if (!ok) return;
    }
    // Deleting a parent already removes its children; skip rows inside a deleted subtree.
    const doomed = new Set(deletableNodes.map((node) => node.id));
    for (const node of deletableNodes) {
      let parent = node.parentId;
      let nested = false;
      while (parent) {
        if (doomed.has(parent)) {
          nested = true;
          break;
        }
        parent = nodes.find((n) => n.id === parent)?.parentId ?? null;
      }
      if (!nested) await deleteNode(node.id, true);
    }
    selectOnly(null);
  }, [deletableNodes, dialog, nodes, selectOnly, settings?.confirmDelete]);

  const handleSendSelectedToInbox = useCallback(async () => {
    for (const node of deletableNodes) await returnNodeToInbox(node.id);
    selectOnly(null);
  }, [deletableNodes, selectOnly]);

  /* ----------------------------- workspace ------------------------------ */

  const handleCreateWorkspace = useCallback(async () => {
    const name = await dialog.prompt({
      title: t('workspace.createTitle'),
      message: t('workspace.createMessage'),
      value: t('workspace.createValue'),
      confirmLabel: t('workspace.createConfirm'),
    });
    if (!name) return;
    await createWorkspace(name, '📁');
  }, [dialog]);

  const handleDeleteWorkspace = useCallback(
    async (ws: Workspace) => {
      if (workspaces.length === 1) {
        notify(t('workspace.cannotDeleteLast'));
        return;
      }
      const ok = await dialog.confirm({
        title: t('workspace.deleteTitle'),
        message: t('workspace.deleteMessage', { name: ws.name }),
        confirmLabel: t('common.delete'),
        danger: true,
      });
      if (!ok) return;
      await deleteWorkspace(ws.id);
    },
    [dialog, notify, workspaces.length],
  );

  const handleCloseWorkspaceTabs = useCallback(async () => {
    if (!workspaceId) return;
    for (const node of nodes) {
      if (node.type === 'tab') await closeNodeTab(node.id);
    }
  }, [nodes, workspaceId]);

  /**
   * Where a new row goes: inside the selected folder, beside the selected row, or at the root.
   *
   * Only the selection counts — see `creationSpotFor`. A collapsed folder is opened
   * first, because a row created into a closed branch would be invisible and read
   * as "nothing happened".
   */
  const creationSpot = useCallback(async (): Promise<{
    parentId: string | null;
    order?: string;
  }> => {
    const spot = creationSpotFor(nodes, selection.ids);
    if (!spot.afterId) {
      const anchor = nodes.find((node) => node.id === spot.parentId);
      if (anchor?.collapsed) await updateNode(anchor.id, { collapsed: false });
      return { parentId: spot.parentId };
    }
    const after = nodes.find((node) => node.id === spot.afterId);
    const order =
      workspaceId != null && after
        ? await orderAfterNode(workspaceId, after.parentId, after.id)
        : undefined;
    return { parentId: spot.parentId, ...(order ? { order } : {}) };
  }, [nodes, selection.ids, workspaceId]);

  const handleAddFolder = useCallback(async () => {
    if (!workspaceId) return;
    const spot = await creationSpot();
    const created = await createNode({
      workspaceId,
      parentId: spot.parentId,
      type: 'folder',
      title: t('node.defaultFolder'),
      ...(spot.order ? { order: spot.order } : {}),
    });
    selectOnly(created.id);
    setRenameId(created.id);
  }, [creationSpot, selectOnly, workspaceId]);

  /**
   * Opens a new browser tab and files it under the selected row.
   *
   * The row exists before the tab does so that a browser event for the same tab
   * cannot reach `attachNewTab` before the binding and add a second row. `bindTab`
   * runs as soon as the tab has an id, and `attachNewTab` bows out when it finds
   * a binding already there.
   */
  const handleAddTab = useCallback(async () => {
    if (!workspaceId) return;
    const spot = await creationSpot();
    const created = await openNewTabInTree({
      workspaceId,
      parentId: spot.parentId,
      ...(spot.order ? { order: spot.order } : {}),
    });
    selectOnly(created.id);
  }, [creationSpot, selectOnly, workspaceId]);

  const handleAddDoc = useCallback(async () => {
    if (!workspaceId) return;
    const spot = await creationSpot();
    const created = await createNode({
      workspaceId,
      parentId: spot.parentId,
      type: 'doc',
      title: t('node.defaultDoc'),
      ...(spot.order ? { order: spot.order } : {}),
    });
    if (created.docId) await openDocPage(created.docId, created.id);
    selectOnly(created.id);
  }, [creationSpot, openDocPage, selectOnly, workspaceId]);

  /**
   * Pins the tab the user is looking at, at the spot a new row would take.
   *
   * Scrolling a long tree down to the Inbox and dragging the active tab back up
   * is the most tedious gesture the panel has; this is the same intent in one
   * click. The button is always on screen and only becomes `disabled`: hiding it
   * when the active tab was already filed moved every neighbour by 24px, and the
   * one action the panel exists for would vanish exactly when the user had just
   * used it.
   */
  const pinActiveTab = useMemo(() => {
    const enabled = canPinActiveTab(activeTabId, boundTabIds, workspaceId);
    return {
      enabled,
      pin: () => {
        if (!enabled || activeTabId == null || workspaceId == null) return;
        void (async () => {
          const spot = await creationSpot();
          await adoptTab(activeTabId, {
            parentId: spot.parentId,
            ...(spot.order ? { order: spot.order } : {}),
          });
        })();
      },
    };
  }, [activeTabId, adoptTab, boundTabIds, creationSpot, workspaceId]);

  /**
   * Shows the active tab: either its tree row in whichever workspace owns it, or
   * its row in the Inbox. There is no automatic follow mode; only a click moves
   * the tree.
   */
  const revealActiveTab = useMemo<RevealActiveTab>(() => {
    const enabled = canRevealActiveTab(activeTabId, visibleTabIds, boundTabIds);
    return {
      enabled,
      reveal: () => {
        if (!enabled || activeTabId == null) return;
        void (async () => {
          const token = ++revealTokenRef.current;
          const target = await resolveActiveTabTarget(activeTabId);
          if (!target || token !== revealTokenRef.current) return;
          setQuery('');
          setFilters(new Set());
          setAccentFilter(null);
          if (target.kind === 'inbox') {
            if (workspaceId) await isolateFolderPath(workspaceId, null);
            if (token !== revealTokenRef.current) return;
            await saveSettings({ inboxOpen: true });
            selectOnly(null);
            if (token !== revealTokenRef.current) return;
            setRevealRequest({ token, kind: 'inbox', tabId: target.tabId });
            return;
          }
          const node = target.node;
          await isolateFolderPath(node.workspaceId, node.id);
          if (token !== revealTokenRef.current) return;
          if (node.workspaceId !== workspaceId) {
            await saveSettings({ activeWorkspaceId: node.workspaceId });
          }
          if (token !== revealTokenRef.current) return;
          selectOnly(node.id);
          setRevealRequest({
            token,
            kind: 'node',
            nodeId: node.id,
            workspaceId: node.workspaceId,
          });
        })();
      },
    };
  }, [activeTabId, boundTabIds, selectOnly, visibleTabIds, workspaceId]);

  /**
   * Saves the whole database as a ZIP: `structuredtabs-backup.json` inside, plus
   * one human-readable folder tree with the notes as `.md` files. A blob URL keeps
   * the file inside the browser: no host permission and no download API involved.
   */
  const handleExportBackup = useCallback(async () => {
    const { data } = await buildBackupZip();
    downloadBytes(data, backupZipFileName());
  }, []);

  /**
   * Restores a backup chosen by the user. Confirmation is explicit because the
   * restore replaces every workspace, node and note in the database.
   */
  const handleImportBackup = useCallback(async () => {
    // Both formats are accepted: the archive is what this build writes, and the
    // plain JSON is what every earlier build was able to produce.
    const file = await pickFile('.zip,.json,application/zip,application/json');
    if (!file) return;

    let parsed: BackupFile;
    try {
      parsed = parseBackup(await readBackupFromFile(file));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('workspace.readFailed'));
      return;
    }
    const ok = await dialog.confirm({
      title: t('workspace.restoreTitle'),
      message: t('workspace.restoreMessage', {
        workspaces: workspaces.length,
        nodes: nodes.length,
      }),
      confirmLabel: t('workspace.restoreConfirm'),
      danger: true,
    });
    if (!ok) return;
    const result = await restoreBackup(parsed);
    /*
     * Restored rows come back unbindable by design, but the pages they name may be
     * open in this window right now — that is the normal case when the backup came
     * from another profile. Without this pass the tree reads as entirely closed.
     */
    await attachRestoredRows();
    selectOnly(null);
    notify(
      t('workspace.restored', {
        workspaces: result.workspaces,
        nodes: result.nodes,
        docs: result.docs,
      }),
    );
  }, [dialog, nodes.length, notify, selectOnly, workspaces.length]);

  /**
   * Imports a folder of `.md` files as a new workspace.
   *
   * `webkitdirectory` is used instead of the File System Access API because it
   * is the only picker Firefox implements, and Firefox is the primary target.
   * The import is one-way and always creates a new workspace, so a failed read
   * cannot damage the current structure.
   */
  const handleImportFolder = useCallback(async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.multiple = true;
    const picked = await new Promise<FileList | null>((resolve) => {
      input.onchange = () => resolve(input.files);
      input.oncancel = () => resolve(null);
      input.click();
    });
    if (!picked?.length) return;

    try {
      const files = await readDirectoryFiles(picked);
      const plan = planImport(files);
      if (plan.notes === 0) {
        notify(t('workspace.importEmpty'));
        return;
      }
      const root = picked[0]?.webkitRelativePath.split('/')[0] ?? t('workspace.importFallbackName');
      const result = await applyImport(plan, root);
      await saveSettings({ activeWorkspaceId: result.workspaceId });
      selectOnly(null);
      notify(t('workspace.imported', { docs: result.docs, nodes: result.nodes }));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('workspace.importFailed'));
    }
  }, [notify, selectOnly]);

  /** Downloads one branch as a ZIP laid out for an Obsidian vault. */
  const handleExportFolder = useCallback(async (node: TreeNode) => {
    try {
      const { data } = await buildFolderZip(node.id);
      downloadBytes(data, `${safeName(node.customTitle || node.title)}.zip`);
    } catch (error) {
      notify(error instanceof Error ? error.message : t('workspace.zipFailed'));
    }
  }, [notify]);

  /** Saves the active workspace as a ZIP; the file alone can be re-imported. */
  const handleExportWorkspaceZip = useCallback(async () => {
    if (!activeWorkspace) return;
    try {
      const { data } = await buildWorkspaceZip(activeWorkspace.id);
      downloadBytes(data, workspaceZipFileName(activeWorkspace));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('workspace.zipFailed'));
    }
  }, [activeWorkspace, notify]);

  /**
   * Adds a workspace from a ZIP. The current data is untouched: an import is an
   * addition, never a replacement, which is what makes it safe to try.
   */
  const handleImportWorkspaceZip = useCallback(async () => {
    const file = await pickFile('.zip,application/zip');
    if (!file) return;
    try {
      const files = await readZipFiles(file);
      const result = await importWorkspaceFromZip(files);
      await saveSettings({ activeWorkspaceId: result.workspaceId });
      selectOnly(null);
      notify(t('workspace.imported', { docs: result.docs, nodes: result.nodes }));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('workspace.importFailed'));
    }
  }, [notify, selectOnly]);

  const handleCollapseAll = useCallback(async () => {
    if (workspaceId) await isolateFolderPath(workspaceId, null);
  }, [workspaceId]);

  if (!settings || !activeWorkspace) {
    return <div className="tree-empty">{t('app.loading')}</div>;
  }

  return (
    <div className="app">
      <Toolbar
        workspaces={workspaces}
        activeWorkspace={activeWorkspace}
        settings={settings}
        query={query}
        onQueryChange={setQuery}
        filters={filters}
        onToggleFilter={toggleFilter}
        accentFilter={accentFilter}
        onAccentFilterChange={setAccentFilter}
        onSwitchWorkspace={(id) => void saveSettings({ activeWorkspaceId: id })}
        onCreateWorkspace={() => void handleCreateWorkspace()}
        onRenameWorkspace={(ws, name) => void renameWorkspace(ws.id, { name })}
        onDeleteWorkspace={(ws) => void handleDeleteWorkspace(ws)}
        onCloseWorkspaceTabs={() => void handleCloseWorkspaceTabs()}
        onToggleShowFilter={() => void patchSettings({ showFilter: !settings.showFilter })}
        onRefreshAllJira={() => void handleRefreshAllJira()}
        jiraFolderCount={nodes.filter((node) => node.jira).length}
        jiraBusy={syncingJiraIds.size > 0}
        onAddTab={() => void handleAddTab()}
        onAddFolder={() => void handleAddFolder()}
        onAddDoc={() => void handleAddDoc()}
        onCollapseAll={() => void handleCollapseAll()}
        onPatchSettings={(patch) => void patchSettings(patch)}
        onImportFolder={() => void handleImportFolder()}
        onOpenJira={() => setJiraDialog({ kind: 'connection' })}
        onExportWorkspaceZip={() => void handleExportWorkspaceZip()}
        onImportWorkspaceZip={() => void handleImportWorkspaceZip()}
        onExportBackup={() => void handleExportBackup()}
        onImportBackup={() => void handleImportBackup()}
        onPinActiveTab={pinActiveTab}
        onRevealActiveTab={revealActiveTab}
      />

      <main className="app__main">
        <TreePanel
          nodes={nodes}
          workspaceId={activeWorkspace.id}
          query={query}
          filters={filters}
          accentFilter={accentFilter}
          activeTabNodeId={activeTabNodeId}
          selectedIds={selection.ids}
          selectedCount={selectedNodes.length}
          onCloseSelected={() => void handleCloseSelected()}
          onDeleteSelected={() => void handleDeleteSelected()}
          onSendSelectedToInbox={() => void handleSendSelectedToInbox()}
          onClearSelection={() => selectOnly(null)}
          onSelect={(node, modifiers) =>
            setSelection((current) => applySelection(current, node.id, treeOrder, modifiers))
          }
          onOpen={handleOpenNode}
          onToggleCollapse={(node) => void handleToggleCollapse(node)}
          onToggleStatus={(node, status) => void handleToggleStatus(node, status)}
          onRename={(node, title) => void handleRename(node, title)}
          onClose={(node) => void closeNodeTab(node.id)}
          onDelete={(node) => void handleDelete(node)}
          onOpenSubtree={(node) => void handleOpenSubtree(node)}
          onMoveNode={handleMoveNode}
          onAdoptTab={(tabId, target) => void handleAdoptTab(tabId, target)}
          onAdoptTabs={(tabIds, target) => void handleAdoptTabs(tabIds, target)}
          onAddTab={() => void handleAddTab()}
          onAddFolder={() => void handleAddFolder()}
          onAddDoc={() => void handleAddDoc()}
          onPinActiveTab={pinActiveTab}
          onExportFolder={(node) => void handleExportFolder(node)}
          onToggleLock={(node) => void handleToggleLock(node)}
          onCloseSubtree={(node) => void handleCloseSubtree(node)}
          onPickColor={(node, color) => void handlePickColor(node, color)}
          expandedId={expandedId}
          onToggleExpand={handleToggleExpand}
          renameId={renameId}
          onRenameHandled={() => setRenameId(null)}
          onPatchNode={(node, patch) => void handlePatchNode(node, patch)}
          onRefreshJira={handleRefreshJira}
          onConfigureJira={handleConfigureJira}
          onDetachJira={(node) => void handleDetachJira(node.id)}
          onCopyLink={handleCopyLink}
          syncingJiraIds={syncingJiraIds}
          revealRequest={revealRequest}
          onRevealDone={finishReveal}
        />

        <InboxPanel
          tabs={tabs}
          boundTabIds={boundTabIds}
          activeTabId={activeTabId}
          open={settings.inboxOpen}
          clickActivates={settings.inboxClickActivates !== false}
          onToggleOpen={() => void patchSettings({ inboxOpen: !settings.inboxOpen })}
          onSendToInbox={(nodeIds) => void handleSendToInbox(nodeIds)}
          onCopyLink={handleCopyLink}
          revealRequest={revealRequest}
          onRevealDone={finishReveal}
        />
      </main>

      <Notice text={notice} onDismiss={() => setNotice(null)} />

      {jiraDialog?.kind === 'connection' && (
        <JiraConnectionModal
          connection={jiraConnections[0]}
          folderCount={jiraFolderCount}
          onSave={handleSaveJiraConnection}
          onNotice={notify}
          onRemove={jiraConnections.length ? handleRemoveJiraConnection : undefined}
          onClose={() => setJiraDialog(null)}
        />
      )}

      {jiraDialog?.kind === 'folder' && (
        <JiraFolderModal
          folder={{
            id: jiraDialog.node.id,
            title: jiraDialog.node.title,
            config: jiraDialog.node.jira,
          }}
          connection={jiraConnections[0]}
          onSave={handleSaveJiraFolder}
          onConfigureConnection={handleOpenConnection}
          onDetach={
            jiraDialog.node.jira ? () => handleDetachJira(jiraDialog.node.id) : undefined
          }
          onClose={() => setJiraDialog(null)}
        />
      )}

      {/*
        Rendered last on purpose: a confirmation must sit above whatever opened it.
        The Jira dialogs used to come after this line in the same stacking layer,
        so "Remove the connection" opened a prompt nobody could see.
      */}
      {dialog.request && <Dialog request={dialog.request} onResolve={dialog.resolve} />}
    </div>
  );
}
