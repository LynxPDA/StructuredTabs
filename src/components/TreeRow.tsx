import { useEffect, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { Icon } from './Icon';
import { NodePropsDrawer, todayIso } from './NodePropsDrawer';
import { StatusDot, TaskBadge } from './Badges';
import { useDropState, dropPositionFor, asDragSource, type DragSource } from '@/lib/dnd';
import {
  NODE_DRAG_TYPE,
  type DragPayload,
} from '@/lib/markdown-insert';
import {
  ACCENT_COLORS,
  ACCENT_KEYS,
  ACCENT_LABELS,
  accentStyle,
  type AccentKey,
  type NodeAccent,
} from '@/lib/colors';
import type { TreeNode } from '@/lib/types';

export interface TreeRowProps {
  node: TreeNode;
  depth: number;
  hasChildren: boolean;
  /** Number of tab nodes inside this folder's subtree (active + sleeping). */
  /** Tab count and aggregated checklist progress for this subtree. */
  totals?: { tabs: number; tasksDone: number; tasksTotal: number };
  isSelected: boolean;
  isActiveTab: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
  /** `additive` is true for Ctrl/Cmd-click, `range` for Shift-click. */
  onOpen: (node: TreeNode, modifiers?: { additive?: boolean; range?: boolean }) => void;
  onToggleStatus: (node: TreeNode, status: string | undefined) => void;
  onRename: (node: TreeNode, title: string) => void;
  onClose: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
  onSendToInbox: (node: TreeNode) => void;
  onCreateChild: (node: TreeNode) => void;
  onExportFolder: (node: TreeNode) => void;
  onToggleLock: (node: TreeNode) => void;
  onReturnToLockedUrl: (node: TreeNode) => void;
  /** Closes every open tab in the subtree; folders only. */
  onCloseSubtree: (node: TreeNode) => void;
  /** True when the live tab sits on a different address than the pinned one. */
  lockDrifted: boolean;
  /** Resolved accent: own hue or the one inherited from an ancestor. */
  accent?: NodeAccent;
  onPickColor: (node: TreeNode, color: AccentKey | undefined) => void;
  expanded: boolean;
  onToggleExpand: (node: TreeNode) => void;
  /** Labels already used in the workspace, for autocompletion. */
  knownLabels: string[];
  onPatchNode: (node: TreeNode, patch: Partial<TreeNode>) => void;
  onPromoteNote: (node: TreeNode) => void;
  onRefreshJira: (node: TreeNode) => void;
  onConfigureJira: (node: TreeNode) => void;
}

function Favicon({ node, isActive }: { node: TreeNode; isActive: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [node.favIconUrl]);

  if (node.favIconUrl && !failed) {
    return (
      <img
        src={node.favIconUrl}
        alt=""
        width={14}
        height={14}
        onError={() => setFailed(true)}
        className={`row-favicon${isActive ? '' : ' row-favicon--asleep'}`}
      />
    );
  }
  return <Icon name="globe" size={12} className="row-favicon row-favicon--missing" />;
}

export function TreeRow(props: TreeRowProps) {
  const {
    node,
    depth,
    hasChildren,
    totals,
    isSelected,
    isActiveTab,
    isCollapsed,
    onToggle,
    onOpen,
    onToggleStatus,
    onRename,
    onClose,
    onDelete,
    onSendToInbox,
    onCreateChild,
    onExportFolder,
    onToggleLock,
    onReturnToLockedUrl,
    onCloseSubtree,
    lockDrifted,
    accent,
    onPickColor,
    expanded,
    onToggleExpand,
    knownLabels,
    onPatchNode,
    onPromoteNote,
    onRefreshJira,
    onConfigureJira,
  } = props;

  const rowRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(node.customTitle ?? node.title);
  const [hovered, setHovered] = useState(false);
  const drop = useDropState();
  const isDropTarget = drop.targetId === node.id;
  const canContain = node.type !== 'doc';

  useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    return draggable({
      element,
      dragHandle: element,
      getInitialData: (): DragSource => ({
        kind: 'node',
        nodeId: node.id,
        workspaceId: node.workspaceId,
      }),
      onGenerateDragPreview: ({ nativeSetDragImage }) => {
        void nativeSetDragImage;
      },
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [node.id, node.workspaceId]);

  /**
   * Writes a native payload so the row can be dropped into a note page.
   *
   * The note page is a separate document, and Pragmatic DnD's own data does not
   * cross that boundary — only the browser's drag data does.
   */
  useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    const onDragStart = (event: DragEvent) => {
      const payload: DragPayload = {
        nodeId: node.id,
        title: node.customTitle || node.title,
        type: node.type,
        ...(node.url ? { url: node.url } : {}),
      };
      event.dataTransfer?.setData(NODE_DRAG_TYPE, JSON.stringify(payload));
    };
    element.addEventListener('dragstart', onDragStart);
    return () => element.removeEventListener('dragstart', onDragStart);
  }, [node.id, node.customTitle, node.title, node.type, node.url]);

  useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => {
        const data = asDragSource(source.data);
        if (data.kind === 'inbox') return canContain;
        return data.nodeId !== node.id;
      },
      getData: ({ input }) => ({
        targetId: node.id,
        position: dropPositionFor(element.getBoundingClientRect(), input.clientY, canContain),
      }),
    });
  }, [node.id, canContain]);

  const sleeping = node.type === 'tab' && node.tabState !== 'active';
  const [paletteOpen, setPaletteOpen] = useState(false);
  const accentPaint = accentStyle(accent);
  const note = node.inlineNote ?? '';

  const classes = [
    'tree-row',
    accentPaint.color ? 'has-accent' : '',
    accent?.inherited ? 'has-inherited-accent' : '',
    isSelected ? 'is-selected' : '',
    isActiveTab ? 'is-active-tab' : '',
    dragging ? 'is-dragging' : '',
    sleeping ? 'is-closed' : '',
    isDropTarget && drop.position === 'inside' ? 'drop-inside' : '',
    isDropTarget && drop.position === 'before' ? 'drop-before' : '',
    isDropTarget && drop.position === 'after' ? 'drop-after' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const commitRename = () => {
    setEditing(false);
    const next = draft.trim();
    if (next && next !== (node.customTitle ?? node.title)) onRename(node, next);
  };

  return (
    <div className="tree-row-wrap">
      <div
      ref={rowRef}
      className={classes}
      style={{
        paddingLeft: 4 + depth * 14,
        ...(accentPaint.color
          ? {
              ['--row-accent' as string]: accentPaint.color,
              ['--row-accent-opacity' as string]: String(accentPaint.opacity),
            }
          : {}),
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={(event) => {
        onOpen(node, {
          additive: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        });
      }}
      onDoubleClick={() => {
        setDraft(node.customTitle ?? node.title);
        setEditing(true);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen(node);
        if (event.key === 'F2') {
          setDraft(node.customTitle ?? node.title);
          setEditing(true);
        }
        if (event.key === 'Delete') onDelete(node);
      }}
      role="treeitem"
      aria-selected={isSelected}
      aria-expanded={hasChildren ? !isCollapsed : undefined}
      tabIndex={0}
    >
      <button
        type="button"
        className={`row-caret${hasChildren ? '' : ' row-caret--empty'}`}
        onClick={(event) => {
          event.stopPropagation();
          if (hasChildren) onToggle();
        }}
        aria-label={isCollapsed ? 'Развернуть' : 'Свернуть'}
        tabIndex={-1}
      >
        {hasChildren && (
          <Icon
            name="chevron"
            size={12}
            style={{ transform: isCollapsed ? 'none' : 'rotate(90deg)' }}
          />
        )}
      </button>

      {node.type === 'folder' && (
        <Icon name="folder" size={14} className="row-type-icon" fill={!isCollapsed} />
      )}
      {node.type === 'doc' && <Icon name="doc" size={14} className="row-type-icon" />}
      {node.type === 'tab' && <Favicon node={node} isActive={!sleeping} />}

      {editing ? (
        <input
          autoFocus
          className="row-rename"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') commitRename();
            if (event.key === 'Escape') setEditing(false);
          }}
          onClick={(event) => event.stopPropagation()}
        />
      ) : (
        <span className="row-title" title={node.url ?? node.title}>
          {node.customTitle ?? node.title}
        </span>
      )}

      {node.type === 'tab' && node.lockUrl && (
        <button
          type="button"
          className={`row-lock${lockDrifted ? ' is-drifted' : ''}`}
          title={lockDrifted ? 'Вкладка ушла с закреплённого адреса' : 'Адрес закреплён'}
          onClick={(event) => {
            event.stopPropagation();
            onToggleLock(node);
          }}
        >
          <Icon name="lock" size={10} />
        </button>
      )}

      {node.type === 'tab' && lockDrifted && (
        <button
          type="button"
          className="row-drift"
          title={`Вернуться на ${node.url}`}
          onClick={(event) => {
            event.stopPropagation();
            onReturnToLockedUrl(node);
          }}
        >
          вернуть
        </button>
      )}

      {node.jira?.lastError && (
        <span className="row-jira-error" title={node.jira.lastError}>
          Jira
        </span>
      )}
      {node.jiraIssue?.stale && (
        <span className="row-jira-error" title="Задача больше не попадает в запрос">
          устарела
        </span>
      )}
      {node.type === 'doc' && <TaskBadge done={node.tasksDone} total={node.tasksTotal} />}

      {node.type === 'folder' && totals ? (
        <>
          {totals.tasksTotal > 0 && (
            <TaskBadge done={totals.tasksDone} total={totals.tasksTotal} />
          )}
          {totals.tabs > 0 && <span className="row-count">{totals.tabs}</span>}
        </>
      ) : null}

      {paletteOpen && (
        <div className="row-palette" onClick={(event) => event.stopPropagation()}>
          {ACCENT_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={`row-palette__swatch${accent?.own === key ? ' is-on' : ''}`}
              style={{ background: ACCENT_COLORS[key] }}
              title={ACCENT_LABELS[key]}
              aria-label={ACCENT_LABELS[key]}
              onClick={() => {
                onPickColor(node, key);
                setPaletteOpen(false);
              }}
            />
          ))}
          <button
            type="button"
            className="row-palette__clear"
            title="Сбросить (наследовать от папки)"
            onClick={() => {
              onPickColor(node, undefined);
              setPaletteOpen(false);
            }}
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      )}

      <span className="row-actions">
        {(hovered || isSelected) && (
          <>
            {node.type === 'folder' && (
              <button
                type="button"
                className="row-action"
                title="Добавить вложенный элемент"
                onClick={(event) => {
                  event.stopPropagation();
                  onCreateChild(node);
                }}
              >
                <Icon name="plus" size={12} />
              </button>
            )}
            {node.type === 'tab' && (
              <button
                type="button"
                className={`row-action${node.lockUrl ? ' is-active' : ''}`}
                title={node.lockUrl ? 'Открепить адрес' : 'Закрепить адрес (режим закладки)'}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleLock(node);
                }}
              >
                <Icon name={node.lockUrl ? 'lock' : 'unlock'} size={12} />
              </button>
            )}
            {node.type === 'folder' && (
              <button
                type="button"
                className="row-action"
                title="Закрыть все открытые вкладки папки"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseSubtree(node);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            )}
            <button
              type="button"
              className="row-action"
              title="Вернуть в Нераспределённые"
              onClick={(event) => {
                event.stopPropagation();
                onSendToInbox(node);
              }}
            >
              <Icon name="inbox" size={12} />
            </button>
            {node.type !== 'tab' && (
              <button
                type="button"
                className="row-action"
                title="Цвет акцента"
                onClick={(event) => {
                  event.stopPropagation();
                  setPaletteOpen((open) => !open);
                }}
              >
                <Icon name="palette" size={12} />
              </button>
            )}
            {node.type === 'folder' && (
              <button
                type="button"
                className="row-action"
                title={node.jira ? 'Обновить из Jira' : 'Подключить JQL-запрос Jira'}
                onClick={(event) => {
                  event.stopPropagation();
                  if (node.jira) onRefreshJira(node);
                  else onConfigureJira(node);
                }}
              >
                <Icon name={node.jira ? 'refresh' : 'link'} size={12} />
              </button>
            )}
            {node.type !== 'tab' && (
              <button
                type="button"
                className="row-action"
                title="Экспортировать в ZIP (Obsidian)"
                onClick={(event) => {
                  event.stopPropagation();
                  onExportFolder(node);
                }}
              >
                <Icon name="download" size={12} />
              </button>
            )}
            {node.type === 'tab' && !sleeping && (
              <button
                type="button"
                className="row-action"
                title="Закрыть вкладку"
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(node);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            )}
            <button
              type="button"
              className="row-action row-action--danger"
              title="Удалить из структуры"
              onClick={(event) => {
                event.stopPropagation();
                onDelete(node);
              }}
            >
              <Icon name="trash" size={12} />
            </button>
          </>
        )}
        {note.trim() && (
          <span className="row-pill" title={note.trim()}>
            {node.type === 'doc' ? '' : '\u{1F4AC}'} заметка
          </span>
        )}
        {node.dueDate && (
          <span
            className={`row-pill row-pill--due${
              node.dueDate < todayIso() && node.status !== 'done' ? ' is-overdue' : ''
            }`}
            title={`Срок: ${node.dueDate}`}
          >
            {node.dueDate.slice(5)}
          </span>
        )}
        {node.labels?.length ? (
          <span className="row-pill" title={node.labels.join(', ')}>
            {node.labels[0]}
            {node.labels.length > 1 ? ` +${node.labels.length - 1}` : ''}
          </span>
        ) : null}
        <button
          type="button"
          className={`row-action${expanded ? ' is-active' : ''}`}
          title={expanded ? 'Свернуть свойства' : 'Свойства'}
          onClick={(event) => {
            event.stopPropagation();
            onToggleExpand(node);
          }}
        >
          <Icon name="sliders" size={12} />
        </button>
        {hovered && (
          <StatusDot value={node.status} onChange={(status) => onToggleStatus(node, status)} />
        )}
        {!hovered && node.status && (
          <span className={`status-pill status-pill--${node.status}`} title={node.status} />
        )}
      </span>
      </div>

      {expanded && (
        <NodePropsDrawer
          node={node}
          accent={accent?.own}
          knownLabels={knownLabels}
          onPatch={(patch) => onPatchNode(node, patch)}
          onPickColor={(color) => onPickColor(node, color)}
          onPromoteNote={() => onPromoteNote(node)}
          onClose={() => onToggleExpand(node)}
        />
      )}
    </div>
  );
}
