#!/usr/bin/env node
/**
 * Signs the Firefox build for self-distribution and prints the add-on ID.
 *
 * "Signed for myself" on AMO means an *unlisted* add-on: AMO signs it, no one can
 * find it in the store, and the resulting `.xpi` installs in release Firefox. That
 * is the only way to run this extension outside Developer Edition, where unsigned
 * add-ons are still allowed.
 *
 * Two things make the update path fragile, and this script exists to keep both
 * from being discovered at the wrong moment:
 *
 *   - **The ID is the identity.** AMO decides "new listing" or "new version" by
 *     `browser_specific_settings.gecko.id`. A changed ID is a different add-on:
 *     users' tree lives in IndexedDB under the extension's origin, so a new ID
 *     means an empty extension and a lost tree. The ID is therefore read back from
 *     the signed archive rather than assumed.
 *   - **The version must increase.** Firefox treats an equal or lower version as
 *     "already installed" and will not install it at all, which reads like a
 *     corrupt file. `deploy` is run first so the archive is never stale, and the
 *     version in the signed file is printed for comparison.
 *
 *   npm run sign:firefox                 # sign the current version
 *   npm run sign:firefox -- --dry-run    # show what would be submitted
 *
 * Credentials come from environment variables, so they never enter git:
 *   WEB_EXT_API_KEY, WEB_EXT_API_SECRET  (AMO → Tools → Manage API Keys)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCES = path.join(ROOT, '.output');
const ARTIFACTS = path.join(ROOT, '.output/signed');

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
/*
 * CI builds the artifacts in an earlier step and signs the result. Running
 * `deploy` again there would rebuild the same code twice and, worse, let a
 * failure in the second build go unnoticed while the first one is what gets
 * signed.
 */
const skipDeploy = args.has('--no-deploy');

/*
 * Unlisted signing is usually automatic and returns in seconds, but a build with
 * new permissions can be sent to manual review, which takes hours to days. Half an
 * hour waits out the automatic path without pretending to cover review.
 */
const approvalTimeoutMs = Number(process.env.WEB_EXT_APPROVAL_TIMEOUT ?? 30 * 60 * 1000);

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/** Reads `manifest.json` out of an xpi/zip without unpacking it to disk. */
function manifestOfArchive(archive) {
  const entries = unzipSync(readFileSync(archive), {
    filter: (file) => file.name === 'manifest.json',
  });
  const raw = entries['manifest.json'];
  if (!raw) throw new Error(`${path.basename(archive)} has no manifest.json`);
  return JSON.parse(new TextDecoder().decode(raw));
}

/** Reads a `manifest.json` that is already a file on disk. */
function manifestOfFile(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

console.log(`\nStructuredTabs ${pkg.version} — Firefox signing (unlisted)\n`);

// The build is rebuilt first: signing a stale archive signs the wrong code, and
// the signature then looks valid while the shipped behaviour is old.
if (!dryRun && !skipDeploy) {
  console.log('  deploy       ... (types, tests, both builds, both zips)');
  execFileSync('npm', ['run', 'deploy'], { cwd: ROOT, stdio: 'inherit' });
}

const sourceDir = path.join(SOURCES, 'firefox-mv3');
const sourceZip = path.join(SOURCES, `structured-tabs-${pkg.version}-sources.zip`);
const buildManifest = manifestOfFile(path.join(sourceDir, 'manifest.json'));
const addonId = buildManifest.browser_specific_settings?.gecko?.id;

if (!addonId) {
  console.error('  \u2717 the Firefox manifest declares no gecko.id — AMO cannot sign it');
  process.exit(1);
}

const apiKey = process.env.WEB_EXT_API_KEY;
const apiSecret = process.env.WEB_EXT_API_SECRET;

console.log(`\n  add-on id    ${addonId}`);
console.log(`  version      ${pkg.version}`);

if (dryRun) {
  console.log(`  sources      ${existsSync(sourceZip) ? path.basename(sourceZip) : 'MISSING'}`);
  console.log(`  credentials  ${apiKey && apiSecret ? 'present' : 'MISSING (WEB_EXT_API_KEY / WEB_EXT_API_SECRET)'}`);
  console.log('\nDry run: nothing was submitted.\n');
  process.exit(apiKey && apiSecret ? 0 : 1);
}

if (!apiKey || !apiSecret) {
  console.error(
    '\n  \u2717 WEB_EXT_API_KEY and WEB_EXT_API_SECRET are not set.\n' +
      '    Create them at https://addons.mozilla.org/developers/addon/api/key/ and export both.\n',
  );
  process.exit(1);
}

/*
 * The source archive goes along every time, not only on the first submission.
 * AMO's reviewers ask for readable sources of the *current* version; a submission
 * without them can sit in review or be rejected, and the bundled code is
 * generated by Vite, so "readable" is not something the build can claim.
 */
const uploadSource = existsSync(sourceZip) ? sourceZip : null;
if (!uploadSource) {
  console.error(`\n  \u2717 ${path.basename(sourceZip)} is missing; run \`npm run deploy\` first.\n`);
  process.exit(1);
}

const staging = path.join(tmpdir(), `structuredtabs-sign-${process.pid}`);
mkdirSync(staging, { recursive: true });
mkdirSync(ARTIFACTS, { recursive: true });

try {
  execFileSync(
    'npx',
    [
      'web-ext',
      'sign',
      '--channel=unlisted',
      `--source-dir=${sourceDir}`,
      `--artifacts-dir=${staging}`,
      `--upload-source-code=${uploadSource}`,
      `--api-key=${apiKey}`,
      `--api-secret=${apiSecret}`,
      /*
       * Deliberately *not* `--approval-timeout=0`. web-ext skips the download in
       * that mode ("Waiting for approval and download of signed XPI skipped") and
       * returns without a file, so the next line would report that signing
       * produced nothing. Waiting is what fetches the xpi; a submission that goes
       * to manual review simply exceeds this and is fetched from the hub instead.
       */
      `--approval-timeout=${approvalTimeoutMs}`,
      '--no-input',
    ],
    { cwd: ROOT, stdio: 'inherit', env: { ...process.env, WEB_EXT_API_KEY: apiKey, WEB_EXT_API_SECRET: apiSecret } },
  );

  const signed = readdirSync(staging).filter((file) => file.endsWith('.xpi'));
  if (signed.length === 0) {
    console.error(
      '\n  \u2717 no signed .xpi was downloaded.\n' +
        '    If AMO sent this version to manual review, approve nothing here: wait for the\n' +
        '    review, then download the file from https://addons.mozilla.org/developers/addons/\n' +
        '    (the version page has the .xpi link). Re-running this script after approval\n' +
        '    would re-submit a version that already exists, so fetch it by hand instead.\n',
    );
    process.exit(1);
  }
  const produced = path.join(staging, signed[0]);

  /*
   * Verified from the file itself, because this is the one property that decides
   * whether the user's existing data survives the upgrade.
   */
  const signedManifest = manifestOfArchive(produced);
  const signedId = signedManifest.browser_specific_settings?.gecko?.id;
  const signedVersion = signedManifest.version;

  const target = path.join(ARTIFACTS, `structured-tabs-${signedVersion}.xpi`);
  rmSync(target, { force: true });
  execFileSync('cp', [produced, target]);

  console.log(`\n  signed       ${path.relative(ROOT, target)}`);
  console.log(`  add-on id    ${signedId}`);
  console.log(`  version      ${signedVersion}`);

  if (signedId !== addonId) {
    console.error(`\n  \u2717 the signed file carries a different ID (${signedId}). Do not ship it:\n    it would install as a separate add-on and the existing tree would not be there.\n`);
    process.exit(1);
  }
  if (signedVersion !== pkg.version) {
    console.error(`\n  \u2717 signed ${signedVersion}, expected ${pkg.version}.\n`);
    process.exit(1);
  }

  console.log(`\n  ID unchanged — this file upgrades the installed add-on and keeps its data.\n`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
