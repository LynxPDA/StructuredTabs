/**
 * The workspace menu.
 *
 * Everything that belongs to *a workspace as a whole* lives here: which one is
 * active, its name, its tabs, and the data that can be moved in and out of it.
 * Settings that apply to the panel itself — placement, containers, language,
 * backups — used to share this list, which made a six-item menu read as a
 * settings dump. They now live behind the gear button.
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { t } from '@/lib/i18n';
import type { Workspace } from '@/lib/types';

export interface WorkspaceMenuProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | undefined;
  /**
   * The button that opened this menu.
   *
   * Clicks inside it must not close the menu from `document`: the button's own
   * `onClick` is the toggle, and a `mousedown` that closed first made the
   * following `click` reopen the menu — it never shut.
   */
  anchorRef?: React.RefObject<HTMLElement | null>;
  onSwitch: (id: string) => void;
  onCreate: () => void;
  onRename: (name: string) => void;
  onDelete: (ws: Workspace) => void;
  onCloseTabs: () => void;
  onExportZip: () => void;
  onImportZip: () => void;
  onImportFolder: () => void;
  onOpenJira: () => void;
  onClose: () => void;
}

export function WorkspaceMenu(props: WorkspaceMenuProps) {
  const {
    workspaces,
    activeWorkspace,
    anchorRef,
    onSwitch,
    onCreate,
    onRename,
    onDelete,
    onCloseTabs,
    onExportZip,
    onImportZip,
    onImportFolder,
    onOpenJira,
    onClose,
  } = props;

  const menuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(activeWorkspace?.name ?? '');

  useEffect(() => {
    setDraft(activeWorkspace?.name ?? '');
  }, [activeWorkspace?.name]);

  // The menu is a popover inside the toolbar: a click anywhere else closes it.
  // `mousedown` rather than `click`, so the toolbar button that opens it sees a
  // closed menu and toggles it open instead of closing it twice.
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

  /** Runs an action and closes the menu, the way every item behaves. */
  const run = (action: () => void) => () => {
    action();
    onClose();
  };

  return (
    <div className="menu" ref={menuRef} style={{ top: 28, left: 0 }}>
      <div className="menu__label">{t('workspace.menu')}</div>
      {workspaces.map((ws) => (
        <button
          key={ws.id}
          type="button"
          className="menu__item"
          onClick={run(() => onSwitch(ws.id))}
        >
          <span className="menu__item-text">{ws.name}</span>
          {ws.id === activeWorkspace?.id && <Icon name="check" size={12} />}
        </button>
      ))}
      {renaming ? (
        <input
          autoFocus
          className="row-rename"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            setRenaming(false);
            if (draft.trim()) onRename(draft.trim());
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              setDraft(activeWorkspace?.name ?? '');
              setRenaming(false);
            }
          }}
        />
      ) : null}
      <div className="menu__sep" />
      <button type="button" className="menu__item" onClick={run(onCreate)}>
        <Icon name="plus" size={12} /> {t('workspace.new')}
      </button>
      {activeWorkspace && (
        <>
          <button
            type="button"
            className="menu__item"
            onClick={() => {
              setRenaming(true);
            }}
          >
            <Icon name="edit" size={12} /> {t('workspace.rename')}
          </button>
          <button type="button" className="menu__item" onClick={run(onCloseTabs)}>
            <Icon name="close" size={12} /> {t('workspace.closeTabs')}
          </button>

          <div className="menu__sep" />
          <div className="menu__label">{t('workspace.data')}</div>
          <button type="button" className="menu__item" onClick={run(onExportZip)}>
            <Icon name="download" size={12} /> {t('workspace.exportZip')}
          </button>
          <button type="button" className="menu__item" onClick={run(onImportZip)}>
            <Icon name="upload" size={12} /> {t('workspace.importZip')}
          </button>
          <button type="button" className="menu__item" onClick={run(onImportFolder)}>
            <Icon name="folder-import" size={12} /> {t('workspace.importFolder')}
          </button>
          <button type="button" className="menu__item" onClick={run(onOpenJira)}>
            <Icon name="link" size={12} /> {t('workspace.jira')}
          </button>

          <div className="menu__sep" />
          <button
            type="button"
            className="menu__item is-danger"
            onClick={run(() => onDelete(activeWorkspace))}
          >
            <Icon name="trash" size={12} /> {t('workspace.delete')}
          </button>
        </>
      )}
    </div>
  );
}
