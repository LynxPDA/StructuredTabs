/**
 * Mirrors a JQL query into a folder.
 *
 * Sync is idempotent: an issue is matched to an existing node by its key, so a
 * refresh updates titles and properties instead of piling up duplicates. Local
 * edits win where they cannot be derived from Jira — a custom title, a note, a
 * manual status — because losing the user's own words on every refresh would
 * make the feature unusable.
 */
import { db, newOrder } from './db';
import { broadcastChange } from './sync-channel';
import { jiraSearch, type JiraIssue } from './jira-client';
import { t } from './i18n';
import type { NodeStatus, TreeNode } from './types';

/** Maps a Jira status category onto the local status. */
export function statusFromIssue(issue: JiraIssue, current?: NodeStatus): NodeStatus {
  if (issue.statusCategory === 'done') return 'done';
  if (issue.statusCategory === 'indeterminate') {
    // A locally blocked issue stays blocked until it is actually finished.
    return current === 'blocked' ? 'blocked' : 'in_progress';
  }
  return current === 'done' ? 'done' : 'todo';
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
export async function syncJiraFolder(
  folderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  const folder = await db.nodes.get(folderId);
  const config = folder?.jira;
  if (!folder || !config) {
    return { ok: false, total: 0, created: 0, updated: 0, stale: 0, message: t('jira.folderMissing') };
  }
  const connection = await db.jiraConnections.get(config.connectionId);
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

  const result = await jiraSearch(connection, config.jql, config.maxResults, fetchImpl);
  if (!result.ok) {
    await db.nodes.update(folderId, {
      jira: { ...config, lastError: result.message, lastSyncedAt: Date.now() },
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
  const children = await db.nodes.where('parentId').equals(folderId).toArray();
  const byKey = new Map<string, TreeNode>();
  for (const child of children) {
    if (child.jiraIssue?.key) byKey.set(child.jiraIssue.key, child);
  }

  let order = children.reduce<string | undefined>(
    (last, child) => (last === undefined || child.order > last ? child.order : last),
    undefined,
  );

  let created = 0;
  let updated = 0;
  const seen = new Set<string>();

  for (const issue of issues) {
    seen.add(issue.key);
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

    // Only derived fields are rewritten. `customTitle`, `inlineNote` and the
    // tree position belong to the user.
    const patch: Partial<TreeNode> = {
      status: statusFromIssue(issue, existing.status),
      labels: issue.labels.length ? issue.labels : existing.labels,
      dueDate: issue.dueDate ?? existing.dueDate,
      url: existing.lockUrl ? existing.url : issue.url,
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
  for (const child of children) {
    const key = child.jiraIssue?.key;
    if (!key || seen.has(key)) continue;
    if (child.jiraIssue?.stale) continue;
    await db.nodes.update(child.id, {
      jiraIssue: { ...child.jiraIssue!, stale: true },
      updatedAt: Date.now(),
    });
    stale += 1;
  }

  await db.nodes.update(folderId, {
    jira: {
      ...config,
      lastSyncedAt: Date.now(),
      lastError: undefined,
      lastTotal: issues.length,
    },
    updatedAt: Date.now(),
  });
  broadcastChange();
  return { ok: true, total: issues.length, created, updated, stale };
}
