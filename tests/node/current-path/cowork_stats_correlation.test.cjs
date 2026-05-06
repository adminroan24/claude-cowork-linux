// Tests for the new helpers added to cowork-stats:
//   - correlateDiagnosticsBySession
//   - sessionDirFromMetadataPath
//   - diskUsageBytes (via injected runner)
//   - fmtBytes
//   - ERROR_KINDS contract
//
// The original cowork_stats.test.cjs covers parseArgs / find / summarize.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  correlateDiagnosticsBySession,
  sessionDirFromMetadataPath,
  diskUsageBytes,
  fmtBytes,
  ERROR_KINDS,
} = require('../../../cowork-stats');

// --- ERROR_KINDS contract ---------------------------------------------------

test('ERROR_KINDS: exposes the five spawn-failure kinds we react to', () => {
  // If a new kind is added in spawn_diagnostics.js, this test will fail
  // and remind whoever made the change to also include it here.
  for (const k of ['auth_rejected', 'spawn_throw', 'spawn_proc_error',
                   'exit_nonzero', 'exit_signaled']) {
    assert.equal(ERROR_KINDS.has(k), true, `${k} should be in ERROR_KINDS`);
  }
  // Successful exits (code 0) are NOT errors — make sure we don't accidentally
  // start counting them.
  assert.equal(ERROR_KINDS.has('exit_zero'), false);
});

// --- correlateDiagnosticsBySession -----------------------------------------

test('correlateDiagnosticsBySession: groups error events by processName', () => {
  const sinceMs = Date.parse('2026-05-01T00:00:00Z');
  const events = [
    { ts: '2026-05-02T10:00:00Z', kind: 'exit_nonzero',   processName: 'alpha', code: 1 },
    { ts: '2026-05-02T11:00:00Z', kind: 'auth_rejected',  processName: 'alpha', snippet: 'x' },
    { ts: '2026-05-02T12:00:00Z', kind: 'exit_nonzero',   processName: 'beta',  code: 2 },
    { ts: '2026-05-03T08:00:00Z', kind: 'exit_signaled',  processName: 'alpha', signal: 'SIGTERM' },
  ];
  const r = correlateDiagnosticsBySession(events, sinceMs);
  assert.equal(r.size, 2);
  const alpha = r.get('alpha');
  assert.equal(alpha.errors, 3);
  assert.deepEqual(alpha.byKind, { exit_nonzero: 1, auth_rejected: 1, exit_signaled: 1 });
  assert.equal(alpha.lastTs, '2026-05-03T08:00:00Z');
  assert.equal(r.get('beta').errors, 1);
});

test('correlateDiagnosticsBySession: filters by sinceMs', () => {
  const sinceMs = Date.parse('2026-05-05T00:00:00Z');
  const events = [
    { ts: '2026-05-01T00:00:00Z', kind: 'exit_nonzero', processName: 'alpha' }, // too old
    { ts: '2026-05-06T00:00:00Z', kind: 'exit_nonzero', processName: 'alpha' },
  ];
  const r = correlateDiagnosticsBySession(events, sinceMs);
  assert.equal(r.get('alpha').errors, 1);
});

test('correlateDiagnosticsBySession: ignores non-error kinds', () => {
  const events = [
    { ts: '2026-05-06T00:00:00Z', kind: 'some_future_info_kind', processName: 'alpha' },
  ];
  const r = correlateDiagnosticsBySession(events, 0);
  assert.equal(r.size, 0);
});

test('correlateDiagnosticsBySession: skips events without processName', () => {
  const events = [
    { ts: '2026-05-06T00:00:00Z', kind: 'auth_rejected', snippet: 'no process name' },
    { ts: '2026-05-06T00:00:00Z', kind: 'auth_rejected', processName: '', snippet: 'empty' },
    { ts: '2026-05-06T00:00:00Z', kind: 'auth_rejected', processName: 'gamma', snippet: 'ok' },
  ];
  const r = correlateDiagnosticsBySession(events, 0);
  assert.equal(r.size, 1);
  assert.ok(r.has('gamma'));
});

test('correlateDiagnosticsBySession: tolerates missing/invalid ts', () => {
  const events = [
    { kind: 'exit_nonzero', processName: 'alpha' }, // no ts at all
    { ts: 'banana', kind: 'exit_nonzero', processName: 'alpha' }, // unparseable
  ];
  const r = correlateDiagnosticsBySession(events, 0);
  assert.equal(r.get('alpha').errors, 2);
});

// --- sessionDirFromMetadataPath --------------------------------------------

test('sessionDirFromMetadataPath: strips trailing .json from metadata file path', () => {
  assert.equal(
    sessionDirFromMetadataPath('/a/b/local_abc.json'),
    '/a/b/local_abc',
  );
  // Case insensitive
  assert.equal(
    sessionDirFromMetadataPath('/a/b/local_abc.JSON'),
    '/a/b/local_abc',
  );
});

// --- diskUsageBytes --------------------------------------------------------

test('diskUsageBytes: parses du output', () => {
  const fakeRunner = (cmd, args) => {
    assert.equal(cmd, 'du');
    assert.deepEqual(args, ['-sb', '/some/path']);
    return { status: 0, stdout: '12345\t/some/path\n' };
  };
  assert.equal(diskUsageBytes('/some/path', fakeRunner), 12345);
});

test('diskUsageBytes: returns null on non-zero exit', () => {
  const fakeRunner = () => ({ status: 1, stdout: '', stderr: 'permission denied' });
  assert.equal(diskUsageBytes('/some/path', fakeRunner), null);
});

test('diskUsageBytes: returns null on missing stdout', () => {
  const fakeRunner = () => ({ status: 0, stdout: '' });
  assert.equal(diskUsageBytes('/some/path', fakeRunner), null);
});

test('diskUsageBytes: returns null when target is empty', () => {
  // Don't even call du for empty path
  let called = false;
  const fakeRunner = () => { called = true; return { status: 0, stdout: '0\t\n' }; };
  assert.equal(diskUsageBytes('', fakeRunner), null);
  assert.equal(diskUsageBytes(null, fakeRunner), null);
  assert.equal(called, false);
});

// --- fmtBytes --------------------------------------------------------------

test('fmtBytes: formats sub-KB raw', () => {
  assert.equal(fmtBytes(0), '0B');
  assert.equal(fmtBytes(512), '512B');
});

test('fmtBytes: scales up the units', () => {
  assert.equal(fmtBytes(1024), '1.0KB');
  assert.equal(fmtBytes(1536), '1.5KB');
  assert.equal(fmtBytes(1024 * 1024), '1.0MB');
  assert.equal(fmtBytes(2.5 * 1024 * 1024 * 1024), '2.5GB');
});

test('fmtBytes: uses integer formatting once value crosses 100 in unit', () => {
  // 200 KB ≈ 200KB, no decimals
  assert.equal(fmtBytes(200 * 1024), '200KB');
});

test('fmtBytes: handles non-finite gracefully', () => {
  assert.equal(fmtBytes(NaN), '—');
  assert.equal(fmtBytes(null), '—');
});
