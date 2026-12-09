import { browser } from 'wxt/browser';

/**
 * Cross-browser access to APIs that only exist in one engine.
 * `@wxt-dev/browser` ships Chromium-flavoured types, so Firefox-only surfaces
 * (sidebarAction, sessions.setTabValue) have to be reached through typed
 * interfaces instead of the generated namespace.
 */

export interface SessionsTabValues {
  getTabValue?: (tabId: number, key: string) => Promise<unknown>;
  setTabValue?: (tabId: number, key: string, value: unknown) => Promise<void>;
  removeTabValue?: (tabId: number, key: string) => Promise<void>;
}

export interface SidebarActionApi {
  open?: () => Promise<void>;
  close?: () => Promise<void>;
  toggle?: () => Promise<void>;
}

export interface SidePanelApi {
  open: (options: { windowId?: number; tabId?: number }) => Promise<void>;
  setPanelBehavior: (behavior: { openPanelOnActionClick?: boolean }) => Promise<void>;
}

interface ActionApi {
  onClicked: { addListener: (fn: () => void) => void };
}

/**
 * SAFETY: Firefox exposes `sessions.setTabValue`, Chromium does not; the cast
 * only widens the generated namespace enough to probe for the optional API.
 */
export function sessionsTabValues(): SessionsTabValues | undefined {
  return (browser as unknown as { sessions?: SessionsTabValues }).sessions;
}

export interface ContextualIdentity {
  cookieStoreId: string;
  name: string;
  color: string;
  icon: string;
  public: boolean;
}

export interface ContextualIdentitiesApi {
  query: (details?: { cookieStoreIds?: string[] }) => Promise<ContextualIdentity[]>;
}

/**
 * Firefox Containers. Chromium has no equivalent, so callers treat `undefined`
 * as "containers unavailable" and fall back to a normal tab.
 *
 * SAFETY: the namespace is Firefox-only and absent from the generated types.
 */
export function contextualIdentities(): ContextualIdentitiesApi | undefined {
  // `browser` itself is missing under a plain Node test runner, so the probe
  // starts from the namespace rather than from a known-present object.
  const api = (browser as unknown as { contextualIdentities?: ContextualIdentitiesApi } | undefined)
    ?.contextualIdentities;
  return api && typeof api.query === 'function' ? api : undefined;
}

/**
 * Whether an id names a container this engine can actually open.
 *
 * Firefox stamps `firefox-default` on every ordinary tab, and that string travels
 * with a node through an export; handing it to `tabs.create` in Chromium throws
 * before a promise exists. Only the `firefox-container-N` form is a container,
 * and only where the API is present at all.
 */
export function isContainerId(id: string | undefined): id is string {
  if (!id) return false;
  return contextualIdentities() !== undefined && /^firefox-container-\d+$/.test(id);
}

/**
 * SAFETY: `sidebarAction` is Firefox-only and absent from the generated types.
 */
export function sidebarAction(): SidebarActionApi | undefined {
  return (browser as unknown as { sidebarAction?: SidebarActionApi }).sidebarAction;
}

/**
 * SAFETY: `sidePanel` is Chromium-only and absent from the generated types.
 */
export function sidePanel(): SidePanelApi | undefined {
  return (browser as unknown as { sidePanel?: SidePanelApi }).sidePanel;
}

/** Toolbar button API: `action` in MV3, `browserAction` in Firefox MV2 builds. */
export function toolbarAction(): ActionApi | undefined {
  // SAFETY: `browserAction` is absent from the MV3-flavoured generated types.
  const candidate = (browser as unknown as { action?: ActionApi; browserAction?: ActionApi }).action;
  if (candidate) return candidate;
  // SAFETY: same optional MV2 surface, probed only after `action` is missing.
  return (browser as unknown as { browserAction?: ActionApi }).browserAction;
}

export const isFirefoxRuntime: boolean =
  typeof navigator !== 'undefined' && navigator.userAgent.includes('Firefox');

export interface PermissionsApi {
  contains: (permissions: { origins?: string[] }) => Promise<boolean>;
  request: (permissions: { origins?: string[] }) => Promise<boolean>;
}

/**
 * Optional host permissions.
 *
 * SAFETY: `permissions` is present in both engines but missing from the
 * generated Chromium-flavoured types used here.
 */
export function permissionsApi(): PermissionsApi | undefined {
  return (browser as unknown as { permissions?: PermissionsApi }).permissions;
}
