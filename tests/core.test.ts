/**
 * Unit tests for the pure parts of the data layer: fractional ordering,
 * markdown task counting and the checkout toggling helper.
 */
import { describe, expect, it } from 'vitest';
import { generateKeyBetween } from 'fractional-indexing';
import { countTasks, compareOrder } from '@/lib/db';
import { matchingNodeIds } from '@/lib/useData';
import { toggleNthTask, taskLineNumbers } from '@/components/MarkdownView';
import { subtreeTotals } from '@/components/TreePanel';
import type { TreeNode } from '@/lib/types';

describe('fractional ordering', () => {
  it('keeps appending after the last sibling monotonic', () => {
    let last: string | null = null;
    const orders: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      last = generateKeyBetween(last, null);
      orders.push(last);
    }
    const sorted = [...orders].sort(compareOrder);
    expect(sorted).toEqual(orders);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it('supports inserting between two neighbours', () => {
    const a = generateKeyBetween(null, null);
    const b = generateKeyBetween(a, null);
    const middle = generateKeyBetween(a, b);
    expect(a < middle).toBe(true);
    expect(middle < b).toBe(true);
    const before = generateKeyBetween(null, a);
    expect(before < a).toBe(true);
  });
});

describe('countTasks', () => {
  it('counts unchecked and checked items', () => {
    const md = ['# Title', '- [ ] one', '* [x] two', '+ [X] three', '- not a task'].join('\n');
    expect(countTasks(md)).toEqual({ total: 3, done: 2 });
  });

  it('returns zero for a note without checklists', () => {
    expect(countTasks('just text\n\nparagraph')).toEqual({ total: 0, done: 0 });
  });

  it('ignores indented code-ish brackets without a bullet', () => {
    expect(countTasks('[ ] not a task\n  [x] also not')).toEqual({ total: 0, done: 0 });
  });
});

describe('toggleNthTask', () => {
  it('toggles only the targeted checkbox', () => {
    const md = '- [ ] a\n- [ ] b\n- [x] c';
    expect(toggleNthTask(md, 0)).toBe('- [x] a\n- [ ] b\n- [x] c');
    expect(toggleNthTask(md, 1)).toBe('- [ ] a\n- [x] b\n- [x] c');
    expect(toggleNthTask(md, 2)).toBe('- [ ] a\n- [ ] b\n- [ ] c');
  });

  it('is a no-op when the index is out of range', () => {
    const md = '- [ ] a';
    expect(toggleNthTask(md, 5)).toBe(md);
  });

  it('preserves surrounding prose and nesting', () => {
    const md = 'intro\n\n  - [ ] nested\n\noutro';
    expect(toggleNthTask(md, 0)).toBe('intro\n\n  - [x] nested\n\noutro');
  });
});

describe('taskLineNumbers', () => {
  it('maps checkboxes to their 1-based source lines', () => {
    const md = '# Title\n\ntext\n- [ ] a\n- [x] b\n\nmore\n  * [ ] c';
    expect(taskLineNumbers(md)).toEqual([4, 5, 8]);
  });

  it('agrees with toggleNthTask for every reported line', () => {
    const md = '- [ ] a\n- [x] b\n- [ ] c';
    const lines = taskLineNumbers(md);
    const expected = [
      '- [x] a\n- [x] b\n- [ ] c',
      '- [ ] a\n- [ ] b\n- [ ] c',
      '- [ ] a\n- [x] b\n- [x] c',
    ];
    expect(lines.map((_line, index) => toggleNthTask(md, index))).toEqual(expected);
  });

  it('ignores non-task lines that merely contain brackets', () => {
    expect(taskLineNumbers('[ ] not a task\nplain text')).toEqual([]);
  });
});

describe('subtreeTotals', () => {
  const node = (over: Partial<TreeNode> & { id: string }): TreeNode => ({
    workspaceId: 'w',
    parentId: null,
    type: 'folder',
    order: 'a0',
    title: over.id,
    collapsed: false,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });

  it('rolls tab counts up to the root folder', () => {
    const nodes = [
      node({ id: 'root' }),
      node({ id: 'sub', parentId: 'root' }),
      node({ id: 'tab1', parentId: 'root', type: 'tab' }),
      node({ id: 'tab2', parentId: 'sub', type: 'tab' }),
    ];
    const totals = subtreeTotals(nodes);
    expect(totals.get('root')?.tabs).toBe(2);
    expect(totals.get('sub')?.tabs).toBe(1);
    expect(totals.get('tab1')?.tabs).toBe(1);
  });

  it('sums checklist progress of nested notes', () => {
    const nodes = [
      node({ id: 'root' }),
      node({ id: 'sub', parentId: 'root' }),
      node({ id: 'note1', parentId: 'root', type: 'doc', tasksDone: 2, tasksTotal: 3 }),
      node({ id: 'note2', parentId: 'sub', type: 'doc', tasksDone: 1, tasksTotal: 4 }),
    ];
    const totals = subtreeTotals(nodes);
    expect(totals.get('root')?.tasksDone).toBe(3);
    expect(totals.get('root')?.tasksTotal).toBe(7);
    expect(totals.get('sub')?.tasksTotal).toBe(4);
  });

  it('reports zero for an empty folder and ignores notes outside the subtree', () => {
    const nodes = [
      node({ id: 'empty' }),
      node({ id: 'other' }),
      node({ id: 'note', parentId: 'other', type: 'doc', tasksDone: 5, tasksTotal: 5 }),
    ];
    const totals = subtreeTotals(nodes);
    expect(totals.get('empty')).toEqual({ tabs: 0, tasksDone: 0, tasksTotal: 0 });
    expect(totals.get('other')?.tasksTotal).toBe(5);
  });
});

describe('matchingNodeIds with note bodies', () => {
  const node = (over: Partial<TreeNode> & { id: string }): TreeNode => ({
    workspaceId: 'w',
    parentId: null,
    type: 'folder',
    order: 'a0',
    title: over.id,
    collapsed: false,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });

  const nodes = [
    node({ id: 'folder' }),
    node({ id: 'note', parentId: 'folder', type: 'doc', title: 'Дневник.md', docId: 'd1' }),
    node({ id: 'tab', parentId: 'folder', type: 'tab', title: 'GitHub', url: 'https://github.com' }),
  ];

  it('matches a note by its body and keeps the ancestors', () => {
    const visible = matchingNodeIds(nodes, 'кофе', new Set(['d1']));
    expect(visible?.has('note')).toBe(true);
    expect(visible?.has('folder')).toBe(true);
    expect(visible?.has('tab')).toBe(false);
  });

  it('still matches titles and urls without body hits', () => {
    const visible = matchingNodeIds(nodes, 'github', new Set());
    expect(visible?.has('tab')).toBe(true);
    expect(visible?.has('note')).toBe(false);
  });

  it('returns null for an empty query so the tree is unfiltered', () => {
    expect(matchingNodeIds(nodes, '   ', new Set())).toBeNull();
  });
});
