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
  /** Accent stripe slot and its right margin; every row keeps the slot. */
  stripe: 3,
  stripeMargin: 4,
  /** The flex gap between the pieces of a row. */
  gap: 5,
  /** The two pieces between the stripe and the row's own icon. */
  statusDot: 8,
  caretSlot: 14,
} as const;

/**
 * Left inset of the row at `depth`: base padding and one step per nesting level.
 * The accent stripe always occupies its flex slot, so colour never moves the row.
 */
export function rowPaddingLeft(depth: number): number {
  return GRID.rowPadding + depth * GRID.indentStep;
}

/**
 * The left edge of a folder's own icon — where the Jira block's frame begins:
 * the stripe, its margin, the status dot and the caret slot, each separated by
 * the row's gap. Both the block's twisty and its closing hairline start here,
 * so the block reads nested under the folder's icon instead of running a
 * full-bleed divider across the tree column.
 */
export function jiraBlockOffset(depth: number): number {
  return (
    rowPaddingLeft(depth) +
    GRID.stripe +
    GRID.stripeMargin +
    GRID.gap +
    GRID.statusDot +
    GRID.gap +
    GRID.caretSlot +
    GRID.gap
  );
}
