import { useCallback, useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { Toolbar } from './Toolbar';
import { TreePanel } from './TreePanel';
import { InboxPanel } from './InboxPanel';
import {
  adoptInboxTab,
  bindTab,
  createNode,
  createWorkspace,
  deleteNode,
  deleteWorkspace,
  isFirefox,
  moveNodeAndSyncOrder,
  openNodeTab,
  promoteInlineNoteToDoc,
  renameDoc,
  renameWorkspace,
  returnNodeToInbox,
  returnToLockedUrl,
  setLockUrl,
  setNodeColor,
  sleepNode,
  sleepSubtree,
  subtreeIds,
  updateNode,
  wakeSubtree,
} from '@/lib/actions';
import { db, getSettings, saveSettings } from '@/lib/db';
import { buildFolderZip, safeName } from '@/lib/export-zip';
import { applyImport, planImport, readDirectoryFiles } from '@/lib/import-folder';
import {
  type BackupFile,
  backupFileName,
  createBackup,
  parseBackup,
  restoreBackup,
} from '@/lib/backup';
import {
  applySelection,
  flattenNodeIds,
  type QuickFilter,
  type SelectionState,
  useBindings,
  useJiraConnections,
  useSettings,
  useContainers,
  useWorkspaceNodes,
  useWorkspaces,
} from '@/lib/useData';
import { useLiveTabs } from '@/lib/useLiveTabs';
import type { AccentKey } from '@/lib/colors';
import { JiraModal } from './JiraModal';
import { syncJiraFolder } from '@/lib/jira-sync';
import type { JiraConnection } from '@/lib/jira-client';
import type { JiraFolderConfig } from '@/lib/types';
import type { NodeStatus, Settings, TreeNode, Workspace } from '@/lib/types';

function editorUrl(docId: string): string {
  return browser.runtime.getURL(
    `/editor.html?docId=${encodeURIComponent(docId)}` as `/editor.html${string}`,
  );
}

export function App() {
  const settings = useSettings();
  const workspaces = useWorkspaces();
  const bindings = useBindings();
  const containers = useContainers();
  const { tabs, boundTabIds, activeTabId } = useLiveTabs();

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<ReadonlySet<QuickFilter>>(new Set());
  const toggleFilter = useCallback((filter: QuickFilter) => {
    setFilters((current) => {
      const next = new Set(current);
      if (next.has(filter)) next.delete(filter);
      else next.add(filter);
      return next;
    });
  }, []);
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

  const activeTabNodeId = useMemo(() => {
    if (activeTabId == null) return null;
    return bindings.find((b) => b.tabId === activeTabId)?.nodeId ?? null;
  }, [bindings, activeTabId]);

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

  // The background script may not be the one that seeded the DB (fresh install
  // from the sidebar). Make sure a workspace exists before rendering the tree.
  useEffect(() => {
    void (async () => {
      const count = await db.workspaces.count();
      if (count === 0) {
        const created = await createWorkspace('Работа', '');
        await saveSettings({ activeWorkspaceId: created.id });
      }
      await getSettings();
    })();
  }, []);

  /* ------------------------------- helpers ------------------------------ */

  /** Notes open as a full page on the right, not in a sheet inside the panel. */
  const openDocPage = useCallback(async (docId: string, nodeId?: string): Promise<void> => {
    const url = editorUrl(docId);
    // Callers that just promoted a note pass the id: the live query may not
    // have re-rendered yet, and a stale `nodes` would open an unbound tab.
    const node = nodes.find((n) => n.id === nodeId || n.docId === docId);
    if (!node) {
      await browser.tabs.create({ url });
      return;
    }
    const existing = bindings.find((b) => b.nodeId === node.id);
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
    const tab = await browser.tabs.create({
      url,
      active: true,
      windowId: current[0]?.windowId,
    });
    // Binding the editor tab to the node keeps the tree's active-tab highlight
    // working and lets a second click focus the page instead of opening it twice.
    if (tab?.id != null) await bindTab(tab.id, node.id, tab as never);
  }, [bindings, nodes]);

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

  const handleDelete = useCallback(async (node: TreeNode) => {
    const hasChildren = nodes.some((n) => n.parentId === node.id);
    const message = hasChildren
      ? `Удалить «${node.title}» вместе со всем содержимым?`
      : `Удалить «${node.title}» из структуры?`;
    if (!window.confirm(message)) return;
    await deleteNode(node.id, true);
  }, [nodes]);

  const handleCreateChild = useCallback(
    async (node: TreeNode) => {
      if (!workspaceId) return;
      if (node.type === 'doc') return;
      const created = await createNode({
        workspaceId,
        parentId: node.id,
        type: 'folder',
        title: 'Новая папка',
      });
      if (node.collapsed) await updateNode(node.id, { collapsed: false });
      selectOnly(created.id);
    },
    [workspaceId],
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

  const handleMoveNode = useCallback(
    (input: {
      nodeId: string;
      parentId: string | null;
      beforeId?: string | null;
      afterId?: string | null;
    }) => {
      // Keeps the browser tab strip in step with the tree when enabled.
      void moveNodeAndSyncOrder(input.nodeId, input.parentId, input.beforeId, input.afterId);
    },
    [],
  );

  const handleAdoptTab = useCallback(
    async (tabId: number, parentId: string | null) => {
      if (!workspaceId) return;
      const node = await adoptInboxTab(tabId, workspaceId, parentId);
      selectOnly(node.id);
    },
    [workspaceId],
  );

  /**
   * Nodes whose live tab has navigated away from the pinned address.
   *
   * Only live tabs can drift: a sleeping pinned node has no browser tab, and its
   * stored URL is the pinned one by definition. `lastKnownUrl` on the binding is
   * the address the browser reports, while `node.url` keeps the pinned value.
   */
  const driftedLockIds = useMemo(() => {
    const drift = new Set<string>();
    for (const binding of bindings) {
      const node = nodes.find((n) => n.id === binding.nodeId);
      if (!node?.lockUrl || !node.url || node.tabState === 'saved') continue;
      if (binding.lastKnownUrl && binding.lastKnownUrl !== node.url) drift.add(node.id);
    }
    return drift;
  }, [bindings, nodes]);

  const jiraConnections = useJiraConnections();

  /** Jira dialog state: a folder config, a bare connection, or closed. */
  const [jiraDialog, setJiraDialog] = useState<
    | { kind: 'connection' }
    | { kind: 'folder'; node: TreeNode }
    | null
  >(null);

  const handleSaveJiraConnection = useCallback(async (connection: JiraConnection) => {
    await db.jiraConnections.put(connection);
  }, []);

  const handleSaveJiraFolder = useCallback(
    async (folderId: string, config: JiraFolderConfig) => {
      // The first save of a query triggers a sync, so the folder is not empty.
      await updateNode(folderId, { jira: config });
      await syncJiraFolder(folderId);
    },
    [],
  );

  const handleRefreshJira = useCallback(async (node: TreeNode) => {
    const outcome = await syncJiraFolder(node.id);
    if (!outcome.ok && outcome.message) window.alert(outcome.message);
  }, []);

  const handleConfigureJira = useCallback((node: TreeNode) => {
    setJiraDialog({ kind: 'folder', node });
  }, []);

  /** Which row has its properties card open; only one at a time. */
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const knownLabels = useMemo(
    () => [...new Set(nodes.flatMap((node) => node.labels ?? []))].sort((a, b) => a.localeCompare(b)),
    [nodes],
  );

  const handleToggleExpand = useCallback((node: TreeNode) => {
    setExpandedId((current) => (current === node.id ? null : node.id));
  }, []);

  const handlePatchNode = useCallback(async (node: TreeNode, patch: Partial<TreeNode>) => {
    await updateNode(node.id, patch);
  }, []);

  const handlePromoteNote = useCallback(async (node: TreeNode) => {
    const docId = await promoteInlineNoteToDoc(node.id);
    if (docId) await openDocPage(docId, node.id);
  }, []);

  const handlePickColor = useCallback(async (node: TreeNode, color: AccentKey | undefined) => {
    await setNodeColor(node.id, color);
  }, []);

  const handleToggleLock = useCallback(
    async (node: TreeNode) => {
      await setLockUrl(node.id, !node.lockUrl);
    },
    [],
  );

  const handleReturnToLockedUrl = useCallback(async (node: TreeNode) => {
    const ok = await returnToLockedUrl(node.id);
    if (!ok) window.alert('Не удалось вернуться на закреплённый адрес.');
  }, []);

  /**
   * Opens every sleeping tab in a folder. A large branch asks first: opening
   * forty tabs by accident is hard to undo, while the confirm is one click.
   */
  const handleWakeSubtree = useCallback(
    async (node: TreeNode) => {
      const all = nodes;
      const sleeping = subtreeIds(node.id, all).filter((id) => {
        const candidate = all.find((n) => n.id === id);
        return candidate?.type === 'tab' && candidate.tabState === 'saved';
      });
      if (sleeping.length === 0) return;
      if (
        sleeping.length > 15 &&
        !window.confirm(`Открыть ${sleeping.length} вкладок из папки «${node.title}»?`)
      ) {
        return;
      }
      await wakeSubtree(node.id);
    },
    [nodes],
  );

  /** Takes a node out of the tree and returns its tab to the Inbox. */
  const handleSendToInbox = useCallback(async (nodeId: string) => {
    await returnNodeToInbox(nodeId);
    selectOnly(null);
  }, []);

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

  const handleSleepSelected = useCallback(async () => {
    for (const node of selectedNodes) {
      if (node.type === 'tab' && node.tabState === 'active') await sleepSubtree(node.id);
    }
  }, [selectedNodes]);

  const handleWakeSelected = useCallback(async () => {
    const sleeping = selectedNodes.filter(
      (node) => node.type === 'tab' && node.tabState === 'saved',
    );
    if (sleeping.length === 0) return;
    if (
      sleeping.length > 15 &&
      !window.confirm(`Открыть ${sleeping.length} вкладок из выделения?`)
    ) {
      return;
    }
    for (const node of sleeping) await wakeSubtree(node.id);
  }, [selectedNodes]);

  const handleDeleteSelected = useCallback(async () => {
    if (!selectedNodes.length) return;
    const only = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
    const label = only ? `«${only.title}»` : `${selectedNodes.length} узлов`;
    if (!window.confirm(`Удалить ${label}? Вложенное содержимое тоже будет удалено.`)) return;
    // Deleting a parent already removes its children; skip rows inside a deleted subtree.
    const doomed = new Set(selectedNodes.map((node) => node.id));
    for (const node of selectedNodes) {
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
  }, [nodes, selectedNodes, selectOnly]);

  const handleSendSelectedToInbox = useCallback(async () => {
    for (const node of selectedNodes) await returnNodeToInbox(node.id);
    selectOnly(null);
  }, [selectedNodes, selectOnly]);

  /* ----------------------------- workspace ------------------------------ */

  const handleCreateWorkspace = useCallback(async () => {
    const name = window.prompt('Название пространства', 'Новое пространство');
    if (!name) return;
    await createWorkspace(name.trim(), '📁');
  }, []);

  const handleDeleteWorkspace = useCallback(
    async (ws: Workspace) => {
      if (workspaces.length === 1) {
        window.alert('Нельзя удалить последнее пространство.');
        return;
      }
      if (!window.confirm(`Удалить пространство «${ws.name}» со всеми папками и заметками?`)) return;
      await deleteWorkspace(ws.id);
    },
    [workspaces.length],
  );

  const handleSleepWorkspace = useCallback(async () => {
    if (!workspaceId) return;
    for (const node of nodes) {
      if (node.type === 'tab' && node.tabState !== 'saved') await sleepNode(node.id);
    }
  }, [nodes, workspaceId]);

  const handleAddFolder = useCallback(async () => {
    if (!workspaceId) return;
    const created = await createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Новая папка',
    });
    selectOnly(created.id);
  }, [workspaceId]);

  const handleAddDoc = useCallback(async () => {
    if (!workspaceId) return;
    const created = await createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Заметка.md',
    });
    if (created.docId) await openDocPage(created.docId);
    selectOnly(created.id);
  }, [workspaceId, openDocPage]);

  /**
   * Downloads the whole database as JSON. A blob URL keeps the file inside the
   * browser: no host permission and no download API are needed.
   */
  const handleExportBackup = useCallback(async () => {
    const backup = await createBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName();
    link.click();
    // Revoke on the next tick: revoking synchronously can cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, []);

  /**
   * Restores a backup chosen by the user. Confirmation is explicit because the
   * restore replaces every workspace, node and note in the database.
   */
  const handleImportBackup = useCallback(async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    const file = await new Promise<File | null>((resolve) => {
      input.onchange = () => resolve(input.files?.[0] ?? null);
      // A cancelled picker fires no event in some browsers; the dialog simply
      // stays unhandled, which is why the promise also resolves on focus.
      input.oncancel = () => resolve(null);
      input.click();
    });
    if (!file) return;

    let parsed: BackupFile;
    try {
      parsed = parseBackup(JSON.parse(await file.text()));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось прочитать файл.');
      return;
    }
    if (
      !window.confirm(
        `Заменить все пространства данными из копии? Сейчас: ${workspaces.length} простр., ${nodes.length} узлов.`,
      )
    ) {
      return;
    }
    const result = await restoreBackup(parsed);
    selectOnly(null);
    window.alert(
      `Восстановлено: ${result.workspaces} простр., ${result.nodes} узлов, ${result.docs} заметок.`,
    );
  }, [nodes.length, workspaces.length]);

  /**
   * Hands the user the `userChrome.css` that hides Firefox's tab strip.
   *
   * The file ships inside the extension, so it is fetched and saved rather than
   * generated: the instructions at the top of it are the point.
   */
  const handleDownloadUserChrome = useCallback(async () => {
    const url = browser.runtime.getURL('/extras/userChrome.css' as never);
    const response = await fetch(url);
    const text = await response.text();
    const blob = new Blob([text], { type: 'text/css' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'userChrome.css';
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }, []);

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
        window.alert('В папке не нашлось файлов .md.');
        return;
      }
      const root = picked[0]?.webkitRelativePath.split('/')[0] ?? 'Импорт';
      const result = await applyImport(plan, root);
      await saveSettings({ activeWorkspaceId: result.workspaceId });
      selectOnly(null);
      window.alert(`Импортировано: ${result.docs} заметок, ${result.nodes} узлов.`);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось импортировать папку.');
    }
  }, [selectOnly]);

  /** Downloads one branch as a ZIP laid out for an Obsidian vault. */
  const handleExportFolder = useCallback(async (node: TreeNode) => {
    try {
      const { data } = await buildFolderZip(node.id);
      const blob = new Blob([data as BlobPart], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeName(node.customTitle || node.title)}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось собрать архив.');
    }
  }, []);

  const handleCollapseAll = useCallback(async () => {
    for (const node of nodes) {
      if (node.type === 'folder' && !node.collapsed) {
        await updateNode(node.id, { collapsed: true });
      }
    }
  }, [nodes]);

  if (!settings || !activeWorkspace) {
    return <div className="tree-empty">Загрузка StructuredTabs…</div>;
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
        onSwitchWorkspace={(id) => void saveSettings({ activeWorkspaceId: id })}
        onCreateWorkspace={() => void handleCreateWorkspace()}
        onRenameWorkspace={(ws, name) => void renameWorkspace(ws.id, { name })}
        onDeleteWorkspace={(ws) => void handleDeleteWorkspace(ws)}
        onSleepWorkspace={() => void handleSleepWorkspace()}
        onAddFolder={() => void handleAddFolder()}
        onAddDoc={() => void handleAddDoc()}
        onOpenSearch={() => undefined}
        onCollapseAll={() => void handleCollapseAll()}
        containers={containers}
        onSetWorkspaceContainer={(cookieStoreId) => {
          if (!activeWorkspace) return;
          void renameWorkspace(activeWorkspace.id, { cookieStoreId });
        }}
        showUserChromeHint={isFirefox}
        onDownloadUserChrome={() => void handleDownloadUserChrome()}
        onImportFolder={() => void handleImportFolder()}
        onOpenJira={() => setJiraDialog({ kind: 'connection' })}
        onExportBackup={() => void handleExportBackup()}
        onImportBackup={() => void handleImportBackup()}
      />

      <main className="app__main">
        <TreePanel
          nodes={nodes}
          workspaceId={activeWorkspace.id}
          query={query}
          filters={filters}
          activeTabNodeId={activeTabNodeId}
          selectedIds={selection.ids}
          selectedCount={selectedNodes.length}
          onSleepSelected={() => void handleSleepSelected()}
          onWakeSelected={() => void handleWakeSelected()}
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
          onSleep={(node) => void sleepNode(node.id)}
          onDelete={(node) => void handleDelete(node)}
          onSendToInbox={(node) => void handleSendToInbox(node.id)}
          onCreateChild={(node) => void handleCreateChild(node)}
          onMoveNode={handleMoveNode}
          onAdoptTab={(tabId, parentId) => void handleAdoptTab(tabId, parentId)}
          onExportFolder={(node) => void handleExportFolder(node)}
          onToggleLock={(node) => void handleToggleLock(node)}
          onReturnToLockedUrl={(node) => void handleReturnToLockedUrl(node)}
          onWakeSubtree={(node) => void handleWakeSubtree(node)}
          driftedLockIds={driftedLockIds}
          onPickColor={(node, color) => void handlePickColor(node, color)}
          expandedId={expandedId}
          onToggleExpand={handleToggleExpand}
          knownLabels={knownLabels}
          onPatchNode={(node, patch) => void handlePatchNode(node, patch)}
          onPromoteNote={(node) => void handlePromoteNote(node)}
          onRefreshJira={(node) => void handleRefreshJira(node)}
          onConfigureJira={handleConfigureJira}
        />

        {settings.showInbox && (
          <InboxPanel
            tabs={tabs}
            boundTabIds={boundTabIds}
            activeTabId={activeTabId}
            open={settings.inboxOpen}
            onToggleOpen={() => void patchSettings({ inboxOpen: !settings.inboxOpen })}
            onSendToInbox={(nodeId) => void handleSendToInbox(nodeId)}
          />
        )}
      </main>

      {jiraDialog && (
        <JiraModal
          connection={jiraConnections[0]}
          folder={
            jiraDialog.kind === 'folder'
              ? {
                  id: jiraDialog.node.id,
                  title: jiraDialog.node.title,
                  config: jiraDialog.node.jira,
                }
              : undefined
          }
          onSaveConnection={handleSaveJiraConnection}
          onSaveFolder={handleSaveJiraFolder}
          onClose={() => setJiraDialog(null)}
        />
      )}
    </div>
  );
}

export { sleepSubtree };
