// Tests for the new pure helpers added to cowork-doctor:
//   - pathContainsLocalBin
//   - classifySystemdStatus
//   - classifyFingerprintStatus
//
// The original cowork_doctor.test.cjs covers summarizeDiagnostics — we
// keep this in a separate file so each helper's contract is documented
// in one place.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  pathContainsLocalBin,
  classifySystemdStatus,
  classifyFingerprintStatus,
} = require('../../../cowork-doctor');

// --- pathContainsLocalBin ---------------------------------------------------

test('pathContainsLocalBin: typical PATH with ~/.local/bin', () => {
  const p = '/usr/local/bin:/usr/bin:/home/u/.local/bin:/snap/bin';
  assert.equal(pathContainsLocalBin(p, '/home/u'), true);
});

test('pathContainsLocalBin: PATH without ~/.local/bin', () => {
  const p = '/usr/local/bin:/usr/bin:/snap/bin';
  assert.equal(pathContainsLocalBin(p, '/home/u'), false);
});

test('pathContainsLocalBin: tolerates trailing slash on entries', () => {
  assert.equal(pathContainsLocalBin('/home/u/.local/bin/', '/home/u'), true);
  assert.equal(pathContainsLocalBin('/home/u/.local/bin//', '/home/u'), true);
});

test('pathContainsLocalBin: tolerates trailing slash on home', () => {
  assert.equal(pathContainsLocalBin('/home/u/.local/bin', '/home/u/'), true);
});

test('pathContainsLocalBin: substring match does not count', () => {
  // /home/uother/.local/bin must NOT match HOME=/home/u
  const p = '/home/uother/.local/bin:/usr/bin';
  assert.equal(pathContainsLocalBin(p, '/home/u'), false);
});

test('pathContainsLocalBin: empty inputs', () => {
  assert.equal(pathContainsLocalBin('', '/home/u'), false);
  assert.equal(pathContainsLocalBin('/usr/bin', ''), false);
  assert.equal(pathContainsLocalBin(undefined, '/home/u'), false);
  assert.equal(pathContainsLocalBin(null, '/home/u'), false);
});

// --- classifySystemdStatus --------------------------------------------------

test('classifySystemdStatus: active+enabled', () => {
  assert.equal(classifySystemdStatus('active', 'enabled'), 'active+enabled');
});

test('classifySystemdStatus: trims trailing newlines', () => {
  assert.equal(classifySystemdStatus('active\n', 'enabled\n'), 'active+enabled');
});

test('classifySystemdStatus: active but not enabled (will not autostart on next login)', () => {
  assert.equal(classifySystemdStatus('active', 'disabled'), 'active+not-enabled');
  assert.equal(classifySystemdStatus('active', 'static'), 'active+not-enabled');
});

test('classifySystemdStatus: enabled but currently inactive', () => {
  assert.equal(classifySystemdStatus('inactive', 'enabled'), 'enabled+inactive');
});

test('classifySystemdStatus: not installed (not-found from is-enabled)', () => {
  assert.equal(classifySystemdStatus('inactive', 'not-found'), 'not-installed');
});

test('classifySystemdStatus: empty stdout (systemctl returned nothing) → not installed', () => {
  assert.equal(classifySystemdStatus('', ''), 'not-installed');
});

test('classifySystemdStatus: unknown combinations fall through to active/enabled label', () => {
  assert.equal(classifySystemdStatus('failed', 'enabled'), 'failed/enabled');
  assert.equal(classifySystemdStatus('reloading', 'static'), 'reloading/static');
});

// --- classifyFingerprintStatus ---------------------------------------------

test('classifyFingerprintStatus: known statuses pass through', () => {
  for (const s of ['unchanged', 'first-run', 'drift', 'no-extraction']) {
    assert.equal(classifyFingerprintStatus({ status: s }), s);
  }
});

test('classifyFingerprintStatus: unknown shape becomes "unknown"', () => {
  assert.equal(classifyFingerprintStatus(null), 'unknown');
  assert.equal(classifyFingerprintStatus(undefined), 'unknown');
  assert.equal(classifyFingerprintStatus('not-an-object'), 'unknown');
  assert.equal(classifyFingerprintStatus({}), 'unknown');
  assert.equal(classifyFingerprintStatus({ status: 'invented-status' }), 'unknown');
});
