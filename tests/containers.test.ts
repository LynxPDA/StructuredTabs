/**
 * Firefox containers. The extension has to keep working on Chromium, where the
 * API is absent, so the missing-namespace path is tested next to the Firefox one
 * instead of being assumed.
 *
 * `@wxt-dev/browser` reads `globalThis.chrome` once, at module load, and caches
 * the result. A fake installed after that point is invisible even with
 * `resetModules`, so each case stubs the module itself rather than the global.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Containers = { contextualIdentities?: { query: () => Promise<unknown[]> } };

/** Loads `browser-api` with `wxt/browser` replaced by the given namespace. */
async function withBrowser<T>(namespace: Containers | undefined, run: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.doMock('wxt/browser', () => ({ browser: namespace }));
  try {
    return await run();
  } finally {
    vi.doUnmock('wxt/browser');
  }
}

afterEach(() => {
  vi.resetModules();
});

describe('contextualIdentities', () => {
  it('returns undefined when there is no browser namespace at all', async () => {
    await withBrowser(undefined, async () => {
      const { contextualIdentities } = await import('@/lib/browser-api');
      expect(contextualIdentities()).toBeUndefined();
    });
  });

  it('returns undefined on Chromium, where containers do not exist', async () => {
    await withBrowser({}, async () => {
      const { contextualIdentities } = await import('@/lib/browser-api');
      expect(contextualIdentities()).toBeUndefined();
    });
  });

  it('exposes the Firefox API when it is present', async () => {
    const query = async () => [
      {
        cookieStoreId: 'firefox-container-1',
        name: 'Работа',
        color: 'blue',
        icon: 'briefcase',
        public: false,
      },
    ];
    await withBrowser({ contextualIdentities: { query } }, async () => {
      const { contextualIdentities } = await import('@/lib/browser-api');
      const list = await contextualIdentities()?.query();
      expect(list?.[0]?.cookieStoreId).toBe('firefox-container-1');
    });
  });

  it('ignores a namespace without a query function', async () => {
    await withBrowser({ contextualIdentities: {} as never }, async () => {
      const { contextualIdentities } = await import('@/lib/browser-api');
      expect(contextualIdentities()).toBeUndefined();
    });
  });
});
