import CodeMirror from '@uiw/react-codemirror';
import { useCallback, useRef, useState } from 'react';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import {
  NODE_DRAG_TYPE,
  insertAtCursor,
  markdownForPayload,
  parseDragPayload,
} from '@/lib/markdown-insert';
import { t } from '@/lib/i18n';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

const extensions = [
  markdown({ base: markdownLanguage, addKeymap: true }),
  EditorView.lineWrapping,
];

/**
 * CodeMirror 6 wrapper. Kept deliberately thin: the caller owns debouncing and
 * persistence, this component only renders markdown text.
 */
export function MarkdownEditor({ value, onChange, placeholder, autoFocus }: MarkdownEditorProps) {
  const viewRef = useRef<EditorView | null>(null);
  const [dropActive, setDropActive] = useState(false);

  /**
   * Accepts a tree row dragged from the sidebar.
   *
   * Only our own media type is handled, so dropping a file or a snippet of text
   * from another app keeps its normal behaviour. The snippet is inserted at the
   * current cursor rather than appended, because dropping usually happens where
   * the writer is already working.
   */
  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const raw = event.dataTransfer.getData(NODE_DRAG_TYPE);
      const payload = raw ? parseDragPayload(raw) : null;
      const view = viewRef.current;
      if (!payload || !view) return;
      const snippet = markdownForPayload(payload);
      if (!snippet) return;
      event.preventDefault();
      event.stopPropagation();
      setDropActive(false);

      const cursor = view.state.selection.main.head;
      const result = insertAtCursor(view.state.doc.toString(), cursor, snippet);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: result.text },
        selection: { anchor: result.caret },
      });
      view.focus();
      onChange(result.text);
    },
    [onChange],
  );

  return (
    <div
      className={`md-editor-wrap${dropActive ? ' is-drop-active' : ''}`}
      data-hint={t('note.dropHint')}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(NODE_DRAG_TYPE)) return;
        // Preventing the default is what marks this element as a valid target.
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={onDrop}
    >
      <CodeMirror
      className="md-editor"
      value={value}
      onChange={onChange}
      onCreateEditor={(view: EditorView) => {
        viewRef.current = view;
      }}
      extensions={extensions}
      placeholder={placeholder}
      autoFocus={autoFocus}
      basicSetup={{
        lineNumbers: false,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        bracketMatching: true,
        autocompletion: false,
        searchKeymap: true,
      }}
      />
    </div>
  );
}
