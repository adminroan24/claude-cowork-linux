// Tests for token_inspector — the JWT expiry-peek helper.
//
// This module touches credentials, so the test suite has a strong
// no-leak invariant in addition to the usual correctness coverage:
// no return value from classifyExpiry() may contain ANY part of the
// input token (no header, no signature, no other claims, no fragment).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  base64urlDecode,
  extractExpClaim,
  classifyExpiry,
  formatRemaining,
} = require('../../../stubs/cowork/token_inspector.js');

// --- Test JWT builder ------------------------------------------------------

function b64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function makeJwt(payload, opts = {}) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  // Random 32-byte signature — we never check it, just need shape
  const sig = b64url(opts.signature || crypto.randomBytes(32));
  return `${header}.${body}.${sig}`;
}

// --- base64urlDecode -------------------------------------------------------

test('base64urlDecode: roundtrips a known string', () => {
  const enc = b64url(Buffer.from('hello world'));
  assert.equal(base64urlDecode(enc).toString('utf8'), 'hello world');
});

test('base64urlDecode: handles unpadded input', () => {
  // base64url drops padding; decoder must add it back
  const raw = Buffer.from('a');                          // 1 byte
  const enc = b64url(raw);                               // "YQ" (no padding)
  assert.equal(enc.length, 2);
  assert.equal(base64urlDecode(enc).toString('utf8'), 'a');
});

test('base64urlDecode: returns null on non-string input', () => {
  assert.equal(base64urlDecode(null), null);
  assert.equal(base64urlDecode(undefined), null);
  assert.equal(base64urlDecode(42), null);
  assert.equal(base64urlDecode(''), null);
});

// --- extractExpClaim -------------------------------------------------------

test('extractExpClaim: pulls exp from a well-formed JWT', () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = makeJwt({ sub: 'user-123', exp });
  const claim = extractExpClaim(token);
  assert.ok(claim);
  assert.equal(claim.expMs, exp * 1000);
});

test('extractExpClaim: also returns iat/nbf when present', () => {
  const now = Math.floor(Date.now() / 1000);
  const token = makeJwt({ exp: now + 3600, iat: now, nbf: now - 60 });
  const claim = extractExpClaim(token);
  assert.equal(claim.iatMs, now * 1000);
  assert.equal(claim.nbfMs, (now - 60) * 1000);
});

test('extractExpClaim: returns null for non-JWT shapes', () => {
  assert.equal(extractExpClaim(''), null);
  assert.equal(extractExpClaim('opaque-token-no-dots'), null);
  assert.equal(extractExpClaim('one.dot'), null);
  assert.equal(extractExpClaim('a.b.c.d'), null);  // 4 parts is not a JWT
  assert.equal(extractExpClaim(null), null);
  assert.equal(extractExpClaim(undefined), null);
  assert.equal(extractExpClaim(42), null);
});

test('extractExpClaim: returns null when payload is not JSON', () => {
  // Hand-crafted: valid header, invalid base64-decoded payload (binary)
  const header = b64url(JSON.stringify({ alg: 'HS256' }));
  const body = b64url(Buffer.from([0x80, 0x81, 0x82, 0x83])); // not utf-8 JSON
  const sig = b64url(Buffer.from('sig'));
  assert.equal(extractExpClaim(`${header}.${body}.${sig}`), null);
});

test('extractExpClaim: returns null when exp is missing or non-numeric', () => {
  assert.equal(extractExpClaim(makeJwt({ sub: 'x' })), null);
  assert.equal(extractExpClaim(makeJwt({ sub: 'x', exp: 'not-a-number' })), null);
  assert.equal(extractExpClaim(makeJwt({ sub: 'x', exp: NaN })), null);
});

// --- classifyExpiry --------------------------------------------------------

test('classifyExpiry: status=fresh when far in the future', () => {
  const now = 1_700_000_000_000;
  const exp = (now + 100 * 86400_000) / 1000;
  const r = classifyExpiry(makeJwt({ exp }), { now, thresholdMs: 24 * 3600_000 });
  assert.equal(r.status, 'fresh');
});

test('classifyExpiry: status=expiring_soon inside threshold', () => {
  const now = 1_700_000_000_000;
  const exp = (now + 12 * 3600_000) / 1000;  // 12h from now
  const r = classifyExpiry(makeJwt({ exp }), { now, thresholdMs: 24 * 3600_000 });
  assert.equal(r.status, 'expiring_soon');
  assert.ok(r.remainingMs > 0 && r.remainingMs < 24 * 3600_000);
});

test('classifyExpiry: status=expired when exp is in the past', () => {
  const now = 1_700_000_000_000;
  const exp = (now - 60_000) / 1000;
  const r = classifyExpiry(makeJwt({ exp }), { now });
  assert.equal(r.status, 'expired');
  assert.ok(r.remainingMs <= 0);
});

test('classifyExpiry: returns null for opaque (non-JWT) tokens', () => {
  // This is the desired graceful degradation — auth tokens for some
  // providers may be opaque, in which case we should produce no signal
  // rather than misreporting.
  assert.equal(classifyExpiry('sk-ant-some-opaque-string'), null);
  assert.equal(classifyExpiry(''), null);
  assert.equal(classifyExpiry(null), null);
});

// --- no-leak invariant -----------------------------------------------------

test('classifyExpiry: return value contains NO part of the input token', () => {
  // This is a hard contract test — if we ever change classifyExpiry to
  // return additional claim data, this guard makes us notice. The token
  // body in this test is rich so any leak (header bytes, payload subject,
  // signature bytes) would be detectable.
  const now = 1_700_000_000_000;
  const exp = (now + 6 * 3600_000) / 1000;
  const token = makeJwt({
    sub: 'user-with-a-very-recognisable-id-AABBCCDD',
    email: 'leaked-test@example.com',
    exp,
    aud: 'audience-string',
    iss: 'issuer-string',
  });
  const result = classifyExpiry(token, { now });
  const serialized = JSON.stringify(result);
  // None of these claim values may appear anywhere in the structured result
  for (const sentinel of [
    'AABBCCDD',
    'leaked-test@example.com',
    'audience-string',
    'issuer-string',
    token,                       // also: nothing should look like the raw token
    token.split('.')[0],         // header
    token.split('.')[1],         // payload
    token.split('.')[2],         // signature
  ]) {
    assert.equal(serialized.includes(sentinel), false,
      `classifyExpiry result must not contain "${sentinel.slice(0, 40)}…" — got: ${serialized}`);
  }
  // Sanity: it must still return the timing fields we need
  assert.equal(result.status, 'expiring_soon');
  assert.equal(typeof result.expMs, 'number');
  assert.equal(typeof result.remainingMs, 'number');
});

// --- formatRemaining -------------------------------------------------------

test('formatRemaining: short / hours / days', () => {
  assert.equal(formatRemaining(45 * 1000),       '45s');
  assert.equal(formatRemaining(30 * 60 * 1000),  '30m');
  assert.equal(formatRemaining(5 * 3600 * 1000), '5h');
  assert.equal(formatRemaining(3 * 86400 * 1000), '3d');
});

test('formatRemaining: handles zero / negative / non-finite', () => {
  assert.equal(formatRemaining(0),   'expired');
  assert.equal(formatRemaining(-1),  'expired');
  assert.equal(formatRemaining(NaN), '—');
  assert.equal(formatRemaining(undefined), '—');
});
