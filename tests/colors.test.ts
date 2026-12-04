/**
 * Accent resolution: a node paints its own hue, or the nearest one set on an
 * ancestor. The walk must not depend on array order or hang on a cycle.
 */
import { describe, expect, it } from 'vitest';
import { ACCENT_KEYS, accentStyle, isAccentKey, resolveAccents } from '@/lib/colors';
import type { TreeNode } from '@/lib/types';

function node(id: string, over: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    workspaceId: 'ws',
    parentId: null,
    type: 'tab',
    title: id,
    order: 'a1',
    tabState: 'saved',
    collapsed: false,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

describe('palette', () => {
  it('ships eight fixed hues', () => {
    expect(ACCENT_KEYS).toHaveLength(8);
    expect(new Set(ACCENT_KEYS).size).toBe(8);
  });

  it('rejects values outside the palette', () => {
    expect(isAccentKey('red')).toBe(true);
    expect(isAccentKey('crimson')).toBe(false);
    expect(isAccentKey(undefined)).toBe(false);
  });
});

describe('resolveAccents', () => {
  it('keeps the own colour and marks it not inherited', () => {
    const accents = resolveAccents([node('a', { color: 'red' })]);
    expect(accents.get('a')).toEqual({ own: 'red', effective: 'red', inherited: false });
  });

  it('inherits from a folder through several levels', () => {
    const nodes = [
      node('leaf', { parentId: 'mid' }),
      node('mid', { parentId: 'folder', type: 'folder' }),
      node('folder', { color: 'teal', type: 'folder' }),
    ];
    // Children arrive before parents on purpose.
    const accents = resolveAccents(nodes);
    expect(accents.get('leaf')).toEqual({ effective: 'teal', inherited: true });
    expect(accents.get('mid')).toEqual({ effective: 'teal', inherited: true });
  });

  it('lets a nearer colour win over the ancestor', () => {
    const nodes = [
      node('folder', { color: 'teal', type: 'folder' }),
      node('mid', { parentId: 'folder', type: 'folder', color: 'purple' }),
      node('leaf', { parentId: 'mid' }),
    ];
    expect(resolveAccents(nodes).get('leaf')).toMatchObject({
      effective: 'purple',
      inherited: true,
    });
  });

  it('leaves uncoloured branches without a colour', () => {
    const accents = resolveAccents([node('a'), node('b', { parentId: 'a' })]);
    expect(accents.get('b')).toEqual({ inherited: false });
  });

  it('ignores an unknown stored colour instead of trusting the database', () => {
    const accents = resolveAccents([node('folder', { color: 'chartreuse' })]);
    expect(accents.get('folder')).toEqual({ inherited: false });
  });

  it('does not hang on a parent cycle', () => {
    const accents = resolveAccents([
      node('a', { parentId: 'b' }),
      node('b', { parentId: 'a' }),
    ]);
    expect(accents.size).toBe(2);
    expect(accents.get('a')?.effective).toBeUndefined();
  });
});

describe('accentStyle', () => {
  it('paints an own colour at full strength', () => {
    expect(accentStyle({ own: 'red', effective: 'red', inherited: false })).toEqual({
      color: 'var(--accent-red, #d1242f)',
      opacity: 1,
    });
  });

  it('paints an inherited colour softer', () => {
    expect(accentStyle({ effective: 'blue', inherited: true }).opacity).toBe(0.55);
  });

  it('paints nothing when no colour applies', () => {
    expect(accentStyle(undefined)).toEqual({});
    expect(accentStyle({ inherited: false })).toEqual({});
  });
});
