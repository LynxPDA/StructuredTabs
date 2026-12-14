/**
 * The pixel grid the tree rows stand on.
 *
 * The same numbers also live in `styles/main.css` (the row gap, stripe, status
 * dot, caret slot, indent step): the DOM hands no numbers to scripts, so the
 * row's `paddingLeft` and the Jira block's frame are computed here, from one
 * source. Change the CSS — change these, and look at the screenshots
 * afterwards: the coupling is a convention, nothing enforces it.
 */
export const GRID = {
  /** Base row inset before any indentation. */
  rowPadding: 4,
  /** One nesting level. */
  indentStep: 14,
  /** Extra inset reserved by a row carrying an accent stripe. */
  accentInset: 6,
  /** Accent stripe, its right margin, and the softer width of an inherited hue. */
  stripe: 3,
  stripeInherited: 2,
  stripeMargin: 4,
  /** The flex gap between the pieces of a row. */
  gap: 5,
  /** The two pieces between the stripe and the row's own icon. */
  statusDot: 8,
  caretSlot: 14,
} as const;

/**
 * Left inset of the row at `depth`: base padding, one step per nesting level,
 * plus the accent reservation.
 */
export function rowPaddingLeft(depth: number, hasAccent: boolean): number {
  return GRID.rowPadding + depth * GRID.indentStep + (hasAccent ? GRID.accentInset : 0);
}

/**
 * The left edge of a folder's own icon — where the Jira block's frame begins:
 * the stripe, its margin, the status dot and the caret slot, each separated by
 * the row's gap. Both the block's twisty and its closing hairline start here,
 * so the block reads nested under the folder's icon instead of running a
 * full-bleed divider across the tree column.
 */
export function jiraBlockOffset(
  depth: number,
  hasAccent: boolean,
  stripeInherited: boolean,
): number {
  const stripe = stripeInherited ? GRID.stripeInherited : GRID.stripe;
  return (
    rowPaddingLeft(depth, hasAccent) +
    stripe +
    GRID.stripeMargin +
    GRID.gap +
    GRID.statusDot +
    GRID.gap +
    GRID.caretSlot +
    GRID.gap
  );
}
