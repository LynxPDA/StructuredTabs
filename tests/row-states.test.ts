/**
 * Two visual states that read as the same state, and a control that cannot work.
 *
 * These are CSS and editor-config contracts rather than behaviour, so they are
 * checked against the real sources: a rule that is silently dropped — a later
 * selector with the same specificity, a property nobody sets — is exactly what
 * made the row stay blue after the selection was cleared.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/styles/main.css', 'utf8');

/** The declarations of every rule whose selector list matches exactly. */
function rulesFor(selector: string): string[] {
  const out: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css))) {
    const selectors = (match[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').trim());
  }
  return out;
}

describe('a selected row that is also the active tab', () => {
  it('is painted like a selection, not like the active tab', () => {
    // Same specificity as `.tree-row.is-active-tab:hover`, so it has to exist.
    const rule = rulesFor('.tree-row.is-selected.is-active-tab');
    expect(rule.length).toBeGreaterThan(0);
    expect(rule.join('\n')).toContain('var(--bg-active)');
  });

  it('paints that rule after every hover rule that could override it', () => {
    const selectedRule = css.indexOf('.tree-row.is-selected.is-active-tab');
    const hoverRule = css.indexOf('.tree-row.is-active-tab:hover');
    expect(selectedRule).toBeGreaterThan(-1);
    // The selected rule must be the later one: equal specificity, so order decides.
    expect(selectedRule).toBeGreaterThan(hoverRule);
  });

  it('keeps the accent stripe, the only cue that the tab is the current one', () => {
    const selected = rulesFor('.tree-row.is-selected.is-active-tab').join('\n');
    expect(selected).toContain('inset 3px 0 0 var(--accent)');
  });
});
