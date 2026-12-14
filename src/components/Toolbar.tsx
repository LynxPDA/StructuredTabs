import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { SettingsMenu } from './SettingsMenu';
import { WorkspaceMenu } from './WorkspaceMenu';
import { saveSettings } from '@/lib/db';
import { t } from '@/lib/i18n';
import {
  ACCENT_COLORS,
  ACCENT_KEYS,
  accentLabel,
  type AccentKey,
} from '@/lib/colors';
import { quickFilterLabel, type QuickFilter } from '@/lib/useData';
import type { PinActiveTab, RevealActiveTab, Settings, Workspace } from '@/lib/types';

/** Chips are grouped by intent: lifecycle, note type, status and deadlines. */
const FILTER_GROUPS: ReadonlyArray<{
  label:
    | 'filter.group.tabs'
    | 'filter.group.type'
    | 'filter.group.status'
    | 'filter.group.dates';
  filters: QuickFilter[];
}> = [
  { label: 'filter.group.tabs', filters: ['active', 'closed'] },
  { label: 'filter.group.type', filters: ['docs'] },
  { label: 'filter.group.status', filters: ['todo', 'in_progress', 'blocked', 'done'] },
  { label: 'filter.group.dates', filters: ['overdue'] },
];

const ANY_FILTERS = new Set<QuickFilter>(
  FILTER_GROUPS.flatMap((group) => group.filters),
);

/**
 * One compact button for the accent-colour filter.
 *
 * The popover is rendered in `document.body` and placed from the button's
 * rectangle, so it is not clipped by the narrow panel and flips at both edges.
 */
function ColorFilterButton(props: {
  value: AccentKey | null;
  onChange: (value: AccentKey | null) => void;
}) {
  const { value, onChange } = props;
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const anchor = buttonRef.current;
      if (!anchor) return;
      const box = anchor.getBoundingClientRect();
      const menu = menuRef.current?.getBoundingClientRect();
      const width = menu?.width ?? 130;
      const height = menu?.height ?? 104;
      const margin = 8;
      let left = box.left;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - margin - width);
      }
      let top = box.bottom + 4;
      if (top + height > window.innerHeight - margin) {
        top = Math.max(margin, box.top - 4 - height);
      }
      setPlace({ left, top });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = value
    ? `${t('filter.accent')}: ${accentLabel(value)}`
    : t('filter.accent');

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`color-filter__button${value ? ' has-color' : ''}`}
        data-accent={value ?? ''}
        title={open ? undefined : label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={value != null}
        onClick={() => setOpen((current) => !current)}
      >
        {value ? (
          <span
            className="color-filter__dot"
            style={{ background: ACCENT_COLORS[value] }}
          />
        ) : (
          <Icon name="palette" size={13} />
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="menu color-filter__menu"
            role="menu"
            aria-label={t('filter.accent')}
            style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
          >
            <div className="color-filter__grid">
              {ACCENT_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={value === key}
                  className={`color-filter__swatch${value === key ? ' is-on' : ''}`}
                  data-accent={key}
                  style={{ background: ACCENT_COLORS[key] }}
                  title={accentLabel(key)}
                  aria-label={accentLabel(key)}
                  onClick={() => {
                    onChange(value === key ? null : key);
                    setOpen(false);
                  }}
                />
              ))}
            </div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={value == null}
              className="menu__item color-filter__all"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              <span className="color-filter__all-mark">
                {value == null ? <Icon name="check" size={11} /> : null}
              </span>
              <span className="menu__item-text">{t('filter.accentAll')}</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

export interface ToolbarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | undefined;
  settings: Settings;
  query: string;
  onQueryChange: (q: string) => void;
  filters: ReadonlySet<QuickFilter>;
  onToggleFilter: (filter: QuickFilter) => void;
  accentFilter: AccentKey | null;
  onAccentFilterChange: (accent: AccentKey | null) => void;
  onSwitchWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onRenameWorkspace: (ws: Workspace, name: string) => void;
  onDeleteWorkspace: (ws: Workspace) => void;
  onCloseWorkspaceTabs: () => void;
  onAddTab: () => void;
  onAddFolder: () => void;
  onAddDoc: () => void;
  onCollapseAll: () => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
  /** Applies a settings patch from the settings popover. */
  onPatchSettings: (patch: Partial<Settings>) => void;
  onImportFolder: () => void;
  onOpenJira: () => void;
  /** Workspace ZIP: one workspace in and out, never touching the others. */
  onExportWorkspaceZip: () => void;
  onImportWorkspaceZip: () => void;
  /** Pins the active browser tab; disabled when it is already filed. */
  onPinActiveTab: PinActiveTab;
  /** Shows the active tab in the tree or the Inbox; disabled without a target. */
  onRevealActiveTab: RevealActiveTab;
  /** Shows or hides the search row and the filter chips. */
  onToggleShowFilter: () => void;
  /** Refreshes every Jira folder of the workspace; hidden when there are none. */
  onRefreshAllJira: () => void;
  /** How many folders mirror a JQL query right now. */
  jiraFolderCount: number;
  /** True while any of those refreshes is running. */
  jiraBusy: boolean;
}

export function Toolbar(props: ToolbarProps) {
  const {
    workspaces,
    activeWorkspace,
    settings,
    query,
    onQueryChange,
    filters,
    onToggleFilter,
    accentFilter,
    onAccentFilterChange,
    onSwitchWorkspace,
    onCreateWorkspace,
    onRenameWorkspace,
    onDeleteWorkspace,
    onCloseWorkspaceTabs,
    onAddTab,
    onAddFolder,
    onAddDoc,
    onCollapseAll,
    onExportBackup,
    onImportBackup,
    onPatchSettings,
    onImportFolder,
    onOpenJira,
    onExportWorkspaceZip,
    onImportWorkspaceZip,
    onPinActiveTab,
    onRevealActiveTab,
    onToggleShowFilter,
    onRefreshAllJira,
    jiraFolderCount,
    jiraBusy,
  } = props;

  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The two menu anchors; a click on one toggles instead of closing twice. */
  const workspaceButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Set by `/` so the field is focused on open, not on every panel mount. */
  const focusSearch = useRef(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable === true;
      if (event.key === '/' && !typing) {
        event.preventDefault();
        // The field only exists while the filter row is open.
        focusSearch.current = true;
        if (!settings.showFilter) void saveSettings({ showFilter: true });
        else searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settings.showFilter]);

  /*
   * Only a `/` press focuses the field. Focusing whenever the filter row is open
   * meant that a profile which had left it open put the caret in the search box
   * on every panel mount, so the first keystroke of the day went there instead of
   * into a rename field the user had just opened.
   */
  useEffect(() => {
    if (!settings.showFilter || !focusSearch.current) return;
    focusSearch.current = false;
    searchRef.current?.focus();
  }, [settings.showFilter]);

  return (
    <header className="toolbar">
      <div className="toolbar__row">
        <div className="toolbar__menu-anchor toolbar__menu-anchor--grow">
          <button
            ref={workspaceButtonRef}
            type="button"
            className="workspace-select"
            onClick={() => setMenuOpen((open) => !open)}
            /* The native tooltip is drawn by the browser above the panel and
               ended up on top of the open popover. */
            title={menuOpen ? undefined : t('workspace.switch')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <span className="workspace-select__name">
              {activeWorkspace?.name ?? t('workspace.none')}
            </span>
            <Icon name="chevron" size={11} style={{ transform: 'rotate(90deg)', opacity: 0.6 }} />
          </button>

          {menuOpen && (
            <WorkspaceMenu
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              anchorRef={workspaceButtonRef}
              onSwitch={onSwitchWorkspace}
              onCreate={onCreateWorkspace}
              onRename={(name) => {
                if (activeWorkspace) onRenameWorkspace(activeWorkspace, name);
              }}
              onDelete={onDeleteWorkspace}
              onCloseTabs={onCloseWorkspaceTabs}
              onExportZip={onExportWorkspaceZip}
              onImportZip={onImportWorkspaceZip}
              onImportFolder={onImportFolder}
              onOpenJira={onOpenJira}
              onClose={() => setMenuOpen(false)}
            />
          )}
        </div>

        <button
          type="button"
          className="icon-button"
          title={t('toolbar.newTab')}
          onClick={onAddTab}
        >
          {/*
            The browser's own "+" rather than a window outline: this button does
            exactly what the strip's plus does — an empty tab — and the larger
            glyph is the one that reads at a glance. The folder and note buttons
            next to it keep their nouns, so three plus signs never compete.
          */}
          <Icon name="plus" size={18} strokeWidth={1.9} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('toolbar.newFolder')}
          onClick={onAddFolder}
        >
          <Icon name="folder" size={16} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('toolbar.newDoc')}
          onClick={onAddDoc}
        >
          <Icon name="doc" size={16} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('toolbar.collapseAll')}
          onClick={onCollapseAll}
        >
          <Icon name="collapse" size={16} />
        </button>
        <button
          type="button"
          className={`icon-button${settings.showFilter ? ' is-active' : ''}`}
          title={t('toolbar.filter')}
          aria-pressed={settings.showFilter}
          onClick={onToggleShowFilter}
        >
          <Icon name="search" size={16} />
        </button>
        {/*
          One refresh for every Jira folder.

          The button only exists when the workspace actually mirrors a query:
          a permanently disabled icon would read as a broken feature, and the
          row is tight enough at 280px. It sits next to the filter rather than in
          the far-right pair because it acts on the tree, not on the panel.
        */}
        {jiraFolderCount > 0 && (
          <button
            type="button"
            className="icon-button"
            title={t('tree.jiraAll')}
            aria-label={t('tree.jiraAll')}
            disabled={jiraBusy}
            onClick={onRefreshAllJira}
          >
            <Icon name="refresh" size={16} className={jiraBusy ? 'is-spinning' : undefined} />
          </button>
        )}
        {/*
          The pair at the far right is deliberately set apart from the others:
          filing the current tab and opening settings are the two actions that
          concern the panel as a whole rather than the tree, and the pin sits next
          to the gear instead of in the row of creation buttons. It used to be the
          first icon of that row, where it read as "new tab" and vanished when the
          active tab was already filed.
        */}
        <div className="toolbar__pair">
          <button
            type="button"
            className="icon-button icon-button--locate"
            title={t('toolbar.revealActiveTab')}
            aria-label={t('toolbar.revealActiveTab')}
            disabled={!onRevealActiveTab.enabled}
            onClick={onRevealActiveTab.reveal}
          >
            <Icon name="locate" size={16} />
          </button>
          <button
            type="button"
            className={`icon-button icon-button--pin${onPinActiveTab.enabled ? '' : ' is-idle'}`}
            title={t('toolbar.pinActiveTab')}
            disabled={!onPinActiveTab.enabled}
            onClick={onPinActiveTab.pin}
          >
            <Icon name="pin" size={16} />
          </button>
        </div>
        <div className="toolbar__menu-anchor toolbar__menu-anchor--end">
          <button
            ref={settingsButtonRef}
            type="button"
            className={`icon-button${settingsOpen ? ' is-active' : ''}`}
            /* Dropped while the menu is open: a native tooltip floats above the
               popover and covers its first rows. */
            title={settingsOpen ? undefined : t('settings.title')}
            aria-label={t('settings.title')}
            aria-haspopup="menu"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <Icon name="settings" size={16} />
          </button>
          {settingsOpen && (
            <SettingsMenu
              settings={settings}
              anchorRef={settingsButtonRef}
              onPatch={onPatchSettings}
              onExportBackup={onExportBackup}
              onImportBackup={onImportBackup}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </div>
      </div>

      {settings.showFilter && (
        <>
          <div className="toolbar__row">
            <label className="search">
              <Icon name="search" size={12} />
              <input
                ref={searchRef}
                value={query}
                placeholder={t('toolbar.searchPlaceholder')}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') onQueryChange('');
                }}
              />
              {query && (
                <button
                  type="button"
                  className="search__clear"
                  title={t('common.clear')}
                  onClick={() => onQueryChange('')}
                >
                  <Icon name="close" size={11} />
                </button>
              )}
            </label>
          </div>
          <div className="chips">
            {[...ANY_FILTERS].map((filter) => (
              <button
                key={filter}
                type="button"
                className={`chip${filters.has(filter) ? ' is-on' : ''}`}
                data-filter={filter}
                aria-pressed={filters.has(filter)}
                title={t(FILTER_GROUPS.find((group) => group.filters.includes(filter))?.label ?? 'filter.group.tabs')}
                onClick={() => onToggleFilter(filter)}
              >
                {quickFilterLabel(filter)}
              </button>
            ))}
            <ColorFilterButton value={accentFilter} onChange={onAccentFilterChange} />
            {(filters.size > 0 || accentFilter !== null) && (
              <button
                type="button"
                className="chip chip--clear"
                onClick={() => {
                  for (const filter of filters) onToggleFilter(filter);
                  onAccentFilterChange(null);
                }}
              >
                {t('common.reset')}
              </button>
            )}
          </div>
        </>
      )}
    </header>
  );
}
