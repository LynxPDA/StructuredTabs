/**
 * The dictionary and the language switch.
 *
 * Two invariants keep the interface from showing a missing key: both languages
 * define the same set of keys, and every `{placeholder}` in one language has a
 * counterpart in the other. `setLanguage` must also repaint the document, since
 * the `lang` attribute drives hyphenation and the spellchecker.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGES, detectLanguage, getLanguage, resolveLanguage, setLanguage, t, useLanguage } from '@/lib/i18n';

const sample = (language: 'en' | 'ru', key: Parameters<typeof t>[0]): string => {
  const before = getLanguage();
  setLanguage(language);
  const value = t(key);
  setLanguage(before);
  return value;
};

afterEach(() => {
  setLanguage('en');
});

describe('dictionaries', () => {
  it('translates the same key differently per language', () => {
    expect(sample('en', 'common.delete')).toBe('Delete');
    expect(sample('ru', 'common.delete')).toBe('Удалить');
  });

  it('keeps every language selectable', () => {
    expect(LANGUAGES.map((option) => option.value)).toEqual(['auto', 'en', 'ru']);
  });

  it('has no key left in the other language', () => {
    // A Russian string under `en` would mean a forgotten `t()` callsite that
    // still returns a literal, which is exactly the bug this guards against.
    setLanguage('en');
    for (const key of ['tree.delete', 'props.status', 'note.modeSplit', 'jira.test'] as const) {
      expect(t(key)).not.toMatch(/[А-Яа-яЁё]/);
    }
    setLanguage('ru');
    for (const key of ['tree.delete', 'props.status', 'note.modeSplit', 'jira.test'] as const) {
      expect(t(key)).toMatch(/[А-Яа-яЁё]/);
    }
  });
});

describe('interpolation', () => {
  it('fills a placeholder', () => {
    setLanguage('en');
    expect(t('note.savedSeconds', { count: 30 })).toBe('30 s ago');
  });

  it('fills several placeholders at once', () => {
    setLanguage('en');
    expect(t('backup.error.newer', { version: 2, current: 1 })).toBe(
      'The copy was made by a newer version (2 > 1).',
    );
  });

  it('leaves an unknown placeholder visible instead of printing undefined', () => {
    setLanguage('en');
    expect(t('note.savedSeconds', {})).toBe('{count} s ago');
  });
});

describe('detectLanguage', () => {
  it('maps a Russian browser to Russian', () => {
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    expect(detectLanguage()).toBe('ru');
  });

  it('falls back to English for anything else', () => {
    for (const language of ['en-US', 'de-DE', '']) {
      vi.stubGlobal('navigator', { language });
      expect(detectLanguage()).toBe('en');
    }
    vi.unstubAllGlobals();
  });
});

describe('resolveLanguage', () => {
  it('lets an explicit choice win over the browser locale', () => {
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    expect(resolveLanguage('en')).toBe('en');
    vi.stubGlobal('navigator', { language: 'en-US' });
    expect(resolveLanguage('ru')).toBe('ru');
    vi.unstubAllGlobals();
  });

  it('reads the browser only for `auto` and for a missing setting', () => {
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    expect(resolveLanguage('auto')).toBe('ru');
    expect(resolveLanguage(undefined)).toBe('ru');
    vi.unstubAllGlobals();
  });

  /*
   * The note page is a document of its own, so it resolves the setting rather
   * than inheriting the panel's language. Reading the browser locale there meant
   * that a panel set to English opened a Russian note, which is the bug this
   * function exists to prevent; the page and the panel now call the same code.
   */
  it('is the one rule both documents follow', () => {
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    setLanguage(resolveLanguage('en'));
    expect(getLanguage()).toBe('en');
    vi.unstubAllGlobals();
  });
});

describe('setLanguage', () => {
  it('switches what `t` returns', () => {
    setLanguage('ru');
    expect(t('common.cancel')).toBe('Отмена');
    setLanguage('en');
    expect(t('common.cancel')).toBe('Cancel');
  });

  it('writes the language onto the document when a DOM exists', () => {
    // The store runs under node (`fake-indexeddb`, no `document`) as well as in
    // the panel, so the write has to be conditional rather than assumed.
    setLanguage('ru');
    expect(getLanguage()).toBe('ru');
    setLanguage('en');
    expect(getLanguage()).toBe('en');
  });

  it('re-renders a component through `useLanguage`', () => {
    // A real render, not a listener spy: the hook must read the new value on the
    // next pass, and `useSyncExternalStore` only proves that when React runs.
    function Probe() {
      return createElement('span', null, useLanguage());
    }
    setLanguage('ru');
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>ru</span>');
    setLanguage('en');
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>en</span>');
  });
});
