/**
 * The settings menu has to say what each switch applies to.
 *
 * "Clicking a tab switches to it" was rendered between two switches that hold for
 * the whole panel, so it read as a rule for every row in the tree — where a click
 * does the opposite: it opens the tab, and a second click renames the row instead.
 * The switch only ever reaches `InboxPanel`, so the menu now names that scope with
 * a heading rather than trying to say it inside the label.
 *
 * The assertion walks outward from the label to its nearest heading, which is what
 * makes it a real guard: putting the switch back among the general toggles, or
 * renaming the heading, both break it.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsMenu } from '@/components/SettingsMenu';
import { DEFAULT_SETTINGS } from '@/lib/types';
import { setLanguage, t } from '@/lib/i18n';

const noop = () => {};

function renderMenu(): string {
  return renderToStaticMarkup(
    createElement(SettingsMenu, {
      settings: { ...DEFAULT_SETTINGS },
      onPatch: noop,
      onExportBackup: noop,
      onImportBackup: noop,
      onClose: noop,
    }),
  );
}

/** The text of the heading that precedes a menu row, in document order. */
function headingBefore(html: string, needle: string): string | null {
  const rows = html.split(/(?=<div class="menu__label">)/);
  let heading: string | null = null;
  for (const chunk of rows) {
    if (chunk.startsWith('<div class="menu__label">')) {
      heading = chunk.slice(0, chunk.indexOf('</div>')).replace(/<[^>]+>/g, '');
    }
    if (chunk.includes(needle)) return heading;
  }
  return null;
}

describe('the settings menu', () => {
  it('files the Unsorted switch under a heading that names its scope', () => {
    // Rendered in English, then checked against the label it actually printed, so
    // the test does not depend on the language the suite happens to start in.
    setLanguage('en');
    const html = renderMenu();
    const label = t('settings.inboxClick');
    expect(html).toContain(label);
    expect(headingBefore(html, label)).toBe(t('inbox.title'));
  });

  /*
   * The two switches that do hold for the whole panel keep no heading of their
   * own. Without this the test above would pass just as well if every row grew a
   * heading, and the headings would stop meaning anything.
   */
  it('leaves the panel-wide switches without a heading of their own', () => {
    setLanguage('en');
    const html = renderMenu();
    expect(headingBefore(html, t('settings.autoBind'))).toBe(t('settings.placement'));
    expect(headingBefore(html, t('settings.confirmDelete'))).toBe(t('settings.placement'));
  });
});
