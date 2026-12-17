import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Components } from 'react-markdown';

export interface MarkdownViewProps {
  content: string;
  /** Called when a checklist item is toggled; receives the new markdown text. */
  onToggleTask?: (next: string) => void;
  className?: string;
}

const CHECKBOX_LINE = /^(\s*[-*+]\s+\[)( |x|X)(\]\s.*)$/;

/** 1-based line numbers of every task-list line, in document order. */
export function taskLineNumbers(content: string): number[] {
  const numbers: number[] = [];
  content.split('\n').forEach((line, index) => {
    if (CHECKBOX_LINE.test(line)) numbers.push(index + 1);
  });
  return numbers;
}

/**
 * Renders GitHub-flavoured markdown with clickable checkboxes.
 *
 * `react-markdown` does not attach a source position to the generated task
 * inputs, so a checkbox cannot find its own line from its own props. The index
 * is taken from the rendered DOM instead: boxes are numbered in document order
 * (`.task-checkbox`), which matches `taskLineNumbers()`, because remark-gfm emits
 * one checkbox per task-list line in the same order.
 */
export function MarkdownView({ content, onToggleTask, className }: MarkdownViewProps) {
  const components: Components = {
    /*
     * A link in the preview opens a new tab instead of navigating the editor
     * page away: the note page is where the work is, and following the link in
     * place lost the editor tab. `react-markdown` first runs `href` through its
     * URL filter, so the sanitised address is what reaches the anchor.
     */
    a({ node: _node, ...rest }) {
      return <a {...rest} target="_blank" rel="noopener noreferrer" />;
    },
    input(props) {
      const { type, checked, node: _node, ...rest } = props;
      if (type !== 'checkbox') return <input type={type} checked={checked} readOnly {...rest} />;
      if (!onToggleTask) {
        return <input type="checkbox" checked={Boolean(checked)} readOnly />;
      }
      return (
        <input
          type="checkbox"
          className="task-checkbox"
          checked={Boolean(checked)}
          readOnly
          onClick={(event) => {
            const list = event.currentTarget.closest('.md-preview');
            if (!list) return;
            const boxes = [...list.querySelectorAll('input.task-checkbox')];
            const index = boxes.indexOf(event.currentTarget);
            if (index === -1) return;
            onToggleTask(toggleNthTask(content, index));
          }}
        />
      );
    },
  };

  return (
    <div className={`md-preview${className ? ` ${className}` : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

/** Flips the checkbox of the n-th task line, leaving everything else untouched. */
export function toggleNthTask(content: string, index: number): string {
  const lines = content.split('\n');
  let seen = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!CHECKBOX_LINE.test(line)) continue;
    seen += 1;
    if (seen !== index) continue;
    lines[i] = line.replace(CHECKBOX_LINE, (_match, head: string, mark: string, tail: string) =>
      `${head}${mark.toLowerCase() === 'x' ? ' ' : 'x'}${tail}`,
    );
    return lines.join('\n');
  }
  return content;
}
