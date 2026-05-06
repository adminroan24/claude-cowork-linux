// Pure-logic tests for cowork-archive. Touches the filesystem only via
// makeTempDir for the buildUpdatedMetadata roundtrip + checksum verification.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseArgs,
  parseDuration,
  parseFlagOnOff,
  findMatches,
  buildUpdatedMetadata,
  classifyIdleCandidate,
} = require('../../../cowork-archive');

const { computeMetadataChecksum } = require('../../../stubs/cowork/session_store.js');

// --- parseDuration / parseFlagOnOff ----------------------------------------

test('parseDuration: accepts h/d/w/m and rejects others', () => {
  assert.equal(parseDuration('1h'), 3600e3);
  assert.equal(parseDuration('30d'), 30 * 86400e3);
  assert.equal(parseDuration('2w'), 14 * 86400e3);
  assert.equal(parseDuration('1m'), 30 * 86400e3);
  assert.equal(parseDuration('30s'), null);
  assert.equal(parseDuration(''), null);
});

test('parseFlagOnOff: accepts common truthy/falsy strings', () => {
  for (const v of ['on', 'true', '1', 'YES', 'On']) {
    assert.equal(parseFlagOnOff(v), true, `${v} should parse as true`);
  }
  for (const v of ['off', 'false', '0', 'No']) {
    assert.equal(parseFlagOnOff(v), false, `${v} should parse as false`);
  }
});

test('parseFlagOnOff: returns null on unknown', () => {
  assert.equal(parseFlagOnOff(''), null);
  assert.equal(parseFlagOnOff('archive'), null);
  assert.equal(parseFlagOnOff(undefined), null);
});

// --- parseArgs -------------------------------------------------------------

test('parseArgs: list command, no flags', () => {
  const r = parseArgs(['list']);
  assert.equal(r.command, 'list');
  assert.equal(r.error, null);
});

test('parseArgs: set takes target + flag positionally', () => {
  const r = parseArgs(['set', 'nice-zen-galileo', 'on']);
  assert.equal(r.command, 'set');
  assert.equal(r.target, 'nice-zen-galileo');
  assert.equal(r.flag, 'on');
});

test('parseArgs: idle takes --older-than (space and equals form)', () => {
  assert.equal(parseArgs(['idle', '--older-than', '30d']).olderThanMs, 30 * 86400e3);
  assert.equal(parseArgs(['idle', '--older-than=14d']).olderThanMs, 14 * 86400e3);
});

test('parseArgs: --apply and --json on idle', () => {
  const r = parseArgs(['idle', '--older-than=7d', '--apply', '--json']);
  assert.equal(r.apply, true);
  assert.equal(r.json, true);
});

test('parseArgs: empty argv → help', () => {
  assert.equal(parseArgs([]).help, true);
});

test('parseArgs: invalid --older-than surfaces error', () => {
  assert.equal(parseArgs(['idle', '--older-than=banana']).error, 'invalid --older-than');
});

// --- findMatches -----------------------------------------------------------

function entry(metadata) { return { metadata }; }

test('findMatches: exact processName wins over sessionId', () => {
  const entries = [
    entry({ processName: 'alpha', sessionId: 'local_1' }),
    entry({ processName: 'beta',  sessionId: 'local_alpha' }),
  ];
  const r = findMatches(entries, 'alpha');
  assert.equal(r.length, 1);
  assert.equal(r[0].metadata.processName, 'alpha');
});

test('findMatches: falls through to sessionId when no processName matches', () => {
  const entries = [
    entry({ processName: 'alpha', sessionId: 'local_1' }),
    entry({ processName: 'beta',  sessionId: 'local_2' }),
  ];
  const r = findMatches(entries, 'local_2');
  assert.equal(r.length, 1);
  assert.equal(r[0].metadata.sessionId, 'local_2');
});

test('findMatches: returns ALL matches on processName collision (so caller can refuse)', () => {
  const entries = [
    entry({ processName: 'twin', sessionId: 'local_1' }),
    entry({ processName: 'twin', sessionId: 'local_2' }),
    entry({ processName: 'other', sessionId: 'local_3' }),
  ];
  const r = findMatches(entries, 'twin');
  assert.equal(r.length, 2);
});

test('findMatches: empty for unknown target', () => {
  assert.deepEqual(findMatches([entry({ processName: 'a' })], 'nope'), []);
  assert.deepEqual(findMatches([], 'a'), []);
  assert.deepEqual(findMatches([entry({ processName: 'a' })], ''), []);
});

// --- buildUpdatedMetadata --------------------------------------------------

test('buildUpdatedMetadata: returns null when value already matches (no-op)', () => {
  assert.equal(buildUpdatedMetadata({ isArchived: true }, true), null);
  assert.equal(buildUpdatedMetadata({ isArchived: false }, false), null);
});

test('buildUpdatedMetadata: flips isArchived and recomputes _checksum', () => {
  const m = { sessionId: 's', processName: 'p', isArchived: false, foo: 1 };
  // Pre-compute the "correct" checksum the session store would write
  m._checksum = computeMetadataChecksum({ sessionId: 's', processName: 'p', isArchived: false, foo: 1 });

  const updated = buildUpdatedMetadata(m, true);
  assert.equal(updated.isArchived, true);
  assert.equal(updated.foo, 1, 'unrelated fields preserved');
  // The new _checksum must match what computeMetadataChecksum would produce
  // for the new state — i.e. session_store.verifyMetadataChecksum will pass.
  const expected = computeMetadataChecksum({ ...updated, _checksum: undefined });
  delete expected; // shut linter; equality comparison below
  const recheck = { ...updated };
  delete recheck._checksum;
  assert.equal(updated._checksum, computeMetadataChecksum(recheck),
    'new _checksum must match recomputed value over the full new metadata');
  // Original input is not mutated
  assert.equal(m.isArchived, false);
});

test('buildUpdatedMetadata: returns null on bad input', () => {
  assert.equal(buildUpdatedMetadata(null, true), null);
  assert.equal(buildUpdatedMetadata('not-an-object', true), null);
});

// --- classifyIdleCandidate -------------------------------------------------

test('classifyIdleCandidate: skips already-archived', () => {
  const m = { isArchived: true, lastActivityAt: 0 };
  assert.equal(classifyIdleCandidate(m, { olderThanMs: 30 * 86400e3 }, Date.now()), null);
});

test('classifyIdleCandidate: requires --older-than to be a finite number', () => {
  const m = { isArchived: false, lastActivityAt: 0 };
  assert.equal(classifyIdleCandidate(m, { olderThanMs: null }, Date.now()), null);
});

test('classifyIdleCandidate: respects threshold', () => {
  const now = Date.parse('2026-05-06T00:00:00Z');
  const old = now - 60 * 86400e3;
  const fresh = now - 5 * 86400e3;
  const opts = { olderThanMs: 30 * 86400e3 };
  assert.ok(classifyIdleCandidate({ isArchived: false, lastActivityAt: old }, opts, now));
  assert.equal(classifyIdleCandidate({ isArchived: false, lastActivityAt: fresh }, opts, now), null);
});

test('classifyIdleCandidate: falls back to createdAt when lastActivityAt missing', () => {
  const now = Date.parse('2026-05-06T00:00:00Z');
  const old = now - 60 * 86400e3;
  const r = classifyIdleCandidate({ isArchived: false, createdAt: old }, { olderThanMs: 30 * 86400e3 }, now);
  assert.ok(r);
});

test('classifyIdleCandidate: returns null when no usable timestamp', () => {
  assert.equal(
    classifyIdleCandidate({ isArchived: false }, { olderThanMs: 30 * 86400e3 }, Date.now()),
    null,
  );
});
