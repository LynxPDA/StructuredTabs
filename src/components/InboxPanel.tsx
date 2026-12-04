import { useEffect, useMemo, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { browser } from 'wxt/browser';
import { Icon } from './Icon';
import { asDragSource, type DragSource } from '@/lib/dnd';
import type { LiveTab } from '@/lib/useLiveTabs';

export interface InboxPanelProps {
  tabs: LiveTab[];
  boundTabIds: Set<number>;
  activeTabId: number | null;
  open: boolean;
  onToggleOpen: () => void;
  /** Called when a tree node is dropped here to leave the structure. */
  onSendToInbox: (nodeId: string) => void;
}

function InboxRow({ tab, isActive }: { tab: LiveTab; isActive: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const [failed, setFailed] = useState(false);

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
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [tab.id, tab.title, tab.url]);

  return (
    <button
      ref={ref}
      type="button"
      className={`inbox-row${isActive ? ' is-active' : ''}${dragging ? ' is-dragging' : ''}`}
      onClick={() => void browser.tabs.update(tab.id, { active: true })}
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
        <Icon name="external" size={11} className="row-favicon--missing" />
      )}
      <span className="inbox-row__title">{tab.title}</span>
    </button>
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
  onToggleOpen,
  onSendToInbox,
}: InboxPanelProps) {
  const unbound = useMemo(
    () => tabs.filter((tab) => !boundTabIds.has(tab.id)),
    [tabs, boundTabIds],
  );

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
        onSendToInbox(data.nodeId);
      },
    });
  }, [onSendToInbox]);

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
        <span className="inbox__label">Нераспределённые</span>
        <span className="row-count">{unbound.length}</span>
      </button>

      {over && <div className="inbox__hint">Отпустите, чтобы убрать из структуры</div>}

      {open && (
        <div className="inbox__list">
          {unbound.length === 0 ? (
            <div className="inbox__empty">Все открытые вкладки разложены по структуре.</div>
          ) : (
            unbound.map((tab) => (
              <InboxRow key={tab.id} tab={tab} isActive={tab.id === activeTabId} />
            ))
          )}
        </div>
      )}
    </section>
  );
}
