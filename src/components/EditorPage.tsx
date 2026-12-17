import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownView } from './MarkdownView';
import { WysiwygEditor } from './WysiwygEditor';
import { Icon } from './Icon';
import { renameDoc, updateDocContent } from '@/lib/actions';
import { clearDraft, clearDraftIfMatches, isNewerDraft, readDraft, writeDraft } from '@/lib/draft-cache';
import { useDoc, useSettings } from '@/lib/useData';
import { db, saveSettings } from '@/lib/db';
import { resolveLanguage, setLanguage, useLanguage, t } from '@/lib/i18n';
import type { EditorMode, TreeNode } from '@/lib/types';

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
  const settings = useSettings();
  // Subscribes this page to the language switch, like the panel does.
  useLanguage();
  /*
   * This page is its own document, so it resolves the language itself: a panel in
   * one language must not hand a note page in another. Without this the note
   * fell back to the browser locale while the panel followed the setting.
   */
  useEffect(() => {
    if (!settings) return;
    setLanguage(resolveLanguage(settings.language));
  }, [settings]);
  const [mode, setMode] = useState<EditorMode>(settings?.editorMode ?? 'wysiwyg');
  const [draft, setDraft] = useState('');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  /**
   * True once the document's text has been copied into `draft`.
   *
   * The editor must not mount against the empty initial draft: the note then
   * arrives from IndexedDB in an effect, `setContent` replaces the whole document
   * and maps the selection to the end of the inserted range — the caret landed
   * at the bottom of a long note even with `autofocus: 'start'`.
   */
  const [draftReady, setDraftReady] = useState(false);
  const loadedId = useRef<string | null>(null);
  /** Latest text, readable from the unload handlers without re-subscribing. */
  const draftRef = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);

  useEffect(() => {
    if (!doc) return;
    if (loadedId.current === doc.id) return;
    loadedId.current = doc.id;
    /*
     * The cache beats the database in exactly one case: the page died while a
     * save was in flight, so the newest text never reached IndexedDB. Then the
     * cached `at` (the keystroke) is newer than the row's `updatedAt` (the
     * commit that lost). Any older cache is stale leftovers from a save that
     * did land — drop it. The restored text goes straight back to the
     * database, and the cache entry is dropped only while it still holds that
     * same text: a keystroke typed during the write replaces the cache and
     * must survive.
     */
    const cached = readDraft(doc.id);
    let content = doc.content;
    if (cached && isNewerDraft(cached, doc)) {
      content = cached.content;
      void updateDocContent(doc.id, cached.content).then(() =>
        clearDraftIfMatches(doc.id, cached.content),
      );
    } else if (cached) {
      clearDraft(doc.id);
    }
    setDraft(content);
    draftRef.current = content;
    setTitle(doc.title);
    setDraftReady(true);
  }, [doc]);

  useEffect(() => {
    if (node && !title) setTitle(node.title);
  }, [node, title]);

  /**
   * Writes the pending draft immediately.
   *
   * A debounce still in flight would take the last keystrokes with it if the
   * page disappeared first, so every path that can end its life calls this.
   */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (!docId || !dirty.current) return;
    dirty.current = false;
    // The same text the last keystroke cached; written here too so a page that
    // dies before the transaction commits still leaves the newest draft behind.
    const text = draftRef.current;
    writeDraft(docId, text);
    void updateDocContent(docId, text).then(() => {
      clearDraftIfMatches(docId, text);
      setSavedAt(Date.now());
    });
  }, [docId]);

  const persist = useCallback((next: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!docId) return;
      dirty.current = false;
      await updateDocContent(docId, next);
      // This exact text has reached the database. A newer keystroke would have
      // replaced the cache with its own text, and that one must survive.
      clearDraftIfMatches(docId, next);
      setSavedAt(Date.now());
    }, 300);
  }, [docId]);

  const handleChange = useCallback(
    (next: string) => {
      setDraft(next);
      draftRef.current = next;
      dirty.current = true;
      // Synchronous on purpose: IndexedDB is not, and the page can close
      // before a transaction commits. This write is the one that survives.
      if (docId != null) writeDraft(docId, next);
      persist(next);
    },
    [persist],
  );

  useEffect(() => {
    // `pagehide` fires for a closed tab; `visibilitychange` also covers a tab
    // hidden behind another one, before the page can be discarded or closed.
    const onHide = () => flush();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      onHide();
    };
  }, [flush]);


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

  /*
   * The tab is called after the note and nothing else. A `— StructuredTabs`
   * suffix told the reader what they had just installed, on every note, forever,
   * and it pushed the part that differs off the end of a narrow sidebar tab.
   */
  useEffect(() => {
    if (doc) document.title = doc.title;
  }, [doc]);

  // The first settings read arrives after mount; follow it unless the user has
  // already picked a mode in this tab.
  const modeTouched = useRef(false);
  useEffect(() => {
    if (modeTouched.current || !settings) return;
    setMode(settings.editorMode);
  }, [settings]);

  const pickMode = useCallback((next: EditorMode) => {
    modeTouched.current = true;
    flush();
    setMode(next);
    void saveSettings({ editorMode: next });
  }, [flush]);

  const savedHint = useMemo(() => {
    if (!savedAt) return '';
    const seconds = Math.round((Date.now() - savedAt) / 1000);
    if (seconds < 5) return t('note.saved');
    if (seconds < 60) return t('note.savedSeconds', { count: seconds });
    return t('note.savedMinutes', { count: Math.round(seconds / 60) });
  }, [savedAt]);

  if (!docId) {
    return <div className="tree-empty">{t('note.noId')}</div>;
  }

  if (!doc) {
    return <div className="tree-empty">{t('note.notFound')}</div>;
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
          aria-label={t('note.titleAria')}
        />

        <div className="seg">
          <button
            type="button"
            className={`btn${mode === 'wysiwyg' ? ' is-active' : ''}`}
            onClick={() => pickMode('wysiwyg')}
          >
            {t('note.modeVisual')}
          </button>
          <button
            type="button"
            className={`btn${mode === 'markdown' ? ' is-active' : ''}`}
            onClick={() => pickMode('markdown')}
          >
            Markdown
          </button>
          <button
            type="button"
            className={`btn${mode === 'split' ? ' is-active' : ''}`}
            onClick={() => pickMode('split')}
          >
            {t('note.modeSplit')}
          </button>
        </div>

        <span className="saved-hint">
          {dirty.current ? t('note.saving') : savedHint}
        </span>
      </header>

      <div className="editor-page__body">
        {draftReady && mode === 'wysiwyg' && (
          <div className="editor-page__pane">
            <WysiwygEditor value={draft} onChange={handleChange} autoFocus />
          </div>
        )}
        {draftReady && (mode === 'markdown' || mode === 'split') && (
          <div className="editor-page__pane">
            <div className="editor-page__surface">
              <MarkdownEditor value={draft} onChange={handleChange} autoFocus />
            </div>
          </div>
        )}
        {draftReady && mode === 'split' && (
          <div className="editor-page__pane">
            <MarkdownView
              content={draft}
              onToggleTask={(next) => {
                /*
                 * A checkbox click edits the note like any keystroke, so it has to
                 * win over a debounce that is still holding older text: without the
                 * cancel, the pending write restored the note without the tick a
                 * moment later, and the box appeared to bounce back.
                 */
                clearTimeout(timer.current);
                dirty.current = false;
                setDraft(next);
                draftRef.current = next;
                writeDraft(doc.id, next);
                void updateDocContent(doc.id, next).then(() => {
                  clearDraftIfMatches(doc.id, next);
                  setSavedAt(Date.now());
                });
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
