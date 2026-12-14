import { browser } from 'wxt/browser';
import {
  db,
  ensureInitialData,
  getSettings,
  orderForManualAppend,
  saveSettings,
  uid,
} from './db';
import { bindTab, dropUnpinnedNode, hasUserMetadata, isFirefox } from './actions';
import { isEditorUrl } from './urls';
import { sessionsTabValues, sidePanel, sidebarAction, toolbarAction, webNavigationApi } from './browser-api';
import type { NewTabPlacement, TreeNode } from './types';
import { broadcastChange } from './sync-channel';

const NODE_KEY = 'structuredNodeId';

function normalizeUrl(url?: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

/** Finds the tree node bound to a browser tab via binding table or Firefox session value. */
async function nodeIdForTab(tabId: number): Promise<string | null> {
  const binding = await db.bindings.get(tabId);
  if (binding) return binding.nodeId;
  const api = sessionsTabValues();
  if (api?.getTabValue) {
    try {
      const value = await api.getTabValue(tabId, NODE_KEY);
      if (typeof value === 'string') {
        const node = await db.nodes.get(value);
        if (node) return node.id;
      }
    } catch {
      /* tab value unavailable */
    }
  }
  return null;
}

interface BrowserTabLike {
  id?: number;
  windowId: number;
  /** Zero-based position in the strip; used to tell duplicate URLs apart. */
  index?: number;
  url?: string;
  /** Populated by Firefox/Chromium while the URL is still resolving. */
  pendingUrl?: string;
  title?: string;
  favIconUrl?: string;
  active: boolean;
  discarded?: boolean;
}

/**
 * Tabs whose `onCreated` fired before a URL was known (`about:blank`, or
 * `pendingUrl` still empty on a slow page). Their node can only be created once
 * `onUpdated` delivers a real URL, so the opener is remembered here.
 *
 * The map is mirrored in `storage.session`: Chromium stops the service worker
 * after about thirty seconds of idleness, and an in-memory map dies with it — the
 * late `onUpdated` then arrives at a fresh worker with nothing to remember.
 */
const pendingCreate = new Map<number, { openerTabId: number }>();
const PENDING_KEY = 'structuredPendingCreate';

/**
 * SAFETY: `storage.session` is MV3-only and absent from the generated types; it
 * is also unavailable in older Chromium, so every access is optional.
 */
interface SessionArea {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

function sessionArea(): SessionArea | undefined {
  // SAFETY: `storage.session` is MV3-only and missing from the generated
  // Chromium-flavoured types, so the namespace is probed rather than assumed.
  const storage = (browser as unknown as { storage?: { session?: SessionArea } }).storage;
  return storage?.session;
}

/**
 * Writes the pending map through to the session area.
 *
 * Returns the write, not a throwaway: the navigation-target handler awaits it
 * before any other await, because the idle worker can be stopped the moment the
 * event handling ends, and a mirror that never committed loses the opener — the
 * exact loss this mirror exists to prevent.
 */
function persistPending(): Promise<void> {
  const area = sessionArea();
  if (!area) return Promise.resolve();
  return area.set({ [PENDING_KEY]: Object.fromEntries(pendingCreate) }).catch(() => undefined);
}

/** Reloads the pending map after a service-worker restart. */
async function loadPending(): Promise<void> {
  const area = sessionArea();
  if (!area) return;
  try {
    const stored = (await area.get(PENDING_KEY))[PENDING_KEY];
    if (!stored || typeof stored !== 'object') return;
    for (const [key, value] of Object.entries(stored as Record<string, { openerTabId?: number }>)) {
      const tabId = Number(key);
      if (!Number.isFinite(tabId)) continue;
      if (typeof value?.openerTabId !== 'number') continue;
      if (!pendingCreate.has(tabId)) pendingCreate.set(tabId, { openerTabId: value.openerTabId });
    }
  } catch {
    /* session storage unavailable */
  }
}

/** Forgets a tab whose pending entry is no longer useful. */
function dropPending(tabId: number): void {
  if (!pendingCreate.delete(tabId)) return;
  persistPending();
}

function isBlankUrl(url: string | undefined): boolean {
  if (!url) return true;
  if (url === 'about:blank' || url === 'about:newtab' || url === 'about:home') return true;
  // Chromium's own new-tab page is a real URL but not user content.
  return /^(?:chrome|edge|brave|vivaldi|opera):\/\/newtab\/?$/i.test(url);
}

/**
 * The address a tab is really on.
 *
 * `||`, not `??`: Chromium reports `url: ""` together with a real `pendingUrl` on
 * a tab a middle click just created. `??` kept the empty string, the tab read as
 * blank and was parked until the next `onUpdated` — and two of those, racing
 * through `await`, produced two rows for one tab.
 */
function tabUrl(tab: BrowserTabLike, fallback?: string): string {
  return tab.url || tab.pendingUrl || fallback || '';
}

/**
 * Tabs whose row is being created right now.
 *
 * The guard has to be synchronous. Chromium fires a second `onUpdated` (title,
 * favicon, status) in the same millisecond, and both reach `attachNewTab` while
 * the first is still awaiting IndexedDB: the table has no binding yet, so the
 * second insert looked legal and left an orphan row with no binding at all.
 */
const attachingTabs = new Set<number>();

/** Resolves the parent node for a tab opened from another tab, per settings. */
async function resolveNewTabParent(
  openerTabId: number,
  placement: NewTabPlacement,
): Promise<{ parent: TreeNode; siblingsAfter: boolean } | null> {
  if (placement === 'inbox') return null;
  const openerNodeId = await nodeIdForTab(openerTabId);
  if (!openerNodeId) return null;
  const openerNode = await db.nodes.get(openerNodeId);
  if (!openerNode) return null;
  if (placement === 'sibling') {
    return { parent: openerNode, siblingsAfter: true };
  }
  return { parent: openerNode, siblingsAfter: false };
}

/** Creates and binds a tree node for a freshly opened browser tab. */
async function attachNewTab(
  tab: BrowserTabLike,
  openerTabId: number,
  placement: NewTabPlacement,
): Promise<boolean> {
  if (tab.id == null) return false;
  if (attachingTabs.has(tab.id)) return true;
  attachingTabs.add(tab.id);
  try {
    return await createAttachedRow(tab, openerTabId, placement);
  } finally {
    attachingTabs.delete(tab.id);
  }
}

/** The body of `attachNewTab`, guarded against a second concurrent call. */
async function createAttachedRow(
  tab: BrowserTabLike,
  openerTabId: number,
  placement: NewTabPlacement,
): Promise<boolean> {
  if (tab.id == null) return false;
  /*
   * A row for this tab may already exist: `openNewTabInTree` reserves it before
   * the browser reports the tab, and a second event can arrive after the first
   * one finished (`attachingTabs` only covers concurrent calls). Creating a
   * second row would leave one of them unbound for good.
   */
  if (await db.bindings.get(tab.id)) return true;
  const url = tabUrl(tab);
  if (isBlankUrl(url)) return false;

  /*
   * A link that points at a page the user already keeps as a bookmark wakes that
   * row instead of adding a second one next to it.
   *
   * `adoptReopenedBookmark` cannot do this on its own: `tabs.onCreated` no longer
   * files from `openerTabId` and the navigation-target event has usually filed the
   * row before the URL is known, so the bookmark check has to run here, where the
   * address is finally available. Skipping it produced a row that never received
   * the binding — the tab belonged to the bookmark — and that row outlived its tab
   * as a grey ghost nobody could explain.
   */
  if (placement !== 'inbox' && (await adoptReopenedBookmark(tab))) return true;

  const target = await resolveNewTabParent(openerTabId, placement);
  if (!target) return false;

  let parentId = target.siblingsAfter ? target.parent.parentId : target.parent.id;
  /*
   * A tab opened from a block row lands in the folder's hand-made zone, not
   * inside the issue. Children of an issue would be the block's rows as far as
   * the refresh is concerned — and the refresh deletes the block's children, so
   * a link the user just opened would vanish on the next update.
   */
  if (target.parent.jiraIssue) parentId = target.parent.parentId;
  const order = await orderForManualAppend(target.parent.workspaceId, parentId);

  const now = Date.now();
  const node: TreeNode = {
    id: uid(),
    workspaceId: target.parent.workspaceId,
    parentId,
    type: 'tab',
    order,
    title: tab.title || (url as string),
    url,
    favIconUrl: tab.favIconUrl,
    collapsed: false,
    tabState: 'active',
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
  };
  await db.nodes.put(node);
  await bindTab(tab.id, node.id, tab as never);
  // A sibling dropped next to a collapsed parent would otherwise stay hidden.
  if (target.siblingsAfter && target.parent.parentId) {
    const grandParent = await db.nodes.get(target.parent.parentId);
    if (grandParent?.collapsed) {
      await db.nodes.update(grandParent.id, { collapsed: false, updatedAt: Date.now() });
    }
  }
  broadcastChange();
  return true;
}

async function setSessionNodeId(tabId: number, nodeId: string): Promise<void> {
  const api = sessionsTabValues();
  try {
    await api?.setTabValue?.(tabId, NODE_KEY, nodeId);
  } catch {
    /* sessions API unavailable */
  }
}

let syncPromise: Promise<void> | null = null;

/**
 * One reconcile pass at a time; passes queue up on this chain.
 *
 * A pass begins by reading the tab list and the bindings once, and the whole
 * matching trusts those snapshots. `createTabSync()`'s init and
 * `runtime.onStartup` fire on the same browser start and both used to start a
 * pass right away; the second kept working from a snapshot taken before the
 * first had written anything — it re-ran the stale sweep over bindings the first
 * had just re-created and re-bound a free tab the first had already claimed,
 * overwriting that binding and leaving the first row `active` with no tab.
 */
let reconcileChain: Promise<void> = Promise.resolve();

/** Starts a reconcile pass once the pass in flight, if any, has finished. */
export function reconcileBindings(): Promise<void> {
  reconcileChain = reconcileChain.then(runReconcilePass, runReconcilePass);
  return reconcileChain;
}

/**
 * True once the boot pass has finished.
 *
 * A module-level flag, not a local of `createTabSync`. `onRemoved` used to pass its
 * own captured copy into the queued task, so a tab closed during boot was still
 * skipped *after* the wait — the value had been frozen before the boot pass that
 * the task was waiting for.
 */
let ready = false;

/**
 * Tabs whose close event has arrived but not been handled yet.
 *
 * The reconcile pass reads the tab list itself, so a tab that closes between that
 * read and the queued task looks gone to the pass. Without this set the pass would
 * drop the binding as stale and settle nothing: the row of an unpinned tab stayed
 * on screen, and a pinned one was marked closed without running the rule that keeps
 * user work.
 */
const removalsQueued = new Set<number>();

/** Tab ids whose close is already waiting for the boot pass. */
function pendingRemovals(): ReadonlySet<number> {
  return removalsQueued;
}

/** Serialises removals so the first one settles before the next begins. */
let removeQueue: Promise<void> = Promise.resolve();

function enqueueRemove(task: () => Promise<void>): Promise<void> {
  removeQueue = removeQueue.then(task, task);
  return removeQueue;
}

/**
 * Wires the tab lifecycle into IndexedDB. Idempotent: the background entrypoint
 * and tests can call it more than once without stacking duplicate listeners.
 * Returns a promise that resolves once the initial reconcile has finished, so
 * callers can await a consistent state instead of polling.
 */
export function createTabSync(): Promise<void> {
  if (syncPromise) return syncPromise;

  const init = async () => {
    await loadPending();
    await ensureInitialData();
    await reconcileBindings();
    ready = true;
  };

  /*
   * Firefox: clicking the toolbar button toggles the sidebar, and Chromium opens
   * the side panel on the same click through `setPanelBehavior`. Both are wired
   * before the first `await` so a click that arrives during boot is not lost.
   */
  if (isFirefox) {
    const sidebar = sidebarAction();
    toolbarAction()?.onClicked.addListener(() => {
      void sidebar?.toggle?.();
    });
  } else {
    void sidePanel()?.setPanelBehavior({ openPanelOnActionClick: true });
  }

  syncPromise = init();

  /* ---------------- Page opened a link in a new tab ---------------- */
  /*
   * `onCreatedNavigationTarget` — and only it — is the signal that a new tab
   * came from a link on a page.
   *
   * `tab.openerTabId` looks like the same thing and is not: Chrome sets it when
   * another application (a chat client, a mail reader, the terminal) launches a
   * URL in a running browser too, so a link from Telegram was filed as a child
   * of whatever tab happened to be in front — different tools behaved differently
   * for exactly this reason. This event fires for every in-page navigation and is
   * silent for an external launch, which makes the rule a fact instead of a guess.
   */
  const navigation = webNavigationApi();
  navigation?.onCreatedNavigationTarget?.addListener(({ sourceTabId, tabId, url }) => {
    if (tabId == null || sourceTabId == null) return;
    // Parked before any await: `tabs.onCreated` also lands here, and only one of
    // the two may create the row. A park already present wins over this one.
    let mirrored: Promise<void> = Promise.resolve();
    if (!pendingCreate.has(tabId)) {
      pendingCreate.set(tabId, { openerTabId: sourceTabId });
      mirrored = persistPending();
    }
    void (async () => {
      // The mirror commits before anything else may await: an idle worker
      // stopped right after the event would otherwise die with the park kept
      // only in memory.
      await mirrored;
      await syncPromise;
      if (!ready) return;
      const parked = pendingCreate.get(tabId);
      if (!parked) return;
      const opened = (await browser.tabs.get(tabId).catch(() => null)) as BrowserTabLike | null;
      if (!opened) {
        dropPending(tabId);
        return;
      }
      const settings = await getSettings();
      const attached = await attachNewTab(
        opened,
        parked.openerTabId,
        settings.newTabPlacement ?? 'child',
      );
      // A blank tab stays parked: its real address has not arrived yet.
      if (attached || !isBlankUrl(tabUrl(opened, url))) dropPending(tabId);
    })();
  });

  /* ---------------- Tab created ---------------- */
  browser.tabs.onCreated.addListener(async (tab) => {
    await syncPromise;
    if (!ready || tab.id == null) return;

    /*
     * No filing from `openerTabId` here on purpose. The row of a link opened
     * from a page is created by `onCreatedNavigationTarget` above; a tab that
     * arrives with an opener but no such event was launched by another
     * application and belongs to the Inbox, not under someone else's row.
     */
    if (isBlankUrl(tabUrl(tab))) return;
    // A sleeping row already holds this address: wake it instead of leaving a
    // duplicate in the Inbox.
    await adoptReopenedBookmark(tab as BrowserTabLike);
  });

  /* ---------------- Tab removed ---------------- */
  browser.tabs.onRemoved.addListener((tabId) => {
    dropPending(tabId);
    removalsQueued.add(tabId);
    void enqueueRemove(() => handleTabRemoved(tabId));
  });

  /* ---------------- Window removed ---------------- */
  // SAFETY: `windows.onRemoved` is present in both engines' runtime but missing
  // from the Chromium-flavoured generated types; only an optional probe is made.
  const windowsApi = (browser as unknown as {
    windows?: { onRemoved?: { addListener: (fn: (windowId: number) => void) => void } };
  }).windows;
  windowsApi?.onRemoved?.addListener(() => {
    if (ready) broadcastChange();
  });

  /* ---------------- Tab updated ---------------- */
  browser.tabs.onUpdated.addListener(async (tabId, info, tab) => {
    /*
     * Wait for the boot pass rather than dropping the event.
     *
     * Chromium wakes a sleeping service worker *because* of a tab event, so the
     * first event after a wake always arrives while `reconcileBindings` is still
     * running. An early `return` there lost real work: closing an unpinned tab
     * left its row dangling until the next reconcile, and a tab whose URL arrived
     * in that window never got its row at all.
     */
    await syncPromise;
    if (!ready) return;
    const binding = await db.bindings.get(tabId);
    if (!binding) {
      /*
       * A tab whose row is still pending: a link opened from a page (parked by
       * `onCreatedNavigationTarget`) or one that `openNewTabInTree` reserved a
       * moment ago. The park is read and cleared before the first await, so two
       * `onUpdated` events racing through this block cannot both file it.
       */
      const parked = pendingCreate.get(tabId);
      if (parked) {
        const settings = await getSettings();
        const attached = await attachNewTab(
          tab as BrowserTabLike,
          parked.openerTabId,
          settings.newTabPlacement ?? 'child',
        );
        /*
         * Cleared on success too. `attachNewTab` returns true for a tab that was
         * already filed (the reservation from `openNewTabInTree`, or the second
         * of two events), and leaving the park behind would keep the entry in
         * `storage.session` for a tab id the browser may reuse.
         */
        if (attached) {
          dropPending(tabId);
          return;
        }
        if (!isBlankUrl(tabUrl(tab as BrowserTabLike, info.url))) dropPending(tabId);
      }
      // Firefox restores the node id from the session store after a restart.
      const restoredNodeId = await nodeIdForTab(tabId);
      if (restoredNodeId) {
        await bindTab(tabId, restoredNodeId, tab as never);
        return;
      }
      /*
       * Neither a parked opener nor a restored session value: this is an ordinary
       * tab whose real address has just replaced `about:blank`. A bookmark the user
       * opened from the address bar or a new tab lands here, and without this call
       * it stayed in the Inbox next to its own grey row in the tree.
       */
      if (info.url != null && !isBlankUrl(tabUrl(tab as BrowserTabLike, info.url))) {
        await adoptReopenedBookmark(tab as BrowserTabLike);
      }
      return;
    }
    const node = await db.nodes.get(binding.nodeId);
    if (!node) {
      await db.bindings.delete(tabId);
      return;
    }

    const patch: Partial<TreeNode> = { updatedAt: Date.now() };
    /*
     * The address and the icon follow the tab — for a tab row.
     *
     * A `doc` row is the same exception as for the title: its browser tab is this
     * extension's own note page, and a link followed inside a note, a hash or a
     * redirect would otherwise write a foreign address onto the note node. Then a
     * sleeping note row would reopen somebody else's page instead of the note.
     *
     * A pin does not hold the address still: a Mattermost tab pinned on one channel
     * kept claiming that channel while the user talked in five others, and the panel
     * offered a red "back" that would have thrown them out of wherever they were. A
     * pin is about the row surviving the tab closing — the address is the tab's. What
     * the pin keeps is the *last* address: `handleTabRemoved` copies it onto the row
     * so a sleeping bookmark reopens where the user left it.
     */
    if (node.type === 'tab' && info.url != null && info.url !== binding.lastKnownUrl) {
      patch.url = info.url;
    }
    /*
     * The icon is read from the tab, not from `changeInfo`.
     *
     * Firefox documents that `changeInfo` omits `favIconUrl` when a tab *loses* its
     * icon, and in practice it is missing on plenty of updates that do change it:
     * a tab that first loaded an error page and then loaded for real reported no
     * icon at all, so the row kept the globe it was filed with. `tab.favIconUrl` is
     * the state itself rather than a diff, so it cannot lag behind like this.
     */
    const icon = tab.favIconUrl ?? info.favIconUrl;
    if (node.type === 'tab' && icon != null && icon !== node.favIconUrl) {
      patch.favIconUrl = icon;
      // Kept on the node too: a sleeping row cannot ask a tab that no longer
      // exists for its icon, and a live icon URL dies with the previous session.
      patch.lastKnownFavIconUrl = icon;
    }
    /*
     * The title follows the tab — for a tab row.
     *
     * Pinning used to freeze it, which meant a row filed while the page showed an
     * error kept that error as its name for good: the tab had recovered, the tree
     * had not. A pin is about the row surviving its tab closing; what the row is
     * called belongs to the tab. `customTitle` is the one thing that still wins,
     * because that is the user typing a name on purpose.
     *
     * A `doc` row is the exception, and it is a bug to forget it. Its browser tab
     * is this extension's own note page, whose title is the note's name, so copying
     * the tab title back looked harmless — until a page loaded before the note did
     * and the row was renamed to whatever `document.title` happened to be at that
     * moment, which was the extension's own name. The note's name is the user's, and
     * the page reads it; it never writes it back.
     */
    const title = tab.title ?? info.title;
    if (node.type === 'tab' && title != null && title !== node.title && !node.customTitle) {
      patch.title = title;
    }
    /*
     * The sleep state is a tab-row field — the same rule as for the address,
     * the icon and the title just above. The `doc` row's browser tab is this
     * extension's own note page, and it wrote `discarded`/`active` straight
     * onto the note: the field was there, but it lied, and every consumer had
     * to remember which rows it really describes.
     */
    if (node.type === 'tab') {
      if (tab.discarded) patch.tabState = 'discarded';
      else if (node.tabState === 'discarded') patch.tabState = 'active';
    }

    await db.nodes.update(node.id, patch);
    await db.bindings.put({
      ...binding,
      lastKnownUrl: info.url ?? binding.lastKnownUrl,
      lastKnownTitle: info.title ?? binding.lastKnownTitle,
      lastKnownFavIconUrl: tab.favIconUrl ?? binding.lastKnownFavIconUrl,
    });
    broadcastChange();
  });

  /* ---------------- Tab activated ---------------- */
  browser.tabs.onActivated.addListener(async ({ tabId }) => {
    await syncPromise;
    if (!ready) return;
    const binding = await db.bindings.get(tabId);
    const nodeId = binding?.nodeId ?? (await nodeIdForTab(tabId));
    if (nodeId) await db.nodes.update(nodeId, { lastAccessedAt: Date.now() });
    void closeStaleNoteTabs(tabId);
  });

  /* ---------------- Tab moved ---------------- */
  browser.tabs.onMoved.addListener(() => {
    if (ready) broadcastChange();
  });

  /* ---------------- Lifecycle ---------------- */
  browser.runtime.onStartup.addListener(async () => {
    // Let the boot pass that is already running finish first: it was started by
    // the same browser start, and a pass must not start while another one is
    // still trusting its own snapshot of the tab list.
    await syncPromise;
    await ensureInitialData();
    await reconcileBindings();
  });

  browser.runtime.onInstalled.addListener(async () => {
    await ensureInitialData();
  });

  /*
   * `onCommand` carries the active tab in Firefox 127+ and Chromium 116+.
   *
   * `sidePanel.open()` is rejected unless it is called in response to a user
   * gesture, and an `await` before it spends that gesture: asking for the current
   * window first made the shortcut fail with "may only be called in response to a
   * user gesture". The window id from the argument needs no round trip at all.
   */
  browser.commands?.onCommand.addListener((command, tab) => {
    if (command !== 'toggle-panel') return;
    if (isFirefox) {
      void sidebarAction()?.toggle?.();
      return;
    }
    const windowId = (tab as { windowId?: number } | undefined)?.windowId;
    const panel = sidePanel();
    if (windowId != null) {
      void panel?.open({ windowId });
      return;
    }
    // Older engines omit the argument; one round trip is still better than nothing.
    void browser.windows
      .getCurrent()
      .then((window) => (window?.id != null ? panel?.open({ windowId: window.id }) : undefined))
      .catch(() => undefined);
  });

  return syncPromise;
}

/**
 * Handles one closed tab: unbind it, then decide what the row becomes.
 *
 * Two rules matter here and both were learned the hard way. A node that is not a
 * live tab — a note whose editor page was open, a folder the user dragged out —
 * loses its binding and nothing else; the row and its `.md` body belong to the
 * tree, not to the browser. And an unpinned row is dropped only when it holds
 * nothing of the user's: a tab with a title, dates, labels or a note is work,
 * and closing a window must not take it away.
 */
async function handleTabRemoved(tabId: number): Promise<void> {
  await syncPromise;
  removalsQueued.delete(tabId);
  if (!ready) return;

  const binding = await db.bindings.get(tabId);
  if (!binding) return;
  await db.bindings.delete(tabId);
  const node = await db.nodes.get(binding.nodeId);
  if (!node) return;

  if (node.type !== 'tab') {
    // The editor page closed: the note is a reading surface, not a live tab.
    broadcastChange();
    return;
  }

  if (hasUserMetadata(node)) {
    /*
     * The row becomes a bookmark of wherever the tab had got to.
     *
     * This is the half of a pin that has to survive: the live tab is gone, so the
     * node has to remember the last address on its own. `lastKnownUrl` is what the
     * browser last reported, and it is the more current of the two — the node's own
     * `url` is written on the same events, but a close can race the final update.
     */
    await db.nodes.update(node.id, {
      tabState: 'saved',
      ...(binding.lastKnownUrl && binding.lastKnownUrl !== node.url
        ? { url: binding.lastKnownUrl }
        : {}),
      updatedAt: Date.now(),
    });
  } else {
    await dropUnpinnedNode(node);
  }
  broadcastChange();
}

/**
 * Closes note pages the user has left.
 *
 * A note page is a reading surface next to the page it is about, not a
 * destination of its own: once another tab is focused, keeping it open only
 * clutters the strip. Only the note tab is closed — the `.md` row in the tree is
 * untouched, and a click reopens the note.
 */
async function closeStaleNoteTabs(activeTabId: number): Promise<void> {
  const all = (await browser.tabs.query({})) as BrowserTabLike[];
  const active = all.find((tab) => tab.id === activeTabId);
  if (!active || isEditorUrl(active.url)) return;
  let closed = 0;
  for (const tab of all) {
    if (tab.id == null || tab.id === activeTabId) continue;
    if (tab.windowId !== active.windowId) continue;
    if (!isEditorUrl(tab.url)) continue;
    await db.bindings.delete(tab.id);
    try {
      await browser.tabs.remove(tab.id);
    } catch {
      /* already closed */
    }
    closed += 1;
  }
  // Only when something actually closed: this runs on every activation, and a
  // broadcast per click wakes every live query in the panel for no reason.
  if (closed > 0) broadcastChange();
}

/**
 * After a browser restart tab IDs change. All nodes that were "active" without a
 * live binding are matched to open tabs by URL; leftovers become sleeping nodes.
 *
 * Chromium has no `sessions.setTabValue`, so after a restart the URL is the only
 * link back to a row. A pinned row is allowed to have moved on before the
 * restart, so its binding's `lastKnownUrl` is tried as well: without that, a tab
 * that had followed a link inside the pinned site would come back unbound and
 * leave the bookmark grey.
 */
async function runReconcilePass(): Promise<void> {
  const tabs = (await browser.tabs.query({})) as BrowserTabLike[];
  const bindings = await db.bindings.toArray();
  const openByTabId = new Map(
    tabs.filter((t) => t.id != null).map((t) => [t.id as number, t]),
  );

  /*
   * A tab whose removal is already waiting for this very pass is not a tab that
   * disappeared: `handleTabRemoved` will settle it in a moment, and stealing its
   * binding here leaves that task with nothing to act on.
   *
   * This is the whole of the "closed during boot" case. Chromium wakes the worker
   * *because* of the close, so the binding is still on disk when the pass reads it,
   * and a plain stale sweep would delete it and settle nothing — the row stayed on
   * screen until something else refreshed the panel.
   */
  const settling = pendingRemovals();

  // Remember what each node was last seen on before the stale rows are dropped.
  const previousByNodeId = new Map(bindings.map((binding) => [binding.nodeId, binding]));

  /*
   * Drop stale bindings whose tabs no longer exist, in one transaction.
   *
   * The rows are deleted and the matching tree rows put to sleep in bulk: the
   * per-row `get` + `update` version meant two IndexedDB round trips per stale
   * binding, so a browser restart with a full tree took seconds — and this pass
   * runs on every service-worker boot, every time the panel is opened.
   */
  const stale = bindings.filter(
    (binding) => !openByTabId.has(binding.tabId) && !settling.has(binding.tabId),
  );
  if (stale.length) {
    await db.transaction('rw', db.bindings, db.nodes, async () => {
      const staleNodeIds = stale.map((binding) => binding.nodeId);
      const rows = await db.nodes.bulkGet(staleNodeIds);
      const wake: { key: string; changes: Partial<TreeNode> }[] = [];
      for (const node of rows) {
        // Only tab rows sleep: a note whose editor tab went away lost its
        // binding and nothing else — the row was never a live tab to begin with.
        if (!node || node.type !== 'tab' || node.tabState === 'saved') continue;
        wake.push({ key: node.id, changes: { tabState: 'saved', updatedAt: Date.now() } });
      }
      await db.bindings.bulkDelete(stale.map((binding) => binding.tabId));
      await db.nodes.bulkUpdate(wake);
    });
  }

  // Reattach unbound open tabs to previously-active nodes by URL.
  const boundTabIds = new Set(await db.bindings.toCollection().primaryKeys());
  const freeTabs = tabs.filter((t) => t.id != null && !boundTabIds.has(t.id));  // A row with a binding before the restart was a live tab and is reattached
  // here even though the stale-binding pass just marked it `saved`. A sleeping
  // bookmark is not a candidate: its address showing up in the strip is the user
  // opening the bookmark again, which `adoptReopenedBookmark` owns instead.
  const candidates = (await db.nodes.filter((n) => n.type === 'tab').toArray()).filter(
    (node) => previousByNodeId.has(node.id) || (!node.lockUrl && node.tabState !== 'saved'),
  );

  // Duplicate addresses are resolved by the position the tab held before, so two
  // `localhost:3000` rows cannot swap places. Candidates are served in that same
  // order, which is what makes the pairing one-to-one instead of first-come.
  candidates.sort((a, b) => {
    const left = previousByNodeId.get(a.id)?.lastKnownIndex ?? Number.MAX_SAFE_INTEGER;
    const right = previousByNodeId.get(b.id)?.lastKnownIndex ?? Number.MAX_SAFE_INTEGER;
    return left - right;
  });

  for (const node of candidates) {
    const existing = await db.bindings.where('nodeId').equals(node.id).first();
    if (existing) continue;

    const binding = previousByNodeId.get(node.id);
    const ownUrl = normalizeUrl(node.url);
    const lastUrl = normalizeUrl(binding?.lastKnownUrl);
    if (!ownUrl && !lastUrl) continue;

    // No free tabs left, but the remaining rows still have to go to sleep: the
    // loop must not stop just because the matching is over.
    const match = freeTabs.length
      ? pickTabForNode(freeTabs, {
          ownUrl,
          lastUrl,
          lastTitle: binding?.lastKnownTitle,
          lastIndex: binding?.lastKnownIndex,
        })
      : undefined;
    if (match?.id != null) {
      await bindTab(match.id, node.id, match as never);
      await setSessionNodeId(match.id, node.id);
      freeTabs.splice(freeTabs.indexOf(match), 1);
    } else if (node.tabState !== 'saved') {
      await db.nodes.update(node.id, { tabState: 'saved', updatedAt: Date.now() });
    }
  }

  /*
   * Bookmarks the user brought back with the browser itself.
   *
   * The lifecycle adopt only fires while the worker is awake, and a restored
   * tab is often `complete` before a woken service worker has registered its
   * listeners — measured in a real browser, no event ever arrived for it: the
   * bookmark stayed grey while its own page sat unbound in the Inbox. The pass
   * is the only observer left, and it keeps the very same exact picture the
   * lifecycle rule demands.
   */
  await adoptBookmarksInRestoredTabs();

  const settings = await getSettings();
  if (!settings.activeWorkspaceId) {
    const first = await db.workspaces.orderBy('order').first();
    if (first) await saveSettings({ activeWorkspaceId: first.id });
  }
  broadcastChange();
}

interface NodeMatchKeys {
  ownUrl: string;
  lastUrl: string;
  lastTitle?: string;
  lastIndex?: number;
}

/**
 * Chooses the tab that best stands for a node.
 *
 * The stored address wins over the address the tab happened to be on: a pinned
 * row still points where the bookmark points. Among several tabs on the same
 * address the title and the tab's old index decide, which is what keeps two
 * identical URLs from being paired with each other's rows.
 */
function pickTabForNode(tabs: BrowserTabLike[], keys: NodeMatchKeys): BrowserTabLike | undefined {
  const score = (tab: BrowserTabLike): number => {
    const url = normalizeUrl(tabUrl(tab));
    if (!url) return -1;
    let value = 0;
    if (keys.ownUrl && url === keys.ownUrl) value += 100;
    else if (keys.lastUrl && url === keys.lastUrl) value += 80;
    else return -1;
    if (keys.lastTitle && tab.title === keys.lastTitle) value += 10;
    if (keys.lastIndex != null && typeof tab.index === 'number') {
      value -= Math.min(Math.abs(tab.index - keys.lastIndex), 9);
    }
    return value;
  };

  let best: BrowserTabLike | undefined;
  let bestScore = -1;
  for (const tab of tabs) {
    const value = score(tab);
    if (value > bestScore) {
      best = tab;
      bestScore = value;
    }
  }
  return bestScore > 0 ? best : undefined;
}

/**
 * Binds a freshly opened tab to the one sleeping row that already holds it.
 *
 * Only an exact match on a single candidate counts: with two rows on the same
 * address there is no way to tell which one the user meant, and guessing would
 * wake the wrong bookmark. Controlled by `settings.autoBindOnRestore`.
 */
async function adoptReopenedBookmark(tab: BrowserTabLike): Promise<boolean> {
  if (tab.id == null) return false;
  const settings = await getSettings();
  if (settings.autoBindOnRestore === false) return false;
  const url = normalizeUrl(tabUrl(tab));
  if (!url) return false;

  /*
   * Only the node ids: this runs on every tab the browser opens, and hydrating
   * the rows — urls, titles, indices — to build a set of ids is wasted work.
   */
  const boundNodeIds = new Set(await db.bindings.orderBy('nodeId').keys());
  const sleeping = (
    await db.nodes.filter((n) => n.type === 'tab' && n.tabState === 'saved').toArray()
  ).filter((node) => node.lockUrl && !boundNodeIds.has(node.id) && normalizeUrl(node.url) === url);
  if (sleeping.length !== 1) return false;

  const node = sleeping[0] as TreeNode;
  await bindTab(tab.id, node.id, tab as never);
  await setSessionNodeId(tab.id, node.id);
  broadcastChange();
  return true;
}

/**
 * Wakes sleeping bookmarks whose pages are already open in restored tabs.
 *
 * The same exact picture `adoptReopenedBookmark` demands, applied by the boot
 * pass to everything it could not deliver: exactly one sleeping locked row on
 * an address, exactly one still-free tab on that same address. Anything looser
 * — two rows on one address, two tabs, an unlocked row — stays as it was.
 * The same setting governs both paths.
 */
async function adoptBookmarksInRestoredTabs(): Promise<number> {
  const settings = await getSettings();
  if (settings.autoBindOnRestore === false) return 0;
  const boundNodeIds = new Set(await db.bindings.orderBy('nodeId').keys());
  const rows = new Map(
    [...(await uniqueSavedRowsByUrl()).entries()].filter(
      ([, node]) => node.lockUrl && !boundNodeIds.has(node.id),
    ),
  );
  if (rows.size === 0) return 0;

  // Only the tabs still free after the candidates loop, counted per address:
  // a second free tab on the same address makes the pairing a guess.
  const boundTabIds = new Set(await db.bindings.toCollection().primaryKeys());
  const tabs = (await browser.tabs.query({})) as BrowserTabLike[];
  const byUrl = new Map<string, { tab: BrowserTabLike; count: number }>();
  for (const tab of tabs) {
    if (tab.id == null || boundTabIds.has(tab.id)) continue;
    const key = normalizeUrl(tabUrl(tab));
    if (!key || isBlankUrl(key)) continue;
    const seen = byUrl.get(key);
    if (seen) seen.count += 1;
    else byUrl.set(key, { tab, count: 1 });
  }

  let adopted = 0;
  for (const [key, node] of rows) {
    const seen = byUrl.get(key);
    if (!seen || seen.count !== 1) continue;
    await bindTab(seen.tab.id as number, node.id, seen.tab as never);
    await setSessionNodeId(seen.tab.id as number, node.id);
    adopted += 1;
  }
  return adopted;
}

/**
 * Attaches restored rows to pages that are already open.
 *
 * A restore leaves every tab row `saved`, because no binding survived — the
 * `bindings` table is not part of a backup, since tab ids mean nothing on another
 * machine. That is correct but reads as wrong: when the user restores a backup in
 * a window where those pages are open (importing from another profile, say), the
 * whole tree shows as closed while the tabs sit right there.
 *
 * Only an exact address match on an unbound tab is taken, and only when exactly
 * one row matches: with two rows on the same address there is no way to tell which
 * one the tab belongs to, and guessing would bind the wrong row. `reconcile` owns
 * the ambiguous cases, where it pairs by the tab's previous position.
 */
/** Rows by normalized address, for addresses that exactly one row claims. */
async function uniqueSavedRowsByUrl(): Promise<Map<string, TreeNode>> {
  const sleeping = await db.nodes.filter((node) => node.type === 'tab' && node.tabState === 'saved').toArray();
  const counts = new Map<string, TreeNode[]>();
  for (const node of sleeping) {
    const key = normalizeUrl(node.url);
    if (!key) continue;
    counts.set(key, [...(counts.get(key) ?? []), node]);
  }
  // Two rows on one address cannot be told apart here; `reconcileBindings` pairs
  // those by the position the tab held, which this pass has no information about.
  const unique = new Map<string, TreeNode>();
  for (const [key, nodes] of counts) {
    if (nodes.length === 1) unique.set(key, nodes[0] as TreeNode);
  }
  return unique;
}

/**
 * Attaches restored rows to pages that are already open.
 *
 * A restore leaves every tab row `saved`, because no binding survived — the
 * `bindings` table is not part of a backup, since tab ids mean nothing on another
 * machine. That is correct but reads as wrong: when the user restores a backup in
 * a window where those pages are open (importing from another profile, say), the
 * whole tree shows as closed while the tabs sit right there.
 */
export async function attachRestoredRows(): Promise<number> {
  const candidates = await uniqueSavedRowsByUrl();
  if (candidates.size === 0) return 0;

  const boundTabIds = new Set(await db.bindings.toCollection().primaryKeys());
  const free = (await browser.tabs.query({})).filter(
    (tab) => tab.id != null && !boundTabIds.has(tab.id) && normalizeUrl(tabUrl(tab)) !== '',
  );

  const taken = new Set<string>();
  let attached = 0;
  for (const tab of free) {
    const key = normalizeUrl(tabUrl(tab));
    const node = candidates.get(key);
    if (!node || taken.has(key)) continue;
    taken.add(key);
    await bindTab(tab.id as number, node.id, tab as never);
    await setSessionNodeId(tab.id as number, node.id);
    attached += 1;
  }

  if (attached > 0) broadcastChange();
  return attached;
}
