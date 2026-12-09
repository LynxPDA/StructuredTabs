/**
 * The settings popover behind the gear button.
 *
 * These are the choices that belong to the panel as a whole rather than to one
 * workspace: where new tabs land, which container its tabs open in, the language,
 * and the backups of the whole database. Keeping them out of the workspace menu
 * is what makes that menu a list of workspaces again instead of a settings dump.
 */
import { useEffect, useRef } from 'react';
import { Icon } from './Icon';
import { LANGUAGES, t } from '@/lib/i18n';
import type { AutoSnapshot } from '@/lib/snapshots';
import type {
  LanguageSetting,
  NewTabPlacement,
  Settings,
  Workspace,
} from '@/lib/types';

/** Menu entries for `settings.newTabPlacement`, in display order. */
const NEW_TAB_PLACEMENTS: ReadonlyArray<{
  value: NewTabPlacement;
  label: 'settings.placement.child' | 'settings.placement.sibling' | 'settings.placement.inbox';
}> = [
  { value: 'child', label: 'settings.placement.child' },
  { value: 'sibling', label: 'settings.placement.sibling' },
  { value: 'inbox', label: 'settings.placement.inbox' },
];

export interface ContainerOption {
  cookieStoreId: string;
  name: string;
  color: string;
}

export interface SettingsMenuProps {
  settings: Settings;
  activeWorkspace: Workspace | undefined;
  /** Firefox containers; empty in Chromium, where the section stays hidden. */
  containers: ContainerOption[];
  snapshots: AutoSnapshot[];
  onPatch: (patch: Partial<Settings>) => void;
  onSetWorkspaceContainer: (cookieStoreId: string | undefined) => void;
  onExportBackup: () => void;
  /** Plain JSON keeps working for builds that predate the archive. */
  onExportBackupJson: () => void;
  onImportBackup: () => void;
  /** Writes a manual point in the ring buffer. */
  onSnapshot: () => void;
  onRestoreSnapshot: (id: string) => void;
  onClose: () => void;
}

/** A row that toggles a boolean setting. */
function Toggle(props: { label: string; on: boolean; onToggle: () => void }) {
  const { label, on, onToggle } = props;
  return (
    <button type="button" className="menu__item" role="menuitemcheckbox" aria-checked={on} onClick={onToggle}>
      <Icon name={on ? 'check' : 'chevron'} size={12} style={{ opacity: on ? 1 : 0.25 }} />
      <span className="menu__item-text">{label}</span>
    </button>
  );
}

/** A row that is selected among several; the dot marks the active value. */
function Choice(props: { label: string; on: boolean; onSelect: () => void; dot?: string }) {
  const { label, on, onSelect, dot } = props;
  return (
    <button type="button" className="menu__item" role="menuitemradio" aria-checked={on} onClick={onSelect}>
      {dot ? (
        <span className="container-dot" style={{ background: dot }} aria-hidden="true" />
      ) : (
        <span>{on ? '•' : ''}</span>
      )}
      <span className="menu__item-text">{label}</span>
      {dot && on && <Icon name="check" size={12} />}
    </button>
  );
}

export function SettingsMenu(props: SettingsMenuProps) {
  const {
    settings,
    activeWorkspace,
    containers,
    snapshots,
    onPatch,
    onSetWorkspaceContainer,
    onExportBackup,
    onExportBackupJson,
    onImportBackup,
    onSnapshot,
    onRestoreSnapshot,
    onClose,
  } = props;

  const menuRef = useRef<HTMLDivElement>(null);

  // A popover inside the toolbar: a click elsewhere or Escape closes it.
  // `mousedown`, so the gear button that opened it toggles instead of reopening.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const run = (action: () => void) => () => {
    action();
    onClose();
  };

  return (
    <div className="menu menu--settings" ref={menuRef} role="menu" aria-label={t('settings.title')}>
      <div className="menu__label">{t('settings.title')}</div>

      <div className="menu__label menu__label--sub">{t('settings.placement')}</div>
      {NEW_TAB_PLACEMENTS.map((option) => (
        <Choice
          key={option.value}
          label={t(option.label)}
          on={settings.newTabPlacement === option.value}
          onSelect={run(() => onPatch({ newTabPlacement: option.value }))}
        />
      ))}

      {containers.length > 0 && (
        <>
          <div className="menu__sep" />
          <div className="menu__label">{t('settings.container')}</div>
          <Choice
            label={t('settings.noContainer')}
            on={!activeWorkspace?.cookieStoreId}
            onSelect={run(() => onSetWorkspaceContainer(undefined))}
          />
          {containers.map((container) => (
            <Choice
              key={container.cookieStoreId}
              label={container.name}
              dot={container.color}
              on={activeWorkspace?.cookieStoreId === container.cookieStoreId}
              onSelect={run(() => onSetWorkspaceContainer(container.cookieStoreId))}
            />
          ))}
        </>
      )}

      <div className="menu__sep" />
      <Toggle
        label={t('settings.autoBind')}
        on={settings.autoBindOnRestore !== false}
        onToggle={run(() => onPatch({ autoBindOnRestore: settings.autoBindOnRestore === false }))}
      />
      <Toggle
        label={t('settings.confirmDelete')}
        on={settings.confirmDelete !== false}
        onToggle={run(() => onPatch({ confirmDelete: settings.confirmDelete === false }))}
      />

      <div className="menu__sep" />
      <div className="menu__label">{t('settings.language')}</div>
      {LANGUAGES.map((option) => (
        <Choice
          key={option.value}
          label={option.label}
          on={settings.language === option.value}
          onSelect={run(() => onPatch({ language: option.value as LanguageSetting }))}
        />
      ))}

      <div className="menu__sep" />
      <div className="menu__label">{t('settings.backup')}</div>
      <button type="button" className="menu__item" onClick={run(onExportBackup)}>
        <Icon name="download" size={12} /> {t('settings.exportBackup')}
      </button>
      <button type="button" className="menu__item" onClick={run(onExportBackupJson)}>
        <Icon name="download" size={12} /> {t('settings.exportBackupJson')}
      </button>
      <button type="button" className="menu__item" onClick={run(onImportBackup)}>
        <Icon name="upload" size={12} /> {t('settings.importBackup')}
      </button>
      <button type="button" className="menu__item" onClick={run(onSnapshot)}>
        <Icon name="plus" size={12} /> {t('settings.snapshotNow')}
      </button>

      {/*
        Automatic snapshots: the tree is the only copy of the user's notes, so
        the moments that replaced it keep a way back. Only the reason and the size
        are listed — the payload would not fit in a sidebar popover.
      */}
      {snapshots.length > 0 && (
        <>
          <div className="menu__label menu__label--sub">{t('settings.snapshots')}</div>
          {snapshots.map((snapshot) => (
            <button
              key={snapshot.id}
              type="button"
              className="menu__item menu__item--snapshot"
              onClick={run(() => onRestoreSnapshot(snapshot.id))}
              title={t('settings.snapshotHint')}
            >
              <Icon name="refresh" size={12} />
              <span className="menu__item-text">
                {t(`settings.snapshot.${snapshot.reason}`)}{' '}
                <span className="menu__sub">
                  {new Date(snapshot.createdAt).toLocaleTimeString(undefined, {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  {' · '}
                  {snapshot.nodes}
                </span>
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}
