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
let types: typeof import('@/lib/types');
let compareOrder: typeof import('@/lib/db')['compareOrder'];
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
      status: {
        name: 'In Progress',
        statusCategory: { key: 'indeterminate', colorName: 'inprogress' },
      },
      labels: ['backend'],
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
  types = await import('@/lib/types');
  compareOrder = (await import('@/lib/db')).compareOrder;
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
   * dropped everything the previous runs had written, and the folder looked like
   * a query that had never run — no error, no timestamp, no count.
   */
  it('keeps the state of the previous run when the query is saved', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    await db.nodes.update(folderId, {
      jira: { ...(await db.nodes.get(folderId))!.jira!, lastError: 'boom' },
    });

    await actions.saveFolderJira(folderId, {
      connectionId: CONNECTION.id,
      jql: 'project = ATLAS',
      maxResults: 50,
    });

    const saved = (await db.nodes.get(folderId))!.jira!;
    // The last error describes the connection, not the query, so it survives.
    expect(saved.lastError).toBe('boom');
    expect(saved.lastSyncedAt).toEqual(expect.any(Number));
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

  /*
   * The other detach mode exists because the two situations are opposites: a
   * typo in the query means "give me my tabs back", while an archived sprint
   * means "this was never mine to keep". Deleting the issues must still leave
   * anything the user made inside them intact.
   */
  it('removes the synced issues and lifts hand-made children on detach', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const doomed = (await db.nodes.where('parentId').equals(folderId).toArray()).find(
      (node) => node.jiraIssue?.key === 'AT-1',
    )!;
    const note = await actions.createNode({
      workspaceId,
      parentId: doomed.id,
      type: 'doc',
      title: 'Мои заметки',
    });

    await actions.detachFolderJira(folderId, 'removeIssues');

    const rows = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(rows.map((row) => row.id)).toEqual([note.id]);
    // The note moved up a level rather than dying with its old parent.
    expect((await db.nodes.get(note.id))?.parentId).toBe(folderId);
    expect(await db.nodes.get(doomed.id)).toBeUndefined();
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
      statusColor: 'inprogress',
      labels: ['backend'],
      url: 'https://jira.example.com/browse/AT-1',
    });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://jira.example.com/rest/api/2/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(String(init.body)).fields).toContain('summary');
    expect(JSON.parse(String(init.body)).fields).not.toContain('duedate');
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

  /*
   * Strict on purpose: the query owns the block's contents. An issue that falls
   * out of it leaves, and the user is not asked — the alternative was a block
   * that slowly filled with rows no query returns. The live tab is not closed;
   * it is unbound, so the page stays open and reappears in the Inbox.
   */
  /*
   * A row the user made under an issue is not part of the answer. Deleting its
   * parent used to leave it pointing at nothing: still in the database, drawn
   * nowhere, and unreachable from the tree.
   */
  it('lifts a hand-made child of a dropped issue into the folder', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const gone = (await db.nodes.where('parentId').equals(folderId).toArray()).find(
      (node) => node.jiraIssue?.key === 'AT-2',
    )!;
    const note = await actions.createNode({
      workspaceId,
      parentId: gone.id,
      type: 'doc',
      title: 'My note',
    });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    const moved = await db.nodes.get(note.id);
    expect(moved?.parentId).toBe(folderId);
    expect(await db.nodes.get(gone.id)).toBeUndefined();
    // Above the block, next to the folder's other hand-made rows.
    const ordered = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    expect(ordered.map((node) => node.title)).toEqual(['My note', 'AT-1 — Summary AT-1']);
  });

  it('deletes a row whose issue left the query and keeps the open tab', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const gone = (await db.nodes.where('parentId').equals(folderId).toArray()).find(
      (node) => node.jiraIssue?.key === 'AT-2',
    )!;
    const tab = fake.seedTab({
      windowId: 1,
      url: gone.url!,
      title: gone.title,
      active: false,
    });
    await actions.bindTab(tab.id, gone.id, tab as never);

    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    expect(outcome.removed).toBe(1);
    expect(await db.nodes.get(gone.id)).toBeUndefined();
    // The page is untouched: only the row that pointed at it is gone.
    expect(fake.tabs.has(tab.id)).toBe(true);
    expect(await db.bindings.get(tab.id)).toBeUndefined();
  });

  /*
   * The block is the query's, the rest of the folder is the user's. A subfolder
   * or a note sitting between the folder and its issues must survive a refresh
   * that deletes every issue row.
   */
  it('keeps hand-made rows when the query returns nothing', async () => {
    const folderId = await jiraFolder();
    const sub = await actions.createNode({
      workspaceId,
      parentId: folderId,
      type: 'folder',
      title: 'Мои папки',
    });
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );

    const outcome = await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [] })) as never,
    );

    expect(outcome.removed).toBe(1);
    const remaining = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(remaining.map((node) => node.id)).toEqual([sub.id]);
  });

  /*
   * The block sits under the user's rows and follows the query's `ORDER BY`.
   * Drag a row once, or restore an old backup, and the next refresh must put it
   * back where the query says — otherwise the list disagrees with Jira forever.
   */
  it('puts the block back in query order after the hand-made rows', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const note = await actions.createNode({
      workspaceId,
      parentId: folderId,
      type: 'doc',
      title: 'Вверху',
    });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-2'), issue('AT-1')] })) as never,
    );

    const rows = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    expect(rows[0]?.id).toBe(note.id);
    expect(rows.slice(1).map((node) => node.jiraIssue?.key)).toEqual(['AT-2', 'AT-1']);
  });

  /*
   * The status of a synced row is read-only in the panel, so a refresh always
   * follows Jira. The old rule kept a hand-set `blocked` across refreshes; that
   * edit can no longer be made, and keeping the rule only meant a row could drift
   * away from the board it mirrors.
   */
  it('follows Jira even when the row once carried a local status', async () => {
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

    expect((await db.nodes.get(node!.id))?.status).toBe('in_progress');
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

describe('blocked detection', () => {
  /*
   * A substring test over the status name read ordinary queues as blocked:
   * "Unblocked" contains "blocked", "Threshold review" contains "hold" and
   * "Awaiting review" contains "waiting". Whole-word patterns are what separate a
   * genuinely stopped issue from a normal column whose name happens to embed one.
   */
  it('does not read an ordinary word as a block', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusCategory: 'indeterminate' };
    for (const statusName of [
      'Unblocked',
      'Threshold review',
      'Awaiting review',
      'In Progress',
      'Code Review',
      'В работе',
      'На проверке',
    ]) {
      expect(
        sync.statusFromIssue({ ...base, statusName }),
        statusName,
      ).toBe('in_progress');
    }
  });

  it('recognises the states that really are stopped', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusCategory: 'indeterminate' };
    for (const statusName of [
      'Blocked',
      'Blocked by dependency',
      'On Hold',
      'on_hold',
      'Impeded',
      'Paused',
      'Waiting for review',
      'Заблокировано',
      'На паузе',
      'Ожидание ответа',
    ]) {
      expect(sync.statusFromIssue({ ...base, statusName }), statusName).toBe('blocked');
    }
  });

  it('still lets done win over a name that says blocked', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusName: 'Blocked' };
    expect(sync.statusFromIssue({ ...base, statusCategory: 'done' })).toBe('done');
  });
});

/*
 * A proxy that rejects POST answers the GET fallback instead. It used to drop
 * `fields`, so Jira returned its default field set — no status, no labels — and
 * every row in the block came back bare with nothing to point at.
 */
describe('field selection', () => {
  it('keeps the requested fields on the GET fallback', async () => {
    const seen: { url: string; method: string }[] = [];
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      seen.push({ url, method: init?.method ?? 'GET' });
      if ((init?.method ?? 'GET') === 'POST') return jsonResponse({}, 405);
      return jsonResponse({ issues: [] });
    });
    await client.jiraSearch(CONNECTION, 'project = X', 10, fetchMock as never);
    const fallback = seen.at(-1);
    expect(fallback?.method).toBe('GET');
    expect(decodeURIComponent(fallback?.url ?? '')).toContain('status');
  });

  it('asks for the status and never for a date', async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
      if (init?.body) bodies.push(init.body);
      return jsonResponse({ issues: [] });
    });
    await client.jiraSearch(CONNECTION, 'project = X', 10, fetchMock as never);
    const body = JSON.parse(bodies[0] ?? '{}');
    expect(body.fields).toContain('status');
    // Jira Server has no universal date field, so none is asked for at all.
    expect(body.fields).not.toContain('duedate');
    expect(body.fields.some((f: string) => f.startsWith('customfield_'))).toBe(false);
  });
});

describe('status colour', () => {
  /*
   * Jira names a status category's colour two different ways depending on the
   * version: recent installations report `default` / `inprogress` / `success`,
   * older ones the colour itself — `blue-gray`, `yellow`, `warm-red`. Both have
   * to be read, or half the on-prem servers show a grey dot for everything.
   */
  it('maps both colour naming schemes onto the theme palette', () => {
    const base = { key: 'X', summary: '', statusName: '', labels: [], url: '' };
    const modern: [string, string][] = [
      ['default', 'gray'],
      ['inprogress', 'blue'],
      ['success', 'green'],
      ['removed', 'red'],
      ['moved', 'red'],
    ];
    const legacy: [string, string][] = [
      ['blue-gray', 'gray'],
      ['medium-gray', 'gray'],
      ['yellow', 'yellow'],
      ['green', 'green'],
      ['warm-red', 'red'],
      ['red', 'red'],
    ];
    for (const [statusColor, expected] of [...modern, ...legacy]) {
      expect(
        sync.statusColorFromIssue({ ...base, statusCategory: 'indeterminate', statusColor }),
        statusColor,
      ).toBe(expected);
    }
  });

  /*
   * The dot follows Jira, not our guess about the name.
   *
   * `colorName` is the category's, so a custom column called "Blocked" reports
   * `inprogress` from the server. Painting it red overrode the colour the board
   * itself shows: on a real installation "On Hold" came out red while a
   * neighbouring queue with the same grey category stayed grey, for a difference
   * the user had no way to see. The block is marked separately now.
   */
  it('keeps the colour Jira reported for a blocking status name', () => {
    const base = { key: 'X', summary: '', labels: [], url: '' };
    expect(
      sync.statusColorFromIssue({
        ...base,
        statusName: 'Blocked',
        statusCategory: 'indeterminate',
        statusColor: 'inprogress',
      }),
    ).toBe('blue');
    expect(
      sync.statusColorFromIssue({
        ...base,
        statusName: 'On Hold',
        statusCategory: 'indeterminate',
        statusColor: 'default',
      }),
    ).toBe('gray');
  });

  it('lets done win over a stale blocking name', () => {
    const base = { key: 'X', summary: '', statusName: 'Blocked', labels: [], url: '' };
    // A closed issue is not blocked any more, whatever the old name says.
    expect(
      sync.statusColorFromIssue({ ...base, statusCategory: 'done', statusColor: 'success' }),
    ).toBe('green');
  });

  it('falls back to the category when the colour is missing or unknown', () => {
    const base = { key: 'X', summary: '', statusName: 'In Progress', labels: [], url: '' };
    expect(sync.statusColorFromIssue({ ...base, statusCategory: 'indeterminate' })).toBe('blue');
    expect(
      sync.statusColorFromIssue({ ...base, statusCategory: 'indeterminate', statusColor: 'purple' }),
    ).toBe('blue');
    expect(sync.statusColorFromIssue({ ...base, statusCategory: 'new' })).toBe('gray');
  });

  it('reads the colour out of a search answer', () => {
    const parsed = client.toIssue(
      {
        key: 'AT-1',
        fields: {
          status: { name: 'To Do', statusCategory: { key: 'new', colorName: 'default' } },
        },
      },
      'https://jira.example.com',
    );
    expect(parsed.statusColor).toBe('default');
    expect(parsed.statusName).toBe('To Do');
  });

  it('stores the colour beside the real status name', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(row?.jiraIssue?.remoteStatusName).toBe('In Progress');
    expect(row?.jiraIssue?.remoteStatusColor).toBe('blue');
  });
});

describe('dotColor', () => {
  const row = (status: string, color?: string) => ({
    status: status as never,
    jiraIssue: { key: 'AT-1', folderNodeId: 'f1', remoteStatusColor: color as never },
  });

  it('uses the colour Jira reported', () => {
    expect(types.dotColor(row('in_progress', 'yellow'))).toBe('yellow');
    expect(types.dotColor(row('todo', 'red'))).toBe('red');
  });

  /*
   * A synced row shows what Jira shows, so with no colour to show it stays
   * neutral. Borrowing the local status would paint "On Hold" red on a board that
   * shows it grey — the local status is our reading of the name, not the server's
   * answer.
   */
  it('stays neutral on a synced row whose colour is unknown', () => {
    expect(types.dotColor(row('blocked'))).toBe('gray');
    expect(types.dotColor(row('done'))).toBe('gray');
    expect(types.dotColor(row('in_progress'))).toBe('gray');
  });

  it('ignores a colour the theme cannot paint', () => {
    expect(types.dotColor(row('blocked', 'purple'))).toBe('gray');
  });

  /* A row that never came from Jira has nothing but its own status to go on. */
  it('uses the local status on a row that is not synced', () => {
    const local = (status: string) => ({ status: status as never, jiraIssue: undefined });
    expect(types.dotColor(local('blocked'))).toBe('red');
    expect(types.dotColor(local('done'))).toBe('green');
    expect(types.dotColor(local('in_progress'))).toBe('blue');
    expect(types.dotColor(local('todo'))).toBe('gray');
  });

  /*
   * Neither `status` nor `remoteStatusColor` is validated on import, so a
   * hand-edited backup can carry a value outside both tables. Returning
   * `undefined` produced `row-status--jira-undefined`, a class no rule matches,
   * and the dot disappeared instead of falling back.
   */
  it('falls back to grey when neither value is known', () => {
    expect(types.dotColor({ status: 'weird' as never, jiraIssue: undefined })).toBe('gray');
    expect(types.dotColor(row('weird', 'purple'))).toBe('gray');
  });
});

describe('statusFromIssue', () => {
  it('maps the three categories', () => {
    const base = { key: 'X', summary: '', statusName: '', labels: [], url: '' };
    expect(sync.statusFromIssue({ ...base, statusCategory: 'new' })).toBe('todo');
    expect(sync.statusFromIssue({ ...base, statusCategory: 'indeterminate' })).toBe('in_progress');
    expect(sync.statusFromIssue({ ...base, statusCategory: 'done' })).toBe('done');
  });

  /*
   * Jira has no `blocked` category: a block is a workflow status name. Checking
   * the category first put every blocked issue into `in_progress`, and the red
   * dot never appeared.
   */
  it('reads a blocking status name as blocked', () => {
    const base = { key: 'X', summary: '', labels: [], url: '' };
    for (const statusName of ['Blocked', 'On Hold', 'Impeded', 'Заблокировано', 'На паузе']) {
      expect(
        sync.statusFromIssue({ ...base, statusName, statusCategory: 'indeterminate' }),
        statusName,
      ).toBe('blocked');
    }
  });

  it('lets done win over a stale blocking name', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusName: 'Blocked' };
    // A closed issue is not blocked any more, whatever the old name says.
    expect(sync.statusFromIssue({ ...base, statusCategory: 'done' })).toBe('done');
  });

  it('does not mistake a normal name for a block', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusCategory: 'indeterminate' };
    for (const statusName of ['In Progress', 'Code Review', 'В работе', 'На проверке']) {
      expect(sync.statusFromIssue({ ...base, statusName }), statusName).toBe('in_progress');
    }
  });

  /*
   * `Блокировано` is the common short form of `Заблокировано`, and a pattern
   * anchored with `\b` cannot match it: JavaScript defines a word boundary by
   * `\w`, which is ASCII only, so there is no boundary before a Cyrillic letter.
   * The rule looked correct and matched nothing.
   */
  it('reads the unprefixed Russian block as blocked', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusCategory: 'indeterminate' };
    for (const statusName of ['Блокировано', 'Заблокировано', 'Заблокирована']) {
      expect(sync.statusFromIssue({ ...base, statusName }), statusName).toBe('blocked');
    }
  });

  /* The mirror of "Unblocked": Russian says it with a prefix, not a suffix. */
  it('does not read the Russian unblocked as blocked', () => {
    const base = { key: 'X', summary: '', labels: [], url: '', statusCategory: 'indeterminate' };
    expect(sync.statusFromIssue({ ...base, statusName: 'Разблокировано' })).toBe('in_progress');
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
    const fetchImpl = vi.fn(async (url: string) => {
      /*
       * Only the search is counted. Discovery of the custom date fields is a
       * second request that runs once per installation, and its presence here is
       * not what this test is about.
       */
      if (!String(url).includes('/rest/api/2/search')) {
        return jsonResponse([]);
      }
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

  /*
   * The block is flat and the query owns it, so a row filed into a subfolder
   * comes back up on the next refresh. What must not happen is a second copy:
   * a workspace-wide match by key is what keeps one issue to one row, wherever
   * the user had put it.
   */
  it('pulls a filed-away issue back into the block without duplicating it', async () => {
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

    expect(outcome).toMatchObject({ created: 0, updated: 1, removed: 0 });
    const filed = await db.nodes.get(row!.id);
    expect(filed?.parentId).toBe(folderId);
    expect(filed?.title).toBe('AT-1 — Renamed upstream');
    // The subfolder is the user's and stays where it was.
    expect((await db.nodes.get(sub.id))?.parentId).toBe(folderId);
  });

  /*
   * Deleting a row by hand is not a way to hide an issue: the next refresh puts
   * it back. That is the same rule as the query owning the block, seen from the
   * other side, and it is why the hide-by-hand list is gone — two ways to remove
   * a row with opposite outcomes was the confusing part.
   */
  it('brings back an issue the user deleted by hand', async () => {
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

    expect(outcome.created).toBe(1);
    const keys = (await db.nodes.where('parentId').equals(folderId).toArray()).map(
      (node) => node.jiraIssue?.key,
    );
    expect(keys.sort()).toEqual(['AT-1', 'AT-2']);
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

  /*
   * A date Jira does not hold belongs to the user: a manual start date on a task
   * whose Jira start field is empty must survive every refresh. Only a date that
   * *was* synced and has since been emptied in Jira is cleared.
   */
  it('keeps a local date that Jira does not hold', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1', { duedate: null })] })) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    await db.nodes.update(row!.id, { startDate: '2026-01-05', dueDate: '2026-01-09' });

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1', { duedate: null })] })) as never,
    );

    const after = await db.nodes.get(row!.id);
    expect(after?.startDate).toBe('2026-01-05');
    expect(after?.dueDate).toBe('2026-01-09');
  });

  /*
   * Jira Server has no built-in start or end date: both are custom fields with
   * per-installation ids, and on a real server two different fields can share the
   * name `End date`. Guessing by name locked a field with somebody else's date,
   * so the mirror does not touch either date at all — not even the issue's own
   * `duedate`, which was the last thing that silently overwrote an edit.
   */
  it('never writes a date, even one Jira does hold', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({ issues: [issue('AT-1', { duedate: '2026-02-01' })] }),
      ) as never,
    );
    const [row] = await db.nodes.where('parentId').equals(folderId).toArray();
    expect(row?.dueDate).toBeUndefined();
    expect(row?.startDate).toBeUndefined();
    // The read-only flags are gone with the feature, not merely left unset.
    expect('syncedDueDate' in (row?.jiraIssue ?? {})).toBe(false);
    expect('syncedStartDate' in (row?.jiraIssue ?? {})).toBe(false);

    await db.nodes.update(row!.id, { startDate: '2026-01-05', dueDate: '2026-01-09' });
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () =>
        jsonResponse({ issues: [issue('AT-1', { duedate: '2026-02-01' })] }),
      ) as never,
    );

    const after = await db.nodes.get(row!.id);
    expect(after?.startDate).toBe('2026-01-05');
    expect(after?.dueDate).toBe('2026-01-09');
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

  /*
   * A sleeping row is a card for an issue, so its address comes back to the issue
   * itself — that is what makes the block open the right pages after the server
   * moves. An open tab is the exception: there the user's detour is live work,
   * and rewriting the address under a running page would lose it.
   */
  it('restores the issue address on a sleeping row but never on an open tab', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const rows = await db.nodes.where('parentId').equals(folderId).toArray();
    const sleeping = rows.find((node) => node.jiraIssue?.key === 'AT-1')!;
    const running = rows.find((node) => node.jiraIssue?.key === 'AT-2')!;
    await db.nodes.update(sleeping.id, { url: 'https://example.com/pull/42' });
    await db.nodes.update(running.id, { url: 'https://example.com/pull/43' });
    const tab = fake.seedTab({
      windowId: 1,
      url: 'https://example.com/pull/43',
      title: running.title,
      active: false,
    });
    await actions.bindTab(tab.id, running.id, tab as never);

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );

    expect((await db.nodes.get(sleeping.id))?.url).toBe('https://jira.example.com/browse/AT-1');
    expect((await db.nodes.get(running.id))?.url).toBe('https://example.com/pull/43');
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

  /*
   * A row inside the block has no honest position: a refresh rewrites the order
   * around it, and an issue leaving the query takes the row with it. The guard
   * sits in `createNode`, so no caller can reintroduce the case by passing an
   * issue id as the parent.
   */
  it('never creates a hand-made row inside an issue', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1')] })) as never,
    );
    const issueRow = (await db.nodes.where('parentId').equals(folderId).toArray()).find(
      (node) => node.jiraIssue,
    )!;

    const note = await actions.createNode({
      workspaceId,
      parentId: issueRow.id,
      type: 'doc',
      title: 'Note',
    });

    expect(note.parentId).toBe(folderId);
    const ordered = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    // Above the block, not between the issues.
    expect(ordered.map((node) => node.title)).toEqual(['Note', 'AT-1 — Summary AT-1']);
  });

  it('moves single rows and batches above the Jira block, never below it', async () => {
    const folderId = await jiraFolder();
    const existing = await actions.createNode({
      workspaceId,
      parentId: folderId,
      type: 'doc',
      title: 'Existing',
    });
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const solo = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Solo',
    });
    const batchA = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Batch A',
    });
    const batchB = await actions.createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Batch B',
    });

    // Dropping a single row into the folder (e.g. onto the folder row or onto
    // the collapsed Jira separator) must place it above the block.
    await actions.moveNode(solo.id, folderId);
    // Dropping a batch right after `existing` must stay bounded by `solo` /
    // the first issue and never collide or spill under the block.
    await actions.moveNodes([batchA.id, batchB.id], folderId, null, existing.id);

    const ordered = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    expect(ordered.map((node) => node.title)).toEqual([
      'Existing',
      'Batch A',
      'Batch B',
      'Solo',
      'AT-1 — Summary AT-1',
      'AT-2 — Summary AT-2',
    ]);
  });
});

describe('hand-made rows below the Jira block', () => {
  /*
   * The block is not pinned to the bottom of the folder: a user may put a note
   * under the answers, and that note is a remark about the result. A refresh
   * that recomputed the block from "above the block" alone would climb the block
   * over the note on every sync, so the rows below act as a ceiling.
   */
  it('keeps a note that sits below the block below it across a refresh', async () => {
    const folderId = await jiraFolder();
    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-1'), issue('AT-2')] })) as never,
    );
    const note = await actions.createNode({
      workspaceId,
      parentId: folderId,
      type: 'doc',
      title: 'Итог спринта',
    });
    // Place the note under the block the way the panel does: after the last issue.
    const rows = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    const lastIssue = rows.filter((node) => node.jiraIssue).at(-1);
    if (!lastIssue) throw new Error('no issue rows');
    await actions.moveNode(note.id, folderId, null, lastIssue.id);

    await sync.syncJiraFolder(
      folderId,
      vi.fn(async () => jsonResponse({ issues: [issue('AT-2'), issue('AT-1')] })) as never,
    );

    const after = (await db.nodes.where('parentId').equals(folderId).toArray()).sort((a, b) =>
      compareOrder(a.order, b.order),
    );
    expect(after.map((node) => node.jiraIssue?.key ?? node.title)).toEqual([
      'AT-2',
      'AT-1',
      'Итог спринта',
    ]);
  });
});
