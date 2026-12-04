import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { monitorForElements, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { TreeRow } from './TreeRow';
import {
  DndStateContext,
  asDragSource,
  asDropTargetData,
  type DropPosition,
  type DropState,
} from '@/lib/dnd';
import { buildTree, matchingNodeIds, useNoteMatches } from '@/lib/useData';
import type { TreeNode } from '@/lib/types';

export interface TreePanelProps {
  nodes: TreeNode[];
  workspaceId: string;
  query: string;
  activeTabNodeId: string | null;
  selectedNodeId: string | null;
  onSelect: (node: TreeNode) => void;
  onOpen: (node: TreeNode) => void;
  onToggleCollapse: (node: TreeNode) => void;
  onToggleStatus: (node: TreeNode, status: string | undefined) => void;
  onRename: (node: TreeNode, title: string) => void;
  onSleep: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
  onSendToInbox: (node: TreeNode) => void;
  onCreateChild: (node: TreeNode) => void;
  onMoveNode: (input: {
    nodeId: string;
    parentId: string | null;
    beforeId?: string | null;
    afterId?: string | null;
  }) => void;
  onAdoptTab: (tabId: number, parentId: string | null) => void;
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
  const walk = (node: TreeNode): SubtreeTotals => {
    const sum: SubtreeTotals = {
      tabs: node.type === 'tab' ? 1 : 0,
      tasksDone: node.tasksDone ?? 0,
      tasksTotal: node.tasksTotal ?? 0,
    };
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

export function TreePanel(props: TreePanelProps) {
  const {
    nodes,
    workspaceId,
    query,
    activeTabNodeId,
    selectedNodeId,
    onSelect,
    onOpen,
    onToggleCollapse,
    onToggleStatus,
    onRename,
    onSleep,
    onDelete,
    onSendToInbox,
    onCreateChild,
    onMoveNode,
    onAdoptTab,
  } = props;

  const [drop, setDrop] = useState<DropState>({ targetId: null, position: 'inside', rootDrop: false });
  const [rootOver, setRootOver] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => buildTree(nodes), [nodes]);
  // Note bodies are searched in a separate pass so the tree query stays cheap.
  const docMatches = useNoteMatches(workspaceId, query);
  const visible = useMemo(
    () => matchingNodeIds(nodes, query, docMatches),
    [nodes, query, docMatches],
  );
  const totals = useMemo(() => subtreeTotals(nodes), [nodes]);

  /* ------------------------- drop handling ------------------------- */
  useEffect(() => {
    return monitorForElements({
      onDragStart: () => setDrop({ targetId: null, position: 'inside', rootDrop: false }),
      onDrag: ({ source, location }) => {
        const target = location.current.dropTargets[0];
        if (!target) {
          setDrop({ targetId: null, position: 'inside', rootDrop: false });
          return;
        }
        const targetData = asDropTargetData(target.data);
        setDrop({
          targetId: targetData.targetId ?? null,
          position: targetData.position ?? 'inside',
          rootDrop: target.element === rootRef.current,
        });
        void source;
      },
      onDrop: ({ source, location }) => {
        setDrop({ targetId: null, position: 'inside', rootDrop: false });
        setRootOver(false);
        const target = location.current.dropTargets[0];
        const data = asDragSource(source.data);
        if (!target) return;

        const targetData = asDropTargetData(target.data);
        const position: DropPosition = targetData.position ?? 'inside';
        const targetId = targetData.targetId;
        const isRoot = target.element === rootRef.current;

        if (data.kind === 'inbox') {
          if (isRoot) onAdoptTab(data.tabId, null);
          else if (targetId) onAdoptTab(data.tabId, targetId);
          return;
        }

        if (data.kind !== 'node') return;
        if (isRoot) {
          onMoveNode({ nodeId: data.nodeId, parentId: null });
          return;
        }
        if (!targetId || targetId === data.nodeId) return;

        const targetNode = nodes.find((n) => n.id === targetId);
        if (!targetNode) return;

        if (position === 'inside' && targetNode.type !== 'doc') {
          onMoveNode({ nodeId: data.nodeId, parentId: targetId });
          return;
        }
        const parentId = targetNode.parentId;
        if (position === 'before') {
          onMoveNode({ nodeId: data.nodeId, parentId, beforeId: targetId });
        } else {
          onMoveNode({ nodeId: data.nodeId, parentId, afterId: targetId });
        }
      },
    });
  }, [nodes, onAdoptTab, onMoveNode]);

  const onRootDrop = useCallback((element: HTMLDivElement | null) => {
    if (!element) return () => undefined;
    return dropTargetForElements({
      element,
      getData: () => ({ root: true }),
      onDragEnter: () => setRootOver(true),
      onDragLeave: () => setRootOver(false),
    });
  }, []);

  useEffect(() => onRootDrop(rootRef.current), [onRootDrop]);

  /* ------------------------- rendering ------------------------- */
  const rows: React.ReactNode[] = [];
  const rowRefs = new Set<string>();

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

    rows.push(
      <TreeRow
        key={node.id}
        node={node}
        depth={depth}
        hasChildren={children.length > 0}
        totals={totals.get(node.id)}
        isSelected={selectedNodeId === node.id}
        isActiveTab={activeTabNodeId === node.id}
        isCollapsed={isCollapsed && visible === null}
        onToggle={() => onToggleCollapse(node)}
        onOpen={(target) => {
          onSelect(target);
          onOpen(target);
        }}
        onToggleStatus={onToggleStatus}
        onRename={onRename}
        onSleep={onSleep}
        onDelete={onDelete}
        onSendToInbox={onSendToInbox}
        onCreateChild={onCreateChild}
      />,
    );

    const forceExpand = visible !== null && children.some((child) => visible.has(child.id));
    if (isCollapsed && !forceExpand) return;
    for (const child of children) renderNode(child, depth + 1);
  };

  for (const root of tree.roots) renderNode(root, 0);

  return (
    <DndStateContext.Provider value={drop}>
      <div className="app__tree" role="tree" aria-label="Структура вкладок">
        {rows.length === 0 ? (
          <div className="tree-empty">
            {query
              ? 'Ничего не найдено'
              : 'Пусто. Создайте папку или перетащите вкладку из списка ниже.'}
          </div>
        ) : (
          rows
        )}
        <div
          ref={rootRef}
          className={`tree-root-drop${rootOver ? ' is-over' : ''}`}
          title="Перетащите сюда, чтобы переместить на верхний уровень"
        />
      </div>
    </DndStateContext.Provider>
  );
}
