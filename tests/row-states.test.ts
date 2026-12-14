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

describe('the two blues in the tree', () => {
  /**
   * They meant two different things and looked like one.
   *
   * The light wash marks the tab the browser has open; the darker pill marks the
   * row the user selected. They were 21 apart per channel, so clearing a
   * selection on the current tab changed nothing the eye could catch. The exact
   * values may change; the distance between them may not collapse again.
   */
  /** The value of a custom property from the light theme's `:root` block. */
  function token(name: string): string {
    const root = css.slice(css.indexOf(':root'), css.indexOf('@media'));
    const line = root.split('\n').find((row) => row.trimStart().startsWith(`--${name}:`));
    const value = line?.slice(line.indexOf(':') + 1).replace(';', '').trim();
    if (!value) throw new Error(`missing --${name}`);
    return value;
  }

  function overWhite(value: string): [number, number, number] {
    const rgba = /rgba?\(([^)]+)\)/.exec(value);
    if (rgba?.[1]) {
      const [r, g, b, a = '1'] = rgba[1].split(',').map((p) => parseFloat(p));
      const alpha = Number(a);
      return [r, g, b].map((c) => Math.round(c! * alpha + 255 * (1 - alpha))) as [number, number, number];
    }
    const hex = value.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  }

  it('are far enough apart to read as different states', () => {
    const active = overWhite(token('accent-soft'));
    const selected = overWhite(token('bg-active'));
    const distance = active.reduce((sum, channel, i) => sum + Math.abs(channel - selected[i]!), 0);
    // Below ~40 the two rows look the same in a screenshot and on screen.
    expect(distance).toBeGreaterThan(40);
  });
});

describe('a task checkbox in the visual editor', () => {
  /**
   * The row is a flex box: the checkbox on the left, the text in a `<p>` on the
   * right. That `<p>` inherited the 0.5em block margin from the prose rules, so
   * the text slid six pixels below a checkbox pinned to the top of the row.
   *
   * Bullets and numbers are drawn by the browser outside the box and never
   * showed the gap, which is why the defect only surfaced on checklists.
   */
  it('drops the paragraph margin that pushed the text below the box', () => {
    const rule = rulesFor(".wysiwyg__surface ul[data-type='taskList'] li > div > p");
    expect(rule.length).toBeGreaterThan(0);
    expect(rule.join('\n')).toMatch(/margin:\s*0;/);
  });

  it('centres the box on the row rather than leaving it at the top', () => {
    const rule = rulesFor(".wysiwyg__surface ul[data-type='taskList'] li > label");
    expect(rule.length).toBeGreaterThan(0);
    const body = rule.join('\n');
    expect(body).toContain('align-items: center');
    // A fixed height equal to one line, so a wrapped row keeps the box on its first line.
    expect(body).toMatch(/height:\s*22\.4px;/);
  });
});
