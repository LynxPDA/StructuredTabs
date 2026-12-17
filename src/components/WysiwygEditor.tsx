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
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import type { EditorView } from '@tiptap/pm/view';
import { isAllowedUri } from '@tiptap/extension-link';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import { browser } from 'wxt/browser';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import type { Editor } from '@tiptap/react';
import { Icon, type IconName } from './Icon';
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

/**
 * Opens the link under a Ctrl/Cmd-click in a new tab.
 *
 * Variant B: a plain click is left to ProseMirror so the caret lands in the
 * link and its text can be edited without a modifier; the modifier is what
 * opens the page. The handler lives at module level so the editor options keep
 * their identity: `@tiptap/react` compares them by reference and a fresh
 * `editorProps` on every render makes it call `view.setProps` and
 * `updateState`, which would reset the selection.
 */
function handleLinkClick(view: EditorView, pos: number, event: MouseEvent): boolean {
  if (event.button !== 0) return false;
  if (!event.ctrlKey && !event.metaKey) return false;
  let href = '';
  const linkMark = view.state.doc
    .resolve(pos)
    .marks()
    .find((mark) => mark.type.name === 'link');
  if (linkMark) {
    href = typeof linkMark.attrs.href === 'string' ? linkMark.attrs.href : '';
  }
  if (!href) {
    // The link may sit in a leaf the mark does not cover; fall back to the
    // anchor element under the pointer, but only inside this editor.
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest?.('a[href]');
    if (anchor && view.dom.contains(anchor)) href = anchor.getAttribute('href') ?? '';
  }
  if (!href || !isAllowedUri(href)) return false;
  /*
   * Chromium throws synchronously on a URL it rejects, before a promise even
   * exists, so the call needs a try as well as a catch. The click still counts
   * as handled: leaving it to ProseMirror would move the caret after the link.
   */
  try {
    void browser.tabs.create({ url: href }).catch(() => undefined);
  } catch {
    // The browser refused the address; the note itself is untouched.
  }
  event.preventDefault();
  return true;
}

/** Stable for the editor's lifetime: see `handleLinkClick`. */
const EDITOR_PROPS = {
  attributes: { class: 'wysiwyg__surface' },
  handleClick: handleLinkClick,
};

/** Toolbar buttons, grouped so the bar stays readable at panel width. */
const GROUPS: ReadonlyArray<
  ReadonlyArray<{
    id: string;
    label: TranslationKey;
    icon: IconName;
    run: (editor: Editor) => void;
  }>
> = [
  [
    {
      id: 'h1',
      label: 'note.h1',
      icon: 'h1',
      run: (editor) => editor.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      id: 'h2',
      label: 'note.h2',
      icon: 'h2',
      run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: 'h3',
      label: 'note.h3',
      icon: 'h3',
      run: (editor) => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
  ],
  [
    {
      id: 'bold',
      label: 'note.bold',
      icon: 'bold',
      run: (editor) => editor.chain().focus().toggleBold().run(),
    },
    {
      id: 'italic',
      label: 'note.italic',
      icon: 'italic',
      run: (editor) => editor.chain().focus().toggleItalic().run(),
    },
    {
      id: 'strike',
      label: 'note.strike',
      icon: 'strike',
      run: (editor) => editor.chain().focus().toggleStrike().run(),
    },
    {
      id: 'code',
      label: 'note.code',
      icon: 'code',
      run: (editor) => editor.chain().focus().toggleCode().run(),
    },
  ],
  [
    {
      id: 'bullet',
      label: 'note.bullet',
      icon: 'list',
      run: (editor) => editor.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'ordered',
      label: 'note.ordered',
      icon: 'list-ordered',
      run: (editor) => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'task',
      label: 'note.tasks',
      icon: 'checklist',
      run: (editor) => editor.chain().focus().toggleTaskList().run(),
    },
  ],
  [
    {
      id: 'quote',
      label: 'note.quote',
      icon: 'quote',
      run: (editor) => editor.chain().focus().toggleBlockquote().run(),
    },
    {
      id: 'codeblock',
      label: 'note.codeBlock',
      icon: 'code-block',
      run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: 'rule',
      label: 'note.rule',
      icon: 'minus',
      run: (editor) => editor.chain().focus().setHorizontalRule().run(),
    },
  ],
];

/*
 * The table button is not in `GROUPS`: it opens a size picker rather than
 * running a command, and it is the only control whose job depends on where the
 * cursor is. It used to sit there as an empty array, which rendered as a group
 * holding nothing but its separator — a stray double rule before the table.
 */

/** What the subscribed selection says about one toolbar button. */
type ToolbarState = {
  marks: string;
  headings: string;
  blocks: string;
  inTable: boolean;
} | null;

const MARK_IDS = new Set(['bold', 'italic', 'strike', 'code']);
const BLOCK_IDS: Record<string, string> = {
  bullet: 'bulletList',
  ordered: 'orderedList',
  task: 'taskList',
  quote: 'blockquote',
  codeblock: 'codeBlock',
};

/**
 * Reads a button's active state from the subscribed snapshot.
 *
 * `item.isActive(editor)` would have been simpler and was what the bar used, but
 * it asks the live editor inside render, so React never learned that the answer
 * changed. These ids are matched against the same fields the selector watches.
 */
function isButtonOn(item: { id: string }, state: ToolbarState): boolean {
  if (!state) return false;
  if (state.headings.split(',').includes(item.id.replace('h', ''))) {
    return item.id.startsWith('h');
  }
  if (MARK_IDS.has(item.id)) return state.marks.split(',').includes(item.id);
  const block = BLOCK_IDS[item.id];
  if (block) return state.blocks.split(',').includes(block);
  return false;
}

export function WysiwygEditor({ value, onChange, placeholder, autoFocus }: WysiwygEditorProps) {
  const dragRef = useRef<HTMLDivElement>(null);
  const externalChange = useRef(false);
  /** True while a tree row hovers the surface, so the drop target is visible. */
  const [dropActive, setDropActive] = useState(false);
  /** Open link popover, seeded with the address already under the cursor. */
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  /** Wrapper the table right-click handler is bound to without an inline JSX prop. */
  const contentRef = useRef<HTMLDivElement>(null);
  /** Open table size picker, before a table exists. */
  const [tablePicker, setTablePicker] = useState(false);
  /** Open table menu, while the cursor is inside a table. */
  const [tableMenu, setTableMenu] = useState<{ anchor: HTMLElement | null } | null>(null);
  /**
   * The button each table popover hangs from.
   *
   * The popovers used to be positioned by CSS (`right: 8px`), which anchored them
   * to the editor instead of the button: the insert grid opened 389px to the right
   * of the button that opened it. They are portalled to the body and placed from
   * this rectangle, so the menu follows the button through horizontal scrolling.
   */
  const tableButtonRef = useRef<HTMLButtonElement>(null);

  const extensions = useMemo(
    () => [
      // The markdown extension supplies the parser and the serialiser used
      // below; without it the toolbar would write HTML instead of `.md`.
      Markdown.configure({ indentation: { style: 'space', size: 2 } }),
      StarterKit.configure({ link: false, codeBlock: {} }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({ openOnClick: false, autolink: true }),
      /*
       * Not resizable: a column width has nowhere to live in markdown, so a drag
       * survived until the next save and then the columns snapped back to equal
       * widths. It read as the extension losing the user's work.
       */
      Table.configure({ resizable: false }),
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
    autofocus: autoFocus ? 'start' : false,
    editorProps: EDITOR_PROPS,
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

  /** The last `value` seen by the sync effect; the mount value is already loaded. */
  const syncedValue = useRef(value);

  useEffect(() => {
    if (linkDraft === null) return;
    linkInputRef.current?.focus();
  }, [linkDraft]);

  /*
   * The placeholder is an editor attribute, so it is set on the live view when
   * the prop changes. Putting it into `editorProps` instead made the options
   * differ from the previous render whenever the prop toggled, and
   * `@tiptap/react` then called `setOptions` with a new `view.setProps`.
   */
  useEffect(() => {
    if (!editor) return;
    const element = editor.view.dom;
    if (placeholder) element.setAttribute('data-placeholder', placeholder);
    else element.removeAttribute('data-placeholder');
  }, [editor, placeholder]);

  /*
   * Right click inside a table opens the same menu as the toolbar button.
   * Pressing the insert button a second time was the only way in, which is not
   * something a user discovers; the context menu is where they look. Bound in
   * an effect rather than as a JSX prop so the wrapper stays a plain container.
   */
  useEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    const onContextMenu = (event: MouseEvent) => {
      if (!editor.isActive('table')) return;
      event.preventDefault();
      setTablePicker(false);
      // Anchor to the point under the pointer, so the menu opens there
      // rather than jumping to a toolbar button far away.
      setTableMenu({ anchor: event.target as HTMLElement });
    };
    element.addEventListener('contextmenu', onContextMenu);
    return () => element.removeEventListener('contextmenu', onContextMenu);
  }, [editor]);

  /**
   * Adopt an outside edit (switching modes, a checkbox in the preview).
   *
   * Comparing against the current markdown first is what stops the loop where
   * every `onUpdate` feeds back into `setContent`. The initial value is skipped:
   * the editor was built from it, and the markdown serialiser trims a trailing
   * newline, so a round-trip comparison would otherwise replace the whole
   * document on mount and move the caret to its end.
   */
  useEffect(() => {
    if (!editor || externalChange.current) return;
    if (value === syncedValue.current) return;
    syncedValue.current = value;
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


  /**
   * The toolbar's view of the selection.
   *
   * Tiptap v3's `useEditor` does not re-render the component on every transaction
   * (only when `shouldRerenderOnTransaction` is set, which it is not), so the
   * buttons kept the state they last rendered with. Clicking from inside a table
   * into a plain paragraph left the table button still titled "Table controls"
   * and still opening the command menu — the only way to order a second table was
   * to type a character, because typing produced the re-render that a caret move
   * did not. `useEditorState` subscribes to exactly the facts the bar shows, so a
   * caret move repaints the bar and nothing else.
   */
  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      if (!instance) return null;
      return {
        marks: (['bold', 'italic', 'strike', 'code', 'link'] as const)
          .filter((mark) => instance.isActive(mark))
          .join(','),
        headings: [1, 2, 3].filter((level) => instance.isActive('heading', { level })).join(','),
        blocks: (['bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'] as const)
          .filter((block) => instance.isActive(block))
          .join(','),
        inTable: instance.isActive('table'),
      };
    },
  });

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
                className={`wysiwyg__button${isButtonOn(item, toolbarState) ? ' is-on' : ''}`}
                title={t(item.label)}
                aria-label={t(item.label)}
                aria-pressed={isButtonOn(item, toolbarState)}
                // Keep the selection: a mousedown that moves focus would act on
                // an empty range instead of the text the user highlighted.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => run(item.run)}
              >
                <Icon name={item.icon} size={18} />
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
            ref={tableButtonRef}
            className={`wysiwyg__button${
              toolbarState?.inTable || tablePicker || tableMenu ? ' is-on' : ''
            }`}
            title={toolbarState?.inTable ? t('note.tableMenu') : t('note.tableInsert')}
            aria-label={toolbarState?.inTable ? t('note.tableMenu') : t('note.tableInsert')}
            aria-expanded={tablePicker || tableMenu !== null}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (toolbarState?.inTable) {
                setTableMenu((current) =>
                  current ? null : { anchor: tableButtonRef.current },
                );
                setTablePicker(false);
              } else {
                setTablePicker((current) => !current);
                setTableMenu(null);
              }
            }}
          >
            <Icon name="table" size={18} />
          </button>
          {tablePicker && (
            <TablePicker
              anchor={tableButtonRef.current}
              onPick={(rows, cols) => {
                editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
              }}
              onClose={() => setTablePicker(false)}
            />
          )}
          {tableMenu && (
            <TableMenu
              editor={editor}
              anchor={tableMenu.anchor}
              onClose={() => setTableMenu(null)}
            />
          )}
          <button
            type="button"
            className={`wysiwyg__button${
              toolbarState?.marks.split(',').includes('link') ? ' is-on' : ''
            }`}
            title={t('note.link')}
            aria-label={t('note.link')}
            aria-pressed={toolbarState?.marks.split(',').includes('link') ?? false}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const current = editor.getAttributes('link').href;
              setLinkDraft(typeof current === 'string' ? current : 'https://');
            }}
          >
            <Icon name="link" size={16} />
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
            if (url) {
              editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
            } else {
              editor.chain().focus().extendMarkRange('link').unsetLink().run();
            }
            setLinkDraft(null);
          }}
        >
          <input
            ref={linkInputRef}
            className="props-input"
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
        <div ref={contentRef} className="wysiwyg__content">
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  );
}
