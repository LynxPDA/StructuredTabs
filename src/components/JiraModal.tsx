/**
 * The two Jira dialogs: the server connection and one folder's query.
 *
 * They used to be one component, and that is what made both feel wrong: asking
 * about a folder's JQL also asked for the server address and the token, so the
 * same settings appeared in two places, and the five resulting buttons did not
 * fit in a 340px card. The connection belongs to the workspace and is set up
 * once; a folder only says which query it mirrors.
 */
import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import {
  ensureHostPermission,
  jiraMyself,
  normalizeBaseUrl,
  type JiraConnection,
  type PermissionOutcome,
} from '@/lib/jira-client';
import { t } from '@/lib/i18n';
import type { JiraFolderConfig } from '@/lib/types';

const AUTH_MODES: ReadonlyArray<{
  value: JiraConnection['authMode'];
  label: 'jira.auth.session' | 'jira.auth.pat';
}> = [
  { value: 'session', label: 'jira.auth.session' },
  { value: 'pat', label: 'jira.auth.pat' },
];

/** Shared chrome: backdrop, card, title and the keyboard escape hatch. */
function ModalFrame(props: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { title, onClose, children } = props;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      /*
       * A question opened from this dialog sits above it. It stops Escape itself,
       * so the handler here must not also close the dialog underneath: the user
       * cancelled the question, not the whole setup.
       */
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal__title">{title}</div>
        {children}
      </div>
    </div>
  );
}

/** Maps a permission outcome onto the message the user should see. */
function permissionMessage(outcome: PermissionOutcome): string | null {
  if (outcome === 'granted') return null;
  return outcome === 'error' ? t('jira.badAddress') : t('jira.noPermission');
}

export interface JiraConnectionModalProps {
  /** Existing connection, when editing; `undefined` creates a new one. */
  connection?: JiraConnection;
  /** How many folders across every workspace use this connection. */
  folderCount: number;
  onSave: (connection: JiraConnection) => Promise<void>;
  /** Deletes the stored connection; omitted when none exists. */
  onRemove?: () => Promise<void>;
  /** Shown by the panel once the dialog is gone; a refusal must not be silent. */
  onNotice: (message: string) => void;
  onClose: () => void;
}

/**
 * Server address and authentication, in one place.
 *
 * Host access is requested here because this is where the address is typed, and
 * saving must not depend on the prompt being answered: the request starts inside
 * the click, the row is written immediately, and a refusal is reported afterwards
 * by the panel.
 */
export function JiraConnectionModal(props: JiraConnectionModalProps) {
  const { connection, folderCount, onSave, onRemove, onNotice, onClose } = props;
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [authMode, setAuthMode] = useState<JiraConnection['authMode']>(
    connection?.authMode ?? 'session',
  );
  const [pat, setPat] = useState(connection?.pat ?? '');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const current = (): JiraConnection => ({
    id: connection?.id ?? crypto.randomUUID(),
    baseUrl: normalizeBaseUrl(baseUrl),
    authMode,
    pat: authMode === 'pat' ? pat.trim() || undefined : undefined,
  });

  const test = async () => {
    setBusy(true);
    setStatus(t('jira.testing'));
    const target = current();
    /*
     * The prompt needs the click that started this call, and an `await` before
     * the request consumes the gesture: Chrome then resolves it to `false`
     * without ever showing a prompt. Nothing may run between the click and here.
     */
    const outcome = await ensureHostPermission(target.baseUrl);
    const denied = permissionMessage(outcome);
    if (denied) {
      setBusy(false);
      setStatus(denied);
      return;
    }
    const result = await jiraMyself(target);
    setBusy(false);
    // An endpoint that answers without naming the user is still a success; the
    // address is what the person typed and can check at a glance.
    setStatus(
      result.ok
        ? t('jira.connectedAs', { name: result.value || target.baseUrl })
        : result.message,
    );
  };

  const save = async () => {
    setBusy(true);
    const target = current();
    /*
     * Started inside the click and deliberately not awaited: the prompt can stay
     * open for minutes or never be answered, and the address the user typed is
     * work that must not depend on a dialog being dismissed.
     */
    const permission = ensureHostPermission(target.baseUrl);
    await onSave(target);
    setBusy(false);
    onClose();
    // The dialog is gone by now, so a refusal has to be reported by the panel.
    const denied = permissionMessage(await permission);
    if (denied) onNotice(denied);
  };

  return (
    <ModalFrame title={t('jira.connectionTitle')} onClose={onClose}>
      <label className="modal__field">
        <span>{t('jira.server')}</span>
        <input
          className="props-input"
          placeholder="https://jira.example.com"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>

      <label className="modal__field">
        <span>{t('jira.auth')}</span>
        <select
          className="props-input"
          value={authMode}
          onChange={(event) => setAuthMode(event.target.value as JiraConnection['authMode'])}
        >
          {AUTH_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {t(mode.label)}
            </option>
          ))}
        </select>
      </label>

      {authMode === 'pat' && (
        <label className="modal__field">
          <span>{t('jira.token')}</span>
          <input
            className="props-input"
            type="password"
            value={pat}
            onChange={(event) => setPat(event.target.value)}
          />
        </label>
      )}

      {status && <div className="modal__status">{status}</div>}

      <div className="modal__actions">
        {onRemove && (
          <button
            type="button"
            className="props-action props-action--danger"
            title={
              folderCount
                ? t('jira.removeConnectionUsedBy', { count: folderCount })
                : undefined
            }
            onClick={() => {
              void onRemove();
            }}
          >
            {t('jira.removeConnection')}
          </button>
        )}
        <button type="button" className="props-action" onClick={() => void test()}>
          {t('jira.test')}
        </button>
        <button
          type="button"
          className="props-action"
          disabled={busy || !baseUrl.trim()}
          onClick={() => void save()}
        >
          {t('common.save')}
        </button>
        <button type="button" className="props-action" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </ModalFrame>
  );
}

export interface JiraFolderModalProps {
  folder: { id: string; title: string; config?: JiraFolderConfig };
  /** The connection the query will run against, if one is configured. */
  connection?: JiraConnection;
  onSave: (folderId: string, config: JiraFolderConfig) => Promise<void>;
  /** Switches this dialog to the connection setup. */
  onConfigureConnection: () => void;
  /** Detaches an attached folder; omitted when there is nothing to detach. */
  onDetach?: () => Promise<void>;
  onClose: () => void;
}

/** One folder's JQL query, and nothing about the server. */
export function JiraFolderModal(props: JiraFolderModalProps) {
  const { folder, connection, onSave, onConfigureConnection, onDetach, onClose } = props;
  const [jql, setJql] = useState(folder.config?.jql ?? '');
  const [maxResults, setMaxResults] = useState(folder.config?.maxResults ?? 50);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    await onSave(folder.id, {
      connectionId: connection?.id ?? folder.config?.connectionId ?? '',
      jql: jql.trim(),
      maxResults,
      // The last run's state belongs to the previous configuration.
      lastSyncedAt: folder.config?.lastSyncedAt,
    });
    setBusy(false);
    onClose();
  };

  return (
    <ModalFrame title={t('jira.folderTitle', { title: folder.title })} onClose={onClose}>
      {/*
        The server is shown, not edited: it is one setting for the whole panel and
        asking for it again here is what made the two screens disagree. The line
        doubles as the way to fix it, since a wrong address is discovered exactly
        when a query fails to run.
      */}
      <div className="modal__status modal__server">
        <Icon name="link" size={12} />
        {connection ? (
          <>
            <span className="modal__server-name">{connection.baseUrl}</span>
            <button type="button" className="modal__link" onClick={onConfigureConnection}>
              {t('jira.configureConnection')}
            </button>
          </>
        ) : (
          <>
            <span className="modal__server-name">{t('jira.noConnection')}</span>
            <button type="button" className="modal__link" onClick={onConfigureConnection}>
              {t('jira.setUpConnection')}
            </button>
          </>
        )}
      </div>

      <label className="modal__field">
        <span>{t('jira.jql')}</span>
        <textarea
          className="props-input props-textarea"
          rows={3}
          placeholder="project = ATLAS AND status != Done ORDER BY updated DESC"
          value={jql}
          onChange={(event) => setJql(event.target.value)}
        />
      </label>

      <label className="modal__field">
        <span>{t('jira.maxResults')}</span>
        <input
          className="props-input"
          type="number"
          min={1}
          max={200}
          value={maxResults}
          onChange={(event) =>
            setMaxResults(Math.min(200, Math.max(1, Number(event.target.value) || 1)))
          }
        />
      </label>

      {folder.config?.lastError && <div className="modal__status">{folder.config.lastError}</div>}

      <div className="modal__actions">
        {onDetach && (
          <button
            type="button"
            className="props-action props-action--danger"
            onClick={() => {
              void onDetach();
            }}
          >
            {t('jira.detach')}
          </button>
        )}
        <button
          type="button"
          className="props-action"
          disabled={busy || !jql.trim() || !connection}
          onClick={() => void save()}
        >
          {t('common.save')}
        </button>
        <button type="button" className="props-action" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </ModalFrame>
  );
}
