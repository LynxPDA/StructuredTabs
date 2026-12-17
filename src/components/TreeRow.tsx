import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { Icon } from './Icon';
import { ContextMenu } from './ContextMenu';
import { NodePropsDrawer } from './NodePropsDrawer';
import { TaskBadge } from './Badges';
import { useDropState, dropPositionFor, asDragSource, type DragSource } from '@/lib/dnd';

/**
 * How long a single click waits before it opens a row.
 *
 * It has to be the platform's own double-click window, because that is exactly
 * what it is competing with: a double click cancels the pending open.
 */
const DOUBLE_CLICK_MS = 250;
import { NODE_DRAG_TYPE, type DragPayload } from '@/lib/markdown-insert';
import {
  ACCENT_COLORS,
  ACCENT_KEYS,
  accentLabel,
  accentStyle,
  type AccentKey,
  type NodeAccent,
} from '@/lib/colors';
import { formatIsoDayMonth, formatIsoDate, isOverdue } from '@/lib/dates';
import { rowPaddingLeft } from '@/lib/layout';
import { t } from '@/lib/i18n';
import { STATUS_ORDER, dotColor, type TreeNode } from '@/lib/types';

export interface TreeRowProps {
  node: TreeNode;
  depth: number;
  hasChildren: boolean;
  /** Tab count and aggregated checklist progress for this subtree. */
  totals?: { tabs: number; tasksDone: number; tasksTotal: number };
  isSelected: boolean;
  isActiveTab: boolean;
  isCollapsed: boolean;
  onToggleCollapse: (node: TreeNode) => void;
  /**
   * Selects the row. `additive` is true for Ctrl/Cmd-click, `range` for
   * Shift-click. It fires on the click itself, while `onOpen` is deferred.
   */
  onSelect: (node: TreeNode, modifiers?: { additive?: boolean; range?: boolean }) => void;
  /** Opens the row: navigates to a tab, opens a document, toggles a folder. */
  onOpen: (node: TreeNode) => void;
  onToggleStatus: (node: TreeNode, status: string | undefined) => void;
  onRename: (node: TreeNode, title: string) => void;
  onClose: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
  onExportFolder: (node: TreeNode) => void;
  /** Folders: opens every sleeping tab of the branch, like the close pair. */
  onOpenSubtree: (node: TreeNode) => void;
  onToggleLock: (node: TreeNode) => void;
  /** Closes every open tab in the subtree; folders only. */
  onCloseSubtree: (node: TreeNode) => void;
  /** True when the live tab sits on a different address than the pinned one. */
  /** Resolved accent: own hue or the one inherited from an ancestor. */
  accent?: NodeAccent;
  onPickColor: (node: TreeNode, color: AccentKey | undefined) => void;
  expanded: boolean;
  onToggleExpand: (node: TreeNode) => void;
  /**
   * True for a row that was just created and has not been named yet.
   *
   * A new folder used to appear with a default title and stay that way, so the
   * first thing every user did was double-click it and type over the placeholder.
   * The row now opens its own editor, with the default text selected.
   */
  autoRename?: boolean;
  /** Tells the panel that the pending rename has been handled. */
  onAutoRenameDone?: (nodeId: string) => void;
  /** Labels already used in the workspace, for autocompletion. */
  onPatchNode: (node: TreeNode, patch: Partial<TreeNode>) => void;
  onRefreshJira: (node: TreeNode) => void;
  onConfigureJira: (node: TreeNode) => void;
  /** True while a refresh for this folder is in flight. */
  isJiraSyncing?: boolean;
  /** Arrow-key movement; the panel owns the flattened order it walks. */
  onNavigate: (node: TreeNode, action: 'prev' | 'next' | 'expand' | 'collapse') => void;
  /** Drops the whole selection; Escape in the tree. */
  onClearSelection: () => void;
  /**
   * Rows that travel with this one when it is dragged.
   *
   * Empty for a row outside the selection: dragging an unselected row moves that
   * row alone, which is what makes dragging a row out of a batch predictable.
   */
  dragNodeIds?: readonly string[];
  /** Deletes the whole selection; the panel owns the single confirmation. */
  onDeleteSelected?: () => void;
  /** Detaches an attached folder from its query, with the panel's own question. */
  onDetachJira?: (node: TreeNode) => void;
  /** Copies a tab row's address and reports the outcome through the panel's notice. */
  onCopyLink: (url: string) => void;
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
    onToggleCollapse,
    onSelect,
    onOpen,
    onRename,
    onClose,
    onDelete,
    onExportFolder,
    onOpenSubtree,
    onToggleLock,
    onCloseSubtree,
    onToggleStatus,
    accent,
    onPickColor,
    expanded,
    onToggleExpand,
    autoRename,
    onAutoRenameDone,
    onPatchNode,
    onRefreshJira,
    onConfigureJira,
    isJiraSyncing,
    onNavigate,
    onClearSelection,
    dragNodeIds,
    onDeleteSelected,
    onDetachJira,
    onCopyLink,
  } = props;

  const rowRef = useRef<HTMLDivElement>(null);
  /**
   * The drag handle, separate from the row.
   *
   * Pragmatic DnD sets `draggable="true"` on whatever element it is given, and a
   * native draggable element swallows text selection inside it: pressing and
   * dragging across the title selected nothing at all, and `dblclick` never fired
   * either. Measured on a bare page — 27 characters selected on a plain element, 0
   * the moment it was `draggable`. Handing the library the type icon instead keeps
   * the gesture on a small target and leaves the title ordinary text.
   */
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelOpen = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
  };
  const [draft, setDraft] = useState(node.customTitle ?? node.title);
  const [hovered, setHovered] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number; url: string } | null>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  const accentRef = useRef<HTMLButtonElement>(null);
  const drop = useDropState();
  const isDropTarget = drop.targetId === node.id;
  const canContain = node.type !== 'doc';

  useEffect(
    () => () => {
      cancelOpen();
    },
    [],
  );

  useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    return draggable({
      /*
       * The whole row is the drag source, with no `dragHandle` restriction: a row
       * is grabbed wherever the pointer happens to be, which is how it looked and
       * felt before.
       *
       * The cost is that a native draggable cannot have its own text selected, so
       * dragging across a title starts a drag instead of painting a selection. That
       * is fine while a row is a row, but not while it is being renamed: the input
       * then lives inside a draggable ancestor and the browser refuses to paint a
       * selection over it. `canDrag` does not help — it only stops the library, the
       * attribute is what the browser acts on. Hence the separate effect below.
       */
      element,
      /*
       * A row of the Jira block is not the user's to move: its place is the
       * query's `ORDER BY`, and a drag would be undone by the next refresh. The
       * native `dragstart` below still fires, so the row can be dropped into a
       * note page as a link — only tree dragging is off.
       */
      canDrag: () => !editing && !node.jiraIssue,
      getInitialData: (): DragSource => ({
        kind: 'node',
        nodeId: node.id,
        workspaceId: node.workspaceId,
        ...(dragNodeIds && dragNodeIds.length > 1 ? { nodeIds: [...dragNodeIds] } : {}),
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [dragNodeIds, editing, node.id, node.jiraIssue, node.workspaceId]);

  /**
   * While this row is being renamed it must not be draggable at all.
   *
   * The library writes `draggable="true"` and leaves it there; `canDrag` is only
   * consulted by the library's own listeners, which never see a selection gesture.
   * The browser sees the attribute and turns every press-and-move inside the row
   * into a drag, so the text in the rename input cannot be selected with the mouse.
   * Removing the attribute for as long as the field is open gives the gesture back.
   */
  useEffect(() => {
    const element = rowRef.current;
    if (!element || !editing) return;
    const had = element.getAttribute('draggable');
    element.removeAttribute('draggable');
    return () => {
      if (had !== null) element.setAttribute('draggable', had);
    };
  }, [editing]);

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
      /*
       * Nothing lands on or next to a block row: the question "before or after
       * this issue" has no answer the query would keep, and inside is never right
       * either. Dropping onto the folder works, and there the row goes above the
       * block.
       */
      canDrop: ({ source }) => {
        if (node.jiraIssue) return false;
        const data = asDragSource(source.data);
        /*
         * A tab from the Inbox may land before or after a note as well, which is
         * what `dropPositionFor` already computes with `canContain === false`.
         * Refusing the drop on `doc` rows made "file this tab right above my
         * note" impossible while the drop handler supported it all along.
         */
        if (data.kind === 'inbox') return true;
        return data.nodeId !== node.id;
      },
      getData: ({ input }) => ({
        targetId: node.id,
        position: dropPositionFor(element.getBoundingClientRect(), input.clientY, canContain),
      }),
    });
  }, [node.id, node.jiraIssue, canContain]);

  /**
   * The palette is a popover: a click anywhere else or an Escape must close it.
   *
   * It lives in `document.body`, placed from the accent stripe's rectangle. Inside
   * the row it was clipped by the scrolling tree whenever the last rows of a
   * long list opened it, and the row's own click handler would reopen it.
   */
  const [palettePlace, setPalettePlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!paletteOpen) {
      setPalettePlace(null);
      return;
    }
    const measure = () => {
      const accent = accentRef.current;
      if (!accent) return;
      const box = accent.getBoundingClientRect();
      const size = paletteRef.current?.getBoundingClientRect();
      const width = size?.width ?? 236;
      const height = size?.height ?? 34;
      const margin = 8;
      // Aligned to the stripe; pulled back inside the window on either edge.
      let left = box.left;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - margin - width);
      }
      // Below the row by default, above it when the list ends near the bottom.
      let top = box.bottom + 2;
      if (top + height > window.innerHeight - margin) {
        top = Math.max(margin, box.top - 2 - height);
      }
      setPalettePlace({ left, top });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [paletteOpen]);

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

  /*
   * A freshly created row opens its own editor once.
   *
   * `onAutoRenameDone` is called in the same pass that starts editing, so the flag
   * cannot fire twice: the parent clears it, and a row that the user cancels out
   * of stays cancelled instead of reopening on the next render.
   */
  useEffect(() => {
    if (!autoRename || editing) return;
    setDraft(node.customTitle ?? node.title);
    setEditing(true);
    onAutoRenameDone?.(node.id);
  }, [autoRename, editing, node.customTitle, node.id, node.title, onAutoRenameDone]);

  const commitRename = () => {
    setEditing(false);
    const next = draft.trim();
    // An empty field is a cancel, not a request for a blank title: the row keeps
    // the name it had, which for a new folder is the localised default.
    if (next && next !== (node.customTitle ?? node.title)) onRename(node, next);
  };

  const palette = paletteOpen ? (
    <div
      ref={paletteRef}
      className="row-palette"
      role="menu"
      style={
        palettePlace
          ? { left: palettePlace.left, top: palettePlace.top }
          : // Placed by a layout effect a frame later; hidden until measured.
            { visibility: 'hidden' }
      }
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
  ) : null;

  return (
    <div className={`tree-row-wrap${expanded ? ' is-expanded' : ''}`}>
      <div
        ref={rowRef}
        className={classes}
        style={{ paddingLeft: rowPaddingLeft(depth) }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={(event) => {
          /*
           * Selection happens now, opening waits one double-click interval.
           *
           * A tab row opens a browser tab on a single click, and that takes the
           * focus away from the panel: the rename field a double click had just
           * opened was blurred and unmounted 7ms later — measured as
           * `focusout:row-rename @18`, then `INPUT REMOVED @19`. Waiting lets a
           * double click cancel the open before it happens.
           *
           * The selection is not deferred: highlighting a row is what makes a click
           * feel answered, and a pending open does not disturb it.
           */
          if (event.detail > 1) {
            cancelOpen();
            return;
          }
          /*
           * A modified click selects and nothing else.
           *
           * It used to arm the same open timer as a plain click, so building a
           * selection opened every sleeping tab on the way: Ctrl-click a bookmark
           * and 250ms later the browser switched to it, which also collapsed the
           * folder under the pointer when that was a folder row. Selecting is a
           * different intent from opening and must not inherit the delay.
           */
          const additive = event.ctrlKey || event.metaKey;
          const range = event.shiftKey;
          onSelect(node, { additive, range });
          cancelOpen();
          if (additive || range) return;
          openTimer.current = setTimeout(() => {
            onOpen(node);
          }, DOUBLE_CLICK_MS);
        }}
        onDoubleClick={() => {
          cancelOpen();
          setDraft(node.customTitle ?? node.title);
          setEditing(true);
        }}
        onContextMenu={(event) => {
          /*
           * Only a tab row with a real address gets the custom menu: folders and
           * notes have nothing to copy, and an empty address would put an empty
           * string on the clipboard. During a rename the field keeps the native
           * menu so its own copy and paste still work.
           */
          if (editing || node.type !== 'tab' || !node.url) return;
          if ((event.target as HTMLElement).closest('input')) return;
          event.preventDefault();
          cancelOpen();
          setPaletteOpen(false);
          setMenuAt({ x: event.clientX, y: event.clientY, url: node.url });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            cancelOpen();
            onOpen(node);
          }
          if (event.key === 'F2') {
            setDraft(node.customTitle ?? node.title);
            setEditing(true);
          }
          /*
           * Delete acts on the selection, not on the focused row.
           *
           * A user who selected five rows and pressed Delete removed one of them
           * and kept four, which is the opposite of what the batch bar offered
           * for the same five rows.
           */
          if (event.key === 'Delete') {
            if (dragNodeIds && dragNodeIds.length > 1) onDeleteSelected?.();
            else onDelete(node);
          }
          if (event.key === 'Escape') onClearSelection();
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
          ref={accentRef}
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
          /*
           * A synced issue takes its colour from Jira's own status category, so
           * 260 workflow columns need no table of ours; the four local states
           * cover everything else. It is an indicator, not a control: the dot
           * stays on screen because the colour is the point, but the click that
           * used to cycle the status is dropped.
           *
           * Nothing is inferred from the status name: the dot shows exactly what
           * the board shows, and a workflow whose "On Hold" means parked keeps its
           * grey instead of being repainted by a guess of ours.
           */
          className={`row-status${
            node.jiraIssue
              ? ` row-status--jira-${dotColor(node)}`
              : node.status
                ? ` row-status--${node.status}`
                : ''
          }${node.jiraIssue ? ' is-locked' : ''}`}
          title={
            node.jiraIssue?.remoteStatusName
              ? t('props.statusFromJira', { status: node.jiraIssue.remoteStatusName })
              : node.status
                ? t(`status.${node.status}`)
                : t('tree.setStatus')
          }
          aria-label={
            node.jiraIssue?.remoteStatusName
              ? t('props.statusFromJira', { status: node.jiraIssue.remoteStatusName })
              : node.status
                ? t(`status.${node.status}`)
                : t('tree.setStatus')
          }
          aria-disabled={node.jiraIssue ? true : undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (node.jiraIssue) return;
            const index = node.status ? STATUS_ORDER.indexOf(node.status) : -1;
            onToggleStatus(node, STATUS_ORDER[index + 1]);
          }}
        />

        <button
          type="button"
          className={`row-caret${hasChildren ? '' : ' row-caret--empty'}`}
          onClick={(event) => {
            event.stopPropagation();
            if (hasChildren) onToggleCollapse(node);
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
            /* Selected on mount so the placeholder name is replaced, not edited.
               For a row created a moment ago the whole title is a placeholder. */
            onFocus={(event) => event.currentTarget.select()}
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
          <span
            className="row-title"
            /*
             * `draggable` is turned off on the title only. The row keeps its own
             * `draggable="true"` so a drag can start anywhere on it, which is the
             * gesture people expect; the title opts out so a double click is
             * delivered as a click rather than being eaten as the start of a drag.
             */
            draggable={false}
            title={node.url ?? node.title}
          >
            {node.customTitle ?? node.title}
          </span>
        )}

        {node.jira?.lastError && (
          <span className="row-jira-error" title={node.jira.lastError}>
            Jira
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
              isOverdue(node) ? ' is-overdue' : ''
            }`}
            title={t('tree.due', { date: formatIsoDate(node.dueDate) })}
          >
            {formatIsoDayMonth(node.dueDate)}
          </span>
        )}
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
              {/*
                Two buttons once a query is attached, one before.

                They used to be the same button: attaching a query turned the
                `link` icon into a `refresh` and there was no way back into the
                settings, so a typo in the JQL could not be corrected at all.
              */}
              {node.type === 'folder' && node.jira && (
                <button
                  type="button"
                  className="row-action"
                  title={t('tree.jiraRefresh')}
                  disabled={isJiraSyncing}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRefreshJira(node);
                  }}
                >
                  <Icon
                    name="refresh"
                    size={12}
                    className={isJiraSyncing ? 'is-spinning' : undefined}
                  />
                </button>
              )}
              {node.type === 'folder' && (
                <button
                  type="button"
                  className="row-action"
                  title={node.jira ? t('tree.jiraSettings') : t('tree.jiraConfigure')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onConfigureJira(node);
                  }}
                >
                  {/*
                    Never `sliders` here, and never `refresh`: the row already has
                    a permanent properties button with the first glyph and, once a
                    query is attached, an update button with the second. An attached
                    folder shows `more-vert` — three dots read as "more settings for
                    this folder", while a gear on a tree row reads as settings for the
                    whole panel, which lives in the toolbar.
                  */}
                  <Icon name={node.jira ? 'more-vert' : 'link'} size={12} />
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
              {/*
                No bin on a block row: deleting it would be undone by the next
                refresh, which makes the button a lie. Taking an issue out of the
                list is done by changing the query.
              */}
              {!node.jiraIssue && (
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
              )}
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
          {/*
            The lock is not offered on a block row because it cannot be released:
            the row is the query's, and every refresh pins it again. A control
            that only ever turns one way is worse than no control.
          */}
          {node.type === 'tab' && !node.jiraIssue && (
            <button
              type="button"
              className={`row-lock${node.lockUrl ? ' is-locked' : ''}`}
              title={node.lockUrl ? t('tree.lock.locked') : t('tree.lock.unlocked')}
              aria-pressed={node.lockUrl === true}
              aria-label={node.lockUrl ? t('tree.lock.locked') : t('tree.lock.unlocked')}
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
          onPatch={(patch) => onPatchNode(node, patch)}
          onClose={() => onToggleExpand(node)}
          onConfigureJira={onConfigureJira}
          onRefreshJira={onRefreshJira}
          onDetachJira={onDetachJira}
          jiraSyncing={isJiraSyncing}
        />
      )}

      {/* In `document.body`: the scrolling tree clipped a palette opened on a row
          near its lower edge. */}
      {palette && createPortal(palette, document.body)}

      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          items={[
            {
              id: 'copy-link',
              label: t('common.copyLink'),
              icon: 'copy',
              onSelect: () => onCopyLink(menuAt.url),
            },
          ]}
          onClose={() => setMenuAt(null)}
        />
      )}
    </div>
  );
}
