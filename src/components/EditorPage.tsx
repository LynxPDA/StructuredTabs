import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownView } from './MarkdownView';
import { Icon } from './Icon';
import { renameDoc, updateDocContent } from '@/lib/actions';
import { useDoc } from '@/lib/useData';
import { db } from '@/lib/db';
import type { TreeNode } from '@/lib/types';

type Mode = 'edit' | 'split' | 'preview';

export interface EditorPageProps {
  docId: string | null;
}

function useDocNode(docId: string | null): TreeNode | undefined {
  const [node, setNode] = useState<TreeNode | undefined>(undefined);
  useEffect(() => {
    if (!docId) {
      setNode(undefined);
      return;
    }
    let cancelled = false;
    void db.nodes.where('docId').equals(docId).first().then((row) => {
      if (!cancelled) setNode(row);
    });
    return () => {
      cancelled = true;
    };
  }, [docId]);
  return node;
}

/** Full-page markdown editor opened as a regular browser tab. */
export function EditorPage({ docId }: EditorPageProps) {
  const doc = useDoc(docId);
  const node = useDocNode(docId);
  const [mode, setMode] = useState<Mode>('split');
  const [draft, setDraft] = useState('');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const loadedId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);

  useEffect(() => {
    if (!doc) return;
    if (loadedId.current === doc.id) return;
    loadedId.current = doc.id;
    setDraft(doc.content);
    setTitle(doc.title);
  }, [doc]);

  useEffect(() => {
    if (node && !title) setTitle(node.title);
  }, [node, title]);

  useEffect(() => {
    return () => clearTimeout(timer.current);
  }, []);

  const persist = useCallback((next: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!docId) return;
      dirty.current = false;
      await updateDocContent(docId, next);
      setSavedAt(Date.now());
    }, 300);
  }, [docId]);

  const handleChange = useCallback(
    (next: string) => {
      setDraft(next);
      dirty.current = true;
      persist(next);
    },
    [persist],
  );

  const commitTitle = useCallback(async () => {
    if (!docId || !doc) return;
    const trimmed = title.trim();
    if (!trimmed || trimmed === doc.title) {
      setTitle(doc.title);
      return;
    }
    const withExt = trimmed.endsWith('.md') ? trimmed : `${trimmed}.md`;
    setTitle(withExt);
    await renameDoc(docId, withExt);
    setSavedAt(Date.now());
  }, [doc, docId, title]);

  useEffect(() => {
    if (doc) document.title = `${doc.title} — StructuredTabs`;
  }, [doc]);

  const savedHint = useMemo(() => {
    if (!savedAt) return '';
    const seconds = Math.round((Date.now() - savedAt) / 1000);
    if (seconds < 5) return 'Сохранено';
    if (seconds < 60) return `${seconds} с назад`;
    return `${Math.round(seconds / 60)} мин назад`;
  }, [savedAt]);

  if (!docId) {
    return <div className="tree-empty">Ссылка на заметку не указана.</div>;
  }

  if (!doc) {
    return <div className="tree-empty">Заметка не найдена — возможно, она была удалена.</div>;
  }

  return (
    <div className="editor-page">
      <header className="editor-page__bar">
        <Icon name="doc" size={16} />
        <input
          className="editor-page__title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => void commitTitle()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          aria-label="Название заметки"
        />

        <div className="seg">
          <button
            type="button"
            className={`btn${mode === 'edit' ? ' is-active' : ''}`}
            onClick={() => setMode('edit')}
          >
            Редактор
          </button>
          <button
            type="button"
            className={`btn${mode === 'split' ? ' is-active' : ''}`}
            onClick={() => setMode('split')}
          >
            Сплит
          </button>
          <button
            type="button"
            className={`btn${mode === 'preview' ? ' is-active' : ''}`}
            onClick={() => setMode('preview')}
          >
            Просмотр
          </button>
        </div>

        <span className="saved-hint">{dirty.current ? 'Сохранение…' : savedHint}</span>
      </header>

      <div className="editor-page__body">
        {(mode === 'edit' || mode === 'split') && (
          <div className="editor-page__pane">
            <div className="editor-page__surface">
              <MarkdownEditor value={draft} onChange={handleChange} autoFocus />
            </div>
          </div>
        )}
        {(mode === 'preview' || mode === 'split') && (
          <div className="editor-page__pane">
            <MarkdownView
              content={draft}
              onToggleTask={(next) => {
                setDraft(next);
                void updateDocContent(doc.id, next);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
