/**
 * The row grid is a convention between CSS and script: nothing enforces it, so
 * these checks pin the arithmetic the tree and the Jira block share. The values
 * themselves come from `styles/main.css`; if a screenshot shifts after a style
 * change, this is where the script side catches up.
 */
import { describe, expect, it } from 'vitest';
import { GRID, jiraBlockOffset, rowPaddingLeft } from '@/lib/layout';

describe('row grid', () => {
  it('keeps the accent slot out of the row padding', () => {
    expect(rowPaddingLeft(0)).toBe(GRID.rowPadding);
    expect(rowPaddingLeft(1) - rowPaddingLeft(0)).toBe(GRID.indentStep);
  });

  it('indents one step per nesting level', () => {
    expect(rowPaddingLeft(3) - rowPaddingLeft(0)).toBe(3 * GRID.indentStep);
  });

  it('places the block frame under the folder icon, whatever accent the row has', () => {
    // depth 0: stripe + margin + gap + dot + gap + caret + gap.
    expect(jiraBlockOffset(0)).toBe(
      GRID.rowPadding + GRID.stripe + GRID.stripeMargin + GRID.gap + GRID.statusDot + GRID.gap + GRID.caretSlot + GRID.gap,
    );
    // The frame follows the row it belongs to: one indent step per level.
    expect(jiraBlockOffset(2) - jiraBlockOffset(0)).toBe(2 * GRID.indentStep);
  });
});
