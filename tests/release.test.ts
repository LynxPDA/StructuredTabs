import { describe, expect, it } from 'vitest';
import {
  applyBump,
  classifyCommit,
  compareVersions,
  formatReleaseNotes,
  parseVersion,
  resolveTargetVersion,
  suggestBump,
} from '../scripts/release.mjs';

describe('release version math and Conventional Commit classification', () => {
  it('accepts plain X.Y.Z and rejects pre-release suffixes that Chrome refuses', () => {
    expect(parseVersion('0.2.1')).toEqual({ major: 0, minor: 2, patch: 1 });
    expect(() => parseVersion('0.3.0-beta.1')).toThrow(/MAJOR\.MINOR\.PATCH/);
    expect(() => parseVersion('v0.3.0')).toThrow(/MAJOR\.MINOR\.PATCH/);
    expect(() => parseVersion('0.3')).toThrow(/MAJOR\.MINOR\.PATCH/);
  });

  it('orders versions numerically rather than lexicographically', () => {
    expect(compareVersions('0.10.0', '0.2.1')).toBe(1);
    expect(compareVersions('0.2.1', '0.2.1')).toBe(0);
    expect(compareVersions('0.2.1', '0.2.2')).toBe(-1);
  });

  it('maps feat and breaking commits to minor, fixes to patch, and docs/chore to none', () => {
    expect(classifyCommit('feat(tree): open a new tab in place')).toBe('minor');
    expect(classifyCommit('refactor(db)!: drop legacy field')).toBe('minor');
    expect(classifyCommit('fix(editor): resolve note language from setting')).toBe('patch');
    expect(classifyCommit('perf(tree): avoid redundant sort')).toBe('patch');
    expect(classifyCommit('docs: lay the screens out as a grid')).toBe('none');
    expect(classifyCommit('build(screens): set browser locale')).toBe('none');
    expect(classifyCommit('ci: add develop workflow')).toBe('none');
  });

  it('suggests minor when any feat is present, patch when only fixes exist, and null on housekeeping only', () => {
    expect(
      suggestBump([
        'docs: update README',
        'fix(editor): resolve language',
        'feat(tabs): add shortcut',
      ]),
    ).toBe('minor');
    expect(suggestBump(['docs: update README', 'fix(editor): resolve language'])).toBe('patch');
    expect(suggestBump(['docs: update README', 'ci: add lint step'])).toBeNull();
  });

  it('applies symbolic bumps cleanly', () => {
    expect(applyBump('0.2.1', 'patch')).toBe('0.2.2');
    expect(applyBump('0.2.1', 'minor')).toBe('0.3.0');
    expect(applyBump('0.2.1', 'major')).toBe('1.0.0');
  });

  it('refuses to auto-release when only docs/ci commits exist unless overridden', () => {
    expect(() =>
      resolveTargetVersion({
        currentVersion: '0.2.1',
        subjects: ['docs: tweak README'],
      }),
    ).toThrow(/No feat\/fix\/perf commits/);

    expect(
      resolveTargetVersion({
        currentVersion: '0.2.1',
        subjects: ['docs: tweak README'],
        override: 'patch',
      }),
    ).toEqual({
      version: '0.2.2',
      bump: 'patch',
      reason: 'explicit patch',
    });
  });

  it('rejects explicit versions that are not strictly higher than current', () => {
    expect(() =>
      resolveTargetVersion({
        currentVersion: '0.2.1',
        subjects: ['feat(ui): something'],
        override: '0.2.1',
      }),
    ).toThrow(/strictly greater/);
    expect(() =>
      resolveTargetVersion({
        currentVersion: '0.2.1',
        subjects: ['feat(ui): something'],
        override: '0.2.0',
      }),
    ).toThrow(/strictly greater/);
    expect(
      resolveTargetVersion({
        currentVersion: '0.2.1',
        subjects: [],
        override: '0.4.0',
      }).version,
    ).toBe('0.4.0');
  });

  it('groups commits into Features, Fixes and Internal & docs sections', () => {
    const notes = formatReleaseNotes([
      { hash: 'aaa1111', subject: 'feat(tabs): open tab in tree' },
      { hash: 'bbb2222', subject: 'fix(editor): resolve language' },
      { hash: 'ccc3333', subject: 'docs: move architecture doc' },
    ]);
    expect(notes).toContain('Features:\n- feat(tabs): open tab in tree (aaa1111)');
    expect(notes).toContain('Fixes:\n- fix(editor): resolve language (bbb2222)');
    expect(notes).toContain('Internal & docs:\n- docs: move architecture doc (ccc3333)');
  });
});
