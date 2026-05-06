// Pure-helper tests for cowork-export. The end-to-end packaging path is
// exercised by ./cowork-export against your real session — these tests
// pin the deterministic helpers that don't touch the filesystem.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseArgs,
  defaultOutputPath,
  buildManifest,
  findRecentDiagEvents,
  redactStringsDeep,
} = require('../../../cowork-export');

// --- parseArgs -------------------------------------------------------------

test('parseArgs: positional target', () => {
  const r = parseArgs(['nice-zen-galileo']);
  assert.equal(r.target, 'nice-zen-galileo');
  assert.equal(r.redact, true);
  assert.equal(r.list, false);
});

test('parseArgs: -o / --output / --output= forms', () => {
  assert.equal(parseArgs(['x', '-o', '/tmp/x.tgz']).out, '/tmp/x.tgz');
  assert.equal(parseArgs(['x', '--output', '/tmp/x.tgz']).out, '/tmp/x.tgz');
  assert.equal(parseArgs(['x', '--output=/tmp/x.tgz']).out, '/tmp/x.tgz');
});

test('parseArgs: --no-redact toggles redaction off', () => {
  assert.equal(parseArgs(['x', '--no-redact']).redact, false);
});

test('parseArgs: --list (no target needed)', () => {
  const r = parseArgs(['--list']);
  assert.equal(r.list, true);
  assert.equal(r.target, null);
});

test('parseArgs: extra positional surfaces error', () => {
  const r = parseArgs(['a', 'b', 'c']);
  assert.match(r.error, /unexpected positional/);
});

// --- defaultOutputPath -----------------------------------------------------

test('defaultOutputPath: sanitises processName for filename safety', () => {
  const p1 = defaultOutputPath('nice-zen-galileo');
  assert.match(p1, /^cowork-export-nice-zen-galileo-/);
  // Forbidden chars get replaced with _
  const p2 = defaultOutputPath('weird/name with spaces!');
  assert.equal(/[\/ !]/.test(path.basename(p2)), false,
    `unsafe chars must be sanitized, got: ${p2}`);
});

test('defaultOutputPath: handles missing/empty processName', () => {
  const p = defaultOutputPath('');
  assert.match(p, /^cowork-export-session-/);
  const p2 = defaultOutputPath(undefined);
  assert.match(p2, /^cowork-export-session-/);
});

// --- buildManifest ---------------------------------------------------------

test('buildManifest: shape with the expected keys, copy-by-value of metadata fields', () => {
  const m = buildManifest({
    metadata: { sessionId: 's', processName: 'p', title: 't', model: 'm',
                isArchived: false, createdAt: 1, lastActivityAt: 2,
                cliSessionId: 'cli' },
    metadataPath: '/path/to/local_x.json',
    sessionDir: '/path/to/local_x',
    redact: true,
    transcriptsCopied: [{ project: 'p1', file: 'a.jsonl', bytes: 100 }],
    diagEvents: [{ kind: 'auth_rejected' }, { kind: 'exit_nonzero' },
                 { kind: 'auth_rejected' }],
    exportedAt: '2026-05-06T20:00:00Z',
  });
  assert.equal(m.schemaVersion, 1);
  assert.equal(m.redacted, true);
  assert.equal(m.exportedAt, '2026-05-06T20:00:00Z');
  assert.equal(m.session.sessionId, 's');
  assert.equal(m.session.processName, 'p');
  assert.equal(m.session.sourceMetadataPath, '/path/to/local_x.json');
  assert.equal(m.transcripts.length, 1);
  assert.equal(m.diagnostics.eventCount, 3);
  assert.deepEqual(m.diagnostics.kinds, { auth_rejected: 2, exit_nonzero: 1 });
});

test('buildManifest: tolerates missing optional fields', () => {
  const m = buildManifest({
    metadata: { sessionId: 's' },
    metadataPath: '/p',
    sessionDir: '/d',
    redact: false,
    transcriptsCopied: [],
    diagEvents: [],
    exportedAt: '2026-05-06T20:00:00Z',
  });
  assert.equal(m.session.processName, null);
  assert.equal(m.session.title, null);
  assert.equal(m.diagnostics.eventCount, 0);
  assert.deepEqual(m.diagnostics.kinds, {});
});

// --- findRecentDiagEvents --------------------------------------------------

test('findRecentDiagEvents: returns [] for missing file', () => {
  assert.deepEqual(findRecentDiagEvents('/no/such/path.jsonl', 0), []);
});

test('findRecentDiagEvents: parses + filters by sinceMs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-export-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, 'diag.jsonl');
  fs.writeFileSync(logPath, [
    '{"ts":"2026-04-01T00:00:00Z","kind":"exit_nonzero"}',
    '{"ts":"2026-05-06T00:00:00Z","kind":"auth_rejected"}',
    'not-json-skip',
    '{"ts":"2026-05-06T01:00:00Z","kind":"exit_nonzero"}',
    '',
  ].join('\n'));
  const since = Date.parse('2026-05-05T00:00:00Z');
  const r = findRecentDiagEvents(logPath, since);
  assert.equal(r.length, 2);
  assert.equal(r[0].kind, 'auth_rejected');
});

// --- redactStringsDeep -----------------------------------------------------

test('redactStringsDeep: preserves shape, redacts only string values', () => {
  // We don't assert on the specific redaction format (that belongs to
  // credential_classifier's tests), only that strings flow through and
  // non-strings are left alone.
  const before = {
    a: 'plain string',
    b: 42,
    c: true,
    d: null,
    e: [1, 'inner', { f: 'deep' }],
    g: { h: 'leaf' },
  };
  const after = redactStringsDeep(before);
  assert.equal(typeof after, 'object');
  assert.equal(typeof after.a, 'string');
  assert.equal(after.b, 42);
  assert.equal(after.c, true);
  assert.equal(after.d, null);
  assert.ok(Array.isArray(after.e));
  assert.equal(after.e[0], 1);
  assert.equal(typeof after.e[1], 'string');
  assert.equal(typeof after.e[2].f, 'string');
  assert.equal(typeof after.g.h, 'string');
});

test('redactStringsDeep: does not mutate the input', () => {
  const before = { a: 'x', nested: { b: 'y' } };
  redactStringsDeep(before);
  assert.equal(before.a, 'x');
  assert.equal(before.nested.b, 'y');
});

test('redactStringsDeep: passthrough for primitives at top level', () => {
  assert.equal(redactStringsDeep(42), 42);
  assert.equal(redactStringsDeep(null), null);
  assert.equal(redactStringsDeep(undefined), undefined);
  assert.equal(redactStringsDeep(true), true);
});
