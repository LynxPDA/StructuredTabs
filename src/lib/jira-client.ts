/**
 * Jira Server / Data Center REST client.
 *
 * Targets the v2 REST API, which is what on-premise installations expose; Cloud
 * uses v3 with a different auth story and is out of scope. Two auth modes are
 * supported because on-prem setups differ: the browser session (SSO cookies)
 * and a personal access token. A password never enters the extension, so there
 * is no user-and-password mode.
 *
 * The client never throws for an expected HTTP status — it returns a typed
 * failure with a localized message, because every caller has to show it anyway.
 */

import { permissionsApi } from './browser-api';
import { t } from './i18n';

/**
 * How to prove who is asking.
 *
 * There is no user-and-password mode on purpose: a password would have to be
 * stored in the database and carried in a header on every request, and a
 * personal access token does the same job while being revocable and scoped.
 */
export type JiraAuthMode = 'session' | 'pat';

export interface JiraConnection {
  id: string;
  /** Installation root, e.g. `https://jira.example.com`. No trailing slash. */
  baseUrl: string;
  authMode: JiraAuthMode;
  /** Personal access token; stored locally, never exported. */
  pat?: string;
}

export interface JiraIssue {
  key: string;
  summary: string;
  statusName: string;
  /** `new`, `indeterminate` or `done`; the stable part of a Jira status. */
  statusCategory: 'new' | 'indeterminate' | 'done' | string;
  labels: string[];
  /**
   * Raw `statusCategory.colorName` from Jira.
   *
   * Kept as the server spelled it — `default`, `blue-gray`, `inprogress` — because
   * the two naming schemes coexist across versions and the mapping to a theme
   * colour happens once, in `jira-sync`.
   */
  statusColor?: string;
  issueType?: string;
  priority?: string;
  assignee?: string;
  /** Direct browse URL, so the tab opens the issue rather than the API path. */
  url: string;
}

export type JiraResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status?: number };

/**
 * Fields requested from Jira; `*all` would pull far more than is used.
 *
 * No date is asked for. Jira Server has no built-in start or end date — both are
 * `customfield_<n>` ids that every installation numbers differently — and
 * guessing them by name is the fragile part of a mirror: a wrong pick locks a
 * field with somebody else's date. Both dates belong to the user instead.
 */
const FIELDS = ['summary', 'status', 'labels', 'issuetype', 'priority', 'assignee'];

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  // A Scheme is not optional: an on-prem address is often typed as
  // `jira.company.com`, and every consumer here (fetch and the permission
  // pattern) needs one. `localhost` and bare IPs are the on-prem default, and
  // they usually run over plain HTTP.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  const hostOnly = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed);
  return `${hostOnly ? 'http' : 'https'}://${trimmed}`;
}

/**
 * Builds the `optional_host_permissions` pattern for one installation.
 *
 * Chrome and Firefox match a host permission against the request's origin, so
 * the pattern must be an origin: a Jira Server behind `/jira` would get
 * `https://host/jira/*`, which grants nothing because the pattern's path is not
 * matched against real requests. The port, however, is part of the origin and
 * has to be kept: `http://host:8080` and `http://host` are different grants.
 */
export function hostPermissionPattern(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) throw new Error('empty Jira address');
  return `${new URL(normalized).origin}/*`;
}

/** Builds the auth header for a connection, if its mode uses one. */
function authHeaders(connection: JiraConnection): Record<string, string> {
  if (connection.authMode === 'pat' && connection.pat) {
    return { Authorization: `Bearer ${connection.pat}` };
  }
  return {};
}

/** Maps an HTTP failure onto something a user can act on. */
export function describeFailure(
  status: number,
  body: string,
  loginReason?: string | null,
): string {
  if (status === 401) {
    if (loginReason === 'CAPTCHA_CHALLENGE') {
      return t('jira.error.captcha');
    }
    return t('jira.error.unauthenticated');
  }
  if (status === 403) {
    return t('jira.error.forbidden');
  }
  if (status === 404) {
    return t('jira.error.notFound');
  }
  if (status === 400) {
    // Jira puts the JQL complaint into `errorMessages`; showing it verbatim is
    // more useful than a generic "bad request".
    try {
      const parsed = JSON.parse(body) as { errorMessages?: string[] };
      const detail = parsed.errorMessages?.join('; ');
      if (detail) return t('jira.error.rejected', { detail });
    } catch {
      // Not JSON — fall through to the generic message.
    }
    return t('jira.error.badJql');
  }
  if (status >= 500) return t('jira.error.server', { status });
  return t('jira.error.status', { status });
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT';
  body?: unknown;
  /** Per-request timeout; search on a busy instance can be slow. */
  timeoutMs?: number;
}

/**
 * Performs one API call.
 *
 * `fetch` is injected so tests can run without a server, and credentials are
 * included only in session mode: sending cookies alongside a Bearer token is
 * what triggers Jira's XSRF checks.
 */
export async function jiraRequest(
  connection: JiraConnection,
  path: string,
  options: RequestOptions = {},
  fetchImpl: typeof fetch = fetch,
): Promise<JiraResult<unknown>> {
  const url = `${normalizeBaseUrl(connection.baseUrl)}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const response = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        // Jira rejects unauthenticated XSRF-less writes otherwise.
        'X-Atlassian-Token': 'no-check',
        ...authHeaders(connection),
      },
      credentials: connection.authMode === 'session' ? 'include' : 'omit',
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        ok: false,
        status: response.status,
        message: describeFailure(
          response.status,
          text,
          response.headers.get('X-Seraph-LoginReason'),
        ),
      };
    }
    const text = await response.text();
    return { ok: true, value: text ? JSON.parse(text) : null };
  } catch (error) {
    // A CORS or DNS failure surfaces as a TypeError with no status; the most
    // common cause by far is a missing host permission or a wrong address.
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      message: aborted
        ? t('jira.error.timeout')
        : t('jira.error.network'),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Checks the connection and returns the display name of the account. */
export async function jiraMyself(
  connection: JiraConnection,
  fetchImpl: typeof fetch = fetch,
): Promise<JiraResult<string>> {
  const result = await jiraRequest(connection, '/rest/api/2/myself', {}, fetchImpl);
  if (!result.ok) return result;
  const data = result.value as { displayName?: string; name?: string } | null;
  return { ok: true, value: data?.displayName ?? data?.name ?? '' };
}

/**
 * Runs a JQL search.
 *
 * `POST /search` is used because long JQL does not fit in a query string, but
 * older proxies reject POST; the GET fallback keeps those installations working.
 */
export async function jiraSearch(
  connection: JiraConnection,
  jql: string,
  maxResults: number,
  fetchImpl: typeof fetch = fetch,
): Promise<JiraResult<JiraIssue[]>> {
  const body = { jql, maxResults, fields: FIELDS };
  let result = await jiraRequest(connection, '/rest/api/2/search', {
    method: 'POST',
    body,
  }, fetchImpl);

  /*
   * The fallback list also carries 403 and 400: a proxy that refuses the POST
   * search endpoint usually answers with one of those and an HTML body, not
   * with 405. The search is a read, so retrying it over GET changes nothing but
   * the transport.
   */
  if (
    !result.ok &&
    (result.status === 400 ||
      result.status === 403 ||
      result.status === 404 ||
      result.status === 405 ||
      result.status === 500)
  ) {
    /*
     * The GET fallback has to carry `fields` as well.
     *
     * Leaving it out made Jira answer with its default field set, so a proxy that
     * rejects POST silently dropped every field the mirror reads and the rows
     * came back with a bare key and no status, with nothing to point at.
     */
    const query = new URLSearchParams({
      jql,
      maxResults: String(maxResults),
      fields: FIELDS.join(','),
    });
    result = await jiraRequest(
      connection,
      `/rest/api/2/search?${query.toString()}`,
      {},
      fetchImpl,
    );
  }
  if (!result.ok) return result;

  const payload = result.value as { issues?: unknown[] } | null;
  const issues = Array.isArray(payload?.issues) ? payload.issues : [];
  return {
    ok: true,
    value: issues.map((raw) => toIssue(raw, connection.baseUrl)),
  };
}

interface RawIssue {
  key?: string;
  fields?: Record<string, unknown> & {
    summary?: string;
    status?: {
      name?: string;
      statusCategory?: { key?: string; colorName?: string };
    };
    labels?: string[];
    issuetype?: { name?: string };
    priority?: { name?: string };
    assignee?: { displayName?: string } | null;
  };
}

/** Converts one API issue into the shape the tree stores. */
export function toIssue(raw: unknown, baseUrl: string): JiraIssue {
  const issue = (raw ?? {}) as RawIssue;
  const fields = issue.fields ?? {};
  const key = issue.key ?? '';
  return {
    key,
    summary: fields.summary ?? key,
    statusName: fields.status?.name ?? '',
    statusCategory: fields.status?.statusCategory?.key ?? 'new',
    statusColor: fields.status?.statusCategory?.colorName,
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    issueType: fields.issuetype?.name,
    priority: fields.priority?.name,
    assignee: fields.assignee?.displayName ?? undefined,
    url: `${normalizeBaseUrl(baseUrl)}/browse/${key}`,
  };
}

/**
 * Asks for host access to one Jira installation.
 *
 * Must be called straight from a click, before any `await`: browsers reject
 * `permissions.request` without a user gesture, and a rejected request is
 * indistinguishable from the user saying no.
 *
 * The three outcomes are distinct on purpose: `granted`, `denied` (the user
 * said no) and `error` (the pattern was rejected, the API is missing, or the
 * call threw). Collapsing them into `false` is what made a malformed address
 * read as "no permission to reach this server".
 */
export type PermissionOutcome = 'granted' | 'denied' | 'error';

/**
 * Asks for host access to one Jira installation.
 *
 * The first statement must stay a synchronous `api.request` call. Firefox drops
 * the user-input flag on the first `await` inside the handler, so an `contains()`
 * check before the request used to make every prompt fail with
 * `permissions.request may only be called from a user input handler` — which the
 * catch below then reported as a refusal. Both engines answer `true` silently
 * when the origin is already granted, so the check bought nothing.
 */
export async function ensureHostPermission(baseUrl: string): Promise<PermissionOutcome> {
  const api = permissionsApi();
  if (!api) return 'error';
  let origin: string;
  try {
    origin = hostPermissionPattern(baseUrl);
  } catch {
    return 'error';
  }
  let request: Promise<boolean>;
  try {
    // Synchronously, in the click that started this call.
    request = api.request({ origins: [origin] });
  } catch {
    return 'error';
  }
  try {
    return (await request) ? 'granted' : 'denied';
  } catch {
    return 'error';
  }
}

/**
 * Whether access to an installation is already granted, without asking.
 *
 * Only for places that are not a click — a dialog opening, a status line. Never
 * put this in front of `ensureHostPermission`: awaiting it there spends the user
 * gesture Firefox needs for the prompt.
 */
export async function hasHostPermission(baseUrl: string): Promise<boolean> {
  const api = permissionsApi();
  if (!api) return false;
  try {
    return await api.contains({ origins: [hostPermissionPattern(baseUrl)] });
  } catch {
    return false;
  }
}
