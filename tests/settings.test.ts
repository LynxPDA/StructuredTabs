/**
 * The panel's own settings: their defaults, and how a profile written by an
 * older version reads after a key was removed or added.
 *
 * `getSettings()` merges the stored row over `DEFAULT_SETTINGS`, so the two
 * cases that matter are a key that no longer exists (it has to be dropped, not
 * carried along and read as truth later) and a key added after the profile was
 * written (it has to appear with its default instead of `undefined`).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db, getSettings, saveSettings } from '@/lib/db';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/types';

beforeEach(async () => {
  await db.meta.clear();
});

describe('settings defaults', () => {
  it('turns the Inbox click into a switch by default', async () => {
    const settings = await getSettings();
    expect(settings.inboxClickActivates).toBe(true);
  });

  it('keeps every default on a fresh profile', async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  /*
   * `showInbox` was the toolbar toggle for the whole Inbox panel. The button is
   * gone and the panel's own header is the switch now, so the key must not
   * decide anything: a profile that had it off would otherwise open with no
   * Inbox and no way to bring it back.
   */
  it('ignores the retired showInbox key', async () => {
    await db.meta.put({ key: 'settings', value: { showInbox: false, inboxOpen: true } });
    const settings = await getSettings();
    expect(settings.inboxOpen).toBe(true);
    expect('showInbox' in DEFAULT_SETTINGS).toBe(false);
  });

  it('adds a missing key with its default instead of undefined', async () => {
    await db.meta.put({ key: 'settings', value: { language: 'en' } });
    const settings = await getSettings();
    expect(settings.language).toBe('en');
    expect(settings.inboxClickActivates).toBe(true);
    expect(settings.confirmDelete).toBe(true);
  });

  it('round-trips a switched-off Inbox click', async () => {
    await saveSettings({ inboxClickActivates: false });
    expect((await getSettings()).inboxClickActivates).toBe(false);
    // An unrelated patch must not flip it back.
    await saveSettings({ confirmDelete: false });
    expect((await getSettings()).inboxClickActivates).toBe(false);
  });

  it('treats a stored patch as a partial, never a whole document', async () => {
    await saveSettings({ language: 'ru' } as Partial<Settings>);
    const settings = await getSettings();
    expect(settings.newTabPlacement).toBe('child');
    expect(settings.editorMode).toBe('wysiwyg');
  });
});
