import { useEffect, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { Icon } from './Icon';
import { NodePropsDrawer } from './NodePropsDrawer';
import { TaskBadge } from './Badges';
import { useDropState, dropPositionFor, asDragSource, type DragSource } from '@/lib/dnd';
import { NODE_DRAG_TYPE, type DragPayload } from '@/lib/markdown-insert';
import {
  ACCENT_COLORS,
  ACCENT_KEYS,
  accentLabel,
  accentStyle,
  type AccentKey,
  type NodeAccent,
} from '@/lib/colors';
import { formatIsoDayMonth, formatIsoDate, todayIso } from '@/lib/dates';
import { t } from '@/lib/i18n';
import { STATUS_ORDER, type TreeNode } from '@/lib/types';

export interface TreeRowProps {
  node: TreeNode;
  depth: number;
  hasChildren: boolean;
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
  onExportFolder: (node: TreeNode) => void;
  /** Folders: opens every sleeping tab of the branch, like the close pair. */
  onOpenSubtree: (node: TreeNode) => void;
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
  onRefreshJira: (node: TreeNode) => void;
  onConfigureJira: (node: TreeNode) => void;
  /** Arrow-key movement; the panel owns the flattened order it walks. */
  onNavigate: (node: TreeNode, action: 'prev' | 'next' | 'expand' | 'collapse') => void;
}

function Favicon({ node, isActive }: { node: TreeNode; isActive: boolean }) {
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState(node.favIconUrl);

  /*
   * The icon URL is a live handle into the browser: after a restart a
   * `moz-extension://` or `chrome://favicon` address from the previous session
   * stops loading. Falling back to the last icon the tab reported — which
   * `tab-sync` keeps in the node — gives the sleeping row something to show
   * instead of a globe it will keep for the rest of its life.
   */
  useEffect(() => {
    setSrc(node.favIconUrl ?? node.lastKnownFavIconUrl);
    setFailed(false);
  }, [node.favIconUrl, node.lastKnownFavIconUrl]);

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        width={14}
        height={14}
        onError={() => {
          if (src !== node.lastKnownFavIconUrl && node.lastKnownFavIconUrl) {
            setSrc(node.lastKnownFavIconUrl);
            return;
          }
          setFailed(true);
        }}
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
    onRename,
    onClose,
    onDelete,
    onExportFolder,
    onOpenSubtree,
    onToggleLock,
    onReturnToLockedUrl,
    onCloseSubtree,
    onToggleStatus,
    lockDrifted,
    accent,
    onPickColor,
    expanded,
    onToggleExpand,
    knownLabels,
    onPatchNode,
    onRefreshJira,
    onConfigureJira,
    onNavigate,
  } = props;

  const rowRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(node.customTitle ?? node.title);
  const [hovered, setHovered] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteRef = useRef<HTMLDivElement>(null);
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

  /**
   * The palette is a popover: a click anywhere else or an Escape must close it.
   *
   * It is rendered inside the row, so the row's own click handler would reopen
   * it immediately; the listener runs on `mousedown`, before the row sees the
   * click, and ignores clicks inside the popover itself.
   */
  useEffect(() => {
    if (!paletteOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!paletteRef.current?.contains(event.target as Node)) setPaletteOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPaletteOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [paletteOpen]);

  // Three states, not two: `saved` is a bookmark with no tab, `discarded` is a
  // tab the browser unloaded to save memory but still shows in the strip.
  const saved = node.type === 'tab' && node.tabState === 'saved';
  const discarded = node.type === 'tab' && node.tabState === 'discarded';
  const closed = node.type === 'tab' && node.tabState !== 'active';
  const accentPaint = accentStyle(accent);
  const note = node.inlineNote ?? '';

  const classes = [
    'tree-row',
    accentPaint.color ? 'has-accent' : '',
    accent?.inherited ? 'has-inherited-accent' : '',
    isSelected ? 'is-selected' : '',
    isActiveTab ? 'is-active-tab' : '',
    dragging ? 'is-dragging' : '',
    saved ? 'is-saved' : '',
    discarded ? 'is-discarded' : '',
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
    <div className={`tree-row-wrap${expanded ? ' is-expanded' : ''}`}>
      <div
        ref={rowRef}
        className={classes}
        style={{ paddingLeft: 4 + depth * 14 + (accentPaint.color ? 6 : 0) }}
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
          // The arrow keys follow the ARIA tree pattern: up/down walk the visible
          // rows, left/right collapse, expand or step to the parent.
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            onNavigate(node, 'prev');
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            onNavigate(node, 'next');
          }
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            onNavigate(node, 'expand');
          }
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            onNavigate(node, 'collapse');
          }
          if (event.key === ' ') {
            event.preventDefault();
            onToggleExpand(node);
          }
        }}
        data-node-id={node.id}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? !isCollapsed : undefined}
        tabIndex={0}
      >
        {/*
          The stripe is the colour control: it always shows the resolved hue and
          a click opens the palette. An uncoloured row only reveals it on hover,
          so the tree does not look dotted with empty handles.
        */}
        <button
          type="button"
          className={`row-accent${accentPaint.color ? ' has-color' : ''}${
            accent?.inherited ? ' is-inherited' : ''
          }`}
          style={accentPaint.color ? { background: accentPaint.color, opacity: accentPaint.opacity } : undefined}
          title={t('tree.accent')}
          aria-label={t('tree.accent')}
          aria-haspopup="menu"
          aria-expanded={paletteOpen}
          onClick={(event) => {
            event.stopPropagation();
            setPaletteOpen((open) => !open);
          }}
        />

        {/*
          Status is the one property that changes what a row means, so it gets a
          dot next to the accent stripe instead of a pill lost among the actions.
          Clicking cycles through the four states: the row is where the work is
          picked up, and opening the properties card to set it was a detour.
        */}
        <button
          type="button"
          className={`row-status${node.status ? ` row-status--${node.status}` : ''}`}
          title={node.status ? t(`status.${node.status}`) : t('tree.setStatus')}
          aria-label={node.status ? t(`status.${node.status}`) : t('tree.setStatus')}
          onClick={(event) => {
            event.stopPropagation();
            const index = node.status ? STATUS_ORDER.indexOf(node.status) : -1;
            onToggleStatus(node, STATUS_ORDER[index + 1]);
          }}
        />

        <button
          type="button"
          className={`row-caret${hasChildren ? '' : ' row-caret--empty'}`}
          onClick={(event) => {
            event.stopPropagation();
            if (hasChildren) onToggle();
          }}
          aria-label={isCollapsed ? t('common.expand') : t('common.collapse')}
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
        {node.type === 'tab' && <Favicon node={node} isActive={!closed} />}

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

        {node.type === 'tab' && lockDrifted && (
          <button
            type="button"
            className="row-drift"
            title={t('tree.returnTo', { url: node.url ?? '' })}
            onClick={(event) => {
              event.stopPropagation();
              onReturnToLockedUrl(node);
            }}
          >
            {t('tree.returnLabel')}
          </button>
        )}

        {node.jira?.lastError && (
          <span className="row-jira-error" title={node.jira.lastError}>
            Jira
          </span>
        )}
        {node.jiraIssue?.stale && (
          <span className="row-jira-error" title={t('tree.jiraStale')}>
            {t('tree.jiraStale')}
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
          <div
            ref={paletteRef}
            className="row-palette"
            role="menu"
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {ACCENT_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                role="menuitem"
                className={`row-palette__swatch${accent?.own === key ? ' is-on' : ''}`}
                style={{ background: ACCENT_COLORS[key] }}
                title={accentLabel(key)}
                aria-label={accentLabel(key)}
                onClick={() => {
                  onPickColor(node, key);
                  setPaletteOpen(false);
                }}
              />
            ))}
            <button
              type="button"
              className="row-palette__clear"
              title={t('tree.paletteClear')}
              onClick={() => {
                onPickColor(node, undefined);
                setPaletteOpen(false);
              }}
            >
              <Icon name="close" size={10} />
            </button>
          </div>
        )}

        {/*
          Permanent indicators stay in the flow and never move. The action
          buttons live in an absolutely positioned overlay above them: as flex
          children they used to squeeze `.row-title`, so waving the pointer down
          the tree made every title with a date or a note collapse to an ellipsis.
        */}
        {note.trim() && (
          <span className="row-pill" title={note.trim()}>
            {node.type === 'doc' ? '' : '\u{1F4AC}'} {note.trim()}
          </span>
        )}
        {node.dueDate && (
          <span
            className={`row-pill row-pill--due${
              node.dueDate < todayIso() && node.status !== 'done' ? ' is-overdue' : ''
            }`}
            title={t('tree.due', { date: formatIsoDate(node.dueDate) })}
          >
            {formatIsoDayMonth(node.dueDate)}
          </span>
        )}
        {node.labels?.length ? (
          <span className="row-pill" title={node.labels.join(', ')}>
            {node.labels[0]}
            {node.labels.length > 1 ? ` +${node.labels.length - 1}` : ''}
          </span>
        ) : null}
        {/* The status dot lives next to the accent stripe, not here. */}

        <span className="row-actions">
          {(hovered || isSelected) && (
            <>
              {node.type === 'folder' && (
                <button
                  type="button"
                  className="row-action"
                  title={t('tree.openSubtree')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenSubtree(node);
                  }}
                >
                  <Icon name="folder-open" size={12} />
                </button>
              )}
              {node.type === 'folder' && (
                <button
                  type="button"
                  className="row-action"
                  title={node.jira ? t('tree.jiraRefresh') : t('tree.jiraConfigure')}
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
                  title={t('tree.exportZip')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onExportFolder(node);
                  }}
                >
                  <Icon name="download" size={12} />
                </button>
              )}
              {node.type === 'tab' && !saved && (
                <button
                  type="button"
                  className="row-action"
                  title={t('tree.closeTab')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(node);
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              )}
              {/*
                The folder's own close sits next to the delete: both are about
                the branch as a whole, and the pair reads as one decision.
              */}
              {node.type === 'folder' && (
                <button
                  type="button"
                  className="row-action"
                  title={t('tree.closeSubtree')}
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
                className="row-action row-action--danger"
                title={t('tree.delete')}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(node);
                }}
              >
                <Icon name="trash" size={12} />
              </button>
            </>
          )}
          {/*
            The last two children are fixed, and that is the whole point.
            `.row-actions` is anchored to the right edge, so anything appended at
            the end keeps its position while the hover buttons to its left push
            outwards. Anywhere earlier in the group the pair slid left — 38px
            between idle and hover — and the lock ended up sitting on top of the
            close button. Rightmost is the one slot that never moves.
          */}
          {/*
            The properties toggle is deliberately always visible: it is the only
            way into the card, and hiding it behind a hover made the card look
            unavailable on a touchpad-driven desktop.
          */}
          <button
            type="button"
            className={`row-action${expanded ? ' is-active' : ''}`}
            title={expanded ? t('tree.propsCollapse') : t('tree.props')}
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpand(node);
            }}
          >
            <Icon name="sliders" size={12} />
          </button>
          {node.type === 'tab' && (
            <button
              type="button"
              className={`row-lock${node.lockUrl ? ' is-locked' : ''}${lockDrifted ? ' is-drifted' : ''}`}
              title={
                lockDrifted
                  ? t('tree.lock.drifted')
                  : node.lockUrl
                    ? t('tree.lock.locked')
                    : t('tree.lock.unlocked')
              }
              aria-pressed={node.lockUrl === true}
              aria-label={t('tree.lock.unlocked')}
              onClick={(event) => {
                event.stopPropagation();
                onToggleLock(node);
              }}
            >
              <Icon name={node.lockUrl ? 'lock' : 'unlock'} size={10} />
            </button>
          )}
        </span>
      </div>

      {expanded && (
        <NodePropsDrawer
          node={node}
          knownLabels={knownLabels}
          onPatch={(patch) => onPatchNode(node, patch)}
          onClose={() => onToggleExpand(node)}
        />
      )}
    </div>
  );
}
