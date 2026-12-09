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
  type PermissionOutcome,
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
  /** Shown by the panel once the dialog is gone; the modal cannot report it itself. */
  onNotice: (message: string) => void;
  onSaveFolder: (folderId: string, config: JiraFolderConfig) => Promise<void>;
  /** Detaches an attached folder; omitted when there is nothing to detach. */
  onDetach?: () => Promise<void>;
  /** Deletes the stored server connection; omitted when none exists. */
  onRemoveConnection?: () => Promise<void>;
  /** Brings back issues the user deleted by hand. */
  onRestoreDismissed?: () => Promise<void>;
  /** How many issues are currently hidden by hand. */
  dismissedCount?: number;
  onClose: () => void;
}

export function JiraModal(props: JiraModalProps) {
  const {
    connection,
    folder,
    onSaveConnection,
    onSaveFolder,
    onNotice,
    onDetach,
    onRemoveConnection,
    onRestoreDismissed,
    dismissedCount,
    onClose,
  } = props;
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

  /** Maps a permission outcome onto the message the user should see. */
  const permissionMessage = (outcome: PermissionOutcome): string | null => {
    if (outcome === 'granted') return null;
    return outcome === 'error' ? t('jira.badAddress') : t('jira.noPermission');
  };

  const testConnection = async () => {
    setBusy(true);
    setStatus(t('jira.testing'));
    const target = current();
    /*
     * The prompt needs the click that started this call, and an `await` before
     * the request consumes the gesture: Chrome then resolves it to `false`
     * without ever showing a prompt. Nothing may run between the click and
     * here — not a state update, not a save.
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
    setStatus(
      result.ok ? t('jira.connectedAs', { name: result.value || t('jira.user') }) : result.message,
    );
  };

  const save = async () => {
    setBusy(true);
    const target = current();
    /*
     * The request has to start inside the click, before any `await`, or the
     * gesture is consumed and Chrome answers `false` without a prompt. It must
     * not be awaited before saving either: the prompt can stay open for minutes
     * or never be answered, and the address the user typed is work that must
     * not depend on a dialog being dismissed.
     */
    const permission = ensureHostPermission(target.baseUrl);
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
    // The dialog is gone by now, so a refusal has to be reported by the panel.
    const denied = permissionMessage(await permission);
    if (denied) onNotice(denied);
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

        {dismissedCount ? (
          <div className="modal__status">
            {t('tree.jiraDismissed', { count: dismissedCount })}
            {onRestoreDismissed && (
              <button
                type="button"
                className="props-action"
                onClick={() => {
                  void onRestoreDismissed();
                  onClose();
                }}
              >
                {t('tree.jiraRestoreDismissed')}
              </button>
            )}
          </div>
        ) : null}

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
          {onDetach && (
            <button
              type="button"
              className="props-action"
              onClick={() => {
                void onDetach();
              }}
            >
              {t('jira.detach')}
            </button>
          )}
          {onRemoveConnection && (
            <button
              type="button"
              className="props-action props-action--danger"
              onClick={() => {
                void onRemoveConnection();
              }}
            >
              {t('jira.removeConnection')}
            </button>
          )}
          <button type="button" className="props-action" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
