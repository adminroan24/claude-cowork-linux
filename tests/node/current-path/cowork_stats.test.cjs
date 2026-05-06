// Pure-logic tests for cowork-stats. The CLI part (table rendering, walking
// the real config tree) is exercised by running the script; here we lock
// down the deterministic helpers so they don't drift silently.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseArgs,
  isSessionMetadataName,
  findSessionMetadataFiles,
  readSessionMetadata,
  readDiagnosticsEvents,
  summarizeSessions,
  summarizeDiagnostics,
} = require('../../../cowork-stats');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-stats-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('parseArgs: defaults', () => {
  const r = parseArgs([]);
  assert.equal(r.days, 7);
  assert.equal(r.json, false);
  assert.equal(r.help, false);
});

test('parseArgs: --days <n>, --days=<n>, --json', () => {
  assert.equal(parseArgs(['--days', '30']).days, 30);
  assert.equal(parseArgs(['--days=14']).days, 14);
  assert.equal(parseArgs(['--json']).json, true);
});

test('parseArgs: invalid --days falls back to 7', () => {
  assert.equal(parseArgs(['--days', 'banana']).days, 7);
});

test('isSessionMetadataName matches local_<uuid>.json only', () => {
  assert.equal(isSessionMetadataName('local_d54c12e6-2ae6-43ac-a979-a6cd5dc0d385.json'), true);
  assert.equal(isSessionMetadataName('local_abc12345.json'), true);
  assert.equal(isSessionMetadataName('cowork-gb-cache.json'), false);
  assert.equal(isSessionMetadataName('manifest.json'), false);
  assert.equal(isSessionMetadataName('plugin.json'), false);
  assert.equal(isSessionMetadataName('local_short.json'), false);
});

test('findSessionMetadataFiles: walks userId/orgId, only returns local_*.json', (t) => {
  const root = makeTempDir(t);
  const userDir = path.join(root, 'user-uuid');
  const orgDir = path.join(userDir, 'org-uuid');
  fs.mkdirSync(orgDir, { recursive: true });
  fs.writeFileSync(path.join(orgDir, 'local_abcdefab-1234.json'), '{}');
  fs.writeFileSync(path.join(orgDir, 'local_99999999-aaaa.json'), '{}');
  fs.writeFileSync(path.join(orgDir, 'manifest.json'), '{}');         // ignored
  fs.writeFileSync(path.join(orgDir, 'cowork-gb-cache.json'), '{}');  // ignored
  fs.mkdirSync(path.join(orgDir, 'local_should-not-recurse-into-this'));
  fs.writeFileSync(path.join(orgDir, 'local_should-not-recurse-into-this', 'inner.json'), '{}');

  // Plugin and sessions special dirs at root level should be skipped
  fs.mkdirSync(path.join(root, 'skills-plugin', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills-plugin', 'sub', 'local_xxxxxxxx-yyyy.json'), '{}');

  const found = findSessionMetadataFiles(root).sort();
  assert.equal(found.length, 2);
  for (const p of found) assert.match(path.basename(p), /^local_/);
});

test('findSessionMetadataFiles: returns [] for missing root', () => {
  assert.deepEqual(findSessionMetadataFiles('/no/such/path'), []);
});

test('readSessionMetadata: returns null on bad/missing JSON, parses on good', (t) => {
  const root = makeTempDir(t);
  const goodPath = path.join(root, 'good.json');
  const badPath = path.join(root, 'bad.json');
  fs.writeFileSync(goodPath, JSON.stringify({ sessionId: 'local_x', model: 'm' }));
  fs.writeFileSync(badPath, 'not-json');
  assert.deepEqual(readSessionMetadata(goodPath), { sessionId: 'local_x', model: 'm' });
  assert.equal(readSessionMetadata(badPath), null);
  assert.equal(readSessionMetadata(path.join(root, 'no-such.json')), null);
});

test('summarizeSessions: counts by archive status, model, and recent activity', () => {
  const now = Date.now();
  const sinceMs = now - 7 * 86400 * 1000;
  const old = sinceMs - 1000;
  const fresh = now - 1000;
  const metadatas = [
    { processName: 'a', model: 'opus', isArchived: false, createdAt: fresh, lastActivityAt: fresh, title: 'A' },
    { processName: 'b', model: 'opus', isArchived: true,  createdAt: old,   lastActivityAt: old,   title: 'B' },
    { processName: 'c', model: 'sonnet', isArchived: false, createdAt: fresh, lastActivityAt: fresh, title: 'C' },
    { processName: 'd', model: 'sonnet', isArchived: false, createdAt: old,   lastActivityAt: fresh, title: 'D' },
  ];
  const r = summarizeSessions(metadatas, sinceMs);
  assert.equal(r.total, 4);
  assert.equal(r.active, 3);
  assert.equal(r.archived, 1);
  assert.deepEqual(r.byModel, { opus: 2, sonnet: 2 });
  assert.equal(r.createdInWindow, 2);
  assert.equal(r.lastActivityAt, fresh);
  // a, c, d are recent. Should be sorted by lastActivityAt desc.
  assert.equal(r.recentlyActive.length, 3);
  for (const s of r.recentlyActive) assert.ok(s.lastActivityAt >= sinceMs);
});

test('summarizeSessions: handles empty input', () => {
  const r = summarizeSessions([], Date.now() - 7 * 86400 * 1000);
  assert.equal(r.total, 0);
  assert.equal(r.active, 0);
  assert.equal(r.lastActivityAt, null);
  assert.deepEqual(r.recentlyActive, []);
});

test('summarizeDiagnostics: counts kinds and tracks latest auth_rejected', () => {
  const events = [
    { ts: '2026-05-04T10:00:00Z', kind: 'exit_nonzero',  code: 1 },
    { ts: '2026-05-05T10:00:00Z', kind: 'auth_rejected', snippet: 'older' },
    { ts: '2026-05-05T11:00:00Z', kind: 'exit_nonzero',  code: 2 },
    { ts: '2026-05-06T09:00:00Z', kind: 'auth_rejected', snippet: 'latest' },
  ];
  const r = summarizeDiagnostics(events, 0);
  assert.equal(r.total, 4);
  assert.deepEqual(r.counts, { exit_nonzero: 2, auth_rejected: 2 });
  assert.equal(r.lastAuthRejected.snippet, 'latest');
  assert.deepEqual(Object.keys(r.perDay).sort(),
    ['2026-05-04', '2026-05-05', '2026-05-06']);
  assert.equal(r.perDay['2026-05-05'].total, 2);
  assert.deepEqual(r.perDay['2026-05-05'].byKind, { auth_rejected: 1, exit_nonzero: 1 });
});

test('readDiagnosticsEvents: filters by sinceMs', (t) => {
  const dir = makeTempDir(t);
  const logPath = path.join(dir, 'spawn-diagnostics.jsonl');
  const events = [
    { ts: '2026-05-01T00:00:00Z', kind: 'exit_nonzero', code: 1 },
    { ts: '2026-05-06T00:00:00Z', kind: 'exit_nonzero', code: 2 },
  ];
  fs.writeFileSync(logPath, events.map(e => JSON.stringify(e)).join('\n') + '\n');

  const since = Date.parse('2026-05-05T00:00:00Z');
  const r = readDiagnosticsEvents(logPath, since);
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 2);
});

test('readDiagnosticsEvents: returns [] for missing file', () => {
  assert.deepEqual(readDiagnosticsEvents('/no/such/diag.jsonl', 0), []);
});
