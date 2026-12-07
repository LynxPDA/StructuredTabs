import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { createNode } from '@/lib/actions';
import { saveSettings } from '@/lib/db';
import { LANGUAGES, t } from '@/lib/i18n';
import { quickFilterLabel, type QuickFilter } from '@/lib/useData';
import type {
  LanguageSetting,
  NewTabPlacement,
  Settings,
  TreeNode,
  Workspace,
} from '@/lib/types';

/** Chips are grouped by intent: lifecycle first, then note type, then status. */
const FILTER_GROUPS: ReadonlyArray<{
  label: 'filter.group.tabs' | 'filter.group.type' | 'filter.group.status';
  filters: QuickFilter[];
}> = [
  { label: 'filter.group.tabs', filters: ['active', 'closed'] },
  { label: 'filter.group.type', filters: ['docs'] },
  { label: 'filter.group.status', filters: ['todo', 'in_progress', 'blocked', 'done'] },
];

const ANY_FILTERS = new Set<QuickFilter>(
  FILTER_GROUPS.flatMap((group) => group.filters),
);
export { ANY_FILTERS };

/** Menu entries for `settings.newTabPlacement`, in display order. */
const NEW_TAB_PLACEMENTS: ReadonlyArray<{
  value: NewTabPlacement;
  label: 'workspace.placement.child' | 'workspace.placement.sibling' | 'workspace.placement.inbox';
}> = [
  { value: 'child', label: 'workspace.placement.child' },
  { value: 'sibling', label: 'workspace.placement.sibling' },
  { value: 'inbox', label: 'workspace.placement.inbox' },
];

export interface ToolbarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | undefined;
  settings: Settings;
  query: string;
  onQueryChange: (q: string) => void;
  filters: ReadonlySet<QuickFilter>;
  onToggleFilter: (filter: QuickFilter) => void;
  onSwitchWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onRenameWorkspace: (ws: Workspace, name: string) => void;
  onDeleteWorkspace: (ws: Workspace) => void;
  onCloseWorkspaceTabs: () => void;
  onAddFolder: () => void;
  onAddDoc: () => void;
  onCollapseAll: () => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
  /** Firefox containers; empty in Chromium, where the section stays hidden. */
  containers: ContainerOption[];
  onSetWorkspaceContainer: (cookieStoreId: string | undefined) => void;
  onSetLanguage: (language: LanguageSetting) => void;
  onImportFolder: () => void;
  onOpenJira: () => void;
  /** Shows or hides the search row and the filter chips. */
  onToggleShowFilter: () => void;
}

export interface ContainerOption {
  cookieStoreId: string;
  name: string;
  color: string;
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
    onSwitchWorkspace,
    onCreateWorkspace,
    onRenameWorkspace,
    onDeleteWorkspace,
    onCloseWorkspaceTabs,
    onAddFolder,
    onAddDoc,
    onCollapseAll,
    onExportBackup,
    onImportBackup,
    containers,
    onSetWorkspaceContainer,
    onSetLanguage,
    onImportFolder,
    onOpenJira,
    onToggleShowFilter,
  } = props;

  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(activeWorkspace?.name ?? '');
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(activeWorkspace?.name ?? '');
  }, [activeWorkspace?.name]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menuOpen]);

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
        if (!settings.showFilter) void saveSettings({ showFilter: true });
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settings.showFilter]);

  // `/` opens the search row; focus it once React has mounted the input.
  useEffect(() => {
    if (settings.showFilter) searchRef.current?.focus();
  }, [settings.showFilter]);

  return (
    <header className="toolbar">
      <div className="toolbar__row">
        <div style={{ position: 'relative', flex: '1 1 auto', minWidth: 0 }}>
          {renaming ? (
            <input
              autoFocus
              className="row-rename"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                setRenaming(false);
                if (activeWorkspace && draft.trim()) onRenameWorkspace(activeWorkspace, draft.trim());
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  setDraft(activeWorkspace?.name ?? '');
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="workspace-select"
              onClick={() => setMenuOpen((open) => !open)}
              title={t('workspace.switch')}
            >
              <span className="workspace-select__name">
                {activeWorkspace?.name ?? t('workspace.none')}
              </span>
              <Icon name="chevron" size={11} style={{ transform: 'rotate(90deg)', opacity: 0.6 }} />
            </button>
          )}

          {menuOpen && (
            <div className="menu" ref={menuRef} style={{ top: 28, left: 0 }}>
              <div className="menu__label">{t('workspace.menu')}</div>
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  className="menu__item"
                  onClick={() => {
                    onSwitchWorkspace(ws.id);
                    setMenuOpen(false);
                  }}
                >
                  <span className="menu__item-text">{ws.name}</span>
                  {ws.id === activeWorkspace?.id && <Icon name="check" size={12} />}
                </button>
              ))}
              <div className="menu__sep" />
              <button
                type="button"
                className="menu__item"
                onClick={() => {
                  onCreateWorkspace();
                  setMenuOpen(false);
                }}
              >
                <Icon name="plus" size={12} /> {t('workspace.new')}
              </button>
              {activeWorkspace && (
                <>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      setRenaming(true);
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="edit" size={12} /> {t('workspace.rename')}
                  </button>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      onCloseWorkspaceTabs();
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="close" size={12} /> {t('workspace.closeTabs')}
                  </button>
                  <div className="menu__sep" />
                  <div className="menu__label">{t('workspace.placement')}</div>
                  {NEW_TAB_PLACEMENTS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="menu__item"
                      onClick={() => {
                        void saveSettings({ newTabPlacement: option.value });
                        setMenuOpen(false);
                      }}
                    >
                      <span>{settings.newTabPlacement === option.value ? '•' : ''}</span>
                      <span className="menu__item-text">{t(option.label)}</span>
                      {settings.newTabPlacement === option.value && (
                        <Icon name="check" size={12} />
                      )}
                    </button>
                  ))}
                  {containers.length > 0 && (
                    <>
                      <div className="menu__sep" />
                      <div className="menu__label">{t('workspace.container')}</div>
                      <button
                        type="button"
                        className="menu__item"
                        onClick={() => {
                          onSetWorkspaceContainer(undefined);
                          setMenuOpen(false);
                        }}
                      >
                        <span>{activeWorkspace.cookieStoreId ? '' : '•'}</span>
                        <span className="menu__item-text">{t('workspace.noContainer')}</span>
                        {!activeWorkspace.cookieStoreId && <Icon name="check" size={12} />}
                      </button>
                      {containers.map((container) => (
                        <button
                          key={container.cookieStoreId}
                          type="button"
                          className="menu__item"
                          onClick={() => {
                            onSetWorkspaceContainer(container.cookieStoreId);
                            setMenuOpen(false);
                          }}
                        >
                          <span
                            className="container-dot"
                            style={{ background: container.color }}
                            aria-hidden="true"
                          />
                          <span className="menu__item-text">{container.name}</span>
                          {activeWorkspace.cookieStoreId === container.cookieStoreId && (
                            <Icon name="check" size={12} />
                          )}
                        </button>
                      ))}
                    </>
                  )}
                  <div className="menu__sep" />
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() =>
                      void saveSettings({ syncTabOrder: !settings.syncTabOrder })
                    }
                  >
                    <Icon
                      name={settings.syncTabOrder ? 'check' : 'chevron'}
                      size={12}
                      style={{ opacity: settings.syncTabOrder ? 1 : 0.25 }}
                    />
                    <span className="menu__item-text">{t('workspace.syncTabOrder')}</span>
                  </button>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() =>
                      void saveSettings({ confirmDelete: settings.confirmDelete === false })
                    }
                  >
                    <Icon
                      name={settings.confirmDelete === false ? 'chevron' : 'check'}
                      size={12}
                      style={{ opacity: settings.confirmDelete === false ? 0.25 : 1 }}
                    />
                    <span className="menu__item-text">{t('workspace.confirmDelete')}</span>
                  </button>
                  <div className="menu__sep" />
                  <div className="menu__label">Language</div>
                  {LANGUAGES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="menu__item"
                      onClick={() => {
                        onSetLanguage(option.value);
                        setMenuOpen(false);
                      }}
                    >
                      <span>{settings.language === option.value ? '•' : ''}</span>
                      <span className="menu__item-text">{option.label}</span>
                      {settings.language === option.value && <Icon name="check" size={12} />}
                    </button>
                  ))}
                  <div className="menu__sep" />
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      onExportBackup();
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="download" size={12} /> {t('workspace.exportBackup')}
                  </button>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      onImportBackup();
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="upload" size={12} /> {t('workspace.importBackup')}
                  </button>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      onImportFolder();
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="folder-import" size={12} /> {t('workspace.importFolder')}
                  </button>
                  <button
                    type="button"
                    className="menu__item"
                    onClick={() => {
                      onOpenJira();
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="link" size={12} /> {t('workspace.jira')}
                  </button>
                  <div className="menu__sep" />
                  <button
                    type="button"
                    className="menu__item is-danger"
                    onClick={() => {
                      onDeleteWorkspace(activeWorkspace);
                      setMenuOpen(false);
                    }}
                  >
                    <Icon name="trash" size={12} /> {t('workspace.delete')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="icon-button"
          title={t('toolbar.newFolder')}
          onClick={onAddFolder}
        >
          <Icon name="folder-plus" size={13} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('toolbar.newDoc')}
          onClick={onAddDoc}
        >
          <Icon name="doc-plus" size={13} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('toolbar.collapseAll')}
          onClick={onCollapseAll}
        >
          <Icon name="collapse" size={13} />
        </button>
        <button
          type="button"
          className={`icon-button${settings.showFilter ? ' is-active' : ''}`}
          title={t('toolbar.filter')}
          aria-pressed={settings.showFilter}
          onClick={onToggleShowFilter}
        >
          <Icon name="search" size={13} />
        </button>
        <button
          type="button"
          className={`icon-button${settings.showInbox ? ' is-active' : ''}`}
          title={t('toolbar.inbox')}
          onClick={() => void saveSettings({ showInbox: !settings.showInbox })}
        >
          <Icon name="inbox" size={13} />
        </button>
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
                aria-pressed={filters.has(filter)}
                title={t(FILTER_GROUPS.find((group) => group.filters.includes(filter))?.label ?? 'filter.group.tabs')}
                onClick={() => onToggleFilter(filter)}
              >
                {quickFilterLabel(filter)}
              </button>
            ))}
            {filters.size > 0 && (
              <button
                type="button"
                className="chip chip--clear"
                onClick={() => {
                  for (const filter of filters) onToggleFilter(filter);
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

/** Adds a folder at the root of the workspace. */
export async function addRootFolder(workspaceId: string): Promise<TreeNode> {
  return createNode({
    workspaceId,
    parentId: null,
    type: 'folder',
    title: t('node.defaultFolder'),
  });
}
