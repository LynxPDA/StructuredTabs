/**
 * Runs every end-to-end suite, several at a time.
 *
 * Each suite starts its own Chrome and loads the unpacked extension, so the
 * wall time used to be the sum of sixteen browser boots plus the fixed waits
 * inside each one. The suites share nothing — separate profiles, separate
 * extension ids — so running them side by side is safe, and the RAM cost is one
 * headless browser per worker.
 *
 * Usage:
 *   node scripts/e2e-all.mjs                # default concurrency
 *   node scripts/e2e-all.mjs --jobs=6       # explicit
 *   node scripts/e2e-all.mjs tabs jira      # only these suites
 */
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Suites in the order `npm run e2e` lists them; a failure in one is not fatal to the rest. */
const ALL = [
  'tabs',
  'inbox',
  'inbox-latency',
  'notes',
  'notes-ui',
  'select',
  'props',
  'filters',
  'locate',
  'copy-link',
  'calendar',
  'jira',
  'lifecycle',
  'row-gestures',
  'polish',
  'menus',
];

const args = process.argv.slice(2);
const jobsArg = args.find((arg) => arg.startsWith('--jobs='));
const only = args.filter((arg) => !arg.startsWith('--'));
const suites = only.length ? only : ALL;

/**
 * Half the cores, capped: every worker is a full Chrome with its own renderer,
 * and oversubscribing makes each one slower instead of finishing sooner.
 */
const requested = jobsArg ? Number(jobsArg.split('=')[1]) : Math.ceil(cpus().length / 2);
const jobs = Math.max(1, Math.min(requested, suites.length));

const results = [];

function runSuite(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join('scripts', `e2e-${name}.mjs`)], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => {
      const checks = (stdout.match(/^PASS/gm) ?? []).length;
      const failed = (stdout.match(/^FAIL/gm) ?? []).length;
      results.push({ name, code, ms: Date.now() - started, checks, failed });
      // One line per suite as it lands; the full log is printed only on failure
      // so a green run stays readable.
      const mark = code === 0 ? 'PASS' : 'FAIL';
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(
        `${mark}  ${name.padEnd(14)} ${seconds.padStart(5)}s  ${checks} checks` +
          (code === 0 ? '' : `  exit=${code}`),
      );
      if (code !== 0) {
        const lines = `${stdout}\n${stderr}`.split('\n').filter((line) => /^FAIL|Error|error/i.test(line));
        console.log(lines.slice(0, 12).map((line) => `      ${line}`).join('\n'));
      }
      resolve();
    });
  });
}

const queue = [...suites];
const started = Date.now();

async function worker() {
  for (;;) {
    const name = queue.shift();
    if (!name) return;
    await runSuite(name);
  }
}

console.log(`running ${suites.length} suites, ${jobs} at a time\n`);
await Promise.all(Array.from({ length: jobs }, worker));

const seconds = ((Date.now() - started) / 1000).toFixed(1);
const failed = results.filter((result) => result.code !== 0);
const totalChecks = results.reduce((sum, result) => sum + result.checks, 0);

console.log(
  `\n${results.length} suites, ${totalChecks} checks, ${failed.length} failed in ${seconds}s`,
);
if (failed.length) {
  console.log(`failing: ${failed.map((result) => result.name).join(', ')}`);
  process.exit(1);
}
