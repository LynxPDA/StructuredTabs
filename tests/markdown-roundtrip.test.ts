/**
 * The visual editor is only safe if markdown survives the trip through it.
 *
 * These checks run the same `MarkdownManager` the editor uses, so a broken
 * round-trip fails here instead of quietly rewriting someone's note.
 */
import { describe, expect, it } from 'vitest';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';

function manager(): MarkdownManager {
  return new MarkdownManager({
    extensions: [
      StarterKit.configure({ link: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Link,
      Table,
      TableRow,
      TableHeader,
      TableCell,
    ],
  });
}

describe('markdown round-trip', () => {
  it('keeps headings, emphasis and paragraphs', () => {
    const md = manager();
    const source = '# План\n\nОбычный **жирный** и *курсив* текст.\n';
    // The serialiser omits the final newline; everything else must survive.
    expect(md.serialize(md.parse(source))).toBe(source.trimEnd());
  });

  it('keeps task list state, which the tree counters read', () => {
    const md = manager();
    const source = '- [x] готово\n- [ ] не готово\n';
    const back = md.serialize(md.parse(source));
    expect(back).toContain('[x] готово');
    expect(back).toContain('[ ] не готово');
    // The panel counts these lines; a lost checkbox means a wrong badge.
    expect(back.match(/^\s*[-*+]\s+\[( |x|X)\]/gm)?.length).toBe(2);
  });

  it('keeps a nested checklist', () => {
    const md = manager();
    const source = '- [ ] родитель\n  - [x] ребёнок\n';
    const back = md.serialize(md.parse(source));
    expect(back).toContain('[ ] родитель');
    expect(back).toContain('[x] ребёнок');
  });

  it('keeps links and inline code', () => {
    const md = manager();
    const back = md.serialize(md.parse('[MDN](https://developer.mozilla.org) и `npm run check`\n'));
    expect(back).toContain('[MDN](https://developer.mozilla.org)');
    expect(back).toContain('`npm run check`');
  });

  it('keeps blockquotes and horizontal rules', () => {
    const md = manager();
    const back = md.serialize(md.parse('> цитата\n\n---\n'));
    expect(back).toContain('> цитата');
    expect(back).toContain('---');
  });

  it('keeps a table with a header row', () => {
    const md = manager();
    const back = md.serialize(
      md.parse('| Ключ | Значение |\n| --- | --- |\n| a | 1 |\n'),
    );
    expect(back).toContain('Ключ');
    expect(back).toContain('Значение');
    // Columns come back padded so the source table stays readable.
    expect(back).toMatch(/\|\s*a\s*\|\s*1\s*\|/);
  });

  it('survives a second trip unchanged', () => {
    const md = manager();
    const source = '## Заголовок\n\n- [x] один\n- [ ] два\n\n> цитата\n';
    const once = md.serialize(md.parse(source));
    const twice = md.serialize(md.parse(once));
    expect(twice).toBe(once);
  });
});
