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
import type { JiraFolderConfig } from '@/lib/types';

const AUTH_LABELS: Record<JiraConnection['authMode'], string> = {
  session: 'Сессия браузера (SSO)',
  pat: 'Personal Access Token',
  basic: 'Логин и пароль',
};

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
    setStatus('Проверяю…');
    const target = current();
    // The permission prompt needs the click that started this call.
    const granted = await ensureHostPermission(target.baseUrl);
    if (!granted) {
      setBusy(false);
      setStatus('Нет разрешения на доступ к этому серверу.');
      return;
    }
    const result = await jiraMyself(target);
    setBusy(false);
    setStatus(result.ok ? `Подключено как ${result.value || 'пользователь'}` : result.message);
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
    if (!granted) setStatus('Адрес сохранён, но доступ к серверу не выдан.');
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
          <Icon name="external" size={13} />{' '}
          {folder ? `Jira для папки «${folder.title}»` : 'Подключение к Jira'}
        </div>

        <label className="modal__field">
          <span>Адрес сервера</span>
          <input
            className="props-input"
            placeholder="https://jira.example.com"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>

        <label className="modal__field">
          <span>Авторизация</span>
          <select
            className="props-input"
            value={authMode}
            onChange={(event) => setAuthMode(event.target.value as JiraConnection['authMode'])}
          >
            {Object.entries(AUTH_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        {authMode === 'pat' && (
          <label className="modal__field">
            <span>Токен</span>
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
              <span>Пользователь</span>
              <input
                className="props-input"
                value={basicUser}
                onChange={(event) => setBasicUser(event.target.value)}
              />
            </label>
            <label className="modal__field">
              <span>Пароль</span>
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
              <span>JQL</span>
              <textarea
                className="props-input props-textarea"
                rows={3}
                placeholder='project = ATLAS AND status != Done ORDER BY updated DESC'
                value={jql}
                onChange={(event) => setJql(event.target.value)}
              />
            </label>
            <label className="modal__field">
              <span>Не больше задач</span>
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
            Проверить
          </button>
          <button
            type="button"
            className="props-action"
            disabled={busy || !baseUrl.trim() || (folder ? !jql.trim() : false)}
            onClick={() => void save()}
          >
            Сохранить
          </button>
          <button type="button" className="props-action" onClick={onClose}>
            Отмена
          </button>
        </div>
      </div>
    </div>
  );
}
