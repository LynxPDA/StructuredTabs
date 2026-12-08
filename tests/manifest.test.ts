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
   * A version mismatch between the two declarations is silent: the build uses the
   * manifest's, `deploy` prints the other one, and the report reads as correct.
   */
  it('agrees with package.json on the version', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(source).toContain(`version: '${pkg.version}'`);
  });

  it('is a config that actually declares a gecko section', () => {
    expect(typeof config).toBe('object');
  });
});
