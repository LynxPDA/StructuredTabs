import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownView } from './MarkdownView';
import { useDoc } from '@/lib/useData';
import { updateDocContent } from '@/lib/actions';
import { db, saveSettings } from '@/lib/db';
import type { Settings } from '@/lib/types';

export interface PeekPanelProps {
  docId: string | null;
  settings: Settings;
  onOpenFull: (docId: string) => void;
  onClose: () => void;
}

type Mode = 'edit' | 'preview';

/**
 * Bottom sheet inside the sidebar. Lets the user read and edit a markdown note
 * while the site on the right stays visible.
 */
export function PeekPanel({ docId, settings, onOpenFull, onClose }: PeekPanelProps) {
  const doc = useDoc(docId);
  // Reads first: a note opened for reference should not be editable by a stray
  // keystroke. The user switches to edit explicitly.
  const [mode, setMode] = useState<Mode>('preview');
  const [draft, setDraft] = useState('');
  const loadedId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Markdown last pushed to IndexedDB by this panel. Any other content coming
  // from the live query was written elsewhere (full-page editor, another tab)
  // and must be adopted instead of being overwritten on the next keystroke.
  const lastSaved = useRef<string | null>(null);

  useEffect(() => {
    if (!doc) {
      lastSaved.current = null;
      loadedId.current = null;
      return;
    }
    const switched = loadedId.current !== doc.id;
    if (switched) {
      loadedId.current = doc.id;
      lastSaved.current = doc.content;
      setDraft(doc.content);
      setMode('preview');
      return;
    }
    if (lastSaved.current !== null && doc.content !== lastSaved.current) {
      setDraft(doc.content);
      lastSaved.current = doc.content;
    }
  }, [doc]);

  const flush = useCallback((docIdToSave: string, content: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      lastSaved.current = content;
      await updateDocContent(docIdToSave, content);
    }, 300);
  }, []);

  useEffect(() => {
    return () => clearTimeout(timer.current);
  }, []);

  const collapsed = settings.peekCollapsed || !docId;

  const startResize = (event: React.PointerEvent<HTMLElement>) => {
    event.preventDefault();
    const panel = event.currentTarget.parentElement;
    if (!panel) return;
    const startY = event.clientY;
    const startHeight = panel.getBoundingClientRect().height;
    const hostHeight = window.innerHeight;

    const move = (moveEvent: PointerEvent) => {
      const next = Math.min(
        Math.max(startHeight - (moveEvent.clientY - startY), 90),
        Math.max(hostHeight - 160, 120),
      );
      void saveSettings({ peekHeight: Math.round(next) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  let body: React.ReactNode = null;
  if (collapsed) {
    body = null;
  } else if (!doc) {
    body = (
      <div className="peek__empty">
        Создайте или выберите `.md` файл в дереве — он откроется здесь, не перекрывая сайт справа.
      </div>
    );
  } else if (mode === 'edit') {
    body = (
      <MarkdownEditor
        value={draft}
        autoFocus
        onChange={(next) => {
          setDraft(next);
          flush(doc.id, next);
        }}
      />
    );
  } else {
    body = (
      <MarkdownView
        content={draft}
        onToggleTask={(next) => {
          setDraft(next);
          lastSaved.current = next;
          void updateDocContent(doc.id, next);
        }}
      />
    );
  }

  return (
    <section
      className={`peek${collapsed ? ' is-collapsed' : ''}`}
      style={{ height: collapsed ? 26 : settings.peekHeight }}
    >
      <hr
        className="splitter"
        onPointerDown={startResize}
        aria-orientation="horizontal"
        tabIndex={-1}
      />
      <header className="peek__header">
        <button
          type="button"
          className="peek__title"
          title={collapsed ? 'Развернуть заметку' : 'Свернуть заметку'}
          onClick={() => void saveSettings({ peekCollapsed: !settings.peekCollapsed })}
        >
          <Icon
            name="chevron"
            size={11}
            style={{
              display: 'inline-block',
              marginRight: 5,
              transform: settings.peekCollapsed ? 'none' : 'rotate(90deg)',
            }}
          />
          {doc ? doc.title : 'Markdown-заметка не выбрана'}
        </button>

        {doc && (
          <>
            <div className="peek__tabs">
              <button
                type="button"
                className={`peek__tab${mode === 'edit' ? ' is-active' : ''}`}
                onClick={() => setMode('edit')}
              >
                Ред.
              </button>
              <button
                type="button"
                className={`peek__tab${mode === 'preview' ? ' is-active' : ''}`}
                onClick={() => setMode('preview')}
              >
                Просмотр
              </button>
            </div>
            <button
              type="button"
              className="icon-button"
              title="Открыть отдельной вкладкой"
              onClick={() => onOpenFull(doc.id)}
            >
              <Icon name="external" size={13} />
            </button>
            <button type="button" className="icon-button" title="Закрыть заметку" onClick={onClose}>
              <Icon name="close" size={13} />
            </button>
          </>
        )}
      </header>

      {!collapsed && <div className="peek__body">{body}</div>}
    </section>
  );
}

export async function setWorkspacePeekDoc(workspaceId: string, docId: string | null): Promise<void> {
  await db.workspaces.update(workspaceId, { activePeekDocId: docId, updatedAt: Date.now() });
}
