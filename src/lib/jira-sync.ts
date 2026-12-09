/**
 * Mirrors a JQL query into a folder.
 *
 * Sync is idempotent: an issue is matched to an existing node by its key, so a
 * refresh updates titles and properties instead of piling up duplicates. Local
 * edits win where they cannot be derived from Jira — a custom title, a note, a
 * manual status — because losing the user's own words on every refresh would
 * make the feature unusable.
 */
import { broadcastChange } from './sync-channel';
import { childrenOf, compareOrder, db, newOrder } from './db';
import { jiraSearch, normalizeBaseUrl, type JiraConnection, type JiraIssue } from './jira-client';
import { t } from './i18n';
import type { JiraFolderConfig, NodeStatus, TreeNode } from './types';

/** Maps a Jira status category onto the local status. */
export function statusFromIssue(issue: JiraIssue, current?: NodeStatus): NodeStatus {
  if (issue.statusCategory === 'done') return 'done';
  if (issue.statusCategory === 'indeterminate') {
    // A locally blocked issue stays blocked until it is actually finished.
    return current === 'blocked' ? 'blocked' : 'in_progress';
  }
  return current === 'done' ? 'done' : 'todo';
}

/**
 * The status to store for an issue that already has a row.
 *
 * The local status is the user's as long as Jira has not moved the issue: that
 * is what keeps a hand-set `blocked` from being overwritten on every refresh.
 * Once the remote category changes, Jira has spoken — including the
 * reopened `done → new` case, which used to stay `done` forever because the
 * mapping could not tell a reopened issue from a hand-finished one.
 */
export function nextStatus(
  issue: JiraIssue,
  existing: { status?: NodeStatus; remoteStatusCategory?: string },
): NodeStatus {
  const moved = existing.remoteStatusCategory !== issue.statusCategory;
  if (!moved) return statusFromIssue(issue, existing.status);
  if (issue.statusCategory === 'done') return 'done';
  if (issue.statusCategory === 'indeterminate') {
    return existing.status === 'blocked' ? 'blocked' : 'in_progress';
  }
  return 'todo';
}

/**
 * Whether a stored address still points at the issue it belongs to.
 *
 * Only such an address is rewritten on a refresh: a row the user pointed
 * somewhere else (a branch, a wiki page, a PR) keeps that destination.
 */
function pointsAtIssue(url: string | undefined, key: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.endsWith(`/browse/${key}`);
  } catch {
    return false;
  }
}

export interface SyncOutcome {
  ok: boolean;
  /** Issues present in the result. */
  total: number;
  created: number;
  updated: number;
  /** Nodes kept locally after vanishing from the query result. */
  stale: number;
  message?: string;
}

/**
 * Runs one refresh for a Jira folder.
 *
 * The children are placed with fractional ordering after the last existing
 * child, so a sync appends new issues at the end and never reshuffles rows the
 * user has arranged by hand.
 */
const inFlight = new Map<string, Promise<SyncOutcome>>();

/**
 * Refreshes one folder, reusing a refresh that is already running.
 *
 * Two clicks a moment apart used to run two searches against the same empty
 * folder and create every issue twice. The promise is shared instead, and the
 * second caller gets the first one's outcome.
 */
export function syncJiraFolder(
  folderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  const running = inFlight.get(folderId);
  if (running) return running;
  const run = refreshFolder(folderId, fetchImpl).finally(() => {
    inFlight.delete(folderId);
  });
  inFlight.set(folderId, run);
  return run;
}

/** True while a refresh for this folder is running; drives the spinner. */
export function isSyncingJira(folderId: string): boolean {
  return inFlight.has(folderId);
}

/**
 * Finds the connection a folder should use.
 *
 * A backup carries folder queries but never connections, so a folder imported
 * into another browser keeps a `connectionId` that no longer exists. Falling
 * back to the only configured connection is what makes an imported folder work
 * after the server is set up again — the alternative was a permanent
 * "connection not found" on every folder.
 */
async function resolveConnection(config: JiraFolderConfig): Promise<JiraConnection | undefined> {
  const stored = await db.jiraConnections.get(config.connectionId);
  if (stored) return stored;
  const all = await db.jiraConnections.toArray();
  return all.length === 1 ? all[0] : undefined;
}

async function refreshFolder(
  folderId: string,
  fetchImpl: typeof fetch,
): Promise<SyncOutcome> {
  const folder = await db.nodes.get(folderId);
  const config = folder?.jira;
  if (!folder || !config) {
    return { ok: false, total: 0, created: 0, updated: 0, stale: 0, message: t('jira.folderMissing') };
  }
  const connection = await resolveConnection(config);
  if (!connection) {
    return {
      ok: false,
      total: 0,
      created: 0,
      updated: 0,
      stale: 0,
      message: t('jira.connectionMissing'),
    };
  }
  // Rewrite the id so a folder imported from another browser stops carrying a
  // dead reference after the first successful refresh.
  const boundConfig =
    connection.id === config.connectionId ? config : { ...config, connectionId: connection.id };

  const result = await jiraSearch(connection, config.jql, config.maxResults, fetchImpl);
  if (!result.ok) {
    await db.nodes.update(folderId, {
      jira: { ...boundConfig, lastError: result.message, lastSyncedAt: Date.now() },
      updatedAt: Date.now(),
    });
    broadcastChange();
    return {
      ok: false,
      total: 0,
      created: 0,
      updated: 0,
      stale: 0,
      message: result.message,
    };
  }

  const issues = result.value;
  const dismissed = new Set(config.dismissedKeys ?? []);
  const workspaceNodes = await db.nodes.where('workspaceId').equals(folder.workspaceId).toArray();

  /*
   * Existing rows are matched across the whole workspace, not just among the
   * folder's direct children: a user who filed an issue into a subfolder (or
   * moved it out of the query folder on purpose) must not get a second copy of
   * it at the folder root on the next refresh.
   */
  const byKey = new Map<string, TreeNode>();
  for (const node of workspaceNodes) {
    const key = node.jiraIssue?.key;
    if (!key || node.id === folderId) continue;
    const belongs =
      node.jiraIssue?.folderNodeId === folderId ||
      node.parentId === folderId;
    if (!belongs) continue;
    const previous = byKey.get(key);
    // A direct child wins over a filed-away row when both somehow exist.
    if (!previous || node.parentId === folderId) byKey.set(key, node);
  }

  const children = await childrenOf(folder.workspaceId, folderId);
  let order = children
    .map((child) => child.order)
    .sort(compareOrder)
    .at(-1);

  let created = 0;
  let updated = 0;
  const seen = new Set<string>();

  for (const issue of issues) {
    seen.add(issue.key);
    // A row the user deleted by hand stays deleted until they ask for it back.
    if (dismissed.has(issue.key)) continue;
    const existing = byKey.get(issue.key);
    if (!existing) {
      order = newOrder(order, null);
      await db.nodes.add({
        id: crypto.randomUUID(),
        workspaceId: folder.workspaceId,
        parentId: folderId,
        type: 'tab',
        order,
        title: `${issue.key} — ${issue.summary}`,
        url: issue.url,
        // A synced issue is a bookmark: it must survive a closed tab.
        tabState: 'saved',
        lockUrl: true,
        collapsed: false,
        status: statusFromIssue(issue),
        labels: issue.labels.length ? issue.labels : undefined,
        dueDate: issue.dueDate,
        jiraIssue: {
          key: issue.key,
          folderNodeId: folderId,
          remoteStatusName: issue.statusName,
          remoteStatusCategory: issue.statusCategory,
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      created += 1;
      continue;
    }

    /*
     * Only derived fields are rewritten. `customTitle`, `inlineNote` and the
     * tree position belong to the user.
     *
     * `dueDate` and `labels` follow Jira in both directions: clearing a due date
     * there has to clear it here, which `?? existing` could never express. The
     * address is refreshed only while it still points at this issue and the row
     * is asleep, so an open tab is never rewritten underneath the user.
     */
    const live = await db.bindings.where('nodeId').equals(existing.id).first();
    const patch: Partial<TreeNode> = {
      status: nextStatus(issue, {
        status: existing.status,
        remoteStatusCategory: existing.jiraIssue?.remoteStatusCategory,
      }),
      labels: issue.labels.length ? issue.labels : undefined,
      dueDate: issue.dueDate,
      ...(live || !pointsAtIssue(existing.url, issue.key)
        ? {}
        : { url: `${normalizeBaseUrl(connection.baseUrl)}/browse/${issue.key}` }),
      jiraIssue: {
        key: issue.key,
        folderNodeId: folderId,
        remoteStatusName: issue.statusName,
        remoteStatusCategory: issue.statusCategory,
        stale: false,
      },
      updatedAt: Date.now(),
    };
    if (!existing.customTitle) patch.title = `${issue.key} — ${issue.summary}`;
    await db.nodes.update(existing.id, patch);
    updated += 1;
  }

  // Issues that vanished from the result are marked, not deleted: a node may
  // carry the user's notes or children, and the query may simply have changed.
  let stale = 0;
  for (const node of byKey.values()) {
    const meta = node.jiraIssue;
    if (!meta || seen.has(meta.key) || dismissed.has(meta.key)) continue;
    if (meta.stale) continue;
    await db.nodes.update(node.id, {
      jiraIssue: { ...meta, stale: true },
      updatedAt: Date.now(),
    });
    stale += 1;
  }

  await db.nodes.update(folderId, {
    jira: {
      ...boundConfig,
      lastSyncedAt: Date.now(),
      lastError: undefined,
      lastTotal: issues.length,
    },
    updatedAt: Date.now(),
  });
  broadcastChange();
  return { ok: true, total: issues.length, created, updated, stale };
}

/**
 * Remembers issues the user deleted by hand.
 *
 * Without this the next refresh re-created every deleted row as if it had never
 * been touched. The keys live on the folder configuration, so they travel with
 * a backup and are dropped together with the query when it changes.
 */
export async function dismissIssueKeys(folderId: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const folder = await db.nodes.get(folderId);
  if (!folder?.jira) return;
  const current = new Set(folder.jira.dismissedKeys ?? []);
  for (const key of keys) current.add(key);
  await db.nodes.update(folderId, {
    jira: { ...folder.jira, dismissedKeys: [...current] },
    updatedAt: Date.now(),
  });
}

/** Forgets the issues deleted by hand, so the next refresh brings them back. */
export async function restoreDismissedIssues(folderId: string): Promise<void> {
  const folder = await db.nodes.get(folderId);
  if (!folder?.jira?.dismissedKeys?.length) return;
  await db.nodes.update(folderId, {
    jira: { ...folder.jira, dismissedKeys: undefined },
    updatedAt: Date.now(),
  });
  broadcastChange();
}
