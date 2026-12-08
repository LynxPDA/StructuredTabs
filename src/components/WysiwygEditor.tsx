/**
 * Visual editor for a note.
 *
 * The stored format stays plain GitHub-flavoured markdown: task counters, the
 * full-text search and the Obsidian export all read the same string, so a rich
 * editor is only useful if it round-trips through markdown rather than keeping
 * HTML somewhere alongside. TipTap's ProseMirror document is therefore always
 * parsed from markdown on load and serialised back on every change.
 *
 * Everything runs from the extension bundle: no CDN, no remote fonts, nothing
 * that would need a network connection or violate the MV3 content policy.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import type { Editor } from '@tiptap/react';
import { Icon } from './Icon';
import { TableMenu, TablePicker } from './TableTools';
import { NODE_DRAG_TYPE, markdownForPayload, parseDragPayload } from '@/lib/markdown-insert';
import { t, type TranslationKey } from '@/lib/i18n';

export interface WysiwygEditorProps {
  /** Markdown source; the editor only ever writes markdown back. */
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

/** Toolbar buttons, grouped so the bar stays readable at panel width. */
const GROUPS: ReadonlyArray<
  ReadonlyArray<{
    id: string;
    label: TranslationKey;
    icon: string;
    isActive: (editor: Editor) => boolean;
    run: (editor: Editor) => void;
  }>
> = [
  [
    {
      id: 'h1',
      label: 'note.h1',
      icon: 'h1',
      isActive: (editor) => editor.isActive('heading', { level: 1 }),
      run: (editor) => editor.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      id: 'h2',
      label: 'note.h2',
      icon: 'h2',
      isActive: (editor) => editor.isActive('heading', { level: 2 }),
      run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: 'h3',
      label: 'note.h3',
      icon: 'h3',
      isActive: (editor) => editor.isActive('heading', { level: 3 }),
      run: (editor) => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
  ],
  [
    {
      id: 'bold',
      label: 'note.bold',
      icon: 'bold',
      isActive: (editor) => editor.isActive('bold'),
      run: (editor) => editor.chain().focus().toggleBold().run(),
    },
    {
      id: 'italic',
      label: 'note.italic',
      icon: 'italic',
      isActive: (editor) => editor.isActive('italic'),
      run: (editor) => editor.chain().focus().toggleItalic().run(),
    },
    {
      id: 'strike',
      label: 'note.strike',
      icon: 'strike',
      isActive: (editor) => editor.isActive('strike'),
      run: (editor) => editor.chain().focus().toggleStrike().run(),
    },
    {
      id: 'code',
      label: 'note.code',
      icon: 'code',
      isActive: (editor) => editor.isActive('code'),
      run: (editor) => editor.chain().focus().toggleCode().run(),
    },
  ],
  [
    {
      id: 'bullet',
      label: 'note.bullet',
      icon: 'list',
      isActive: (editor) => editor.isActive('bulletList'),
      run: (editor) => editor.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'ordered',
      label: 'note.ordered',
      icon: 'list-ordered',
      isActive: (editor) => editor.isActive('orderedList'),
      run: (editor) => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'task',
      label: 'note.tasks',
      icon: 'checklist',
      isActive: (editor) => editor.isActive('taskList'),
      run: (editor) => editor.chain().focus().toggleTaskList().run(),
    },
  ],
  [
    {
      id: 'quote',
      label: 'note.quote',
      icon: 'quote',
      isActive: (editor) => editor.isActive('blockquote'),
      run: (editor) => editor.chain().focus().toggleBlockquote().run(),
    },
    {
      id: 'codeblock',
      label: 'note.codeBlock',
      icon: 'code-block',
      isActive: (editor) => editor.isActive('codeBlock'),
      run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: 'rule',
      label: 'note.rule',
      icon: 'minus',
      isActive: () => false,
      run: (editor) => editor.chain().focus().setHorizontalRule().run(),
    },
  ],
  [
    // The table button lives outside this list: it opens a size picker rather
    // than running a command, and it is the only button whose job depends on
    // where the cursor is.
  ],
];

export function WysiwygEditor({ value, onChange, placeholder, autoFocus }: WysiwygEditorProps) {
  const dragRef = useRef<HTMLDivElement>(null);
  const externalChange = useRef(false);
  /** True while a tree row hovers the surface, so the drop target is visible. */
  const [dropActive, setDropActive] = useState(false);
  /** Open link popover, seeded with the address already under the cursor. */
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  /** Open table size picker, before a table exists. */
  const [tablePicker, setTablePicker] = useState(false);
  /** Open table menu, while the cursor is inside a table. */
  const [tableMenu, setTableMenu] = useState(false);

  const extensions = useMemo(
    () => [
      // The markdown extension supplies the parser and the serialiser used
      // below; without it the toolbar would write HTML instead of `.md`.
      Markdown.configure({ indentation: { style: 'space', size: 2 } }),
      StarterKit.configure({ link: false, codeBlock: {} }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({ openOnClick: false, autolink: true }),
      // Resizable so a column can be fitted to its content: without handles
      // every column took the same width and a long value wrapped into a tower.
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content: value,
    contentType: 'markdown',
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: 'wysiwyg__surface',
        ...(placeholder ? { 'data-placeholder': placeholder } : {}),
      },
    },
    onUpdate: ({ editor: instance }) => {
      // The change came from typing, not from the parent pushing a new value.
      // The flag is cleared in `finally`: an `onChange` that throws would
      // otherwise leave it set and make the next external edit look local.
      externalChange.current = true;
      try {
        onChange(instance.getMarkdown());
      } finally {
        externalChange.current = false;
      }
    },
  });

  /**
   * Adopt an outside edit (switching modes, a checkbox in the preview).
   *
   * Comparing against the current markdown first is what stops the loop where
   * every `onUpdate` feeds back into `setContent`.
   */
  useEffect(() => {
    if (!editor || externalChange.current) return;
    const current = editor.getMarkdown();
    if (current === value) return;
    editor.commands.setContent(value, { emitUpdate: false, contentType: 'markdown' });
  }, [editor, value]);

  /* Drag a tree row in: the payload becomes a link at the cursor. */
  useEffect(() => {
    const element = dragRef.current;
    if (!element) return;
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(NODE_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDropActive(true);
    };
    // Leaving the window can skip `dragleave`, so a drop or a dragend resets it.
    const onDragLeave = () => setDropActive(false);
    const onDrop = (event: DragEvent) => {
      setDropActive(false);
      const raw = event.dataTransfer?.getData(NODE_DRAG_TYPE);
      const payload = raw ? parseDragPayload(raw) : null;
      if (!payload || !editor) return;
      const snippet = markdownForPayload(payload);
      if (!snippet) return;
      event.preventDefault();
      editor.chain().focus().insertContent(snippet, { contentType: 'markdown' }).run();
    };
    element.addEventListener('dragover', onDragOver);
    element.addEventListener('dragleave', onDragLeave);
    element.addEventListener('drop', onDrop);
    element.addEventListener('dragend', onDragLeave);
    return () => {
      element.removeEventListener('dragover', onDragOver);
      element.removeEventListener('dragleave', onDragLeave);
      element.removeEventListener('drop', onDrop);
      element.removeEventListener('dragend', onDragLeave);
    };
  }, [editor]);

  const run = useCallback(
    (action: (instance: Editor) => void) => {
      if (!editor) return;
      action(editor);
    },
    [editor],
  );

  const rootClass = `wysiwyg${dropActive ? ' is-drop-active' : ''}`;

  if (!editor) return <div className={rootClass} ref={dragRef} />;

  return (
    <div className={rootClass} ref={dragRef} data-hint={t('note.dropHint')}>
      <div className="wysiwyg__bar" role="toolbar" aria-label={t('note.formatAria')}>
        {GROUPS.map((group, index) => (
          <div className="wysiwyg__group" key={group.map((item) => item.id).join('-')}>
            {index > 0 && <span className="wysiwyg__sep" />}
            {group.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`wysiwyg__button${item.isActive(editor) ? ' is-on' : ''}`}
                title={t(item.label)}
                aria-label={t(item.label)}
                aria-pressed={item.isActive(editor)}
                // Keep the selection: a mousedown that moves focus would act on
                // an empty range instead of the text the user highlighted.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => run(item.run)}
              >
                <Icon name={item.icon} size={13} />
              </button>
            ))}
          </div>
        ))}
        <div className="wysiwyg__group">
          <span className="wysiwyg__sep" />
          {/*
            One button, two jobs: before a table it asks how big the table should
            be, inside one it offers the row and column commands. A separate menu
            for each would have doubled the bar.
          */}
          <button
            type="button"
            className={`wysiwyg__button${
              editor.isActive('table') || tablePicker || tableMenu ? ' is-on' : ''
            }`}
            title={editor.isActive('table') ? t('note.tableMenu') : t('note.tableInsert')}
            aria-label={editor.isActive('table') ? t('note.tableMenu') : t('note.tableInsert')}
            aria-expanded={tablePicker || tableMenu}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (editor.isActive('table')) {
                setTableMenu((current) => !current);
                setTablePicker(false);
              } else {
                setTablePicker((current) => !current);
                setTableMenu(false);
              }
            }}
          >
            <Icon name="table" size={13} />
          </button>
          {tablePicker && (
            <TablePicker
              onPick={(rows, cols) => {
                editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
              }}
              onClose={() => setTablePicker(false)}
            />
          )}
          {tableMenu && (
            <TableMenu editor={editor} onClose={() => setTableMenu(false)} />
          )}
          <button
            type="button"
            className={`wysiwyg__button${editor.isActive('link') ? ' is-on' : ''}`}
            title={t('note.link')}
            aria-label={t('note.link')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const current = editor.getAttributes('link').href;
              setLinkDraft(typeof current === 'string' ? current : 'https://');
            }}
          >
            <Icon name="link" size={13} />
          </button>
        </div>
      </div>
      {linkDraft !== null && (
        <form
          className="wysiwyg__link"
          onSubmit={(event) => {
            event.preventDefault();
            const url = linkDraft.trim();
            // An empty address is how a link is removed, not a no-op.
            if (!url) editor.chain().focus().extendMarkRange('link').unsetLink().run();
            else editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
            setLinkDraft(null);
          }}
        >
          <input
            className="props-input"
            autoFocus
            value={linkDraft}
            placeholder="https://"
            onChange={(event) => setLinkDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setLinkDraft(null);
            }}
          />
          <button type="submit" className="props-action">
            {t('common.ok')}
          </button>
          <button
            type="button"
            className="props-action"
            onClick={() => setLinkDraft(null)}
          >
            {t('common.cancel')}
          </button>
        </form>
      )}
      <div className="wysiwyg__scroll">
        <EditorContent editor={editor} className="wysiwyg__content" />
      </div>
    </div>
  );
}
