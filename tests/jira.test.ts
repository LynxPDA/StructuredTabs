/**
 * Jira Server sync against a stub `fetch`: the client's error mapping, and the
 * idempotency of a folder refresh (a second run must not duplicate issues).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBrowser } from './fake-browser';
import type { JiraConnection } from '@/lib/jira-client';

const fake = new FakeBrowser();

let db: typeof import('@/lib/db')['db'];
let actions: typeof import('@/lib/actions');
let client: typeof import('@/lib/jira-client');
let sync: typeof import('@/lib/jira-sync');
let workspaceId: string;

const CONNECTION: JiraConnection = {
  id: 'jira-1',
  baseUrl: 'https://jira.example.com/',
  authMode: 'pat',
  pat: 'secret-token',
};

/** Builds a fetch stub returning one JSON body. */
function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function issue(key: string, over: Record<string, unknown> = {}) {
  return {
    key,
    fields: {
      summary: `Summary ${key}`,
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      labels: ['backend'],
      duedate: '2026-02-01',
      issuetype: { name: 'Task' },
      priority: { name: 'High' },
      assignee: { displayName: 'Ann' },
      ...over,
    },
  };
}

beforeAll(async () => {
  fake.install();
  db = (await import('@/lib/db')).db;
  actions = await import('@/lib/actions');
  client = await import('@/lib/jira-client');
  sync = await import('@/lib/jira-sync');
});

beforeEach(async () => {
  fake.tabs.clear();
  fake.sessionValues.clear();
  await Promise.all([
    db.nodes.clear(),
    db.docs.clear(),
    db.workspaces.clear(),
    db.bindings.clear(),
    db.jiraConnections.clear(),
  ]);
  await db.meta.clear();
  workspaceId = (await actions.createWorkspace('W')).id;
  await db.meta.put({ key: 'settings', value: { activeWorkspaceId: workspaceId } });
  await db.jiraConnections.put(CONNECTION);
});

/** Creates a folder already configured with a JQL query. */
async function jiraFolder(): Promise<string> {
  const folder = await actions.createNode({
    workspaceId,
    parentId: null,
    type: 'folder',
    title: 'Jira',
  });
  await db.nodes.update(folder.id, {
    jira: { connectionId: CONNECTION.id, jql: 'project = ATLAS', maxResults: 50 },
  });
  return folder.id;
}

describe('saveFolderJira', () => {
  /*
   * The dialog sends only the fields it shows. A plain overwrite therefore
   * dropped everything the previous runs had written, so visiting the settings
   * un-hid every issue the user had deleted by hand — silently, and only
   * noticeable on the next refresh, when the deleted rows came back.
   */
  it('keeps the hidden issues when the query is saved unchanged', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    await sync.dismissIssueKeys(folderId, ['AT-1']);
    await db.nodes.update(folderId, {
      jira: { ...(await db.nodes.get(folderId))!.jira!, lastError: 'boom' },
    });

    await actions.saveFolderJira(folderId, {
      connectionId: CONNECTION.id,
      jql: 'project = ATLAS',
      maxResults: 50,
    });

    const saved = (await db.nodes.get(folderId))!.jira!;
    expect(saved.dismissedKeys).toEqual(['AT-1']);
    // The last error describes the connection, not the query, so it survives.
    expect(saved.lastError).toBe('boom');
  });

  /*
   * Detaching is the escape hatch from a query, so it must not take the user's
   * work with it. The rows stay as ordinary bookmarks; only the borrowed Jira
   * metadata goes away, and it goes in one transaction.
   */
  it('detaches a folder and leaves its rows as plain bookmarks', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );

    await actions.detachFolderJira(folderId);

    expect((await db.nodes.get(folderId))?.jira).toBeUndefined();
    const rows = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.jiraIssue).toBeUndefined();
    // The rows are still rows, not deleted scaffolding.
    expect(rows.every((row) => row.type === 'tab')).toBe(true);
  });

  it('forgets hidden issues when the query itself changes', async () => {
    const folderId = await jiraFolder();
    await sync.dismissIssueKeys(folderId, ['AT-1']);

    await actions.saveFolderJira(folderId, {
      connectionId: CONNECTION.id,
      jql: 'project = OTHER',
      maxResults: 50,
    });

    // A new query describes a different set of issues; the old decisions are
    // about rows the user may never see again.
    expect((await db.nodes.get(folderId))!.jira!.dismissedKeys).toBeUndefined();
  });
});

describe('normalizeBaseUrl', () => {
  it('strips trailing slashes and surrounding spaces', () => {
    expect(client.normalizeBaseUrl('  https://jira.example.com// ')).toBe(
      'https://jira.example.com',
    );
  });

  /*
   * An on-prem address is normally typed as `jira.company.com`. Without a scheme,
   * both `fetch` and the permission pattern fail, and the failure used to be
   * reported as "no permission to reach this server".
   */
  it('adds https to a bare host', () => {
    expect(client.normalizeBaseUrl('jira.company.com')).toBe('https://jira.company.com');
    expect(client.normalizeBaseUrl('jira.company.com/jira')).toBe('https://jira.company.com/jira');
  });

  it('assumes http for localhost and loopback, which on-prem runs on plain HTTP', () => {
    expect(client.normalizeBaseUrl('localhost:8080')).toBe('http://localhost:8080');
    expect(client.normalizeBaseUrl('127.0.0.1:2990/jira')).toBe('http://127.0.0.1:2990/jira');
  });

  it('keeps a scheme the user typed', () => {
    expect(client.normalizeBaseUrl('http://jira.internal/')).toBe('http://jira.internal');
    expect(client.normalizeBaseUrl('https://jira.internal:8443/jira/')).toBe(
      'https://jira.internal:8443/jira',
    );
  });
});

describe('hostPermissionPattern', () => {
  /*
   * The pattern is matched against the request's origin, so a Jira Server behind
   * `/jira` must still grant the whole origin. A path in the pattern grants
   * nothing at all.
   */
  it('drops the path but keeps the port', () => {
    expect(client.hostPermissionPattern('https://company.com/jira')).toBe(
      'https://company.com/*',
    );
    expect(client.hostPermissionPattern('http://jira.internal:8080/jira')).toBe(
      'http://jira.internal:8080/*',
    );
  });

  it('normalizes a bare host before building the pattern', () => {
    expect(client.hostPermissionPattern('jira.company.com')).toBe('https://jira.company.com/*');
  });

  it('refuses an empty or unusable address instead of building a broken pattern', () => {
    expect(() => client.hostPermissionPattern('   ')).toThrow();
  });
});

describe('describeFailure', () => {
  it('explains a captcha challenge instead of a generic 401', () => {
    expect(client.describeFailure(401, '', 'CAPTCHA_CHALLENGE')).toMatch(/капчу/);
    expect(client.describeFailure(401, '', 'AUTHENTICATED_FAILED')).toMatch(/авторизовала/);
  });

  it('passes the JQL complaint through', () => {
    const body = JSON.stringify({ errorMessages: ['Field does not exist: foo'] });
    expect(client.describeFailure(400, body)).toContain('Field does not exist: foo');
  });

  it('survives a non-JSON error body', () => {
    expect(client.describeFailure(400, '<html>oops</html>')).toMatch(/Проверьте JQL/);
  });
});

describe('jiraSearch', () => {
  it('sends the token as a bearer header and asks for specific fields', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] }));
    const result = await client.jiraSearch(CONNECTION, 'project = ATLAS', 10, fetchImpl as never);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toMatchObject({
      key: 'AT-1',
      summary: 'Summary AT-1',
      statusCategory: 'indeterminate',
      labels: ['backend'],
      dueDate: '2026-02-01',
      url: 'https://jira.example.com/browse/AT-1',
    });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://jira.example.com/rest/api/2/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(String(init.body)).fields).toContain('summary');
  });

  it('falls back to GET when the proxy rejects POST', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 405))
      .mockResolvedValueOnce(jsonResponse({ issues: [issue('AT-2')] }));
    const result = await client.jiraSearch(CONNECTION, 'project = ATLAS', 5, fetchImpl as never);
    expect(result.ok).toBe(true);
    const second = fetchImpl.mock.calls[1] as unknown as [string];
    expect(second[0]).toContain('/rest/api/2/search?');
    expect(second[0]).toContain('jql=');
  });

  it('reports a network failure without throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await client.jiraSearch(CONNECTION, 'x', 5, fetchImpl as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/Не удалось связаться/);
  });

  /*
   * The user-and-password mode is gone, but a profile that once used it still
   * has the fields until the schema upgrade runs, and a hand-edited export could
   * reintroduce them. Neither may lead to an `Authorization` header: the
   * session mode has to send nothing and let the browser's cookies speak.
   */
  it('never builds a password header, even for a stray legacy connection', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ issues: [] }));
    await client.jiraSearch(
      {
        ...CONNECTION,
        authMode: 'session',
        pat: undefined,
        basicUser: 'аня',
        basicSecret: 'п@роль',
      } as JiraConnection,
      'x',
      5,
      fetchImpl as never,
    );
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });
});

describe('syncJiraFolder', () => {
  it('creates a sleeping, pinned node per issue', async () => {
    const folderId = await jiraFolder();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ issues: [issue('AT-1'), issue('AT-2', { status: { name: 'Done', statusCategory: { key: 'done' } } })] }),
    );

    const outcome = await sync.syncJiraFolder(folderId, fetchImpl as never);

    expect(outcome).toMatchObject({ ok: true, total: 2, created: 2, updated: 0 });
    const children = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(children).toHaveLength(2);
    expect(children.every((n) => n.tabState === 'saved' && n.lockUrl === true)).toBe(true);
    expect(children.find((n) => n.jiraIssue?.key === 'AT-1')?.status).toBe('in_progress');
    expect(children.find((n) => n.jiraIssue?.key === 'AT-2')?.status).toBe('done');
    expect(children[0]?.title).toMatch(/^AT-\d — Summary/);
    const folder = await db.nodes.get(folderId);
    expect(folder?.jira?.lastTotal).toBe(2);
  });

  it('updates instead of duplicating on a second run', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({ issues: [issue('AT-1', { summary: 'Renamed upstream' })] }),
      ) as never,
    );

    expect(outcome).toMatchObject({ created: 0, updated: 1 });
    const children = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(children).toHaveLength(1);
    expect(children[0]?.title).toBe('AT-1 — Renamed upstream');
  });

  it('keeps a custom title and a note across a refresh', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [node] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(node).toBeDefined();
    await db.nodes.update(node!.id, { customTitle: 'Моя задача', inlineNote: 'не забыть' });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({ issues: [issue('AT-1', { summary: 'Upstream rename' })] }),
      ) as never,
    );

    const stored = await db.nodes.get(node!.id);
    // A user-chosen name wins: the upstream rename must not overwrite the row.
    expect(stored?.customTitle).toBe('Моя задача');
    expect(stored?.title).toBe('AT-1 — Summary AT-1');
    expect(stored?.inlineNote).toBe('не забыть');
  });

  it('marks a vanished issue stale instead of deleting it', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect(outcome.stale).toBe(1);
    const children = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(children).toHaveLength(2);
    expect(children.find((n) => n.jiraIssue?.key === 'AT-2')?.jiraIssue?.stale).toBe(true);
  });

  it('does not clear a local blocked status on a status move', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [node] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(node).toBeDefined();
    await db.nodes.update(node!.id, { status: 'blocked' });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect((await db.nodes.get(node!.id))?.status).toBe('blocked');
  });

  it('records the error on the folder and leaves children untouched', async () => {
    const folderId = await jiraFolder();
    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ errorMessages: ['bad jql'] }, 400)) as never,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('bad jql');
    const folder = await db.nodes.get(folderId);
    expect(folder?.jira?.lastError).toContain('bad jql');
    expect(await db.nodes.where('parentId').equals(folderId).count()).toBe(0);
  });

  it('refuses a folder without a connection', async () => {
    const folderId = await jiraFolder();
    await db.jiraConnections.clear();
    const outcome = await sync.syncJiraFolder(folderId, vi.fn() as never);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/Подключение/);
  });
});

describe('statusFromIssue', () => {
  it('maps the three categories', () => {
    const base = { key: 'X', summary: '', statusName: '', labels: [], url: '' };
    expect(sync.statusFromIssue({ ...base, statusCategory: 'new' })).toBe('todo');
    expect(sync.statusFromIssue({ ...base, statusCategory: 'indeterminate' })).toBe('in_progress');
    expect(sync.statusFromIssue({ ...base, statusCategory: 'done' })).toBe('done');
  });

  it('keeps a local blocked until done', () => {
    const base = { key: 'X', summary: '', statusName: '', labels: [], url: '' };
    expect(sync.statusFromIssue({ ...base, statusCategory: 'indeterminate' }, 'blocked')).toBe(
      'blocked',
    );
    expect(sync.statusFromIssue({ ...base, statusCategory: 'done' }, 'blocked')).toBe('done');
  });
});

describe('backup', () => {
  it('never writes the connection, so tokens stay out of the file', async () => {
    const backup = await import('@/lib/backup');
    await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'F',
    });
    const file = await backup.createBackup();
    // The shape is closed: an extra key would leak credentials.
    expect(Object.keys(file).sort()).toEqual(
      ['docs', 'exportedAt', 'format', 'nodes', 'version', 'workspaces'].sort(),
    );
    expect(JSON.stringify(file)).not.toContain('secret-token');
  });
});

/**
 * Edge cases a mirror accumulates in real use.
 *
 * Each of these was a way for the tree to drift from the query: a duplicate
 * after a file-away, a resurrected row after a delete, a status stuck on `done`
 * after the issue was reopened upstream.
 */
describe('syncJiraFolder edge cases', () => {
  it('runs one search for two clicks at once', async () => {
    const folderId = await jiraFolder();
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      // Slow enough that the second call lands while the first is in flight.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse({ issues: [issue('AT-1')] });
    });

    const [first, second] = await Promise.all([
      sync.syncJiraFolder(folderId, fetchImpl as never),
      sync.syncJiraFolder(folderId, fetchImpl as never),
    ]);

    expect(calls).toBe(1);
    expect(first).toEqual(second);
    // One issue, one row: the duplicate this used to create was the whole point.
    expect(await db.nodes.where('parentId').equals(folderId).count()).toBe(1);
  });

  it('updates a filed-away issue instead of duplicating it at the root', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    const sub = await actions.createNode({
      workspaceId,
      parentId: folderId,
      type: 'folder',
      title: 'Sub',
    });
    // The user files the issue into a subfolder of the query folder.
    await db.nodes.update(row!.id, { parentId: sub.id });

    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({ issues: [issue('AT-1', { summary: 'Renamed upstream' })] }),
      ) as never,
    );

    expect(outcome).toMatchObject({ created: 0, updated: 1 });
    expect(await db.nodes.where('parentId').equals(folderId).count()).toBe(1);
    const filed = await db.nodes.get(row!.id);
    expect(filed?.parentId).toBe(sub.id);
    expect(filed?.title).toBe('AT-1 — Renamed upstream');
  });

  it('keeps a row the user deleted by hand until it is asked for again', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    // Pick by key: Dexie does not promise an order for a `parentId` lookup.
    const doomed = (await db.nodes.where('parentId').equals(folderId).toArray()).find(
      (node) => node.jiraIssue?.key === 'AT-1',
    );
    await actions.deleteNode(doomed!.id, true);

    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );

    expect(outcome.created).toBe(0);
    const keys = (await db.nodes.where('parentId').equals(folderId).toArray()).map(
      (node) => node.jiraIssue?.key,
    );
    expect(keys).toEqual(['AT-2']);
    expect((await db.nodes.get(folderId))?.jira?.dismissedKeys).toEqual(['AT-1']);

    // Bringing it back is one call, so the decision is not a trap.
    await sync.restoreDismissedIssues(folderId);
    const again = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    expect(again.created).toBe(1);
  });

  it('follows an issue reopened in Jira out of done', async () => {
    const folderId = await jiraFolder();
    const done = { status: { name: 'Done', statusCategory: { key: 'done' } } };
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1', done)] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(row?.status).toBe('done');

    // Reopened upstream: the same issue, now in To Do.
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({
          issues: [issue('AT-1', { status: { name: 'To Do', statusCategory: { key: 'new' } } })],
        }),
      ) as never,
    );

    expect((await db.nodes.get(row!.id))?.status).toBe('todo');
  });

  it('clears a due date that was removed in Jira', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(row?.dueDate).toBe('2026-02-01');

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1', { duedate: null })] })) as never,
    );

    expect((await db.nodes.get(row!.id))?.dueDate).toBeUndefined();
  });

  it('picks up the only connection after a restore into a new browser', async () => {
    const folderId = await jiraFolder();
    // A backup carries the query but never the connection, so the id is stale.
    await db.nodes.update(folderId, {
      jira: { connectionId: 'from-another-browser', jql: 'project = ATLAS', maxResults: 50 },
    });

    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect(outcome.ok).toBe(true);
    const folder = await db.nodes.get(folderId);
    expect(folder?.jira?.connectionId).toBe(CONNECTION.id);
  });

  it('rewrites an address that still points at the issue after a server move', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    // The row still names the issue, but on the old host.
    await db.nodes.update(row!.id, { url: 'https://old.example.com/browse/AT-1' });
    await db.jiraConnections.put({ ...CONNECTION, baseUrl: 'https://new.example.com' });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect((await db.nodes.get(row!.id))?.url).toBe('https://new.example.com/browse/AT-1');
  });

  it('leaves an address the user pointed somewhere else alone', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    await db.nodes.update(row!.id, { url: 'https://example.com/pull/42' });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect((await db.nodes.get(row!.id))?.url).toBe('https://example.com/pull/42');
  });

  it('keeps the batch order and drops nested rows when moving a selection', async () => {
    const folder = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Move here',
    });
    const first = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'A',
    });
    const inside = await actions.createNode({
      workspaceId,
      parentId: first.id,
      type: 'tab',
      title: 'A.1',
      url: 'https://example.com/a1',
    });
    const second = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'B',
      url: 'https://example.com/b',
    });

    // `inside` is selected too, but it travels with its parent.
    const moved = await actions.moveNodes([first.id, inside.id, second.id], folder.id);

    expect(moved).toBe(2);
    const children = await db.nodes.where('parentId').equals(folder.id).toArray();
    const sorted = children.sort((a, b) => (a.order < b.order ? -1 : 1));
    expect(sorted.map((node) => node.id)).toEqual([first.id, second.id]);
    expect((await db.nodes.get(inside.id))?.parentId).toBe(first.id);
  });

  it('refuses a batch dropped inside one of its own folders', async () => {
    const parent = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Parent',
    });
    const child = await actions.createNode({
      workspaceId,
      parentId: parent.id,
      type: 'folder',
      title: 'Child',
    });

    expect(await actions.moveNodes([parent.id], child.id)).toBe(0);
    expect(await actions.moveNodes([parent.id, child.id], child.id)).toBe(0);
    expect((await db.nodes.get(parent.id))?.parentId).toBeNull();
  });
});
