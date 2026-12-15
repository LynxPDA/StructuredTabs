#!/usr/bin/env node
/**
 * Plans, prepares and publishes a release across `develop` and `main`.
 *
 * Browser extensions have two constraints web apps do not:
 *   1. AMO signing is irreversible — once `0.3.0` is submitted, that version
 *      number is spent forever even if the build had a mistake. Nothing on a
 *      normal push may bump or tag automatically.
 *   2. Chrome rejects semver pre-release suffixes (`0.3.0-beta.1`) in
 *      `manifest.version`, so versions stay plain `MAJOR.MINOR.PATCH`.
 *
 * Commands:
 *   node scripts/release.mjs plan [patch|minor|major|X.Y.Z]
 *     Prints commits since the last release and the version they imply.
 *
 *   node scripts/release.mjs prepare [patch|minor|major|X.Y.Z]
 *     Updates package.json + package-lock.json on `develop`, runs `deploy` and
 *     `web-ext lint`, verifies built manifests, and commits `chore(release): X.Y.Z`.
 *
 *   node scripts/release.mjs ship [patch|minor|major|X.Y.Z] [--yes] [--no-push]
 *     The one command a release normally needs: prints the plan, asks for
 *     confirmation, then prepares and publishes in a single run. `--yes` skips
 *     the prompt for scripted use; without a terminal and without `--yes` it
 *     refuses rather than guessing.
 *
 *   node scripts/release.mjs publish [--no-push]
 *     Fast-forwards `main` to `develop`, creates annotated tag `vX.Y.Z`, pushes
 *     `develop`, `main` and the tag to `origin`, and switches back to `develop`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const COMMIT_RE = /^([a-z]+)(?:\([^)]+\))?(!)?:\s*(.+)$/;

/**
 * The `web-ext lint` warning budget: six vendor assignments inside the bundled
 * libraries plus the formal Android notice for `data_collection_permissions`.
 * Counted by code so an unexpected warning cannot hide under the total.
 */
const EXPECTED_WARNING_CODES = {
  UNSAFE_VAR_ASSIGNMENT: 6,
  KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION: 1,
};

/**
 * Returns a description of why a `web-ext lint` JSON report is over budget, or
 * `null` when it matches the known warnings.
 */
export function lintBudgetProblem(report) {
  const errors = report.summary?.errors ?? 0;
  if (errors > 0) return `${errors} error(s)`;
  const counts = new Map();
  for (const warning of report.warnings ?? []) {
    const code = warning.code ?? 'unknown';
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const over = [];
  for (const [code, count] of counts) {
    const allowed = EXPECTED_WARNING_CODES[code] ?? 0;
    if (count > allowed) over.push(`${code} ×${count} (allowed ${allowed})`);
  }
  if (over.length > 0) return `unexpected warning(s): ${over.join(', ')}`;
  return null;
}

/** Parses a strict `MAJOR.MINOR.PATCH` string into numeric parts. */
export function parseVersion(raw) {
  const match = VERSION_RE.exec(String(raw).trim());
  if (!match) {
    throw new Error(
      `Invalid version "${raw}": browser manifests require plain MAJOR.MINOR.PATCH with no pre-release suffix.`,
    );
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/** Returns -1 if `a < b`, 0 if equal, 1 if `a > b`. */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return 0;
}

/**
 * Classifies one Conventional Commit subject into the bump it warrants while in 0.x/1.x.
 *
 * Major bumps (`1.0.0`, `2.0.0`) are never chosen automatically: `feat` and `!`
 * map to `minor`, user-visible fixes map to `patch`, and housekeeping (`docs`,
 * `test`, `ci`, `chore`, `refactor`, `style`, `build`) maps to `none` so a
 * README tweak never burns an AMO version on its own.
 */
export function classifyCommit(subject) {
  const header = String(subject).split('\n')[0].trim();
  const match = COMMIT_RE.exec(header);
  if (!match) return 'none';
  const [, type, breaking] = match;
  if (breaking === '!' || type === 'feat') return 'minor';
  if (type === 'fix' || type === 'perf' || type === 'revert') return 'patch';
  return 'none';
}

/** Picks the highest bump implied by a list of commit subjects, or `null` if none warrant a release. */
export function suggestBump(subjects) {
  let bump = null;
  for (const subject of subjects) {
    const level = classifyCommit(subject);
    if (level === 'minor') return 'minor';
    if (level === 'patch') bump = 'patch';
  }
  return bump;
}

/** Applies a symbolic bump (`patch` | `minor` | `major`) to `X.Y.Z`. */
export function applyBump(version, bump) {
  const { major, minor, patch } = parseVersion(version);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Unknown bump "${bump}": expected patch, minor, major or X.Y.Z.`);
}

/**
 * Resolves the next version from the current version, commit subjects and an optional override.
 */
export function resolveTargetVersion({ currentVersion, subjects, override }) {
  parseVersion(currentVersion);
  if (override) {
    if (override === 'patch' || override === 'minor' || override === 'major') {
      const bump = override;
      return { version: applyBump(currentVersion, bump), bump, reason: `explicit ${bump}` };
    }
    parseVersion(override);
    if (compareVersions(override, currentVersion) <= 0) {
      throw new Error(
        `Target version ${override} must be strictly greater than current ${currentVersion} (Firefox and AMO reject equal or lower versions).`,
      );
    }
    return { version: override, bump: 'explicit', reason: 'explicit version' };
  }

  const bump = suggestBump(subjects);
  if (!bump) {
    throw new Error(
      'No feat/fix/perf commits since the last release. Pass `patch`, `minor`, `major` or an explicit `X.Y.Z` if you still want to cut a release.',
    );
  }
  return {
    version: applyBump(currentVersion, bump),
    bump,
    reason: bump === 'minor' ? 'found feat commit(s)' : 'found fix/perf commit(s)',
  };
}

/** Formats `{ hash, subject }` commits into grouped release notes for inspection and tag annotation. */
export function formatReleaseNotes(commits) {
  const features = [];
  const fixes = [];
  const other = [];

  for (const { hash, subject } of commits) {
    const line = `- ${subject} (${hash})`;
    const match = COMMIT_RE.exec(subject);
    const type = match?.[1] ?? '';
    if (type === 'feat') features.push(line);
    else if (type === 'fix' || type === 'perf' || type === 'revert') fixes.push(line);
    else other.push(line);
  }

  const sections = [];
  if (features.length > 0) sections.push(`Features:\n${features.join('\n')}`);
  if (fixes.length > 0) sections.push(`Fixes:\n${fixes.join('\n')}`);
  if (other.length > 0) sections.push(`Internal & docs:\n${other.join('\n')}`);
  return sections.join('\n\n');
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function tryGit(...args) {
  try {
    return git(...args);
  } catch {
    return null;
  }
}

function readJson(relPath) {
  return JSON.parse(readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function writeVersionFiles(nextVersion) {
  const pkgPath = path.join(ROOT, 'package.json');
  const lockPath = path.join(ROOT, 'package-lock.json');

  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.version = nextVersion;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  lock.version = nextVersion;
  if (lock.packages && lock.packages['']) {
    lock.packages[''].version = nextVersion;
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

function findBaselineRef() {
  const latestTag = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v*');
  if (latestTag) return latestTag;
  if (tryGit('rev-parse', '--verify', 'main')) return 'main';
  return null;
}

function commitsSince(baseRef) {
  const range = baseRef ? `${baseRef}..HEAD` : 'HEAD';
  const raw = git('log', range, '--no-merges', '--pretty=format:%h%x09%s');
  if (!raw) return [];
  return raw.split('\n').map((line) => {
    const [hash, ...rest] = line.split('\t');
    return { hash, subject: rest.join('\t') };
  });
}

function ensureCleanWorktree() {
  const dirty = git('status', '--porcelain');
  if (dirty) {
    throw new Error(`Working tree has uncommitted changes:\n${dirty}`);
  }
}

function ensureBranch(expected) {
  const branch = git('branch', '--show-current');
  if (branch !== expected) {
    throw new Error(`Expected to be on branch "${expected}", currently on "${branch}".`);
  }
}

function ensureMainIsAncestorOfDevelop() {
  if (!tryGit('rev-parse', '--verify', 'main')) return;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', 'main', 'develop'], {
      cwd: ROOT,
      stdio: 'ignore',
    });
  } catch {
    throw new Error(
      '`develop` is behind `main`. Merge or rebase `main` into `develop` before preparing a release so `main` can fast-forward cleanly.',
    );
  }
}

function ensureTagFree(tag) {
  if (tryGit('rev-parse', '-q', '--verify', `refs/tags/${tag}`)) {
    throw new Error(`Tag ${tag} already exists locally.`);
  }
}

function verifyWebExtLint() {
  const raw = execFileSync(
    'npx',
    ['web-ext', 'lint', '--source-dir', '.output/firefox-mv3', '--output', 'json'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const report = JSON.parse(raw);
  const problem = lintBudgetProblem(report);
  if (problem) {
    throw new Error(
      `web-ext lint reported ${problem} (budget: 0 errors, 6 vendor + 1 Android warning).`,
    );
  }
}

function verifyBuiltManifests(expectedVersion) {
  for (const target of ['.output/firefox-mv3/manifest.json', '.output/chrome-mv3/manifest.json']) {
    const manifest = readJson(target);
    if (manifest.version !== expectedVersion) {
      throw new Error(
        `${target} has version ${manifest.version}, expected ${expectedVersion}.`,
      );
    }
  }
}

function runPlan(override) {
  const pkg = readJson('package.json');
  const branch = git('branch', '--show-current');
  const baseRef = findBaselineRef();
  const commits = commitsSince(baseRef);
  const subjects = commits.map((c) => c.subject);

  console.log(`\nStructuredTabs — release plan`);
  console.log(`  branch         ${branch}`);
  console.log(`  current        ${pkg.version}`);
  console.log(`  baseline       ${baseRef ?? '(initial)'}`);
  console.log(`  commits        ${commits.length}\n`);

  if (commits.length > 0) {
    console.log(formatReleaseNotes(commits));
    console.log('');
  }

  try {
    const next = resolveTargetVersion({
      currentVersion: pkg.version,
      subjects,
      override,
    });
    console.log(`  next version   ${next.version} (${next.reason})`);
    console.log(`  tag            v${next.version}\n`);
  } catch (error) {
    console.log(`  next version   none (${error.message})\n`);
  }
}

/**
 * Everything a release needs to decide before touching a file: the commits that
 * would ship and the version they imply.
 */
function describePlan(override) {
  const pkg = readJson('package.json');
  const baseRef = findBaselineRef();
  const commits = commitsSince(baseRef);
  const target = resolveTargetVersion({
    currentVersion: pkg.version,
    subjects: commits.map((c) => c.subject),
    override,
  });
  return { currentVersion: pkg.version, baseRef, commits, ...target, tag: `v${target.version}` };
}

function checkReleasePreconditions() {
  ensureBranch('develop');
  ensureCleanWorktree();
  ensureMainIsAncestorOfDevelop();
}

function printPlan(plan) {
  console.log(`\nStructuredTabs ${plan.currentVersion} → ${plan.version} (${plan.reason})`);
  console.log(`  tag            ${plan.tag}`);
  console.log(`  commits        ${plan.commits.length}\n`);
  if (plan.commits.length > 0) {
    console.log(formatReleaseNotes(plan.commits));
    console.log('');
  }
}

/**
 * Writes the version, rebuilds through `deploy`, verifies the result and commits.
 * Preconditions are checked by the caller so `ship` can ask before mutating.
 */
function prepareRelease(plan) {
  ensureTagFree(plan.tag);

  writeVersionFiles(plan.version);
  console.log(`  updated        package.json, package-lock.json -> ${plan.version}`);

  execFileSync('npm', ['run', 'deploy'], { cwd: ROOT, stdio: 'inherit' });
  verifyBuiltManifests(plan.version);
  verifyWebExtLint();
  console.log(`  verified       built manifests (${plan.version}) and web-ext lint`);

  git('add', 'package.json', 'package-lock.json');
  git('commit', '-m', `chore(release): ${plan.version}`);
  console.log(`  committed      chore(release): ${plan.version}`);
}

function publishRelease({ noPush }) {
  const pkg = readJson('package.json');
  const headSubject = git('log', '-1', '--pretty=%s');
  const expectedSubject = `chore(release): ${pkg.version}`;
  if (headSubject !== expectedSubject) {
    throw new Error(
      `HEAD on develop is "${headSubject}", expected "${expectedSubject}". Run \`npm run release:prepare\` first after finishing manual QA.`,
    );
  }

  const tag = `v${pkg.version}`;
  ensureTagFree(tag);

  const prevTag = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v*');
  const commits = commitsSince(prevTag).filter((c) => c.subject !== expectedSubject);
  const notes = commits.length > 0 ? `\n\n${formatReleaseNotes(commits)}` : '';

  git('checkout', 'main');
  try {
    git('merge', '--ff-only', 'develop');
    git('tag', '-a', tag, '-m', `Release ${pkg.version}${notes}`);
    if (!noPush) {
      execFileSync('git', ['push', 'origin', 'develop', 'main', tag], {
        cwd: ROOT,
        stdio: 'inherit',
      });
    }
  } finally {
    git('checkout', 'develop');
  }

  console.log(`\nPublished ${tag} on main and switched back to develop.`);
  if (noPush) {
    console.log('(--no-push: nothing was sent to origin; push `develop`, `main` and the tag manually.)\n');
  } else {
    console.log('GitHub Actions `Release` workflow is now building, signing on AMO and uploading the assets.\n');
  }
}

function runPrepare(override) {
  checkReleasePreconditions();
  const plan = describePlan(override);
  printPlan(plan);
  prepareRelease(plan);
  console.log(
    `\nRun \`npm run release:publish\` to fast-forward main, tag ${plan.tag} and push.\n`,
  );
}

function runPublish(flags) {
  checkReleasePreconditions();
  publishRelease({ noPush: flags.has('--no-push') });
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * The whole release in one command.
 *
 * The confirmation step is not ceremony: the version number is spent on AMO the
 * moment the tag is pushed, so the plan is printed before anything is written.
 * In a non-interactive shell only `--yes` proceeds — never an assumed answer.
 */
async function runShip(override, flags) {
  checkReleasePreconditions();
  const plan = describePlan(override);
  printPlan(plan);

  if (!flags.has('--yes')) {
    if (!process.stdin.isTTY) {
      throw new Error(
        'Refusing to release without confirmation in a non-interactive shell. Re-run with --yes once the plan above is what you want.',
      );
    }
    const ok = await confirm(`Release ${plan.version}? This pushes tag ${plan.tag} and signs on AMO. [y/N] `);
    if (!ok) {
      console.log('\nAborted before writing anything.\n');
      return;
    }
  }

  prepareRelease(plan);
  publishRelease({ noPush: flags.has('--no-push') });
}

async function main() {
  const [subcommand = 'plan', ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter((arg) => arg.startsWith('--')));
  const positional = rest.filter((arg) => !arg.startsWith('--'));

  if (subcommand === 'plan' || flags.has('--dry-run')) {
    runPlan(positional[0]);
    return;
  }
  if (subcommand === 'prepare') {
    runPrepare(positional[0]);
    return;
  }
  if (subcommand === 'publish') {
    runPublish(flags);
    return;
  }
  if (subcommand === 'ship' || subcommand === 'release') {
    await runShip(positional[0], flags);
    return;
  }
  throw new Error(`Unknown subcommand "${subcommand}". Use: plan | prepare | ship | publish.`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main();
  } catch (error) {
    console.error(`\n✗ ${error.message}\n`);
    process.exit(1);
  }
}
