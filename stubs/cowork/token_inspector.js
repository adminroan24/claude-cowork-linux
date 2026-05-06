'use strict';

// token_inspector — read-only inspection of OAuth bearer tokens to predict
// imminent expiry, so the user gets a heads-up BEFORE the CLI starts
// returning auth_rejected errors mid-session.
//
// CRITICAL CONTRACT — credential safety:
//   1. This module decodes the JWT payload structurally, but the only
//      value it ever returns to a caller is the `exp` claim (a number)
//      and a derived "minutes/hours until expiry" — never the raw token,
//      never any other claim, never the header.
//   2. There is no logging here. The caller decides what to record.
//      That keeps redaction policy in one place (the spawn_diagnostics
//      sink and trace()) and avoids accidentally splatting token state
//      into a third channel.
//   3. The shape detection is conservative: if the token is not a
//      well-formed three-part JWT with a base64url-decodable JSON
//      payload that has a numeric `exp` claim, the inspector returns
//      `null`. Opaque tokens (which this provider may use) simply yield
//      no signal — that is the desired graceful degradation, NOT an
//      error.
//
// Why no validation: validating signatures requires the JWKS public key,
// network access, and key rotation handling. We are not making security
// decisions here — the CLI does that — we are only providing an
// observability signal. So we trust the structural shape and read the
// exp claim, which is enough for "is this about to expire?".

// Decode a base64url string into a Buffer. Returns null on any error.
function base64urlDecode(s) {
  if (typeof s !== 'string' || !s) return null;
  // base64url → base64
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  // Pad to multiple of 4
  const pad = norm.length % 4;
  const padded = pad ? norm + '='.repeat(4 - pad) : norm;
  try {
    return Buffer.from(padded, 'base64');
  } catch (_) {
    return null;
  }
}

// Pull only the `exp` (and `iat`/`nbf` if present) numeric claims out of
// a JWT payload. Throws nothing — returns null on any structural mismatch
// so the caller always has a "no signal" path.
function extractExpClaim(token) {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const buf = base64urlDecode(parts[1]);
  if (!buf) return null;
  let payload;
  try { payload = JSON.parse(buf.toString('utf8')); } catch (_) { return null; }
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  return {
    expMs: payload.exp * 1000,
    iatMs: typeof payload.iat === 'number' ? payload.iat * 1000 : null,
    nbfMs: typeof payload.nbf === 'number' ? payload.nbf * 1000 : null,
  };
}

// Classify "how close to expiry" relative to a threshold. Returns one of:
//   'expired'           expMs is in the past (token is already dead)
//   'expiring_soon'     within thresholdMs of now
//   'fresh'             plenty of time left
// Or null if no usable signal could be derived.
function classifyExpiry(token, opts) {
  const { now = Date.now(), thresholdMs = 24 * 3600 * 1000 } = opts || {};
  const claim = extractExpClaim(token);
  if (!claim) return null;
  const remainingMs = claim.expMs - now;
  if (remainingMs <= 0) {
    return { status: 'expired', remainingMs, expMs: claim.expMs };
  }
  if (remainingMs <= thresholdMs) {
    return { status: 'expiring_soon', remainingMs, expMs: claim.expMs };
  }
  return { status: 'fresh', remainingMs, expMs: claim.expMs };
}

// Format minutes-or-hours remaining for human-readable output. Caller
// composes the surrounding sentence.
function formatRemaining(remainingMs) {
  if (!Number.isFinite(remainingMs)) return '—';
  if (remainingMs <= 0) return 'expired';
  const sec = Math.floor(remainingMs / 1000);
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  return `${Math.floor(sec / 86400)}d`;
}

module.exports = {
  // Internal helpers exposed for tests
  base64urlDecode,
  extractExpClaim,
  // Public API
  classifyExpiry,
  formatRemaining,
};
