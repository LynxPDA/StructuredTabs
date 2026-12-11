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
  dueDate?: string;
  /** Start of the work, when the installation has such a field. */
  startDate?: string;
  /**
   * End of the work from a `Target end` / `End date` field.
   *
   * A separate value from `dueDate` on purpose: `duedate` is the field Jira
   * itself calls the deadline and wins whenever both exist. Only the client sees
   * both, so the precedence is decided in one place.
   */
  endDate?: string;
  /** The issue carries Jira's "Flagged" marker, which is how a block is shown. */
  flagged?: boolean;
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

/**
 * Custom fields that hold more than `duedate` does, found by name.
 *
 * Jira Server/DC has no built-in start or end date: both are custom fields, and
 * their numeric ids differ per installation (`customfield_10901` here,
 * `customfield_10061` there). Only `/rest/api/2/field` names them, so the ids are
 * discovered once per connection and cached.
 */
export interface JiraDateFields {
  /** Custom field holding the work start, when one exists. */
  start?: string;
  /** Custom field holding the work end, when one exists. */
  end?: string;
  /** The "Flagged" checkbox field; its presence is what marks a block. */
  flagged?: string;
}

/**
 * Name fragments that identify the interesting custom fields.
 *
 * Installations are not consistent: a stock Server calls them `Start date` and
 * `End date`, Jira Plans ships `Target start` and `Target end`, and a localized
 * instance uses its own language. Matching is done on the lowercased name and
 * limited to date-ish field types, so `Sprint end (reminder)` text field is not
 * mistaken for the end date.
 */
const START_NAMES = ['start date', 'target start', 'date de d\u00e9but', '\u0434\u0430\u0442\u0430 \u043d\u0430\u0447\u0430\u043b\u0430'];
/*
 * "due date" is deliberately absent. `duedate` is a system field with a stable
 * id and is already requested; a custom field that happens to share the name
 * would be picked as the end-date fallback and could then fill `dueDate` from a
 * field Jira does not consider the deadline — the exact opposite of the rule
 * that `duedate` wins.
 */
const END_NAMES = ['end date', 'target end', 'date de fin', '\u0434\u0430\u0442\u0430 \u043e\u043a\u043e\u043d\u0447\u0430\u043d\u0438\u044f'];

interface RawField {
  id?: string;
  name?: string;
  schema?: { type?: string; custom?: string };
}

/** True when a field's schema stores a calendar day (not a timestamp or text). */
function isDateField(field: RawField): boolean {
  const type = field.schema?.type ?? '';
  if (type === 'date' || type === 'datetime') return true;
  /*
   * The custom key is the fallback, not a duplicate check: some installations and
   * proxies omit `schema.type` while keeping `schema.custom`, and a date field
   * without the picker type would then be invisible to discovery.
   */
  const custom = field.schema?.custom ?? '';
  return custom.includes('datepicker') || custom.includes('datetime');
}

/** True when the field is the multicheckbox Jira uses for "Flagged". */
function isFlagField(field: RawField): boolean {
  const custom = field.schema?.custom ?? '';
  return custom.includes('multicheckboxes') || custom.includes('multiselect');
}

/**
 * Picks the date and flag fields out of `/rest/api/2/field`.
 *
 * The first match wins and the three results are independent: an installation
 * with only an end date still gets `end`. `duedate` is never replaced — it is a
 * system field with a stable id, so a custom field that happens to be called
 * "Due date" only fills in when the real one is empty.
 */
export function pickDateFields(fields: readonly RawField[]): JiraDateFields {
  const result: JiraDateFields = {};
  for (const field of fields) {
    const id = field.id;
    if (!id?.startsWith('customfield_')) continue;
    const name = (field.name ?? '').toLowerCase();
    if (isDateField(field)) {
      if (!result.start && START_NAMES.some((needle) => name.includes(needle))) result.start = id;
      else if (!result.end && END_NAMES.some((needle) => name.includes(needle))) result.end = id;
      continue;
    }
    // The flag field carries the word "Flagged" in every locale Jira ships.
    if (!result.flagged && isFlagField(field) && name.includes('flag')) result.flagged = id;
  }
  return result;
}

/** Cache per installation: the field list does not change between refreshes. */
const fieldCache = new Map<string, JiraDateFields>();

/**
 * Discovers the custom date fields of one installation, once.
 *
 * A failure is not fatal: the refresh continues with `duedate` alone, which is
 * all a stock installation has anyway. The empty result is cached too, so a
 * server that refuses `/field` is asked once per session rather than on every
 * refresh.
 */
export async function discoverDateFields(
  connection: JiraConnection,
  fetchImpl: typeof fetch = fetch,
): Promise<JiraDateFields> {
  const cacheKey = normalizeBaseUrl(connection.baseUrl);
  const cached = fieldCache.get(cacheKey);
  if (cached) return cached;
  const result = await jiraRequest(connection, '/rest/api/2/field', {}, fetchImpl);
  const picked = result.ok && Array.isArray(result.value)
    ? pickDateFields(result.value as RawField[])
    : {};
  fieldCache.set(cacheKey, picked);
  return picked;
}

/**
 * Forgets the discovered fields of one installation, or of all of them.
 *
 * Keyed by URL, so saving a different address for the same connection id would
 * otherwise keep answering with the old server's field ids — and every test in a
 * suite shares the module cache. Called from `saveJiraConnection`.
 */
export function clearFieldCache(baseUrl?: string): void {
  if (baseUrl === undefined) fieldCache.clear();
  else fieldCache.delete(normalizeBaseUrl(baseUrl));
}

/**
 * Normalises a Jira date to `YYYY-MM-DD`.
 *
 * `duedate` is already a calendar day, but custom date fields may come back as
 * a timestamp (`2026-02-01T00:00:00.000+0300`), and a stored timestamp would
 * shift the day across time zones.
 */
export function toIsoDay(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return match ? match[1] : undefined;
}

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
  dateFields: JiraDateFields = {},
): Promise<JiraResult<JiraIssue[]>> {
  /*
   * The custom date ids are only known after `/field` has been read, so they are
   * appended here rather than to the module constant. Asking for a field that
   * does not exist is an error in Jira, hence the conditional spread.
   */
  const extra = [dateFields.start, dateFields.end, dateFields.flagged].filter(
    (id): id is string => Boolean(id),
  );
  const fields = extra.length ? [...FIELDS, ...extra] : FIELDS;
  const body = { jql, maxResults, fields };
  let result = await jiraRequest(connection, '/rest/api/2/search', {
    method: 'POST',
    body,
  }, fetchImpl);

  if (!result.ok && (result.status === 404 || result.status === 405 || result.status === 500)) {
    /*
     * The GET fallback has to carry `fields` as well.
     *
     * Leaving it out made Jira answer with its default field set, which does not
     * include the discovered `customfield_*` ids: on an installation that rejects
     * POST (older proxies do) the start date, end date and flag were silently
     * missing from every answer, and nothing said why.
     */
    const query = new URLSearchParams({
      jql,
      maxResults: String(maxResults),
      fields: fields.join(','),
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
    value: issues.map((raw) => toIssue(raw, connection.baseUrl, dateFields)),
  };
}

interface RawIssue {
  key?: string;
  fields?: Record<string, unknown> & {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    labels?: string[];
    duedate?: string | null;
    issuetype?: { name?: string };
    priority?: { name?: string };
    assignee?: { displayName?: string } | null;
  };
}

/** True when a `Flagged` field value means the issue is actually flagged. */
function isFlagged(raw: unknown): boolean {
  if (raw === true) return true;
  if (typeof raw === 'string') return raw.trim().length > 0;
  if (Array.isArray(raw)) {
    // Jira answers `[{"value": "Impediment"}]` for the multicheckbox field.
    return raw.some((entry) => {
      if (typeof entry === 'string') return entry.trim().length > 0;
      const value = (entry as { value?: unknown } | null)?.value;
      return typeof value === 'string' && value.trim().length > 0;
    });
  }
  return false;
}

/** Converts one API issue into the shape the tree stores. */
export function toIssue(
  raw: unknown,
  baseUrl: string,
  dateFields: JiraDateFields = {},
): JiraIssue {
  const issue = (raw ?? {}) as RawIssue;
  const fields = issue.fields ?? {};
  const key = issue.key ?? '';
  /*
   * `duedate` is the deadline Jira itself shows and wins whenever it is set. A
   * `Target end` custom field is a plan's window, not the deadline, so it only
   * fills in for an issue whose due date is empty.
   */
  const dueDate = toIsoDay(fields.duedate) ?? (dateFields.end ? toIsoDay(fields[dateFields.end]) : undefined);
  return {
    key,
    summary: fields.summary ?? key,
    statusName: fields.status?.name ?? '',
    statusCategory: fields.status?.statusCategory?.key ?? 'new',
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    dueDate,
    startDate: dateFields.start ? toIsoDay(fields[dateFields.start]) : undefined,
    endDate: dateFields.end ? toIsoDay(fields[dateFields.end]) : undefined,
    flagged: dateFields.flagged ? isFlagged(fields[dateFields.flagged]) : false,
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
