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

export interface NavigationTarget {
  sourceTabId: number;
  tabId: number;
  url: string;
}

export interface WebNavigationApi {
  onCreatedNavigationTarget?: {
    addListener: (fn: (details: NavigationTarget) => void) => void;
  };
}

/**
 * The one event that reliably distinguishes an in-page link from a launch by
 * another application.
 *
 * SAFETY: `webNavigation` is declared in the manifest but missing from the
 * generated Chromium-flavoured types, and a test environment may not provide it
 * at all, so the namespace is probed rather than assumed.
 */
export function webNavigationApi(): WebNavigationApi | undefined {
  return (browser as unknown as { webNavigation?: WebNavigationApi }).webNavigation;
}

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
