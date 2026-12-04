import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { db } from '@/lib/db';
import { subscribeToChanges } from '@/lib/sync-channel';
import type { BrowserTab } from '@/lib/actions';

export interface LiveTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
  favIconUrl?: string;
  active: boolean;
  discarded?: boolean;
}

/**
 * Pages that belong to the browser or to this extension itself. They are never
 * useful in the Inbox: the sidebar document would list the sidebar, and a blank
 * tab is not something a user files into a workspace.
 */
const INTERNAL_URL = /^(?:chrome|moz|safari-web)-extension:\/\/|^(?:about|chrome|devtools|edge):/i;

function toLiveTab(tab: BrowserTab & { id?: number }): LiveTab | null {
  if (tab.id == null) return null;
  return {
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url ?? '',
    title: tab.title || tab.url || 'Без названия',
    favIconUrl: tab.favIconUrl,
    active: tab.active,
    discarded: tab.discarded,
  };
}

/**
 * Live list of tabs in the current window. Extension pages can subscribe to the
 * tabs API directly, so the panel stays in sync without polling.
 */
export function useLiveTabs(): { tabs: LiveTab[]; boundTabIds: Set<number>; activeTabId: number | null } {
  const [tabs, setTabs] = useState<LiveTab[]>([]);
  const [boundTabIds, setBoundTabIds] = useState<Set<number>>(new Set());
  const [activeTabId, setActiveTabId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      const [current] = await browser.tabs.query({ active: true, currentWindow: true });
      const windowId = current?.windowId;
      const raw = (await browser.tabs.query(
        windowId != null ? { windowId } : { currentWindow: true },
      )) as (BrowserTab & { id?: number })[];
      const bindings = await db.bindings.toArray();
      if (cancelled) return;
      const list = raw.map(toLiveTab).filter((t): t is LiveTab => t != null);
      const windowScoped = windowId != null ? list.filter((t) => t.windowId === windowId) : list;
      // Extension pages and blank tabs are not user content.
      const visible = windowScoped.filter((t) => !INTERNAL_URL.test(t.url));
      setTabs(visible);
      setBoundTabIds(new Set(bindings.map((b) => b.tabId)));
      setActiveTabId(current?.id ?? null);
    };

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 60);
    };

    void refresh();

    const listeners: Array<() => void> = [];
    const track = (event: { addListener: (fn: () => void) => void; removeListener: (fn: () => void) => void }) => {
      event.addListener(schedule);
      listeners.push(() => event.removeListener(schedule));
    };
    track(browser.tabs.onCreated as never);
    track(browser.tabs.onRemoved as never);
    track(browser.tabs.onUpdated as never);
    track(browser.tabs.onActivated as never);
    track(browser.tabs.onMoved as never);
    track(browser.tabs.onAttached as never);
    track(browser.tabs.onDetached as never);

    const unsubscribe = subscribeToChanges(schedule);
    const onFocus = () => schedule();
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      listeners.forEach((off) => off());
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return { tabs, boundTabIds, activeTabId };
}
