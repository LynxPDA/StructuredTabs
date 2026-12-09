#!/usr/bin/env node
/**
 * Builds everything the user installs, from one command.
 *
 * The reason this exists is a real failure: a fix was committed, verified against
 * `.output/chrome-mv3`, and reported as done while `.output/firefox-mv3` was two
 * commits stale and the zips were from the previous day. The user loaded the zip,
 * saw the old behaviour and had to ask twice.
 *
 * So this script does not "offer" a build. It always rebuilds both targets *and*
 * both archives, because a build directory and an archive are separate artifacts
 * with separate timestamps; `npm run build` only writes the first of them.
 *
 *   node scripts/deploy.mjs              full: types, tests, both builds, both zips
 *   node scripts/deploy.mjs --quick      builds and zips, skipping types and tests
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUTPUT = path.join(ROOT, '.output');
/*
 * The archive name carries the version, so it is derived from `package.json`
 * rather than written out. A hard-coded name silently survives a version bump and
 * then makes this script's own freshness check look at last release's file: the
 * build passes, the archive it verifies is the old one, and the listing shows the
 * previous version next to the new one.
 */
const version = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const BROWSERS = [
  { name: 'firefox', dir: 'firefox-mv3', zip: `structured-tabs-${version}-firefox.zip` },
  { name: 'chrome', dir: 'chrome-mv3', zip: `structured-tabs-${version}-chrome.zip` },
];

const args = new Set(process.argv.slice(2));
const quick = args.has('--quick');
/** Check the artifacts without rebuilding, so the guard itself is testable. */
const verifyOnly = args.has('--verify');

/*
 * An unknown flag is a mistake, not a no-op: `--install` used to copy the build
 * into a browser profile, and silently doing nothing would let a stale profile
 * pass for a fresh build.
 */
const KNOWN_FLAGS = new Set(['--quick', '--verify', '--help']);
const unknown = [...args].filter((arg) => !KNOWN_FLAGS.has(arg));
if (unknown.length > 0) {
  console.error(`\nUnknown flag: ${unknown.join(', ')}\n`);
  console.error('Usage: node scripts/deploy.mjs [--quick] [--verify]\n');
  process.exit(1);
}

const started = Date.now();
const steps = [];

function run(label, command) {
  const at = Date.now();
  process.stdout.write(`  ${label} ... `);
  try {
    execSync(command, { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' });
    process.stdout.write(`ok (${Date.now() - at}ms)\n`);
    steps.push({ label, ok: true, ms: Date.now() - at });
  } catch (error) {
    process.stdout.write('FAILED\n');
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
    if (output) {
      console.error(`\n${output.split('\n').slice(-30).join('\n')}\n`);
    }
    steps.push({ label, ok: false, ms: Date.now() - at });
    throw new Error(`${label} failed`);
  }
}

/** Newest modification time under a directory, so a stale build is visible. */
function newest(directory) {
  if (!existsSync(directory)) return 0;
  let latest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    const stat = statSync(full);
    latest = Math.max(latest, entry.isDirectory() ? newest(full) : stat.mtimeMs);
  }
  return latest;
}

function stamp(ms) {
  if (!ms) return 'missing';
  return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
}

/*
 * A build older than the newest source file is the exact failure this script was
 * written for, so it is checked rather than assumed. The commit that shipped the
 * stale directory had a source timestamp 15 minutes after the build.
 */
function verifyFreshness() {
  const newestSource = newest(path.join(ROOT, 'src'));
  const failures = [];
  for (const browser of BROWSERS) {
    const dir = path.join(OUTPUT, browser.dir);
    const archive = path.join(OUTPUT, browser.zip);
    const builtAt = newest(dir);
    const zippedAt = existsSync(archive) ? statSync(archive).mtimeMs : 0;
    if (builtAt < newestSource) {
      failures.push(`${browser.dir} is older than src/ (${stamp(builtAt)} < ${stamp(newestSource)})`);
    }
    if (zippedAt < newestSource) {
      failures.push(`${browser.zip} is older than src/ (${stamp(zippedAt)} < ${stamp(newestSource)})`);
    }
    if (!existsSync(archive)) failures.push(`${browser.zip} was not produced`);
  }
  return { failures, newestSource };
}

try {
  if (verifyOnly) {
    const { failures, newestSource } = verifyFreshness();
    if (failures.length > 0) {
      console.error('\nStale artifacts:\n');
      for (const line of failures) console.error(`  - ${line}`);
      process.exit(1);
    }
    console.log(`\nArtifacts are current with src/ (newest source ${stamp(newestSource)}).\n`);
    process.exit(0);
  }

  console.log(`\nStructuredTabs ${version} — ${quick ? 'quick build' : 'full check and build'}\n`);

  if (!quick) {
    run('types        ', 'npm run compile');
    run('tests        ', 'npm run test');
  }

  // Both targets, every time. `npm run build` only writes one of them.
  run('build firefox', 'npm run build:firefox');
  run('build chrome ', 'npm run build:chrome');
  run('zip firefox  ', 'npm run zip:firefox');
  run('zip chrome   ', 'npm run zip:chrome');

  const { failures } = verifyFreshness();
  if (failures.length > 0) {
    console.error('\nStale artifacts:\n');
    for (const line of failures) console.error(`  - ${line}`);
    process.exit(1);
  }

  console.log('\nArtifacts:\n');
  for (const browser of BROWSERS) {
    const dir = path.join(OUTPUT, browser.dir);
    const archive = path.join(OUTPUT, browser.zip);
    const hasArchive = existsSync(archive);
    console.log(
      `  ${browser.name.padEnd(8)} ${browser.dir.padEnd(12)} built ${stamp(newest(dir))}` +
        `   ${hasArchive ? `${browser.zip} (${(statSync(archive).size / 1024).toFixed(0)} kB)` : 'no zip'}`,
    );
  }

  const total = Date.now() - started;
  console.log(`\nDone in ${(total / 1000).toFixed(1)}s.`);
  console.log(
    '\nBoth builds and both archives are current. Loading the directory *or* the zip\n' +
      'gives the same code — the previous version of this project shipped a directory\n' +
      'that was 15 minutes behind its own source.\n',
  );
} catch (error) {
  console.error(`\n${error.message}`);
  const failed = steps.filter((step) => !step.ok).map((step) => step.label.trim());
  if (failed.length > 0) console.error(`Failed step: ${failed.join(', ')}`);
  process.exit(1);
}
