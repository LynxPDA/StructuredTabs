#!/usr/bin/env node
/**
 * Answers one question without submitting anything: are the two AMO credentials
 * a working pair?
 *
 * Needed because a wrong secret does not fail at "save": AMO signs a JWT with the
 * issuer and compares it, so a typo surfaces only when a version is being
 * submitted — and on the first release that is the step after a full build. This
 * sends an authenticated GET to a private endpoint that reports 401 for an
 * anonymous request, so a 200 proves the pair is genuine without creating an
 * add-on version.
 *
 *   npm run sign:check            # reads WEB_EXT_API_KEY / WEB_EXT_API_SECRET
 *
 * The values are never printed; only their shape and the response code are.
 */
import { createHmac } from 'node:crypto';

const apiKey = process.env.WEB_EXT_API_KEY;
const apiSecret = process.env.WEB_EXT_API_SECRET;

if (!apiKey || !apiSecret) {
  const missing = [!apiKey && 'WEB_EXT_API_KEY', !apiSecret && 'WEB_EXT_API_SECRET'].filter(Boolean);
  console.error(`\n  \u2717 not set: ${missing.join(', ')}\n`);
  process.exit(1);
}

/*
 * AMO issuers look like `user:<id>:<n>`. A leading or trailing space is invisible
 * when pasted and produces a signature mismatch that reads like "wrong secret",
 * so both are reported rather than silently trimmed: the point is to tell the user
 * what is actually wrong.
 */
const shape = (value, label) => {
  const trimmed = value.trim();
  const notes = [];
  if (trimmed !== value) notes.push('has surrounding whitespace');
  if (/["']/.test(value)) notes.push('contains quotes');
  if (notes.length > 0) console.log(`  ${label}: ${notes.join(', ')}`);
  return trimmed.length;
};

const keyLength = shape(apiKey, 'api key');
const secretLength = shape(apiSecret, 'api secret');

const parts = apiKey.trim().split(':');
console.log(`\n  api key     ${keyLength} chars, ${parts.length} part(s)${parts.length === 3 ? ' \u2713' : ' \u2717 expected user:<id>:<n>'}`);
console.log(`  api secret  ${secretLength} chars`);

/** A short-lived HS256 token, the same kind `web-ext sign` sends. */
function token() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    iss: apiKey.trim(),
    jti: Math.random().toString(36).slice(2),
    iat: now,
    exp: now + 60,
  });
  const signature = createHmac('sha256', apiSecret.trim()).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/*
 * A private endpoint: anonymous callers get 401, an authenticated caller gets the
 * account. That makes it a credential test with no side effects — nothing is
 * uploaded and no version is created.
 */
const url = 'https://addons.mozilla.org/api/v5/accounts/profile/';
const response = await fetch(url, { headers: { Authorization: `JWT ${token()}` } }).catch((error) => {
  console.error(`\n  \u2717 could not reach AMO: ${error.message}\n`);
  process.exit(1);
});

console.log(`  response    ${response.status} ${response.statusText}`);

if (response.ok) {
  const body = await response.json().catch(() => ({}));
  const email = body.email ?? body.name ?? 'account';
  console.log(`\n  \u2713 the pair works (${email}).\n`);
  process.exit(0);
}

if (response.status === 401 || response.status === 403) {
  console.error(
    '\n  \u2717 AMO rejected the pair.\n' +
      '    Either the secret is not the one that belongs to this issuer, or a space or\n' +
      '    quote came along when it was pasted. Generate a fresh pair at\n' +
      '    https://addons.mozilla.org/developers/addon/api/key/ and paste it again.\n',
  );
  process.exit(1);
}

console.error(`\n  \u2717 unexpected response. The credentials may be fine; check AMO status.\n`);
process.exit(1);
