/**
 * Guards the Firefox add-on ID.
 *
 * `structuredtabs@local` was a placeholder, and AMO rejected the first upload with
 * "Duplicate add-on ID found" because that ID is already registered there. The ID
 * is what AMO uses to decide whether an upload is a new listing or a version of an
 * existing one, so it cannot simply be changed later on a published add-on — a
 * wrong one costs a listing.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '@/../wxt.config';

describe('the Firefox add-on ID', () => {
  /*
   * The literal is read from the source rather than from the built manifest,
   * because the build outputs are not in git and a test that only passes after
   * `npm run build` would be skipped exactly when the mistake is made.
   */
  const source = readFileSync('wxt.config.ts', 'utf8');

  it('is not the placeholder that AMO already has', () => {
    expect(source).not.toMatch(/id:\s*'structuredtabs@local'/);
  });

  /*
   * AMO checks uniqueness case-insensitively at first submission. `@local` and
   * `@example.com` are the shapes everyone reaches for; both collide in practice.
   */
  it('is an address on a domain the author controls', () => {
    const match = /id:\s*'(structuredtabs@[^']+)'/.exec(source);
    expect(match).not.toBeNull();
    const id = match?.[1] as string;
    expect(id).toMatch(/^[a-z0-9._-]+@[a-z0-9-]+\.[a-z0-9.-]+$/);
    expect(id).not.toMatch(/@(local|example\.com)$/);
  });

  it('is the same ID the Firefox e2e suite installs', () => {
    const manifestId = /id:\s*'(structuredtabs@[^']+)'/.exec(source)?.[1];
    const e2e = readFileSync('scripts/e2e-firefox.mjs', 'utf8');
    expect(e2e).toContain(`'${manifestId}'`);
  });

  /*
   * `wxt.config.ts` derives `manifest.version` from `package.json`, and `npm ci`
   * checks `package-lock.json` against `package.json`. Keeping the three aligned
   * and restricted to plain `X.Y.Z` avoids both stale-archive mismatches and
   * Chrome's rejection of semver pre-release suffixes in `manifest.version`.
   */
  it('agrees with package.json and package-lock.json on a browser-valid version', async () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
      version: string;
      packages?: { ''?: { version?: string } };
    };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.['']?.version).toBe(pkg.version);

    const manifestFn = config.manifest;
    expect(typeof manifestFn).toBe('function');
    if (typeof manifestFn === 'function') {
      const built = await manifestFn({
        browser: 'firefox',
        manifestVersion: 3,
        mode: 'production',
        command: 'build',
      });
      expect(built.version).toBe(pkg.version);
    }
  });

  /*
   * A `gecko_android` section in the manifest *is* the compatibility
   * declaration: with it AMO offers the add-on on Firefox for Android, where no
   * sidebar exists and the extension would install as an invisible background
   * worker. Absence of the key is the desktop-only opt-out, so assert it.
   */
  it('declares the gecko section and no Android offer', async () => {
    const manifestFn = config.manifest;
    if (typeof manifestFn !== 'function') throw new Error('manifest must be a function');
    const built = await manifestFn({
      browser: 'firefox',
      manifestVersion: 3,
      mode: 'production',
      command: 'build',
    });
    const bss = built.browser_specific_settings as Record<string, unknown> | undefined;
    expect(bss?.gecko).toBeDefined();
    expect(bss).not.toHaveProperty('gecko_android');
    const gecko = bss?.gecko as Record<string, unknown>;
    expect(gecko.id).toBe('structuredtabs@lynxpda.github.io');
    expect(gecko.strict_min_version).toBe('140.0');
  });
});
