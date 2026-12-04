/**
 * Jira Server / Data Center REST client.
 *
 * Targets the v2 REST API, which is what on-premise installations expose; Cloud
 * uses v3 with a different auth story and is out of scope. Three auth modes are
 * supported because on-prem setups differ: the browser session (SSO cookies),
 * a personal access token, and basic auth.
 *
 * The client never throws for an expected HTTP status — it returns a typed
 * failure with a Russian message, because every caller has to show it anyway.
 */

import { permissionsApi } from './browser-api';

export type JiraAuthMode = 'session' | 'pat' | 'basic';

export interface JiraConnection {
  id: string;
  /** Installation root, e.g. `https://jira.example.com`. No trailing slash. */
  baseUrl: string;
  authMode: JiraAuthMode;
  /** Personal access token; stored locally, never exported. */
  pat?: string;
  basicUser?: string;
  basicSecret?: string;
}

export interface JiraIssue {
  key: string;
  summary: string;
  statusName: string;
  /** `new`, `indeterminate` or `done`; the stable part of a Jira status. */
  statusCategory: 'new' | 'indeterminate' | 'done' | string;
  labels: string[];
  dueDate?: string;
  issueType?: string;
  priority?: string;
  assignee?: string;
  /** Direct browse URL, so the tab opens the issue rather than the API path. */
  url: string;
}

export type JiraResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status?: number };

/** Fields requested from Jira; `*all` would pull far more than is used. */
const FIELDS = [
  'summary',
  'status',
  'labels',
  'duedate',
  'issuetype',
  'priority',
  'assignee',
];

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** Builds the auth header for a connection, if its mode uses one. */
function authHeaders(connection: JiraConnection): Record<string, string> {
  if (connection.authMode === 'pat' && connection.pat) {
    return { Authorization: `Bearer ${connection.pat}` };
  }
  if (connection.authMode === 'basic' && connection.basicUser) {
    const raw = `${connection.basicUser}:${connection.basicSecret ?? ''}`;
    // `btoa` needs latin1; a Cyrillic password would throw without this.
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { Authorization: `Basic ${btoa(binary)}` };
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
      return 'Jira требует капчу. Войдите в Jira в этом браузере и повторите.';
    }
    return 'Jira не авторизовала запрос. Войдите в Jira в браузере или используйте токен.';
  }
  if (status === 403) {
    return 'Нет доступа к Jira. Проверьте права пользователя или токен.';
  }
  if (status === 404) {
    return 'Эндпоинт Jira не найден. Проверьте адрес сервера.';
  }
  if (status === 400) {
    // Jira puts the JQL complaint into `errorMessages`; showing it verbatim is
    // more useful than a generic "bad request".
    try {
      const parsed = JSON.parse(body) as { errorMessages?: string[] };
      const detail = parsed.errorMessages?.join('; ');
      if (detail) return `Jira отклонила запрос: ${detail}`;
    } catch {
      // Not JSON — fall through to the generic message.
    }
    return 'Jira отклонила запрос. Проверьте JQL.';
  }
  if (status >= 500) return `Jira ответила ошибкой ${status}. Попробуйте позже.`;
  return `Jira ответила ошибкой ${status}.`;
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
        ? 'Jira не ответила за 15 секунд.'
        : 'Не удалось связаться с Jira. Проверьте адрес и разрешение на доступ к сайту.',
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

  if (!result.ok && (result.status === 404 || result.status === 405 || result.status === 500)) {
    const query = new URLSearchParams({ jql, maxResults: String(maxResults) });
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
  return { ok: true, value: issues.map((raw) => toIssue(raw, connection.baseUrl)) };
}

interface RawIssue {
  key?: string;
  fields?: {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    labels?: string[];
    duedate?: string | null;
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
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    dueDate: fields.duedate ?? undefined,
    issueType: fields.issuetype?.name,
    priority: fields.priority?.name,
    assignee: fields.assignee?.displayName ?? undefined,
    url: `${normalizeBaseUrl(baseUrl)}/browse/${key}`,
  };
}

/**
 * Asks for host access to one Jira instance.
 *
 * Must be called from a user gesture: browsers reject `permissions.request`
 * outside a click handler, and a rejected request looks identical to a denial.
 * Firefox grants the origin without a prompt in some configurations, so `true`
 * from `contains` short-circuits the call.
 */
export async function ensureHostPermission(baseUrl: string): Promise<boolean> {
  const origin = `${normalizeBaseUrl(baseUrl)}/*`;
  const api = permissionsApi();
  if (!api) return false;
  try {
    if (await api.contains({ origins: [origin] })) return true;
    return await api.request({ origins: [origin] });
  } catch {
    return false;
  }
}
