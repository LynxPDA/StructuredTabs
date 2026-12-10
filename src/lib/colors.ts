/**
 * Accent colours for rows.
 *
 * Eight fixed hues instead of a free colour picker: a small palette keeps the
 * tree readable, guarantees both themes stay legible, and gives the inherited
 * stripe something stable to compare against. The key is stored on the node;
 * the hex lives here, because the stripe is an element painted with
 * `background`, not a pseudo-element reading a CSS variable.
 */
import { t } from './i18n';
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

/** Translated name of a hue, for tooltips and accessible labels. */
export function accentLabel(key: AccentKey): string {
  return t(`accent.${key}`);
}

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
  /*
   * One scratch set, cleared per walk, instead of a new set per node.
   *
   * The tree is re-resolved on every change, and a sidebar with a few thousand
   * rows allocated thousands of short-lived sets per pass — measurable garbage
   * for no benefit, since the walk only needs to know the path it is on.
   */
  const seen = new Set<string>();

  const resolve = (id: string): NodeAccent => {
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
    const parent = node.parentId ? resolve(node.parentId) : { inherited: false };
    const value: NodeAccent = parent.effective
      ? { effective: parent.effective, inherited: true }
      : { inherited: false };
    result.set(id, value);
    return value;
  };

  for (const node of nodes) {
    seen.clear();
    resolve(node.id);
  }
  return result;
}

export interface AccentPaint {
  color?: string;
  opacity?: number;
}

/** Colour a row's stripe paints: its own hue, else the inherited one. */
export function accentStyle(accent: NodeAccent | undefined): AccentPaint {
  if (!accent?.effective) return {};
  return {
    color: ACCENT_COLORS[accent.effective],
    // An inherited hue is painted softer so a hand-picked row still stands out.
    opacity: accent.inherited ? 0.55 : 1,
  };
}
