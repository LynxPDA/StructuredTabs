/**
 * Inserting a dragged row into a note. Markdown escaping is the part that
 * silently corrupts a note when it is wrong, so titles and URLs with brackets
 * and parentheses are covered explicitly.
 */
import { describe, expect, it } from 'vitest';
import {
  insertAtCursor,
  markdownForNode,
  markdownForPayload,
  parseDragPayload,
} from '@/lib/markdown-insert';
import type { TreeNode } from '@/lib/types';

const node = (over: Partial<TreeNode> & { id: string }): TreeNode => ({
  workspaceId: 'w',
  parentId: null,
  type: 'tab',
  order: 'a0',
  title: over.id,
  collapsed: false,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('markdownForNode', () => {
  it('links a tab', () => {
    expect(markdownForNode(node({ id: 'a', title: 'GitHub', url: 'https://github.com' }))).toBe(
      '[GitHub](https://github.com)',
    );
  });

  it('prefers the custom title', () => {
    expect(
      markdownForNode(node({ id: 'a', title: 'Tab', customTitle: 'Мой', url: 'https://x.dev' })),
    ).toBe('[Мой](https://x.dev)');
  });

  it('returns null for a tab without a url', () => {
    expect(markdownForNode(node({ id: 'a', title: 'Empty' }))).toBeNull();
  });

  it('uses a wiki link for a note', () => {
    expect(markdownForNode(node({ id: 'd', type: 'doc', title: 'План' }))).toBe('[[План]]');
  });

  it('turns a folder into a bullet', () => {
    expect(markdownForNode(node({ id: 'f', type: 'folder', title: 'Работа' }))).toBe('- Работа');
  });

  it('escapes brackets in the label', () => {
    expect(markdownForNode(node({ id: 'a', title: 'a [b] c', url: 'https://x.dev' }))).toBe(
      '[a \\[b\\] c](https://x.dev)',
    );
  });

  it('wraps a url with parentheses so the link stays intact', () => {
    expect(markdownForNode(node({ id: 'a', title: 'Wiki', url: 'https://x.dev/a_(b)' }))).toBe(
      '[Wiki](<https://x.dev/a_(b)>)',
    );
  });
});

describe('insertAtCursor', () => {
  it('inserts at the cursor and moves the caret past the snippet', () => {
    const result = insertAtCursor('hello world', 5, '[X](https://x.dev)');
    // The cursor sits on a word boundary, so a separating space is added and
    // the existing space after the cursor is reused rather than doubled.
    expect(result.text).toBe('hello [X](https://x.dev) world');
    expect(result.caret).toBe(5 + ' [X](https://x.dev)'.length);
  });

  it('pads at a word boundary', () => {
    const result = insertAtCursor('abc', 3, '[X](https://x.dev)');
    expect(result.text).toBe('abc [X](https://x.dev)');
  });

  it('does not add a leading space after an opening paren', () => {
    expect(insertAtCursor('(', 1, '[X](u)').text).toBe('([X](u)');
  });

  it('does not add a trailing space before punctuation', () => {
    expect(insertAtCursor('abc, def', 3, '[X](u)').text).toBe('abc [X](u), def');
  });

  it('appends when the cursor is at the end', () => {
    expect(insertAtCursor('abc', 3, '- folder').text).toBe('abc - folder');
  });
});

describe('drag payload', () => {
  it('round-trips a node', () => {
    const payload = { nodeId: 'n', title: 'T', type: 'tab' as const, url: 'https://x.dev' };
    expect(parseDragPayload(JSON.stringify(payload))).toEqual(payload);
  });

  it('rejects foreign or broken payloads', () => {
    expect(parseDragPayload('{"a":1}')).toBeNull();
    expect(parseDragPayload('not json')).toBeNull();
    expect(parseDragPayload(JSON.stringify({ nodeId: 'n', title: 'T', type: 'image' }))).toBeNull();
  });

  it('renders the same markdown as a node', () => {
    expect(markdownForPayload({ nodeId: 'n', title: 'T', type: 'tab', url: 'https://x.dev' })).toBe(
      '[T](https://x.dev)',
    );
  });
});
