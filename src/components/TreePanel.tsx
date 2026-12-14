import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { monitorForElements, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { Icon } from './Icon';
import { TreeRow } from './TreeRow';
import {
  DndStateContext,
  asDragSource,
  asDropTargetData,
  useDropState,
  type DropPosition,
  type DropState,
} from '@/lib/dnd';
import {
  buildTree,
  matchingNodeIds,
  matchesQuickFilter,
  type QuickFilter,
  useNoteMatches,
} from '@/lib/useData';
import { resolveAccents, type AccentKey } from '@/lib/colors';
import { compareOrder } from '@/lib/db';
import { jiraBlockOffset } from '@/lib/layout';
import { t } from '@/lib/i18n';
import type { AdoptTarget } from '@/lib/actions';
import type { PinActiveTab } from '@/lib/types';
import type { TreeNode } from '@/lib/types';
import type { RevealRequest } from '@/lib/locate';

export interface TreePanelProps {
  nodes: TreeNode[];
  workspaceId: string;
  query: string;
  /** Selected quick-filter chips; a node must match all of them. */
  filters: ReadonlySet<QuickFilter>;
  activeTabNodeId: string | null;
  selectedIds: ReadonlySet<string>;
  /** Size of the selection, shown in the batch bar. */
  selectedCount: number;
  onCloseSelected: () => void;
  onDeleteSelected: () => void;
  onSendSelectedToInbox: () => void;
  onClearSelection: () => void;
  onSelect: (node: TreeNode, modifiers?: { additive?: boolean; range?: boolean }) => void;
  onOpen: (node: TreeNode) => void;
  onToggleCollapse: (node: TreeNode) => void;
  onToggleStatus: (node: TreeNode, status: string | undefined) => void;
  onRename: (node: TreeNode, title: string) => void;
  onClose: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
  onExportFolder: (node: TreeNode) => void;
  onToggleLock: (node: TreeNode) => void;
  onCloseSubtree: (node: TreeNode) => void;
  /** Node ids whose live tab sits on a different address than the pinned one. */
  onPickColor: (node: TreeNode, color: AccentKey | undefined) => void;
  expandedId: string | null;
  onToggleExpand: (node: TreeNode) => void;
  /** Newly created row that should open its rename field; `null` when none is. */
  renameId: string | null;
  /** Called once the row has opened that field, so the flag is not reused. */
  onRenameHandled: () => void;
  onPatchNode: (node: TreeNode, patch: Partial<TreeNode>) => void;
  onRefreshJira: (node: TreeNode) => void;
  onConfigureJira: (node: TreeNode) => void;
  /** Detaches an attached folder, with the panel's own question. */
  onDetachJira: (node: TreeNode) => void;
  /** Folder ids whose Jira refresh is running right now. */
  syncingJiraIds: ReadonlySet<string>;
  /** Wakes every sleeping tab of a branch; folders only. */
  onOpenSubtree: (node: TreeNode) => void;
  onMoveNode: (input: {
    /** One row, or the whole selection when a selected row was grabbed. */
    nodeIds: string[];
    parentId: string | null;
    beforeId?: string | null;
    afterId?: string | null;
  }) => void;
  onAdoptTab: (tabId: number, target: AdoptTarget) => void;
  /** Files a whole Inbox selection at the dropped spot, in inbox order. */
  onAdoptTabs: (tabIds: readonly number[], target: AdoptTarget) => void;
  /** Quick-start buttons of the empty state. */
  onAddTab: () => void;
  onAddFolder: () => void;
  onAddDoc: () => void;
  /** Pins the active browser tab; `null` when it is already part of the tree. */
  onPinActiveTab: PinActiveTab;
  /** A one-shot request to scroll to and focus the revealed row. */
  revealRequest: RevealRequest | null;
  onRevealDone: (token: number) => void;
}

export interface SubtreeTotals {
  /** Tab nodes at any depth, used for the folder counter. */
  tabs: number;
  /** Checklist items across every note in the subtree. */
  tasksDone: number;
  tasksTotal: number;
}

/**
 * Rolls counters up the tree in one pass.
 *
 * Notes keep their own task counters denormalised on the node, so a folder only
 * has to add up what its descendants already computed; no note body is parsed
 * here. A folder's own counter is therefore the sum of everything below it,
 * which is what a Jira-style epic shows.
 */
export function subtreeTotals(nodes: TreeNode[]): Map<string, SubtreeTotals> {
  const byParent = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const bucket = byParent.get(node.parentId) ?? [];
    bucket.push(node);
    byParent.set(node.parentId, bucket);
  }
  const totals = new Map<string, SubtreeTotals>();
  /*
   * A corrupted file can describe a loop of parents. The backup reader refuses
   * such a file now, but a profile written before that check would still hang the
   * panel here, so the walk carries its own guard.
   */
  const guarded = new Set<string>();
  const walk = (node: TreeNode): SubtreeTotals => {
    const sum: SubtreeTotals = {
      tabs: node.type === 'tab' ? 1 : 0,
      tasksDone: node.tasksDone ?? 0,
      tasksTotal: node.tasksTotal ?? 0,
    };
    if (guarded.has(node.id)) return sum;
    guarded.add(node.id);
    for (const child of byParent.get(node.id) ?? []) {
      const below = walk(child);
      sum.tabs += below.tabs;
      sum.tasksDone += below.tasksDone;
      sum.tasksTotal += below.tasksTotal;
    }
    totals.set(node.id, sum);
    return sum;
  };
  for (const root of byParent.get(null) ?? []) walk(root);
  return totals;
}

/**
 * Header of a folder's Jira block: twisty, `JIRA · N` label and trailing rule.
 *
 * Also acts as a drop target for "end of the hand-made zone above this block":
 * when the block is collapsed, or when a note sits below the block and is
 * dragged back up, this bar is the visible boundary to aim at.
 */
function JiraBundleSep(props: {
  folderId: string;
  count: number;
  collapsed: boolean;
  offset: number;
  onToggle: () => void;
}) {
  const { folderId, count, collapsed, offset, onToggle } = props;
  const ref = useRef<HTMLButtonElement>(null);
  const drop = useDropState();
  const isDropOver = drop.jiraFolderId === folderId;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => {
        const data = asDragSource(source.data);
        if (data.kind === 'inbox') return true;
        const moving = data.nodeIds?.length ? data.nodeIds : [data.nodeId];
        return !moving.includes(folderId);
      },
      getData: () => ({ jiraFolderId: folderId }),
    });
  }, [folderId]);

  return (
    <button
      ref={ref}
      type="button"
      className={`jira-bundle-sep${collapsed ? ' is-collapsed' : ''}${
        isDropOver ? ' is-drop-before' : ''
      }`}
      style={{ marginLeft: offset }}
      aria-expanded={!collapsed}
      title={t('tree.jiraBlockToggle')}
      onClick={onToggle}
    >
      <Icon name="chevron" size={10} className={collapsed ? undefined : 'is-open'} />
      <span className="jira-bundle-sep__label">{t('tree.jiraBlock', { count })}</span>
    </button>
  );
}

/**
 * The closing hairline of a folder's Jira block, and a drop target under it.
 *
 * A hand-made row below the answers is a remark about the result, and the user
 * has to be able to put one there: dropping onto this line means "after the
 * whole block", which `placeAdopt` resolves to the gap below the last issue.
 * Without a target here the only place a dragged note could go was above the
 * block, so the down direction quietly did nothing.
 */
function JiraBundleEnd(props: { folderId: string; offset: number }) {
  const { folderId, offset } = props;
  const ref = useRef<HTMLDivElement>(null);
  const drop = useDropState();
  const isDropOver = drop.jiraAfterFolderId === folderId;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => {
        const data = asDragSource(source.data);
        if (data.kind === 'inbox') return true;
        const moving = data.nodeIds?.length ? data.nodeIds : [data.nodeId];
        return !moving.includes(folderId);
      },
      getData: () => ({ jiraAfterFolderId: folderId }),
    });
  }, [folderId]);

  return (
    <div
      ref={ref}
      className={`jira-bundle-end${isDropOver ? ' is-drop-after' : ''}`}
      style={{ marginLeft: offset }}
      aria-hidden="true"
    />
  );
}

export function TreePanel(props: TreePanelProps) {
  const {
    nodes,
    workspaceId,
    query,
    filters,
    activeTabNodeId,
    selectedIds,
    selectedCount,
    onCloseSelected,
    onDeleteSelected,
    onSendSelectedToInbox,
    onClearSelection,
    onSelect,
    onOpen,
    onToggleCollapse,
    onToggleStatus,
    onRename,
    onClose,
    onDelete,
    onOpenSubtree,
    onExportFolder,
    onToggleLock,
    onCloseSubtree,
    onPickColor,
    expandedId,
    onToggleExpand,
    renameId,
    onRenameHandled,
    onPatchNode,
    onRefreshJira,
    onConfigureJira,
    onDetachJira,
    syncingJiraIds,
    onMoveNode,
    onAdoptTab,
    onAdoptTabs,
    onAddTab,
    onAddFolder,
    onAddDoc,
    onPinActiveTab,
    revealRequest,
    onRevealDone,
  } = props;

  const [drop, setDrop] = useState<DropState>({
    targetId: null,
    position: 'inside',
    rootDrop: false,
    jiraFolderId: null,
    jiraAfterFolderId: null,
  });
  const [rootOver, setRootOver] = useState(false);
  /*
   * Folders whose Jira block is folded shut, by id.
   *
   * Local state, not a database field: folding a list is a view of the moment,
   * and storing it would mean a refresh, a backup and a schema version for
   * something a user expects to forget.
   */
  const [jiraCollapsed, setJiraCollapsed] = useState<ReadonlySet<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  /** The strip below the last row: the root target once the tree has rows. */
  const tailRef = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => buildTree(nodes), [nodes]);
  // Note bodies are searched in a separate pass so the tree query stays cheap.
  const docMatches = useNoteMatches(workspaceId, query);
  const queryVisible = useMemo(
    () => matchingNodeIds(nodes, query, docMatches),
    [nodes, query, docMatches],
  );
  const totals = useMemo(() => subtreeTotals(nodes), [nodes]);
  // Rows paint their own hue or the nearest one set on an ancestor.
  const accents = useMemo(() => resolveAccents(nodes), [nodes]);

  /**
   * Chips narrow the tree the same way the text query does: matching rows stay,
   * and their ancestors stay too so the branch can be followed. Chips combine
   * with AND, which makes "sleeping + blocked" a usable question.
   */
  const filterVisible = useMemo(() => {
    if (filters.size === 0) return null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const result = new Set<string>();
    // Materialised once: spreading the set inside the loop allocated a fresh
    // array per row, which on a few thousand rows is pure garbage.
    const wanted = [...filters];
    for (const node of nodes) {
      if (!wanted.every((filter) => matchesQuickFilter(node, filter))) continue;
      let current: TreeNode | undefined = node;
      while (current) {
        if (result.has(current.id)) break;
        result.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
    }
    return result;
  }, [nodes, filters]);

  /**
   * The text query and the chips both narrow the tree, so a row has to satisfy
   * both. Intersection instead of a union keeps "sleeping" from resurrecting
   * rows the query already excluded.
   */
  const visible = useMemo(() => {
    if (queryVisible === null) return filterVisible;
    if (filterVisible === null) return queryVisible;
    return new Set([...queryVisible].filter((id) => filterVisible.has(id)));
  }, [queryVisible, filterVisible]);

  /* ------------------------- drop handling ------------------------- */
  useEffect(() => {
    const idleDrop: DropState = {
      targetId: null,
      position: 'inside',
      rootDrop: false,
      jiraFolderId: null,
      jiraAfterFolderId: null,
    };
    /*
     * The last issue of a folder, used as the anchor of "after the block".
     * A block is a contiguous run of the folder's children, so the row the block
     * ends with is the one such a drop has to follow.
     */
    const lastIssueOf = (folderId: string): string | null => {
      const issues = nodes.filter(
        (node) => node.parentId === folderId && Boolean(node.jiraIssue),
      );
      if (!issues.length) return null;
      const last = issues.reduce((a, b) => (compareOrder(a.order, b.order) >= 0 ? a : b));
      return last.id;
    };
    return monitorForElements({
      onDragStart: () => setDrop(idleDrop),
      onDrag: ({ source, location }) => {
        const target = location.current.dropTargets[0];
        if (!target) {
          setDrop(idleDrop);
          return;
        }
        const targetData = asDropTargetData(target.data);
        setDrop({
          targetId: targetData.targetId ?? null,
          position: targetData.position ?? 'inside',
          rootDrop: targetData.root === true,
          jiraFolderId: targetData.jiraFolderId ?? null,
          jiraAfterFolderId: targetData.jiraAfterFolderId ?? null,
        });
        void source;
      },
      onDrop: ({ source, location }) => {
        setDrop(idleDrop);
        setRootOver(false);
        const target = location.current.dropTargets[0];
        const data = asDragSource(source.data);
        if (!target) return;

        const targetData = asDropTargetData(target.data);
        const position: DropPosition = targetData.position ?? 'inside';
        const targetId = targetData.targetId;
        const jiraFolderId = targetData.jiraFolderId;
        const jiraAfterFolderId = targetData.jiraAfterFolderId;
        /*
         * Read from the payload, not from the element.
         *
         * The root target is attached to two different elements: the column while
         * the tree is empty, and the dashed strip below the last row once there is
         * something to aim at. Comparing `target.element` against the column
         * therefore matched in an empty workspace only; with rows on screen the
         * strip lit up on hover and then dropped nothing, because the branch that
         * appends to the root never ran. `root` is what both registrations write.
         */
        const isRoot = targetData.root === true;

        if (data.kind === 'inbox') {
          /*
           * A row dragged out of a multi-row Inbox selection carries the batch.
           * The spot is read from the drop target the same way a node drop reads
           * it, so tabs can land before or after a row, not only inside a folder.
           */
          const tabIds = data.tabIds?.length ? data.tabIds : [data.tabId];
          if (isRoot) {
            onAdoptTabs(tabIds, { parentId: null });
            return;
          }
          if (jiraFolderId) {
            onAdoptTabs(tabIds, { parentId: jiraFolderId });
            return;
          }
          if (jiraAfterFolderId) {
            const anchor = lastIssueOf(jiraAfterFolderId);
            onAdoptTabs(tabIds, {
              parentId: jiraAfterFolderId,
              ...(anchor ? { afterId: anchor } : {}),
            });
            return;
          }
          if (!targetId) return;
          const targetNode = nodes.find((n) => n.id === targetId);
          if (!targetNode) return;
          if (position === 'inside' && targetNode.type !== 'doc') {
            onAdoptTabs(tabIds, { parentId: targetId });
            return;
          }
          const parentId = targetNode.parentId;
          onAdoptTabs(
            tabIds,
            position === 'before'
              ? { parentId, beforeId: targetId }
              : { parentId, afterId: targetId },
          );
          return;
        }

        if (data.kind !== 'node') return;
        /*
         * A dragged row of a multi-row selection carries the whole selection.
         * The panel does not fall back to "what is selected right now": the
         * payload is built at drag start, so it is the state the user grabbed.
         */
        const moving = data.nodeIds?.length ? data.nodeIds : [data.nodeId];
        if (isRoot) {
          onMoveNode({ nodeIds: moving, parentId: null });
          return;
        }
        if (jiraFolderId) {
          if (!moving.includes(jiraFolderId)) {
            onMoveNode({ nodeIds: moving, parentId: jiraFolderId });
          }
          return;
        }
        if (jiraAfterFolderId) {
          const anchor = lastIssueOf(jiraAfterFolderId);
          if (!moving.includes(jiraAfterFolderId) && anchor && !moving.includes(anchor)) {
            onMoveNode({
              nodeIds: moving,
              parentId: jiraAfterFolderId,
              afterId: anchor,
            });
          }
          return;
        }
        if (!targetId || moving.includes(targetId)) return;

        const targetNode = nodes.find((n) => n.id === targetId);
        if (!targetNode) return;

        if (position === 'inside' && targetNode.type !== 'doc') {
          onMoveNode({ nodeIds: moving, parentId: targetId });
          return;
        }
        const parentId = targetNode.parentId;
        if (position === 'before') {
          onMoveNode({ nodeIds: moving, parentId, beforeId: targetId });
        } else {
          onMoveNode({ nodeIds: moving, parentId, afterId: targetId });
        }
      },
    });
  }, [nodes, onAdoptTab, onAdoptTabs, onMoveNode]);

  const onRootDrop = useCallback((element: HTMLDivElement | null) => {
    if (!element) return () => undefined;
    return dropTargetForElements({
      element,
      getData: () => ({ root: true }),
      onDragEnter: () => setRootOver(true),
      onDragLeave: () => setRootOver(false),
    });
  }, []);

  /*
   * The strip below the last row, used once the tree has rows to aim at.
   *
   * `onRootDrop` stays the definition of what a root drop means; this is the same
   * target attached to the one place that reads as "the end of the tree".
   */
  const onTailDrop = useCallback((element: HTMLDivElement | null) => {
    if (!element) return () => undefined;
    return dropTargetForElements({
      element,
      getData: () => ({ root: true }),
      onDragEnter: () => setRootOver(true),
      onDragLeave: () => setRootOver(false),
    });
  }, []);



  /* ------------------------- rendering ------------------------- */
  const rows: React.ReactNode[] = [];
  const rowRefs = new Set<string>();
  // Render order of the visible rows, used by the arrow keys to find a
  // neighbour. It is filled while the rows are built, so it always matches what
  // the user can actually see — filtered and collapsed rows are not in it.
  const visibleOrder: string[] = [];

  /**
   * Moves the keyboard focus between rows.
   *
   * Rows carry a `data-node-id` attribute instead of refs: the tree is re-created
   * from scratch on every render, so a ref map would have to be rebuilt in the
   * same pass and could hold a detached element by the time a key arrives.
   */
  const focusRow = (id: string) => {
    const element = rootRef.current?.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    element?.focus();
  };

  const handleNavigate = useCallback(
    (node: TreeNode, action: 'prev' | 'next' | 'expand' | 'collapse') => {
      const index = visibleOrder.indexOf(node.id);
      if (index === -1) return;
      if (action === 'prev') {
        const previous = index > 0 ? visibleOrder[index - 1] : undefined;
        if (previous) focusRow(previous);
        return;
      }
      if (action === 'next') {
        const next = visibleOrder[index + 1];
        if (next) focusRow(next);
        return;
      }
      // Left/right follow the tree pattern: a folder folds first, and only then
      // does the focus move to the parent; the reverse order when expanding.
      const isFolder = node.type !== 'doc';
      if (action === 'collapse') {
        if (isFolder && !node.collapsed) {
          onToggleCollapse(node);
          return;
        }
        if (node.parentId) focusRow(node.parentId);
        return;
      }
      if (isFolder && node.collapsed) {
        onToggleCollapse(node);
        return;
      }
      const next = visibleOrder[index + 1];
      if (next) focusRow(next);
    },
    // `visibleOrder` is rebuilt on every render, so the callback has to follow it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, onToggleCollapse],
  );

  /*
   * The Jira block is the tail of a folder's children, so the separator is drawn
   * once, right in front of the first row that came from the query. `jiraBlockOpen`
   * collapses those rows without touching the folder's own notes and subfolders,
   * which is the whole reason the two zones are separate in the first place.
   */
  /** Adds or removes one id, returning the same set when nothing changes. */
  const toggleInSet = (current: ReadonlySet<string>, id: string): ReadonlySet<string> => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  };

  /*
   * The issues of one folder, in order. The block is a contiguous run at the end
   * of the folder's children — that is the model's invariant, not a guess.
   */
  const jiraBlockOf = (children: TreeNode[]) => {
    const issues = children.filter((child) => child.jiraIssue);
    return { first: issues[0], count: issues.length };
  };

  // Left edge of the folder's own icon — see `jiraBlockOffset` in `lib/layout`.
  const blockOffset = (depth: number): number => jiraBlockOffset(depth);

  const renderNode = (node: TreeNode, depth: number) => {
    if (rowRefs.has(node.id)) return;
    rowRefs.add(node.id);
    const children = tree.childrenOf(node.id);
    const isCollapsed = node.collapsed;
    const hiddenByFilter = visible !== null && !visible.has(node.id);

    if (hiddenByFilter) {
      // Filtering still recurses so a matching deep child can be shown.
      for (const child of children) renderNode(child, depth + 1);
      return;
    }

    visibleOrder.push(node.id);
    rows.push(
      <TreeRow
        key={node.id}
        node={node}
        depth={depth}
        hasChildren={children.length > 0}
        totals={totals.get(node.id)}
        isSelected={selectedIds.has(node.id)}
        isActiveTab={activeTabNodeId === node.id}
        isCollapsed={isCollapsed && visible === null}
        onToggleCollapse={onToggleCollapse}
        onSelect={onSelect}
        onOpen={onOpen}
        onToggleStatus={onToggleStatus}
        onRename={onRename}
        onClose={onClose}
        onDelete={onDelete}
        onOpenSubtree={onOpenSubtree}
        onExportFolder={onExportFolder}
        onToggleLock={onToggleLock}
        onCloseSubtree={onCloseSubtree}
        accent={accents.get(node.id)}
        onPickColor={onPickColor}
        expanded={expandedId === node.id}
        onToggleExpand={onToggleExpand}
        autoRename={renameId === node.id}
        onAutoRenameDone={onRenameHandled}
        onPatchNode={onPatchNode}
        onRefreshJira={onRefreshJira}
        onConfigureJira={onConfigureJira}
        onDetachJira={onDetachJira}
        isJiraSyncing={syncingJiraIds.has(node.id)}
        onNavigate={handleNavigate}
        onClearSelection={onClearSelection}
        onDeleteSelected={onDeleteSelected}
        dragNodeIds={selectedIds.has(node.id) && selectedIds.size > 1 ? [...selectedIds] : undefined}
      />,
    );

    const forceExpand = visible !== null && children.some((child) => visible.has(child.id));
    if (isCollapsed && !forceExpand) return;

    /*
     * Children come in order, and the block is a contiguous run at the end of
     * that order. The separator is emitted where the run begins, not before every
     * child: drawn up front it sat above the folder's own notes and said the
     * opposite of the truth. It is drawn even when the block is folded shut —
     * it is the only control that opens it again.
     */
    const collapsed = jiraCollapsed.has(node.id);
    const block = jiraBlockOf(children);
    const offset = blockOffset(depth);
    let separatorDrawn = false;
    let closingDrawn = false;
    const endLine = () => (
      <JiraBundleEnd key={`jira-end-${node.id}`} folderId={node.id} offset={offset} />
    );
    for (const child of children) {
      if (child.jiraIssue) {
        if (!separatorDrawn) {
          separatorDrawn = true;
          rows.push(
            <JiraBundleSep
              key={`jira-sep-${node.id}`}
              folderId={node.id}
              count={block.count}
              collapsed={collapsed}
              offset={offset}
              onToggle={() => setJiraCollapsed((current) => toggleInSet(current, node.id))}
            />,
          );
        }
        if (collapsed) continue;
      } else if (separatorDrawn && !collapsed && !closingDrawn) {
        /*
         * The block ended: the next hand-made row marks its edge. The line is
         * emitted here rather than after every child, because a note the user put
         * below the issues used to be swallowed into the block — the closing line
         * landed after it and said the opposite of the truth.
         */
        closingDrawn = true;
        rows.push(endLine());
      }
      renderNode(child, depth + 1);
    }
    if (separatorDrawn && !collapsed && !closingDrawn) rows.push(endLine());
  };

  for (const root of tree.roots) renderNode(root, 0);

  /*
   * The reveal request waits for the DOM rather than assuming the render that
   * started the workspace switch already produced the row. A collapsed Jira
   * block is local state too, so it has to be opened first and the effect runs
   * again once the child rows exist.
   */
  useEffect(() => {
    if (!revealRequest || revealRequest.kind !== 'node') return;
    if (revealRequest.workspaceId !== workspaceId) return;
    const target = nodes.find((node) => node.id === revealRequest.nodeId);
    if (!target) return;
    const jiraFolder = target.jiraIssue?.folderNodeId;
    if (jiraFolder && jiraCollapsed.has(jiraFolder)) {
      setJiraCollapsed((current) => {
        const next = new Set(current);
        next.delete(jiraFolder);
        return next;
      });
      return;
    }
    const element = rootRef.current?.querySelector<HTMLElement>(
      `[data-node-id="${CSS.escape(revealRequest.nodeId)}"]`,
    );
    if (!element) return;
    element.scrollIntoView({ block: 'nearest' });
    element.focus();
    onRevealDone(revealRequest.token);
  }, [jiraCollapsed, nodes, onRevealDone, revealRequest, workspaceId]);

  /*
   * The root target is the whole column only while the workspace is empty.
   *
   * With rows on screen the column is the area between and around them, so
   * handing all of it to the root target made a drag over a gap look like a drop
   * into nowhere and lit up the entire panel. Those effects live down here, after
   * `rows` is built: a hook above the loop reads `rows` before it exists and the
   * panel dies with a temporal-dead-zone error, which is the trap this file has
   * been bitten by before.
   */
  useEffect(() => {
    if (rows.length > 0) return;
    return onRootDrop(rootRef.current);
  }, [onRootDrop, rows.length]);

  useEffect(() => {
    if (rows.length === 0) return;
    return onTailDrop(tailRef.current);
  }, [onTailDrop, rows.length]);

  /**
   * A click on the empty column clears the selection.
   *
   * Without this there was no way to deselect: the selection stayed on the last
   * folder forever, so every new row was created inside it and the tree could not
   * grow a second branch at the root. Rows stop propagation themselves, so this
   * only fires on the gaps, on the tail strip and below the last row.
   */
  const handleColumnClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      onClearSelection();
    },
    [onClearSelection],
  );

  return (
    <DndStateContext.Provider value={drop}>
      {selectedCount > 1 && (
        <div className="batch-bar" role="toolbar" aria-label={t('tree.batchAria')}>
          <span className="batch-bar__count">{t('tree.batchCount', { count: selectedCount })}</span>
          <button type="button" className="batch-bar__action" onClick={onCloseSelected}>
            <Icon name="close" size={12} /> {t('tree.batchClose')}
          </button>
          <button type="button" className="batch-bar__action" onClick={onSendSelectedToInbox}>
            <Icon name="inbox" size={12} /> {t('tree.batchInbox')}
          </button>
          <button
            type="button"
            className="batch-bar__action is-danger"
            onClick={onDeleteSelected}
          >
            <Icon name="trash" size={12} /> {t('tree.batchDelete')}
          </button>
          <button
            type="button"
            className="batch-bar__close"
            onClick={onClearSelection}
            aria-label={t('tree.batchClear')}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {/*
        The whole column is the drop target for "the root of the tree". It used to
        be a 26px strip below the last row, which is invisible in an empty
        workspace and easy to miss in a long one; a drop zone has to be where the
        pointer already is.
      */}
      <div
        ref={rootRef}
        className={`app__tree${rootOver ? ' is-root-over' : ''}`}
        role="tree"
        aria-label={t('tree.aria')}
        onClick={handleColumnClick}
      >
        {rows.length === 0 ? (
          <div className="tree-empty">
            {query || filters.size > 0 ? (
              t('tree.nothingFound')
            ) : (
              <>
                {/*
                  The dashed frame is the drop zone, and it says so itself: the
                  sentence that used to sit above a second, separate frame ("drag
                  a tab here") now lives inside the frame, together with the icon.
                  Two stacked answers to the same question made the empty state
                  read as a list of instructions rather than a place to aim at.
                */}
                <div className="tree-empty__drop">
                  <Icon name="download" size={18} />
                  <p className="tree-empty__text">{t('tree.empty')}</p>
                </div>
                {/* A fresh workspace is the one moment where the next step is
                    not obvious, so the three likely ones are offered below the
                    drop zone, where they do not compete with it for height. */}
                <div className="tree-empty__actions">
                  <button
                    type="button"
                    className="tree-empty__action"
                    disabled={!onPinActiveTab.enabled}
                    onClick={onPinActiveTab.pin}
                  >
                    <Icon name="pin" size={12} /> {t('toolbar.pinActiveTab')}
                  </button>
                  <button type="button" className="tree-empty__action" onClick={onAddTab}>
                    <Icon name="plus" size={12} strokeWidth={1.9} /> {t('tree.emptyTab')}
                  </button>
                  <button type="button" className="tree-empty__action" onClick={onAddFolder}>
                    <Icon name="folder" size={12} /> {t('tree.emptyFolder')}
                  </button>
                  <button type="button" className="tree-empty__action" onClick={onAddDoc}>
                    <Icon name="doc" size={12} /> {t('tree.emptyNote')}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {rows}
            {/*
              The target for "the end of the tree", once there is a tree.
              It sits directly under the last row and is one row tall, so a drag
              down the column meets it where it expects; the column-wide target
              that used to be here lit up the whole panel and made a drop between
              two rows read as a drop into nothing.
            */}
            <div
              ref={tailRef}
              className={`tree-tail${rootOver ? ' is-over' : ''}`}
              onClick={onClearSelection}
            />
          </>
        )}
      </div>
    </DndStateContext.Provider>
  );
}
