import CodeMirror from '@uiw/react-codemirror';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';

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
  return (
    <CodeMirror
      className="md-editor"
      value={value}
      onChange={onChange}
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
  );
}
