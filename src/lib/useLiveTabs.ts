import { INTERNAL_URL } from './urls';
import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { db } from '@/lib/db';
import { subscribeToChanges } from '@/lib/sync-channel';
import { t } from '@/lib/i18n';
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

function toLiveTab(tab: BrowserTab & { id?: number }): LiveTab | null {
  if (tab.id == null) return null;
  /*
   * `||`, not `??`: a restoring or still-loading tab carries `url: ""` next to a
   * real `pendingUrl`. With `??` the Inbox listed it as an untitled blank and the
   * `INTERNAL_URL` filter below still let it through, so it read as a page with
   * no address rather than the page it was actually on.
   */
  const url = tab.url || (tab as { pendingUrl?: string }).pendingUrl || '';
  return {
    id: tab.id,
    windowId: tab.windowId,
    url,
    title: tab.title || url || t('common.untitled'),
    favIconUrl: tab.favIconUrl,
    active: tab.active,
    discarded: tab.discarded,
  };
}

/**
 * Live list of tabs in the window the panel lives in.
 *
 * Two details keep it honest, and both were observed in Firefox rather than
 * guessed. The window is resolved once, when the panel mounts: asking
 * `{ active: true, currentWindow: true }` on every refresh is unreliable at the
 * moment a tab closes, because the closed tab is already gone while the next one
 * is not yet active, so the query can briefly return nothing — or a different
 * window, when the user has two of them. And a closed tab is removed from the
 * local state before any query runs: the browser's own `onRemoved` event is the
 * fastest signal there is, and a debounce that waits for a background timer can
 * be throttled into seconds.
 */
export function useLiveTabs(): { tabs: LiveTab[]; boundTabIds: Set<number>; activeTabId: number | null } {
  const [tabs, setTabs] = useState<LiveTab[]>([]);
  const [boundTabIds, setBoundTabIds] = useState<Set<number>>(new Set());
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  /** The window this panel belongs to; `undefined` until the browser answers. */
  const ownWindowRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      if (ownWindowRef.current == null) {
        const current = await browser.windows.getCurrent().catch(() => null);
        if (current?.id != null) ownWindowRef.current = current.id;
      }
      const windowId = ownWindowRef.current;
      const raw = (await browser.tabs.query(
        windowId != null ? { windowId } : { currentWindow: true },
      )) as (BrowserTab & { id?: number })[];
      /*
       * Only the ids: this runs on every tab event, and `tabId` is the primary
       * key, so `toCollection().primaryKeys()` is an index read rather than a
       * full-table hydrate of rows carrying urls and titles the Inbox never uses.
       *
       * But a binding whose row is gone is not a filed tab: the node was deleted
       * (or the database outlived a crashed delete) while the binding lingered,
       * and the Inbox then hid a tab that exists in no tree until the service
       * worker happened to reboot. A stale binding is ignored here; `reconcile`
       * is the one that removes it.
       */
      const bindingTabIds = await db.bindings.toCollection().primaryKeys();
      const boundIds: number[] = [];
      if (bindingTabIds.length) {
        const nodes = await db.nodes.bulkGet(
          (await db.bindings.toArray()).map((binding) => binding.nodeId),
        );
        const alive = new Set(bindingTabIds.filter((_, index) => nodes[index] != null));
        for (const tabId of bindingTabIds) if (alive.has(tabId)) boundIds.push(tabId);
      }
      if (cancelled) return;
      const list = raw.map(toLiveTab).filter((t): t is LiveTab => t != null);
      // Extension pages and blank tabs are not user content.
      const visible = list.filter((t) => !INTERNAL_URL.test(t.url));
      setTabs(visible);
      setBoundTabIds(new Set(boundIds));
      setActiveTabId(list.find((t) => t.active)?.id ?? null);
    };

    /** Coalesces bursts such as a page load reporting url + title + favicon. */
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 60);
    };

    /** Reacts now: used for removals and for waking up a throttled document. */
    const refreshNow = () => {
      clearTimeout(timer);
      void refresh();
    };

    void refresh();

    const listeners: Array<() => void> = [];
    const track = (event: {
      addListener: (fn: (...args: never[]) => void) => void;
      removeListener: (fn: (...args: never[]) => void) => void;
    }, handler: (...args: never[]) => void) => {
      event.addListener(handler);
      listeners.push(() => event.removeListener(handler));
    };

    // A removal is both the fastest and the most important signal: the row has to
    // leave the Inbox in the same tick the browser closed it.
    const onRemoved = (tabId: number) => {
      setTabs((previous) => previous.filter((tab) => tab.id !== tabId));
      refreshNow();
    };
    track(browser.tabs.onRemoved as never, onRemoved as never);
    track(browser.tabs.onCreated as never, schedule);
    track(browser.tabs.onUpdated as never, schedule);
    track(browser.tabs.onActivated as never, schedule);
    track(browser.tabs.onMoved as never, schedule);
    track(browser.tabs.onAttached as never, schedule);
    track(browser.tabs.onDetached as never, schedule);
    // A tab replaced by a prerendered one keeps the same content under a new id.
    // SAFETY: `tabs.onReplaced` is Chromium-only and optional; Firefox leaves it
    // undefined, which the guard below handles instead of assuming it exists.
    const replaced = browser.tabs as unknown as {
      onReplaced?: {
        addListener: (fn: (added: number, removed: number) => void) => void;
        removeListener: (fn: (added: number, removed: number) => void) => void;
      };
    };
    if (replaced.onReplaced) track(replaced.onReplaced as never, refreshNow as never);

    // SAFETY: `windows.onFocusChanged` exists in both engines' runtime but is
    // absent from the Chromium-flavoured generated types.
    const windowsApi = (browser as unknown as {
      windows?: {
        onFocusChanged?: {
          addListener: (fn: (windowId: number) => void) => void;
          removeListener: (fn: (windowId: number) => void) => void;
        };
      };
    }).windows;
    windowsApi?.onFocusChanged?.addListener(refreshNow);
    if (windowsApi?.onFocusChanged) {
      listeners.push(() => windowsApi.onFocusChanged?.removeListener(refreshNow));
    }

    /*
     * A database change is not browser noise: it means a row was filed, moved or
     * returned, and the panel is the thing that has to show it. Debouncing this
     * shared the 60ms coalescing window meant for `tabs.onUpdated` bursts, which
     * measured as an 80ms lag between the write and the Inbox repainting — the
     * drop looked ignored even though the binding was gone within 2ms.
     */
    const unsubscribe = subscribeToChanges(refreshNow);
    // Firefox restores a sidebar document without giving it focus, and a
    // background document can be throttled to a stop: both are woken here.
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshNow();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', refreshNow);
    window.addEventListener('focus', refreshNow);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      listeners.forEach((off) => off());
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', refreshNow);
      window.removeEventListener('focus', refreshNow);
    };
  }, []);

  return { tabs, boundTabIds, activeTabId };
}
