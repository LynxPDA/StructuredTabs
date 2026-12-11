/**
 * Mirrors a JQL query into a folder.
 *
 * Sync is idempotent: an issue is matched to an existing node by its key, so a
 * refresh updates titles and properties instead of piling up duplicates. Local
 * edits win where they cannot be derived from Jira — a custom title and a note —
 * because losing the user's own words on every refresh would make the feature
 * unusable. Fields Jira owns — the status and any date it actually holds — are
 * read-only in the panel and are rewritten from the answer every time.
 */
import { broadcastChange } from './sync-channel';
import { compareOrder, db, newOrder } from './db';
import {
  discoverDateFields,
  jiraSearch,
  normalizeBaseUrl,
  type JiraConnection,
  type JiraIssue,
} from './jira-client';
import { t } from './i18n';
import type { JiraFolderConfig, JiraIssueMeta, NodeStatus, TreeNode } from './types';

/**
 * Patterns that mean "work cannot go on" in a status name.
 *
 * Jira has no `blocked` status category — only `new`, `indeterminate` and `done` —
 * so a block is expressed either by the name of a workflow status or by the
 * `Flagged` marker. Without this check a blocked issue sat in `in_progress` and
 * the red dot never appeared in the tree.
 *
 * These are whole-word patterns, not substrings. A substring test read
 * "Unblocked" as blocked (it contains "blocked"), "Threshold review" as blocked
 * (it contains "hold") and "Awaiting review" as blocked (it contains "waiting"),
 * so ordinary queues turned red. `\b` on both sides is what separates
 * "blocked" from "unblocked" and "waiting" from "awaiting".
 *
 * The Cyrillic entries are prefixes on purpose: Russian statuses inflect
 * (Заблокировано, Заблокирована, Ожидание, Ожидает), so a word boundary after
 * the stem would never match.
 */
const BLOCKED_PATTERNS: ReadonlyArray<RegExp> = [
  /\bblocked\b/,
  /\bblock\b/,
  /\bon hold\b/,
  /\bimpeded\b/,
  /\bimpediment\b/,
  /\bpaused\b/,
  /\bwaiting\b/,
  /заблокирован/,
  /на паузе/,
  /ожидани/,
];

/** True when Jira says the issue cannot move: a flag, or a blocking status name. */
export function isBlockedIssue(issue: JiraIssue): boolean {
  if (issue.flagged) return true;
  /*
   * Underscores are folded to spaces first: a workflow often names states
   * `on_hold` or `in_hold`, and `\b` treats `_` as a word character, so the
   * pattern would not see the word boundary.
   */
  const name = issue.statusName.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!name) return false;
  return BLOCKED_PATTERNS.some((pattern) => pattern.test(name));
}

/** Maps a Jira status category onto the local status. */
export function statusFromIssue(issue: JiraIssue): NodeStatus {
  /*
   * `done` is checked before the block markers: a closed issue is finished, and
   * an old workflow that still calls one of its final columns "Blocked" must not
   * paint a finished row red.
   *
   * The block test then comes before the category: a blocked issue is usually
   * still in the `indeterminate` category, and checking the category first would
   * lose it.
   */
  if (issue.statusCategory === 'done') return 'done';
  if (isBlockedIssue(issue)) return 'blocked';
  if (issue.statusCategory === 'indeterminate') return 'in_progress';
  return 'todo';
}

/**
 * The status to store for an issue that already has a row.
 *
 * A Jira issue follows Jira, always. The previous rule kept a hand-set `blocked`
 * alive across refreshes — exactly the local edit that is now impossible to make,
 * since the status of a synced row can no longer be changed in the panel. It was
 * also the only reason a second argument existed, so it is gone rather than
 * accepted and ignored.
 */
export function nextStatus(issue: JiraIssue): NodeStatus {
  return statusFromIssue(issue);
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

  const result = await jiraSearch(
    connection,
    config.jql,
    config.maxResults,
    fetchImpl,
    await discoverDateFields(connection, fetchImpl),
  );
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
 * The date fields to write for one issue.
 *
 * A date Jira holds always wins and is marked as synced, so the panel shows it
 * read-only. A date Jira does not hold is left as it is: the user may have set
 * their own, and silently replacing it with nothing on every refresh would lose
 * work. The one case that clears is a date that *was* synced and has since been
 * emptied in Jira — Jira has spoken, and the field becomes editable again.
 */
function datePatch(
  issue: JiraIssue,
  existing: Pick<TreeNode, 'startDate' | 'dueDate'> & { jiraIssue?: JiraIssueMeta } | undefined,
): Partial<TreeNode> {
  const patch: Partial<TreeNode> = {};
  if (issue.startDate) patch.startDate = issue.startDate;
  else if (existing?.jiraIssue?.syncedStartDate) patch.startDate = undefined;
  if (issue.dueDate) patch.dueDate = issue.dueDate;
  else if (existing?.jiraIssue?.syncedDueDate) patch.dueDate = undefined;
  return patch;
}

/** The `synced*` flags that make those dates read-only in the panel. */
function dateFlags(issue: JiraIssue): Partial<JiraIssueMeta> {
  return {
    ...(issue.startDate ? { syncedStartDate: true } : {}),
    ...(issue.dueDate ? { syncedDueDate: true } : {}),
  };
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
          ...datePatch(issue, undefined),
          jiraIssue: {
            key: issue.key,
            folderNodeId: folderId,
            remoteStatusName: issue.statusName,
            remoteStatusCategory: issue.statusCategory,
            ...dateFlags(issue),
          },
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        created += 1;
        continue;
      }

      /*
       * Only fields the user owns are left alone: `customTitle`, `inlineNote`,
       * `color` and a date Jira does not hold. The status and any date Jira
       * actually has are read-only in the panel, so the answer wins every time.
       * The block's order is the query's `ORDER BY`, so a row that drifted is put
       * back in its place.
       */
      const live = await db.bindings.where('nodeId').equals(existing.id).first();
      const patch: Partial<TreeNode> = {
        parentId: folderId,
        order,
        status: nextStatus(issue),
        labels: issue.labels.length ? issue.labels : undefined,
        ...datePatch(issue, existing),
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
          ...dateFlags(issue),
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

