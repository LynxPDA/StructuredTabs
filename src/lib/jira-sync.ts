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
import { compareOrder, db, newOrder } from './db';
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

export interface SyncOutcome {
  ok: boolean;
  /** Issues present in the result. */
  total: number;
  created: number;
  updated: number;
  /** Rows dropped because the query no longer returns them. */
  removed: number;
  message?: string;
}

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
    return { ok: false, total: 0, created: 0, updated: 0, removed: 0, message: t('jira.folderMissing') };
  }
  const connection = await resolveConnection(config);
  if (!connection) {
    return {
      ok: false,
      total: 0,
      created: 0,
      updated: 0,
      removed: 0,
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
      removed: 0,
      message: result.message,
    };
  }

  const issues = result.value;
  const workspaceNodes = await db.nodes.where('workspaceId').equals(folder.workspaceId).toArray();

  /*
   * A folder's rows are two kinds, and the difference is the whole model.
   *
   * Anything without `jiraIssue` — notes, subfolders, ordinary tabs — belongs to
   * the user, sits outside the block and is never touched by a refresh. Anything
   * with `jiraIssue.folderNodeId === folderId` is the block: a mirror of the
   * query, whose contents and order are the answer's, not ours.
   */
  const manual = workspaceNodes
    .filter((node) => node.parentId === folderId && !node.jiraIssue)
    .sort((a, b) => compareOrder(a.order, b.order));
  /*
   * Final order keys for the whole block, computed before anything is written.
   *
   * The keys have to be strictly increasing and must not collide with a row that
   * still holds its old value, and `nodes` carries a unique index on
   * `[workspaceId+parentId+order]`: writing a row's new key before its neighbour
   * has released it fails with ConstraintError. Hence two phases — park the block
   * on keys no real key can equal (fractional keys use only `[0-9a-zA-Z]`), then
   * hand out the final sequence.
   */
  const stored = new Map<string, TreeNode>();
  for (const node of workspaceNodes) {
    const meta = node.jiraIssue;
    if (!meta || meta.folderNodeId !== folderId || node.id === folderId) continue;
    stored.set(meta.key, node);
  }

  const { created, updated, removed } = await writeBlock({
    folderId,
    workspaceId: folder.workspaceId,
    baseUrl: connection.baseUrl,
    issues,
    manual,
    stored,
    workspaceNodes,
  });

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
  return { ok: true, total: issues.length, created, updated, removed };
}

/**
 * Writes the block: parks every existing row on a throwaway key, then hands out
 * the final sequence and updates or creates each issue. Also takes out the rows
 * the query dropped out of.
 *
 * Parking first is what makes reordering possible at all. `nodes` carries a
 * unique index on `[workspaceId+parentId+order]`, and a row's new key is very
 * often the one its neighbour still holds, so writing them one by one fails with
 * ConstraintError. No real fractional key starts with `~`, so the parked values
 * cannot collide with a live one. The same pass releases the keys of rows that
 * are leaving, which is why lifting their children has to happen here too.
 */
async function writeBlock(input: {
  folderId: string;
  workspaceId: string;
  baseUrl: string;
  issues: JiraIssue[];
  manual: TreeNode[];
  stored: Map<string, TreeNode>;
  workspaceNodes: TreeNode[];
}): Promise<{ created: number; updated: number; removed: number }> {
  const { folderId, workspaceId, baseUrl, issues, manual, stored, workspaceNodes } = input;

  /*
   * An issue the query no longer returns leaves the block, and only the block.
   * Rows the user made are never in `stored`, so notes and subfolders keep their
   * place. An open tab is not closed: the row goes, the page stays, and it lands
   * in the Inbox where the user can file it again.
   */
  const wanted = new Set(issues.map((issue) => issue.key));
  const removedRows = [...stored.values()].filter((node) => !wanted.has(node.jiraIssue?.key ?? ''));
  const removedIds = new Set(removedRows.map((node) => node.id));
  /*
   * A row the user made under an issue is not part of the answer, and deleting
   * its parent would leave it pointing at nothing: still in the database, drawn
   * nowhere, unreachable from the tree. It moves into the folder's hand-made
   * zone instead, above the block.
   */
  const lifted = workspaceNodes
    .filter((node) => node.parentId && removedIds.has(node.parentId) && !removedIds.has(node.id))
    .sort((a, b) => compareOrder(a.order, b.order));

  /*
   * The folder's own rows are split by the block, not merely kept apart from it.
   * A note the user put under the answer is a remark about the result, and a
   * refresh has to leave it there: only the rows above the block give the block
   * its starting key, and the first row below it is the ceiling.
   */
  const storedOrders = [...stored.values()].map((node) => node.order).sort(compareOrder);
  const blockTop = storedOrders[0];
  const blockBottom = storedOrders.at(-1);
  const above = blockTop
    ? manual.filter((node) => compareOrder(node.order, blockTop) < 0)
    : manual;
  const below = blockBottom
    ? manual.filter((node) => compareOrder(node.order, blockBottom) > 0)
    : [];
  /*
   * `newOrder(cursor, bound)` rather than `newOrder(cursor, null)`: the same
   * reason a batch from the Inbox needs a bound. `generateKeyBetween(x, null)` is
   * free to overshoot the row below and land the block past a note the user put
   * there, which would silently move that note up on every refresh.
   */
  const bound = below[0]?.order ?? null;

  let cursor = above.at(-1)?.order ?? null;
  const liftPlacement = new Map<string, string>();
  for (const node of lifted) {
    cursor = newOrder(cursor, bound);
    liftPlacement.set(node.id, cursor);
  }
  const placement = new Map<string, string>();
  for (const issue of issues) {
    cursor = newOrder(cursor, bound);
    placement.set(issue.key, cursor);
  }

  let created = 0;
  let updated = 0;

  await db.transaction('rw', db.nodes, db.bindings, async () => {
    let parked = 0;
    for (const node of stored.values()) {
      await db.nodes.update(node.id, { order: `~${String(parked++).padStart(6, '0')}` });
    }
    // Lifted rows release their old keys inside the block's range first.
    for (const node of lifted) {
      await db.nodes.update(node.id, { order: `~lift${String(parked++).padStart(4, '0')}` });
    }
    for (const node of lifted) {
      await db.nodes.update(node.id, {
        parentId: folderId,
        order: liftPlacement.get(node.id) ?? node.order,
        updatedAt: Date.now(),
      });
    }

    for (const issue of issues) {
      const order = placement.get(issue.key);
      if (!order) continue;
      const existing = stored.get(issue.key);
      if (!existing) {
        await db.nodes.add({
          id: crypto.randomUUID(),
          workspaceId,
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
       * Only derived fields are rewritten. `customTitle`, `inlineNote`, `color`,
       * `startDate` and a hand-set `blocked` belong to the user and outlive every
       * refresh. The block's order is the query's `ORDER BY`, so a row that
       * drifted is put back in its place.
       */
      const live = await db.bindings.where('nodeId').equals(existing.id).first();
      const patch: Partial<TreeNode> = {
        parentId: folderId,
        order,
        status: nextStatus(issue, {
          status: existing.status,
          remoteStatusCategory: existing.jiraIssue?.remoteStatusCategory,
        }),
        labels: issue.labels.length ? issue.labels : undefined,
        dueDate: issue.dueDate,
        /*
         * The address of a sleeping row always comes back to the issue itself: the
         * row is a card for an issue, and an open tab is the only place a detour
         * through a pull request survives.
         */
        ...(live ? {} : { url: `${normalizeBaseUrl(baseUrl)}/browse/${issue.key}` }),
        jiraIssue: {
          key: issue.key,
          folderNodeId: folderId,
          remoteStatusName: issue.statusName,
          remoteStatusCategory: issue.statusCategory,
        },
        updatedAt: Date.now(),
      };
      if (!existing.customTitle) patch.title = `${issue.key} — ${issue.summary}`;
      await db.nodes.update(existing.id, patch);
      updated += 1;
    }

    for (const node of removedRows) {
      await db.bindings.where('nodeId').equals(node.id).delete();
    }
    await db.nodes.bulkDelete(removedRows.map((node) => node.id));
  });

  return { created, updated, removed: removedRows.length };
}

