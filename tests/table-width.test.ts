/**
 * A control that cannot keep its promise.
 *
 * Markdown has no place for a column width, so resizing changed nothing that
 * survived a save. These checks pin the two halves of that decision: the editor
 * is not resizable, and a stray handle never draws a stripe.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/styles/main.css', 'utf8');
const editor = readFileSync('src/components/WysiwygEditor.tsx', 'utf8');

/** The declarations of every rule whose selector list matches exactly. */
function rulesFor(selector: string): string[] {
  const out: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css))) {
    const selectors = (match[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').trim());
  }
  return out;
}

describe('table column widths', () => {
  it('are not resizable, because markdown cannot store a width', () => {
    expect(editor).toContain('Table.configure({ resizable: false })');
    expect(editor).not.toContain('resizable: true');
  });

  it('never draw a resize handle', () => {
    // A stray handle is absolute and a cell is not a positioning context, so it
    // stretched the full height of the note as a blue stripe.
    expect(rulesFor('.wysiwyg__surface .column-resize-handle').join('\n')).toContain('display: none');
  });
});
