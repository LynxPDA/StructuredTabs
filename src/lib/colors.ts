/**
 * Accent colours for rows.
 *
 * Eight fixed hues instead of a free colour picker: a small palette keeps the
 * tree readable, guarantees both themes stay legible, and gives the inherited
 * dot something stable to compare against. The key is stored on the node;
 * the CSS variable carries the value.
 */
import type { TreeNode } from './types';

export const ACCENT_KEYS = [
  'slate',
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'purple',
] as const;

export type AccentKey = (typeof ACCENT_KEYS)[number];

export const ACCENT_LABELS: Record<AccentKey, string> = {
  slate: 'Серый',
  red: 'Красный',
  orange: 'Оранжевый',
  amber: 'Жёлтый',
  green: 'Зелёный',
  teal: 'Бирюзовый',
  blue: 'Синий',
  purple: 'Фиолетовый',
};

/** Light-theme values; the dark theme overrides them in `main.css`. */
export const ACCENT_COLORS: Record<AccentKey, string> = {
  slate: '#6b7280',
  red: '#d1242f',
  orange: '#d9690b',
  amber: '#bf8700',
  green: '#1a7f37',
  teal: '#0f766e',
  blue: '#2f6feb',
  purple: '#8250df',
};

export function isAccentKey(value: string | undefined): value is AccentKey {
  return value != null && (ACCENT_KEYS as readonly string[]).includes(value);
}

export interface NodeAccent {
  /** The hue set on this node, if any. */
  own?: AccentKey;
  /** The hue that actually paints the row, inherited when `own` is absent. */
  effective?: AccentKey;
  /** True when the colour comes from an ancestor rather than the node itself. */
  inherited: boolean;
}

/**
 * Resolves the colour of every node in one top-down pass.
 *
 * Nodes are not guaranteed to arrive parent-first, so the walk follows
 * `parentId` links with a memo instead of relying on array order. A cycle —
 * only possible in a corrupted database — stops at the first repeated id
 * rather than hanging.
 */
export function resolveAccents(nodes: TreeNode[]): Map<string, NodeAccent> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result = new Map<string, NodeAccent>();

  const resolve = (id: string, seen: Set<string>): NodeAccent => {
    const known = result.get(id);
    if (known) return known;
    const node = byId.get(id);
    if (!node || seen.has(id)) return { inherited: false };
    seen.add(id);

    const own = isAccentKey(node.color) ? node.color : undefined;
    if (own) {
      const value: NodeAccent = { own, effective: own, inherited: false };
      result.set(id, value);
      return value;
    }
    const parent = node.parentId ? resolve(node.parentId, seen) : { inherited: false };
    const value: NodeAccent = parent.effective
      ? { effective: parent.effective, inherited: true }
      : { inherited: false };
    result.set(id, value);
    return value;
  };

  for (const node of nodes) resolve(node.id, new Set());
  return result;
}

/** Colour a row should paint: its own hue, else the inherited one. */
export function accentStyle(accent: NodeAccent | undefined): { color?: string; opacity?: number } {
  if (!accent?.effective) return {};
  return {
    color: `var(--accent-${accent.effective}, ${ACCENT_COLORS[accent.effective]})`,
    // An inherited hue is painted softer so a hand-picked row still stands out.
    opacity: accent.inherited ? 0.55 : 1,
  };
}
