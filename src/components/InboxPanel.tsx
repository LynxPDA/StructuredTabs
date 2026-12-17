import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { browser } from 'wxt/browser';
import { Icon } from './Icon';
import { ContextMenu } from './ContextMenu';
import { asDragSource, type DragSource } from '@/lib/dnd';
import { t } from '@/lib/i18n';
import { applySelection, type SelectionState } from '@/lib/useData';
import type { LiveTab } from '@/lib/useLiveTabs';
import type { RevealRequest } from '@/lib/locate';

export interface InboxPanelProps {
  tabs: LiveTab[];
  boundTabIds: Set<number>;
  activeTabId: number | null;
  open: boolean;
  /**
   * Whether a plain click switches to the browser tab.
   *
   * Off makes the row select-only: filing a batch of tabs should not pull the
   * user through every page they click on. Modified clicks never activate.
   */
  clickActivates: boolean;
  onToggleOpen: () => void;
  /** Called with every dragged row when rows are dropped here to leave the tree. */
  onSendToInbox: (nodeIds: readonly string[]) => void;
  /** A one-shot request to scroll to and focus one Inbox row. */
  revealRequest: RevealRequest | null;
  onRevealDone: (token: number) => void;
  /** Copies an Inbox row's address and reports the outcome through the panel's notice. */
  onCopyLink: (url: string) => void;
}

/** An empty selection; a fresh set is created so callers never share one. */
const NO_SELECTION: SelectionState = { ids: new Set(), anchor: null };

/**
 * Drops ids that no longer describe a row on screen.
 *
 * The Inbox is live: tabs close, and a dragged one leaves for the tree. A stale
 * id would make Shift-click measure its range across rows that are not there.
 */
function pruneSelection(current: SelectionState, order: readonly string[]): SelectionState {
  if (current.ids.size === 0) return current;
  const alive = new Set(order);
  const ids = new Set([...current.ids].filter((id) => alive.has(id)));
  if (ids.size === current.ids.size) return current;
  return { ids, anchor: current.anchor && alive.has(current.anchor) ? current.anchor : null };
}

/** The tabs a grabbed row carries, in Inbox order; empty for a lone row. */
function travelsWith(selection: SelectionState, order: readonly string[]): number[] | undefined {
  if (selection.ids.size <= 1) return undefined;
  return order.filter((id) => selection.ids.has(id)).map(Number);
}

interface InboxRowProps {
  tab: LiveTab;
  isActive: boolean;
  isSelected: boolean;
  /** Tab ids that travel with this row when it is dragged. */
  dragTabIds?: readonly number[];
  clickActivates: boolean;
  onSelect: (tab: LiveTab, modifiers?: { additive?: boolean; range?: boolean }) => void;
  onActivate: (tab: LiveTab) => void;
  onCopyLink: (url: string) => void;
}

function InboxRow({
  tab,
  isActive,
  isSelected,
  dragTabIds,
  clickActivates,
  onSelect,
  onActivate,
  onCopyLink,
}: InboxRowProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const [failed, setFailed] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number; url: string } | null>(null);

  // A tab that first showed a placeholder and later a real icon must not stay
  // stuck on the globe it fell back to.
  useEffect(() => setFailed(false), [tab.favIconUrl]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return draggable({
      element,
      getInitialData: (): DragSource => ({
        kind: 'inbox',
        tabId: tab.id,
        title: tab.title,
        url: tab.url,
        ...(dragTabIds && dragTabIds.length > 1 ? { tabIds: [...dragTabIds] } : {}),
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [dragTabIds, tab.id, tab.title, tab.url]);

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`inbox-row${isActive ? ' is-active' : ''}${
          isSelected ? ' is-selected' : ''
        }${dragging ? ' is-dragging' : ''}`}
        aria-pressed={isSelected}
        data-tab-id={tab.id}
        onClick={(event) => {
          /*
           * A modified click only paints the selection. It must not activate the
           * tab: picking five tabs to file would otherwise drag the user through
           * five pages, and the panel is a list to choose from, not a switcher.
           */
          if (event.ctrlKey || event.metaKey || event.shiftKey) {
            onSelect(tab, { additive: event.ctrlKey || event.metaKey, range: event.shiftKey });
            return;
          }
          onSelect(tab);
          if (clickActivates) onActivate(tab);
        }}
        onContextMenu={(event) => {
          // A right click is about the address, not about selection or activation.
          if (!tab.url) return;
          event.preventDefault();
          setMenuAt({ x: event.clientX, y: event.clientY, url: tab.url });
        }}
        title={tab.url}
      >
        {tab.favIconUrl && !failed ? (
          <img
            src={tab.favIconUrl}
            alt=""
            width={13}
            height={13}
            className="row-favicon"
            onError={() => setFailed(true)}
          />
        ) : (
          <Icon name="globe" size={11} className="row-favicon--missing" />
        )}
        <span className="inbox-row__title">{tab.title}</span>
      </button>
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
    </>
  );
}

/**
 * Live browser tabs that are not yet part of any workspace structure.
 * Dragging a row out of here files it into the tree.
 */
export function InboxPanel({
  tabs,
  boundTabIds,
  activeTabId,
  open,
  clickActivates,
  onToggleOpen,
  onSendToInbox,
  revealRequest,
  onRevealDone,
  onCopyLink,
}: InboxPanelProps) {
  const unbound = useMemo(
    () => tabs.filter((tab) => !boundTabIds.has(tab.id)),
    [tabs, boundTabIds],
  );

  const [selection, setSelection] = useState<SelectionState>(NO_SELECTION);
  const order = useMemo(() => unbound.map((tab) => String(tab.id)), [unbound]);

  useEffect(() => {
    setSelection((current) => pruneSelection(current, order));
  }, [order]);

  const travelling = useMemo(() => travelsWith(selection, order), [selection, order]);

  // Escape drops the selection, the way it does in the tree.
  useEffect(() => {
    if (selection.ids.size === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setSelection(NO_SELECTION);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection.ids.size]);

  const handleSelect = useCallback(
    (tab: LiveTab, modifiers?: { additive?: boolean; range?: boolean }) => {
      setSelection((current) => applySelection(current, String(tab.id), order, modifiers));
    },
    [order],
  );

  const activate = useCallback(async (tab: LiveTab) => {
    /*
     * Focusing the window as well as the tab: a tab in a background window was
     * switched to and stayed invisible behind the panel, which read as a click
     * that did nothing.
     */
    try {
      const updated = await browser.tabs.update(tab.id, { active: true });
      const windowId = updated?.windowId ?? tab.windowId;
      if (windowId != null) await browser.windows.update(windowId, { focused: true });
    } catch {
      // The tab already closed; the live list drops it on the next event.
    }
  }, []);

  const dropRef = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  // Nodes are the only thing accepted here: an Inbox row dropped on the Inbox
  // is already where it belongs.
  const [accepts, setAccepts] = useState(false);

  useEffect(() => {
    const element = dropRef.current;
    if (!element) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => asDragSource(source.data).kind === 'node',
      getData: () => ({ inboxTarget: true }),
      onDragEnter: ({ source }) => {
        const kind = asDragSource(source.data).kind;
        setAccepts(kind === 'node');
        setOver(kind === 'node');
      },
      onDragLeave: () => {
        setOver(false);
        setAccepts(false);
      },
      onDrop: ({ source }) => {
        setOver(false);
        setAccepts(false);
        const data = asDragSource(source.data);
        if (data.kind !== 'node') return;
        /*
         * A row dragged out of a multi-row selection carries all of them. The
         * panel used to pass only `nodeId`, so the rest of the selection stayed
         * in the tree while the one row under the cursor left.
         */
        const ids = data.nodeIds?.length ? data.nodeIds : [data.nodeId];
        onSendToInbox(ids);
      },
    });
  }, [onSendToInbox]);

  useEffect(() => {
    if (!revealRequest || revealRequest.kind !== 'inbox') return;
    const row = dropRef.current?.querySelector<HTMLElement>(
      `.inbox-row[data-tab-id="${revealRequest.tabId}"]`,
    );
    if (!row) return;
    const id = String(revealRequest.tabId);
    setSelection({ ids: new Set([id]), anchor: id });
    row.scrollIntoView({ block: 'nearest' });
    row.focus();
    onRevealDone(revealRequest.token);
  }, [onRevealDone, open, revealRequest, unbound]);

  return (
    <section
      ref={dropRef}
      className={`inbox${over ? ' is-drop-target' : ''}${accepts ? ' is-drop-ready' : ''}`}
    >
      <button type="button" className="inbox__header" onClick={onToggleOpen}>
        <Icon
          name="chevron"
          size={11}
          className={`inbox__caret${open ? ' is-open' : ''}`}
        />
        <Icon name="inbox" size={13} />
        <span className="inbox__label">{t('inbox.title')}</span>
        <span className="row-count">{unbound.length}</span>
      </button>

      {over && <div className="inbox__hint">{t('inbox.dropHint')}</div>}

      {open && (
        <div className="inbox__list">
          {unbound.length === 0 ? (
            <div className="inbox__empty">{t('inbox.empty')}</div>
          ) : (
            unbound.map((tab) => (
              <InboxRow
                key={tab.id}
                tab={tab}
                isActive={tab.id === activeTabId}
                isSelected={selection.ids.has(String(tab.id))}
                dragTabIds={selection.ids.has(String(tab.id)) ? travelling : undefined}
                clickActivates={clickActivates}
                onSelect={handleSelect}
                onActivate={activate}
                onCopyLink={onCopyLink}
              />
            ))
          )}
        </div>
      )}
    </section>
  );
}
