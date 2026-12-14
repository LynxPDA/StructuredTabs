export type NodeType = 'folder' | 'tab' | 'doc';

export type TabLifecycleState = 'active' | 'discarded' | 'saved';

export type NodeStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

/**
 * "Pin the tab I am looking at" as the toolbar sees it.
 *
 * `enabled` is false when there is nothing to pin — no active tab, or one that is
 * already filed. The button stays on screen in that state instead of vanishing,
 * because a control that disappears moves its neighbours and reads as a bug.
 */
export interface PinActiveTab {
  enabled: boolean;
  pin: () => void;
}

/**
 * Whether there is anything to pin right now.
 *
 * Extracted from the panel because the button's disabled state is the whole
 * point of keeping it on screen, and because it is the one part of the action
 * that can be checked without a browser: a live tab that is not yet filed, inside
 * a workspace that exists.
 */
export function canPinActiveTab(
  activeTabId: number | null,
  boundTabIds: ReadonlySet<number>,
  workspaceId: string | null,
): boolean {
  if (activeTabId == null || workspaceId == null) return false;
  return !boundTabIds.has(activeTabId);
}

/**
 * "Show the active tab in the structure" as the toolbar sees it.
 *
 * The button stays on screen and only becomes disabled when there is no target:
 * an internal page or an empty tab is neither in the tree nor in the Inbox.
 */
export interface RevealActiveTab {
  enabled: boolean;
  reveal: () => void;
}

/**
 * Whether the active tab has somewhere to be shown.
 *
 * A bound tab goes to its tree row; an unbound tab visible in the Inbox is
 * shown there. Internal and empty tabs are absent from both lists and have no
 * row to focus.
 */
export function canRevealActiveTab(
  activeTabId: number | null,
  visibleTabIds: ReadonlySet<number>,
  boundTabIds: ReadonlySet<number>,
): boolean {
  if (activeTabId == null) return false;
  return boundTabIds.has(activeTabId) || visibleTabIds.has(activeTabId);
}

export const STATUS_ORDER: ReadonlyArray<NodeStatus> = ['todo', 'in_progress', 'blocked', 'done'];

/** The dot colour each local status stands for, used when Jira names no colour. */
const STATUS_DOT: Record<NodeStatus, JiraStatusColor> = {
  todo: 'gray',
  in_progress: 'blue',
  blocked: 'red',
  done: 'green',
};

/** The five colours the theme paints; anything else is not a usable value. */
const DOT_COLORS: ReadonlyArray<string> = ['gray', 'blue', 'green', 'red', 'yellow'];

/**
 * The colour a row's dot should be painted.
 *
 * A synced row shows what Jira shows, and only that. A row synced before colours
 * were read — or restored from such a backup — has none, and it stays neutral
 * rather than borrowing the local status: that status is *our* reading of the
 * name, and painting it turned "On Hold" red on a board that shows it grey. A
 * local row is the opposite case and has nothing but its own status to go on.
 *
 * Both inputs come from a stored object and neither is validated on import, so a
 * value outside the table is possible and must end in `gray`, not `undefined`: a
 * class called `row-status--jira-undefined` matches no rule and draws nothing.
 */
export function dotColor(node: Pick<TreeNode, 'status' | 'jiraIssue'>): JiraStatusColor {
  if (node.jiraIssue) {
    const remote = node.jiraIssue.remoteStatusColor;
    return remote && DOT_COLORS.includes(remote) ? remote : 'gray';
  }
  return (node.status && STATUS_DOT[node.status]) || 'gray';
}

export interface Workspace {
  id: string;
  name: string;
  icon: string;
  color?: string;
  order: string;
  createdAt: number;
  updatedAt: number;
}

/** Configuration stored on a folder that mirrors a JQL query. */
export interface JiraFolderConfig {
  connectionId: string;
  jql: string;
  /** Upper bound for one refresh; Jira caps a page at 100 by default. */
  maxResults: number;
  lastSyncedAt?: number;
  lastError?: string;
  /** How many issues the query returned on the last successful run. */
  lastTotal?: number;
}

/** Jira metadata carried by a tab that came from a query. */
/**
 * The five dot colours a synced row can carry.
 *
 * A smaller set than Jira's own palette on purpose: the dot has to stay legible
 * in both themes, and the exact column name sits right next to it.
 */
export type JiraStatusColor = 'gray' | 'blue' | 'green' | 'red' | 'yellow';

export interface JiraIssueMeta {
  key: string;
  folderNodeId: string;
  remoteStatusName?: string;
  remoteStatusCategory?: string;
  /**
   * Dot colour derived from Jira's own `statusCategory.colorName`.
   *
   * Optional so a backup written before colours were read still parses, and the
   * format version does not move for a display-only field.
   */
  remoteStatusColor?: JiraStatusColor;
}

export interface TreeNode {
  id: string;
  workspaceId: string;
  parentId: string | null;
  type: NodeType;
  order: string;

  title: string;
  customTitle?: string;
  collapsed: boolean;
  status?: NodeStatus;
  color?: string;
  icon?: string;

  // type === 'tab'
  url?: string;
  favIconUrl?: string;
  /**
   * The last icon the browser reported for this tab.
   *
   * `favIconUrl` is a live handle and stops loading when the session that owned
   * it is gone; this copy survives a restart so a sleeping row can still show
   * the page it points at instead of a generic globe.
   */
  lastKnownFavIconUrl?: string;
  /**
   * Keeps the row when its browser tab closes; the row then reopens the last
   * address the tab was on. It does not freeze `url` — that follows the tab.
   */
  lockUrl?: boolean;
  tabState?: TabLifecycleState;

  /**
   * Free-form properties, kept on every node type.
   *
   * Dates are `YYYY-MM-DD` strings rather than timestamps: they are calendar
   * days, and storing an instant would shift the day across time zones.
   */
  startDate?: string;
  dueDate?: string;
  labels?: string[];
  /** A short note edited in the row card; long text belongs in a doc. */
  inlineNote?: string;

  /** Folders only: a JQL query mirrored into the tree. */
  jira?: JiraFolderConfig;
  /** Tabs created by a Jira sync. */
  jiraIssue?: JiraIssueMeta;

  // type === 'doc'
  docId?: string;
  tasksTotal?: number;
  tasksDone?: number;

  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number;
}

export interface DocRecord {
  id: string;
  workspaceId: string;
  title: string;
  content: string;
  updatedAt: number;
}

export interface TabBinding {
  tabId: number;
  windowId: number;
  nodeId: string;
  lastKnownUrl: string;
  lastKnownTitle?: string;
  lastKnownFavIconUrl?: string;
  /**
   * Position in the strip when the binding was last written.
   *
   * Only used when the browser restarts and two tabs share an address: Chromium
   * has no session store, so the URL is the only link back, and the old index is
   * what keeps two identical addresses from being paired with each other's rows.
   */
  lastKnownIndex?: number;
}

export interface MetaRecord {
  key: string;
  value: unknown;
}

/** Interface language: `auto` follows the browser's own UI language. */
export type LanguageSetting = 'auto' | 'en' | 'ru';

export interface Settings {
  activeWorkspaceId: string | null;
  /** English and Russian are first-class; anything else falls back to English. */
  language: LanguageSetting;
  /** Ask before deleting a row; deleting a large branch can be immediate. */
  confirmDelete: boolean;
  /**
   * Whether the Inbox panel sits at the bottom of the tree at all.
   *
   * Kept as an optional legacy field: the toolbar button that used to switch it
   * was removed in favour of the panel's own collapsible header, but a profile or
   * a backup written by an older version still carries the key.
   */
  showInbox?: boolean;
  autoBindOnRestore: boolean;
  inboxOpen: boolean;
  /**
   * Whether an ordinary click on an Inbox row switches to that browser tab.
   *
   * On by default: the list is where an unsorted tab is found again. Turning it
   * off makes the row select-only, which is what a user who files tabs in bulk
   * wants — a click that jumps to another page loses the place they were at.
   * Modified clicks (Ctrl, Cmd, Shift) only ever paint the selection.
   */
  inboxClickActivates: boolean;
  /**
   * Where a tab opened from a structured tab lands:
   * - `child`   — nested under the tab it was opened from (default)
   * - `sibling` — right after it, same parent
   * - `inbox`   — left unsorted for manual filing
   */
  newTabPlacement: NewTabPlacement;
  /** The search row and the filter chips are hidden until asked for. */
  showFilter: boolean;
  /** How a note opens on the right: visual editor first, or raw markdown. */
  editorMode: EditorMode;
}

export type NewTabPlacement = 'child' | 'sibling' | 'inbox';

/** Editor surface for a note page. */
export type EditorMode = 'wysiwyg' | 'markdown' | 'split';

export const DEFAULT_SETTINGS: Settings = {
  activeWorkspaceId: null,
  language: 'auto',
  confirmDelete: true,
  autoBindOnRestore: true,
  inboxOpen: true,
  inboxClickActivates: true,
  newTabPlacement: 'child',
  showFilter: false,
  editorMode: 'wysiwyg',
};

