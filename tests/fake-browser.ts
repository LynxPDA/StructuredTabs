/**
 * Minimal in-memory stand-in for the `tabs` / `sessions` / `windows` surfaces the
 * background script touches. `wxt/browser` resolves `globalThis.chrome` at import
 * time, so the fake must be installed before any module under test is imported.
 */

export interface FakeTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
  favIconUrl?: string;
  active: boolean;
  discarded?: boolean;
  openerTabId?: number;
  pendingUrl?: string;
  /** Zero-based strip position; `queryTabs` fills it in from the fake strip. */
  index?: number;
}

type Listener = (...args: unknown[]) => unknown;

type Unsubscribe = () => void;

/**
 * Callback-only event list, mirroring the WebExtension `Event` object. Typed
 * with an index signature so the same shim can stand in for `tabs.onCreated`,
 * `runtime.onStartup` and friends without a cast per namespace.
 */
class FakeEvent {
  private listeners: Listener[] = [];

  addListener(fn: Listener): void {
    this.listeners.push(fn);
  }

  removeListener(fn: Listener): void {
    this.listeners = this.listeners.filter((listener) => listener !== fn);
  }

  hasListener(fn: Listener): boolean {
    return this.listeners.includes(fn);
  }

  addRules(): Unsubscribe {
    return () => undefined;
  }

  removeRules(): void {}

  async emit(...args: unknown[]): Promise<void> {
    for (const listener of this.listeners) await listener(...args);
  }
}

export class FakeBrowser {
  tabs = new Map<number, FakeTab>();
  sessionValues = new Map<string, unknown>();
  /** `storage.session` contents; survives a simulated worker restart. */
  sessionStorage = new Map<string, unknown>();
  nextId = 1;

  onCreated = new FakeEvent();
  onRemoved = new FakeEvent();
  onUpdated = new FakeEvent();
  onActivated = new FakeEvent();
  onMoved = new FakeEvent();
  onAttached = new FakeEvent();
  onDetached = new FakeEvent();
  onStartup = new FakeEvent();
  onInstalled = new FakeEvent();
  onCommand = new FakeEvent();
  onActionClicked = new FakeEvent();
  onCreatedNavigationTarget = new FakeEvent();

  private tabApi = {
    onCreated: this.onCreated,
    onRemoved: this.onRemoved,
    onUpdated: this.onUpdated,
    onActivated: this.onActivated,
    onMoved: this.onMoved,
    onAttached: this.onAttached,
    onDetached: this.onDetached,
    query: async (query: { active?: boolean; currentWindow?: boolean; windowId?: number; url?: string }) =>
      this.queryTabs(query),
    get: async (tabId: number) => {
      const tab = this.tabs.get(tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}`);
      return { ...tab };
    },
    create: async (props: { url?: string; active?: boolean; windowId?: number }) => {
      const tab: FakeTab = {
        id: this.nextId++,
        windowId: props.windowId ?? 1,
        url: props.url ?? 'about:blank',
        title: props.url ?? 'about:blank',
        active: props.active ?? true,
        favIconUrl: undefined,
      };
      this.tabs.set(tab.id, tab);
      return { ...tab };
    },
    remove: async (tabId: number) => this.closeTab(tabId),
    move: async (tabId: number, props: { windowId?: number; index: number }) => {
      const tab = this.tabs.get(tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}`);
      this.moveTab(tabId, props.index);
      return { ...tab, index: props.index };
    },
    update: async (tabId: number, props: { active?: boolean; url?: string }) => {
      const tab = this.tabs.get(tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}`);
      if (props.active) tab.active = true;
      // Navigating a tab rewrites its URL and title, mirroring the browser.
      if (props.url) {
        tab.url = props.url;
        tab.title = props.url;
      }
      return { ...tab };
    },
  };

  readonly api = {
    runtime: {
      id: 'fake-extension',
      getURL: (path: string) => `moz-extension://fake/${path}`,
      onStartup: this.onStartup,
      onInstalled: this.onInstalled,
    },
    tabs: this.tabApi,
    windows: {
      update: async () => ({ id: 1 }),
      getCurrent: async () => ({ id: 1 }),
      getAll: async () => [{ id: 1 }],
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => undefined,
      },
      session: {
        get: async (key: string) => ({
          ...(this.sessionStorage.has(key) ? { [key]: this.sessionStorage.get(key) } : {}),
        }),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) this.sessionStorage.set(key, value);
        },
      },
    },
    commands: { onCommand: this.onCommand },
    webNavigation: { onCreatedNavigationTarget: this.onCreatedNavigationTarget },
    sidebarAction: { toggle: async () => undefined, open: async () => undefined },
    action: { onClicked: this.onActionClicked },
    sessions: {
      setTabValue: async (tabId: number, key: string, value: unknown) => {
        this.sessionValues.set(`${tabId}:${key}`, value);
      },
      getTabValue: async (tabId: number, key: string) => this.sessionValues.get(`${tabId}:${key}`),
      removeTabValue: async (tabId: number, key: string) => {
        this.sessionValues.delete(`${tabId}:${key}`);
      },
    },
  };

  /** Closes a tab and fires `tabs.onRemoved`, like the real browser does. */
  async closeTab(tabId: number): Promise<void> {
    this.tabs.delete(tabId);
    await this.onRemoved.emit(tabId, {});
  }

  /** Tab order per window, mirroring the browser's strip. */
  private order: Map<number, number[]> = new Map();

  private windowOrder(windowId: number): number[] {
    let list = this.order.get(windowId);
    if (!list) {
      list = [];
      this.order.set(windowId, list);
    }
    return list;
  }

  /** Reorders a tab inside its window, clamped to valid indexes. */
  moveTab(tabId: number, index: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const list = this.windowOrder(tab.windowId);
    const from = list.indexOf(tabId);
    if (from !== -1) list.splice(from, 1);
    const target = Math.max(0, Math.min(index, list.length));
    list.splice(target, 0, tabId);
  }

  /** Tab ids of a window in strip order, including tabs added without `move`.
   *
   * Real browsers keep newly created tabs at the end of the strip, so any tab
   * not yet placed by `moveTab` is appended here. That keeps the strip model
   * faithful without making every test call `moveTab` explicitly.
   */
  tabOrder(windowId: number): number[] {
    const list = this.windowOrder(windowId);
    for (const tab of this.tabs.values()) {
      if (tab.windowId !== windowId) continue;
      if (!list.includes(tab.id)) list.push(tab.id);
    }
    return list.filter((id) => this.tabs.has(id));
  }

  queryTabs(query: {
    active?: boolean;
    currentWindow?: boolean;
    windowId?: number;
    url?: string;
  }): FakeTab[] {
    const windowId = query.windowId ?? 1;
    return this.tabOrder(windowId)
      .map((id, index) => {
        const tab = this.tabs.get(id);
        // The real API reports the strip position on every tab object, and the
        // binding keeps it to tell duplicate URLs apart after a restart.
        return tab ? { ...tab, index } : undefined;
      })
      .filter((tab): tab is FakeTab & { index: number } => tab != null)
      .filter((tab) => {
        if (query.active != null && tab.active !== query.active) return false;
        if (query.windowId != null && tab.windowId !== query.windowId) return false;
        if (query.currentWindow && tab.windowId !== 1) return false;
        return true;
      });
  }

  /** Registers a tab without firing `onCreated` (simulates restore). */
  seedTab(tab: Omit<FakeTab, 'id'> & { id?: number }): FakeTab {
    const created: FakeTab = { ...tab, id: tab.id ?? this.nextId++ };
    this.tabs.set(created.id, created);
    return created;
  }

  install(): void {
    (globalThis as { chrome?: unknown }).chrome = this.api;
  }
}

const sleep = (ms = 0): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `predicate` is true, so tests never rely on fixed delays. */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  { timeout = 2000, interval = 5 }: { timeout?: number; interval?: number } = {},
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await sleep(interval);
  }
  throw new Error('waitFor timed out');
}
