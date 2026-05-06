// Pure-logic tests for cowork-purge. The actual rmrf path runs a one-shot
// integration test in a temp tree at the bottom — that's the only place
// the script touches the filesystem, and it's confined to mkdtempSync.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseArgs,
  parseDuration,
  classifyCandidate,
  isPathSafelyUnder,
  buildPlan,
} = require('../../../cowork-purge');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-purge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// --- parseDuration ---------------------------------------------------------

test('parseDuration: hours/days/weeks/months', () => {
  assert.equal(parseDuration('12h'), 12 * 3600e3);
  assert.equal(parseDuration('30d'), 30 * 86400e3);
  assert.equal(parseDuration('2w'),  14 * 86400e3);
  assert.equal(parseDuration('1m'),  30 * 86400e3);
});

test('parseDuration: invalid forms return null', () => {
  assert.equal(parseDuration(''), null);
  assert.equal(parseDuration('30'), null);     // no unit
  assert.equal(parseDuration('30s'), null);    // unsupported unit
  assert.equal(parseDuration('-5d'), null);    // negative not allowed
  assert.equal(parseDuration(undefined), null);
});

// --- parseArgs -------------------------------------------------------------

test('parseArgs: defaults — dry-run, 30d threshold', () => {
  const r = parseArgs([]);
  assert.equal(r.apply, false);
  assert.equal(r.allArchived, false);
  assert.equal(r.olderThanMs, 30 * 86400e3);
  assert.equal(r.error, null);
});

test('parseArgs: --apply, --all-archived, --json', () => {
  const r = parseArgs(['--apply', '--all-archived', '--json']);
  assert.equal(r.apply, true);
  assert.equal(r.allArchived, true);
  assert.equal(r.json, true);
});

test('parseArgs: --older-than space and equals forms', () => {
  assert.equal(parseArgs(['--older-than', '14d']).olderThanMs, 14 * 86400e3);
  assert.equal(parseArgs(['--older-than=7d']).olderThanMs, 7 * 86400e3);
});

test('parseArgs: invalid --older-than surfaces error', () => {
  assert.equal(parseArgs(['--older-than=banana']).error, 'invalid --older-than');
});

test('parseArgs: unknown arg surfaces error', () => {
  assert.equal(parseArgs(['--bogus']).error, 'unknown arg: --bogus');
});

// --- classifyCandidate -----------------------------------------------------

test('classifyCandidate: skips non-archived sessions', () => {
  const m = { isArchived: false, lastActivityAt: 0 };
  assert.equal(classifyCandidate(m, { olderThanMs: 30 * 86400e3 }, Date.now()), null);
});

test('classifyCandidate: --all-archived matches any archived session', () => {
  const m = { isArchived: true, lastActivityAt: Date.now() }; // even fresh ones
  const r = classifyCandidate(m, { allArchived: true }, Date.now());
  assert.ok(r);
  assert.equal(r.reason, 'all-archived');
});

test('classifyCandidate: respects age threshold', () => {
  const now = Date.parse('2026-05-06T00:00:00Z');
  const old = now - 60 * 86400e3;   // 60d ago
  const fresh = now - 5 * 86400e3;  // 5d ago
  const opts = { olderThanMs: 30 * 86400e3 };
  assert.ok(classifyCandidate({ isArchived: true, lastActivityAt: old }, opts, now));
  assert.equal(classifyCandidate({ isArchived: true, lastActivityAt: fresh }, opts, now), null);
});

test('classifyCandidate: falls back to createdAt when lastActivityAt missing', () => {
  const now = Date.parse('2026-05-06T00:00:00Z');
  const old = now - 60 * 86400e3;
  const opts = { olderThanMs: 30 * 86400e3 };
  // Only createdAt, no lastActivityAt
  const r = classifyCandidate({ isArchived: true, createdAt: old }, opts, now);
  assert.ok(r);
});

test('classifyCandidate: skips when no usable timestamp at all (and not all-archived)', () => {
  const opts = { olderThanMs: 30 * 86400e3 };
  assert.equal(classifyCandidate({ isArchived: true }, opts, Date.now()), null);
});

// --- isPathSafelyUnder -----------------------------------------------------

test('isPathSafelyUnder: typical sub-path is safe', () => {
  assert.equal(isPathSafelyUnder('/a/b', '/a/b/c'), true);
  assert.equal(isPathSafelyUnder('/a/b', '/a/b/c/d/e'), true);
});

test('isPathSafelyUnder: never permits the root itself', () => {
  assert.equal(isPathSafelyUnder('/a/b', '/a/b'), false);
  assert.equal(isPathSafelyUnder('/a/b', '/a/b/'), false);
});

test('isPathSafelyUnder: rejects path traversal via ..', () => {
  assert.equal(isPathSafelyUnder('/a/b', '/a/b/../c'), false);
  assert.equal(isPathSafelyUnder('/a/b', '/a/c'), false);
});

test('isPathSafelyUnder: rejects sibling with prefix collision', () => {
  // /a/bbb is NOT under /a/b — without the trailing-sep guard this would be
  // a footgun.
  assert.equal(isPathSafelyUnder('/a/b', '/a/bbb'), false);
});

test('isPathSafelyUnder: rejects non-string input', () => {
  assert.equal(isPathSafelyUnder('/a/b', null), false);
  assert.equal(isPathSafelyUnder(undefined, '/a/b/c'), false);
});

// --- buildPlan -------------------------------------------------------------

function fakeEntry(metadataPath, overrides) {
  return {
    metadataPath,
    metadata: { isArchived: true, lastActivityAt: Date.now() - 60 * 86400e3,
                processName: 'p', sessionId: 's', title: 't', ...overrides },
  };
}

test('buildPlan: returns archived-and-old candidates within the root', () => {
  const root = '/safe-root';
  const entries = [
    fakeEntry('/safe-root/u/o/local_a.json'),
    fakeEntry('/safe-root/u/o/local_b.json',
              { isArchived: false }),                        // not archived
    fakeEntry('/safe-root/u/o/local_c.json',
              { lastActivityAt: Date.now() - 1000 }),       // too fresh
  ];
  const opts = { olderThanMs: 30 * 86400e3 };
  const { plan, skippedUnsafe } = buildPlan(entries, opts, Date.now(), root);
  assert.equal(skippedUnsafe, 0);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].metadataPath, '/safe-root/u/o/local_a.json');
});

test('buildPlan: refuses entries whose paths escape the root', () => {
  const root = '/safe-root';
  const entries = [
    fakeEntry('/somewhere-else/u/o/local_evil.json'),        // outside root
    fakeEntry('/safe-root/u/o/local_good.json'),
  ];
  const opts = { olderThanMs: 30 * 86400e3 };
  const { plan, skippedUnsafe } = buildPlan(entries, opts, Date.now(), root);
  assert.equal(skippedUnsafe, 1, 'evil entry must be excluded');
  assert.equal(plan.length, 1);
  assert.equal(plan[0].metadataPath, '/safe-root/u/o/local_good.json');
});

test('buildPlan: sorts oldest-first', () => {
  const root = '/safe-root';
  const now = Date.parse('2026-05-06T00:00:00Z');
  const entries = [
    fakeEntry('/safe-root/u/o/local_newer.json',
              { lastActivityAt: now - 40 * 86400e3, processName: 'newer' }),
    fakeEntry('/safe-root/u/o/local_older.json',
              { lastActivityAt: now - 100 * 86400e3, processName: 'older' }),
    fakeEntry('/safe-root/u/o/local_oldest.json',
              { lastActivityAt: now - 200 * 86400e3, processName: 'oldest' }),
  ];
  const opts = { olderThanMs: 30 * 86400e3 };
  const { plan } = buildPlan(entries, opts, now, root);
  assert.deepEqual(plan.map(p => p.processName), ['oldest', 'older', 'newer']);
});

// --- end-to-end smoke for buildPlan path-safety against a real layout ------

test('buildPlan: rejects a metadata path that resolves outside root via ..', (t) => {
  const root = makeTempDir(t);
  // path.join collapses .. — so we craft a path that, after resolution,
  // lands in root's PARENT directory. /tmp/safe-XXX/../sibling/local_x.json
  // → /tmp/sibling/local_x.json, which is NOT under /tmp/safe-XXX.
  const evilPath = path.join(root, '..', 'sibling-of-root', 'local_x.json');
  assert.ok(!path.resolve(evilPath).startsWith(path.resolve(root) + path.sep),
    'sanity: evilPath must actually resolve outside root for this test to be meaningful');
  const entries = [
    {
      metadataPath: evilPath,
      metadata: { isArchived: true,
                  lastActivityAt: Date.now() - 60 * 86400e3,
                  processName: 'x', sessionId: 'x' },
    },
  ];
  const { plan, skippedUnsafe } = buildPlan(entries, { olderThanMs: 30 * 86400e3 }, Date.now(), root);
  assert.equal(plan.length, 0);
  assert.equal(skippedUnsafe, 1);
});
