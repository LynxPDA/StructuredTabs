/**
 * The row grid is a convention between CSS and script: nothing enforces it, so
 * these checks pin the arithmetic the tree and the Jira block share. The values
 * themselves come from `styles/main.css`; if a screenshot shifts after a style
 * change, this is where the script side catches up.
 */
import { describe, expect, it } from 'vitest';
import { GRID, jiraBlockOffset, rowPaddingLeft } from '@/lib/layout';

describe('row grid', () => {
  it('reserves the accent inset only for rows carrying a stripe', () => {
    expect(rowPaddingLeft(0, true) - rowPaddingLeft(0, false)).toBe(GRID.accentInset);
  });

  it('indents one step per nesting level', () => {
    expect(rowPaddingLeft(3, false) - rowPaddingLeft(0, false)).toBe(3 * GRID.indentStep);
  });

  it('places the block frame under the folder icon, one stripe pixel softer when inherited', () => {
    // depth 0, no accent stripe of its own: stripe + margin + gap + dot + gap + caret + gap.
    expect(jiraBlockOffset(0, false, false)).toBe(
      GRID.rowPadding + GRID.stripe + GRID.stripeMargin + GRID.gap + GRID.statusDot + GRID.gap + GRID.caretSlot + GRID.gap,
    );
    expect(jiraBlockOffset(0, false, true)).toBe(jiraBlockOffset(0, false, false) - 1);
    // The frame follows the row it belongs to: one indent step per level.
    expect(jiraBlockOffset(2, false, false) - jiraBlockOffset(0, false, false)).toBe(
      2 * GRID.indentStep,
    );
  });
});
