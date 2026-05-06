const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createSpawnDiagnostics,
  detectAuthRejection,
  KIND,
} = require('../../../stubs/cowork/spawn_diagnostics.js');

function tempLogPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-spawn-diag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'nested', 'spawn-diagnostics.jsonl');
}

function readLines(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

test('createSpawnDiagnostics returns disabled instance when logPath is missing', () => {
  const d = createSpawnDiagnostics({});
  assert.equal(d.enabled, false);
  // Calling record on disabled is a no-op (must not throw)
  d.record('spawn_throw', { processId: 'p1' });
});

test('record() creates the parent dir on first write and appends JSONL', (t) => {
  const logPath = tempLogPath(t);
  const d = createSpawnDiagnostics({ logPath, now: () => '2026-05-06T00:00:00Z' });
  assert.equal(fs.existsSync(path.dirname(logPath)), false);

  d.record(KIND.SPAWN_THROW, { processId: 'p1', message: 'ENOENT' });
  d.record(KIND.EXIT_NONZERO, { processId: 'p1', code: 7 });

  const entries = readLines(logPath);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    ts: '2026-05-06T00:00:00Z',
    kind: 'spawn_throw',
    processId: 'p1',
    message: 'ENOENT',
  });
  assert.deepEqual(entries[1], {
    ts: '2026-05-06T00:00:00Z',
    kind: 'exit_nonzero',
    processId: 'p1',
    code: 7,
  });
});

test('record() applies redact() only to string fields and leaves structured ones alone', (t) => {
  const logPath = tempLogPath(t);
  const d = createSpawnDiagnostics({
    logPath,
    redact: (s) => s.replace(/sk-[a-z0-9]+/gi, '[REDACTED]'),
  });
  d.record(KIND.SPAWN_PROC_ERROR, {
    processId: 'p1',
    message: 'token sk-deadbeef rejected',
    code: 'EACCES',
    pid: 1234,
    extra: { nested: 'sk-still-shown-because-not-string' },
  });
  const [entry] = readLines(logPath);
  assert.equal(entry.message, 'token [REDACTED] rejected');
  assert.equal(entry.code, 'EACCES');
  assert.equal(entry.pid, 1234);
  // Nested objects pass through — redact() only runs on top-level strings
  assert.deepEqual(entry.extra, { nested: 'sk-still-shown-because-not-string' });
});

test('record() ignores invalid kind / data inputs without throwing', (t) => {
  const logPath = tempLogPath(t);
  const d = createSpawnDiagnostics({ logPath });
  d.record('', { processId: 'p1' });   // empty kind → ignored
  d.record(undefined, { processId: 'p1' });
  d.record(null, { processId: 'p1' });
  d.record(KIND.SPAWN_THROW); // no data → still records
  d.record(KIND.SPAWN_THROW, 'not-an-object'); // bad data → recorded with no extra fields
  const entries = readLines(logPath);
  assert.equal(entries.length, 2);
  for (const e of entries) {
    assert.equal(e.kind, 'spawn_throw');
  }
});

test('rotation moves the file to .1 once it exceeds maxBytes', (t) => {
  const logPath = tempLogPath(t);
  // Tiny maxBytes to trigger rotation deterministically
  const d = createSpawnDiagnostics({ logPath, maxBytes: 200 });

  for (let i = 0; i < 20; i += 1) {
    d.record(KIND.EXIT_NONZERO, { processId: 'p' + i, code: 1, padding: 'x'.repeat(40) });
  }

  // After exceeding 200 bytes, an archive .1 must exist.
  assert.equal(fs.existsSync(logPath + '.1'), true,
    'archive file should be created when rotation triggers');
  // The current log holds only post-rotation events.
  const current = readLines(logPath);
  assert.ok(current.length >= 1, 'current log should still receive new events after rotation');
});

test('detectAuthRejection: returns null for non-result lines', () => {
  assert.equal(detectAuthRejection(null), null);
  assert.equal(detectAuthRejection({}), null);
  assert.equal(detectAuthRejection({ type: 'assistant', is_error: true }), null);
  assert.equal(detectAuthRejection({ type: 'result', is_error: false, result: 'ok' }), null);
});

test('detectAuthRejection: matches explicit auth-shaped error strings', () => {
  const cases = [
    { type: 'result', is_error: true, result: 'authentication_error: invalid api key' },
    { type: 'result', is_error: true, result: 'OAuth authentication is currently not supported' },
    { type: 'result', is_error: true, result: 'unauthorized — please log in again' },
    { type: 'result', is_error: true, error: 'token has expired' },
  ];
  for (const c of cases) {
    const r = detectAuthRejection(c);
    assert.ok(r, `expected detection for: ${JSON.stringify(c)}`);
    assert.equal(typeof r.snippet, 'string');
    assert.ok(r.snippet.length > 0);
  }
});

test('detectAuthRejection: does NOT match generic non-auth result errors', () => {
  // Important: we don't want false positives on transient network / 5xx
  // errors, which would mislead users into relogin loops.
  const cases = [
    { type: 'result', is_error: true, result: 'connection reset' },
    { type: 'result', is_error: true, result: 'rate limit exceeded' },
    { type: 'result', is_error: true, result: 'internal server error' },
    { type: 'result', is_error: true, result: '' },
  ];
  for (const c of cases) {
    assert.equal(detectAuthRejection(c), null,
      `expected no detection for: ${JSON.stringify(c)}`);
  }
});

test('detectAuthRejection: snippet is truncated for very long messages', () => {
  const longMsg = 'authentication failure ' + 'x'.repeat(1000);
  const r = detectAuthRejection({ type: 'result', is_error: true, result: longMsg });
  assert.ok(r);
  assert.ok(r.snippet.length <= 241, 'snippet should be capped at ~240 chars');
  assert.ok(r.snippet.endsWith('…'), 'truncated snippet should end with ellipsis');
});
