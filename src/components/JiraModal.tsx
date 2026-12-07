/**
 * Modal for the Jira connection and for a folder's JQL query.
 *
 * Two jobs share one component because they are used in sequence: configure the
 * server once, then attach a query to a folder. Access is requested on save, not
 * on install, so the extension never asks for a host the user has not named.
 */
import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import {
  ensureHostPermission,
  jiraMyself,
  normalizeBaseUrl,
  type JiraConnection,
} from '@/lib/jira-client';
import { t } from '@/lib/i18n';
import type { JiraFolderConfig } from '@/lib/types';

const AUTH_MODES: ReadonlyArray<{
  value: JiraConnection['authMode'];
  label: 'jira.auth.session' | 'jira.auth.pat' | 'jira.auth.basic';
}> = [
  { value: 'session', label: 'jira.auth.session' },
  { value: 'pat', label: 'jira.auth.pat' },
  { value: 'basic', label: 'jira.auth.basic' },
];

export interface JiraModalProps {
  /** Existing connection, when editing; `undefined` creates a new one. */
  connection?: JiraConnection;
  /** Folder being configured, when the dialog is about a query. */
  folder?: { id: string; title: string; config?: JiraFolderConfig };
  onSaveConnection: (connection: JiraConnection) => Promise<void>;
  onSaveFolder: (folderId: string, config: JiraFolderConfig) => Promise<void>;
  onClose: () => void;
}

export function JiraModal(props: JiraModalProps) {
  const { connection, folder, onSaveConnection, onSaveFolder, onClose } = props;
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [authMode, setAuthMode] = useState<JiraConnection['authMode']>(
    connection?.authMode ?? 'session',
  );
  const [pat, setPat] = useState(connection?.pat ?? '');
  const [basicUser, setBasicUser] = useState(connection?.basicUser ?? '');
  const [basicSecret, setBasicSecret] = useState(connection?.basicSecret ?? '');
  const [jql, setJql] = useState(folder?.config?.jql ?? '');
  const [maxResults, setMaxResults] = useState(folder?.config?.maxResults ?? 50);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The dialog must not scroll the panel behind it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const current = (): JiraConnection => ({
    id: connection?.id ?? crypto.randomUUID(),
    baseUrl: normalizeBaseUrl(baseUrl),
    authMode,
    pat: authMode === 'pat' ? pat.trim() || undefined : undefined,
    basicUser: authMode === 'basic' ? basicUser.trim() || undefined : undefined,
    basicSecret: authMode === 'basic' ? basicSecret || undefined : undefined,
  });

  const testConnection = async () => {
    setBusy(true);
    setStatus(t('jira.testing'));
    const target = current();
    // The permission prompt needs the click that started this call.
    const granted = await ensureHostPermission(target.baseUrl);
    if (!granted) {
      setBusy(false);
      setStatus(t('jira.noPermission'));
      return;
    }
    const result = await jiraMyself(target);
    setBusy(false);
    setStatus(
      result.ok ? t('jira.connectedAs', { name: result.value || t('jira.user') }) : result.message,
    );
  };

  const save = async () => {
    setBusy(true);
    const target = current();
    // Stored first, then the permission: the prompt can stay unanswered for a
    // long time (or never resolve at all), and the typed address is still work
    // the user must not lose to a dialog.
    await onSaveConnection(target);
    if (folder) {
      await onSaveFolder(folder.id, {
        connectionId: target.id,
        jql: jql.trim(),
        maxResults,
        // The last run's state belongs to the previous configuration.
        lastSyncedAt: folder.config?.lastSyncedAt,
      });
    }
    setBusy(false);
    onClose();
    // Asking last keeps a stalled prompt from blocking the save.
    const granted = await ensureHostPermission(target.baseUrl);
    if (!granted) setStatus(t('jira.savedNoAccess'));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-label="Jira"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal__title">
          <Icon name="link" size={13} />{' '}
          {folder
            ? t('jira.folderTitle', { title: folder.title })
            : t('jira.connectionTitle')}
        </div>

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

        {authMode === 'basic' && (
          <>
            <label className="modal__field">
              <span>{t('jira.user')}</span>
              <input
                className="props-input"
                value={basicUser}
                onChange={(event) => setBasicUser(event.target.value)}
              />
            </label>
            <label className="modal__field">
              <span>{t('jira.password')}</span>
              <input
                className="props-input"
                type="password"
                value={basicSecret}
                onChange={(event) => setBasicSecret(event.target.value)}
              />
            </label>
          </>
        )}

        {folder && (
          <>
            <label className="modal__field">
              <span>{t('jira.jql')}</span>
              <textarea
                className="props-input props-textarea"
                rows={3}
                placeholder='project = ATLAS AND status != Done ORDER BY updated DESC'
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
          </>
        )}

        {status && <div className="modal__status">{status}</div>}

        <div className="modal__actions">
          <button type="button" className="props-action" onClick={() => void testConnection()}>
            {t('jira.test')}
          </button>
          <button
            type="button"
            className="props-action"
            disabled={busy || !baseUrl.trim() || (folder ? !jql.trim() : false)}
            onClick={() => void save()}
          >
            {t('common.save')}
          </button>
          <button type="button" className="props-action" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
