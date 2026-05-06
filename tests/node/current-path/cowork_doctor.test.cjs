// Pure-logic tests for cowork-doctor. We don't try to test the full
// integration (running the binary against the real filesystem is what the
// `cowork-doctor` invocation itself is for) — we cover the deterministic
// helper that decides whether to flag auth failures vs. routine errors.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  summarizeDiagnostics,
} = require('../../../cowork-doctor');

test('summarizeDiagnostics: empty input', () => {
  const r = summarizeDiagnostics([]);
  assert.deepEqual(r, { counts: {}, mostRecentAuthRejected: null, total: 0 });
});

test('summarizeDiagnostics: counts events by kind', () => {
  const events = [
    { ts: '2026-05-06T10:00:00Z', kind: 'exit_nonzero',  code: 1 },
    { ts: '2026-05-06T10:01:00Z', kind: 'exit_nonzero',  code: 7 },
    { ts: '2026-05-06T10:02:00Z', kind: 'spawn_proc_error', message: 'ENOENT' },
  ];
  const r = summarizeDiagnostics(events);
  assert.equal(r.total, 3);
  assert.deepEqual(r.counts, { exit_nonzero: 2, spawn_proc_error: 1 });
  assert.equal(r.mostRecentAuthRejected, null);
});

test('summarizeDiagnostics: picks most recent auth_rejected event by ts', () => {
  const events = [
    { ts: '2026-05-06T10:00:00Z', kind: 'auth_rejected', snippet: 'old' },
    { ts: '2026-05-06T12:00:00Z', kind: 'auth_rejected', snippet: 'newer' },
    { ts: '2026-05-06T11:00:00Z', kind: 'auth_rejected', snippet: 'middle' },
    { ts: '2026-05-06T13:00:00Z', kind: 'exit_nonzero',  code: 1 },
  ];
  const r = summarizeDiagnostics(events);
  assert.equal(r.mostRecentAuthRejected.snippet, 'newer');
  assert.equal(r.counts.auth_rejected, 3);
  assert.equal(r.counts.exit_nonzero, 1);
});

test('summarizeDiagnostics: handles missing ts gracefully', () => {
  const events = [
    { kind: 'auth_rejected', snippet: 'no-ts' },
    { ts: '2026-05-06T10:00:00Z', kind: 'auth_rejected', snippet: 'has-ts' },
  ];
  const r = summarizeDiagnostics(events);
  // Whichever came first with a real ts wins over one without — current
  // implementation uses string compare, so '' < '2026-...' and ts-bearing
  // event wins. Behavior just needs to be deterministic.
  assert.equal(r.mostRecentAuthRejected.snippet, 'has-ts');
});

test('summarizeDiagnostics: ignores events with unfamiliar kinds (still counts them)', () => {
  // Forward compatibility: if the diag module adds a new kind in the future,
  // doctor should not crash — it just shows the count.
  const events = [
    { ts: '2026-05-06T10:00:00Z', kind: 'future_kind' },
    { ts: '2026-05-06T10:01:00Z', kind: 'future_kind' },
  ];
  const r = summarizeDiagnostics(events);
  assert.equal(r.counts.future_kind, 2);
  assert.equal(r.mostRecentAuthRejected, null);
});
