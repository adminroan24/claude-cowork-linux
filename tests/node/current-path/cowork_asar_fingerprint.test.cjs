// Pure-logic tests for cowork-asar-fingerprint. Hashing and the compare
// function are deterministic; the CLI argv parsing is small but worth
// pinning so future flag additions don't accidentally change defaults.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseArgs,
  hashFile,
  buildFingerprint,
  declaredVersionFromPackageJson,
  compareFingerprints,
  readState,
  writeState,
} = require('../../../cowork-asar-fingerprint');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-asar-fp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('parseArgs: defaults', () => {
  const r = parseArgs([]);
  assert.equal(r.update, true);
  assert.equal(r.strict, false);
  assert.equal(r.json, false);
  assert.equal(r.reset, false);
  assert.equal(r.quiet, false);
  assert.equal(r.help, false);
});

test('parseArgs: flags', () => {
  const r = parseArgs(['--no-update', '--strict', '--json', '--quiet']);
  assert.equal(r.update, false);
  assert.equal(r.strict, true);
  assert.equal(r.json, true);
  assert.equal(r.quiet, true);
});

test('parseArgs: unknown arg surfaces help', () => {
  const r = parseArgs(['--bogus']);
  assert.equal(r.help, true);
});

test('hashFile: returns null for missing files', () => {
  assert.equal(hashFile('/no/such/file'), null);
});

test('hashFile: returns sha256 + size for existing files', (t) => {
  const dir = makeTempDir(t);
  const p = path.join(dir, 'sample.txt');
  fs.writeFileSync(p, 'hello world');
  const r = hashFile(p);
  assert.ok(r);
  assert.equal(r.size, 11);
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
  // Stable hash for "hello world"
  assert.equal(r.sha256,
    'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
});

test('buildFingerprint: returns null entries for missing files', (t) => {
  const dir = makeTempDir(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'aaa');
  const fp = buildFingerprint(dir, [
    ['a.js', 'a'],
    ['missing.js', 'b'],
  ]);
  assert.ok(fp.a);
  assert.equal(fp.a.size, 3);
  assert.equal(fp.b, null);
});

test('declaredVersionFromPackageJson: returns string version when present', (t) => {
  const dir = makeTempDir(t);
  const p = path.join(dir, 'package.json');
  fs.writeFileSync(p, JSON.stringify({ name: 'x', version: '1.2.3' }));
  assert.equal(declaredVersionFromPackageJson(p), '1.2.3');
});

test('declaredVersionFromPackageJson: returns null on missing/unparsable file', (t) => {
  const dir = makeTempDir(t);
  const p = path.join(dir, 'package.json');
  fs.writeFileSync(p, '{not json');
  assert.equal(declaredVersionFromPackageJson(p), null);
  assert.equal(declaredVersionFromPackageJson('/no/such/path'), null);
});

test('declaredVersionFromPackageJson: returns null when version is non-string', (t) => {
  const dir = makeTempDir(t);
  const p = path.join(dir, 'package.json');
  fs.writeFileSync(p, JSON.stringify({ name: 'x', version: 5 }));
  assert.equal(declaredVersionFromPackageJson(p), null);
});

test('compareFingerprints: first run returns drift=false, firstRun=true', () => {
  const curr = { files: { a: { sha256: 'aaa', size: 1 } } };
  const r = compareFingerprints(null, curr);
  assert.equal(r.firstRun, true);
  assert.equal(r.drift, false);
});

test('compareFingerprints: identical fingerprints → no drift', () => {
  const fp = { files: { a: { sha256: 'aaa', size: 1 }, b: { sha256: 'bbb', size: 2 } } };
  const r = compareFingerprints(fp, fp);
  assert.equal(r.drift, false);
  assert.deepEqual(r.changedFiles, []);
});

test('compareFingerprints: changed sha → drift with file in changedFiles', () => {
  const prev = { files: { a: { sha256: 'aaa', size: 1 } } };
  const curr = { files: { a: { sha256: 'AAA', size: 1 } } };
  const r = compareFingerprints(prev, curr);
  assert.equal(r.drift, true);
  assert.deepEqual(r.changedFiles, ['a']);
});

test('compareFingerprints: new file appears → drift, listed as previouslyAbsent', () => {
  const prev = { files: { a: { sha256: 'aaa', size: 1 } } };
  const curr = { files: {
    a: { sha256: 'aaa', size: 1 },
    b: { sha256: 'bbb', size: 1 },
  } };
  const r = compareFingerprints(prev, curr);
  assert.equal(r.drift, true);
  assert.deepEqual(r.previouslyAbsent, ['b']);
  assert.deepEqual(r.changedFiles, []);
});

test('compareFingerprints: file disappears → drift, listed as missingNow', () => {
  const prev = { files: {
    a: { sha256: 'aaa', size: 1 },
    b: { sha256: 'bbb', size: 1 },
  } };
  const curr = { files: { a: { sha256: 'aaa', size: 1 } } };
  const r = compareFingerprints(prev, curr);
  assert.equal(r.drift, true);
  assert.deepEqual(r.missingNow, ['b']);
});

test('readState/writeState: roundtrip with restrictive perms', (t) => {
  const dir = makeTempDir(t);
  const p = path.join(dir, 'nested', 'state.json');
  const data = { version: 1, hello: 'world' };
  writeState(p, data);
  assert.deepEqual(readState(p), data);
  // 0o600 expected (writable by user only)
  const stat = fs.statSync(p);
  assert.equal(stat.mode & 0o777, 0o600);
});

test('readState: returns null for missing or corrupt file', (t) => {
  const dir = makeTempDir(t);
  assert.equal(readState(path.join(dir, 'nope.json')), null);
  fs.writeFileSync(path.join(dir, 'corrupt.json'), '{bad');
  assert.equal(readState(path.join(dir, 'corrupt.json')), null);
});
