import { useMemo } from 'react';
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
 * Renders GitHub-flavoured markdown. A checkbox is mapped back to its source
 * line via the hast position, so toggling never depends on render order (which
 * StrictMode and partial re-renders make unreliable).
 */
export function MarkdownView({ content, onToggleTask, className }: MarkdownViewProps) {
  const taskLines = useMemo(() => taskLineNumbers(content), [content]);

  const components: Components = {
    input(props) {
      const { type, checked, node, ...rest } = props as {
        type?: string;
        checked?: boolean;
        node?: { position?: { start?: { line?: number } } };
      };
      if (type !== 'checkbox') return <input type={type} checked={checked} readOnly {...rest} />;
      const line = node?.position?.start?.line;
      return (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          readOnly
          onChange={() => {
            if (!onToggleTask || line == null) return;
            onToggleTask(toggleTaskAtLine(content, line, taskLines));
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

/** Maps a source line to its task ordinal, then flips that checkbox. */
function toggleTaskAtLine(content: string, line: number, taskLines: number[]): string {
  const index = taskLines.indexOf(line);
  return index === -1 ? content : toggleNthTask(content, index);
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
