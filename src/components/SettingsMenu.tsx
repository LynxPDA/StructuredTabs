/**
 * The settings popover behind the gear button.
 *
 * These are the choices that belong to the panel as a whole rather than to one
 * workspace: where new tabs land, the language, and the backups of the whole
 * database. Keeping them out of the workspace menu is what makes that menu a list
 * of workspaces again instead of a settings dump.
 *
 * The Unsorted section is the one exception, and it earns its heading: the setting
 * has that scope and nowhere else, so a heading says it once instead of a label
 * that has to say it in every language.
 */
import { useEffect, useRef } from 'react';
import { Icon } from './Icon';
import { LANGUAGES, t } from '@/lib/i18n';
import type { LanguageSetting, NewTabPlacement, Settings } from '@/lib/types';

/** Menu entries for `settings.newTabPlacement`, in display order. */
const NEW_TAB_PLACEMENTS: ReadonlyArray<{
  value: NewTabPlacement;
  label: 'settings.placement.child' | 'settings.placement.sibling' | 'settings.placement.inbox';
}> = [
  { value: 'child', label: 'settings.placement.child' },
  { value: 'sibling', label: 'settings.placement.sibling' },
  { value: 'inbox', label: 'settings.placement.inbox' },
];

export interface SettingsMenuProps {
  settings: Settings;
  /**
   * The gear button that opened this menu.
   *
   * Clicks inside it must not close the menu from `document`: the button's own
   * `onClick` is the toggle, and a `mousedown` that closed first made the
   * following `click` reopen the menu — it never shut.
   */
  anchorRef?: React.RefObject<HTMLElement | null>;
  onPatch: (patch: Partial<Settings>) => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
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
function Choice(props: { label: string; on: boolean; onSelect: () => void }) {
  const { label, on, onSelect } = props;
  return (
    <button type="button" className="menu__item" role="menuitemradio" aria-checked={on} onClick={onSelect}>
      <span>{on ? '•' : ''}</span>
      <span className="menu__item-text">{label}</span>
    </button>
  );
}

export function SettingsMenu(props: SettingsMenuProps) {
  const {
    settings,
    anchorRef,
    onPatch,
    onExportBackup,
    onImportBackup,
    onClose,
  } = props;

  const menuRef = useRef<HTMLDivElement>(null);

  // A popover inside the toolbar: a click elsewhere or Escape closes it.
  // `mousedown`, so the gear button that opened it toggles instead of reopening.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      // The anchor toggles on `click`; closing here first would reopen it.
      if (anchorRef?.current?.contains(target)) return;
      onClose();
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
  }, [anchorRef, onClose]);

  const run = (action: () => void) => () => {
    action();
    onClose();
  };

  return (
    <div className="menu menu--settings" ref={menuRef} role="menu" aria-label={t('settings.title')}>
      <div className="menu__label">{t('settings.title')}</div>

      <div className="menu__label">{t('settings.placement')}</div>
      {NEW_TAB_PLACEMENTS.map((option) => (
        <Choice
          key={option.value}
          label={t(option.label)}
          on={settings.newTabPlacement === option.value}
          onSelect={run(() => onPatch({ newTabPlacement: option.value }))}
        />
      ))}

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
      {/*
        Its own section because the setting has its own scope: it decides what a
        click does in the Unsorted list, and nothing anywhere else. Sitting between
        two panel-wide toggles, the label read as a rule for every row in the tree —
        where a single click opens a tab and a second click renames it instead.
      */}
      <div className="menu__sep" />
      <div className="menu__label">{t('inbox.title')}</div>
      <Toggle
        label={t('settings.inboxClick')}
        on={settings.inboxClickActivates !== false}
        onToggle={run(() => onPatch({ inboxClickActivates: settings.inboxClickActivates === false }))}
      />

      <div className="menu__sep" />
      <div className="menu__label">{t('settings.language')}</div>
      {LANGUAGES.map((option) => (
        <Choice
          key={option.value}
          label={t(option.labelKey)}
          on={settings.language === option.value}
          onSelect={run(() => onPatch({ language: option.value as LanguageSetting }))}
        />
      ))}

      <div className="menu__sep" />
      <div className="menu__label">{t('settings.backup')}</div>
      <button type="button" className="menu__item" onClick={run(onExportBackup)}>
        <Icon name="download" size={12} /> {t('settings.exportBackup')}
      </button>
      <button type="button" className="menu__item" onClick={run(onImportBackup)}>
        <Icon name="upload" size={12} /> {t('settings.importBackup')}
      </button>
    </div>
  );
}
