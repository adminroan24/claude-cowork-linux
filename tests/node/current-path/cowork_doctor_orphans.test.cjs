// Tests for the new helpers added in this round to cowork-doctor:
//   - findOrphans (FS-walking, FS injectable for tests)
//   - parseDoctorArgs (--json passthrough, unknown-arg → help)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  findOrphans,
  parseDoctorArgs,
} = require('../../../cowork-doctor');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-orphan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// --- parseDoctorArgs -------------------------------------------------------

test('parseDoctorArgs: defaults', () => {
  const r = parseDoctorArgs([]);
  assert.equal(r.json, false);
  assert.equal(r.help, false);
});

test('parseDoctorArgs: --json', () => {
  assert.equal(parseDoctorArgs(['--json']).json, true);
});

test('parseDoctorArgs: -h / --help', () => {
  assert.equal(parseDoctorArgs(['-h']).help, true);
  assert.equal(parseDoctorArgs(['--help']).help, true);
});

test('parseDoctorArgs: unknown arg surfaces help (so user gets a message instead of silent ignore)', () => {
  const r = parseDoctorArgs(['--bogus']);
  assert.equal(r.help, true);
});

// --- findOrphans -----------------------------------------------------------

function setupOrgDir(root, userId, orgId) {
  const orgDir = path.join(root, userId, orgId);
  fs.mkdirSync(orgDir, { recursive: true });
  return orgDir;
}

test('findOrphans: empty tree → no orphans', () => {
  const r = findOrphans('/no/such/path');
  assert.deepEqual(r, { orphanMetadata: [], orphanDirs: [] });
});

test('findOrphans: matched metadata + dir → no orphans', (t) => {
  const root = makeTempDir(t);
  const org = setupOrgDir(root, 'u', 'o');
  fs.writeFileSync(path.join(org, 'local_abcdef12-1234.json'), '{}');
  fs.mkdirSync(path.join(org, 'local_abcdef12-1234'), { recursive: true });

  const r = findOrphans(root);
  assert.deepEqual(r.orphanMetadata, []);
  assert.deepEqual(r.orphanDirs, []);
});

test('findOrphans: metadata file without companion dir → orphanMetadata', (t) => {
  const root = makeTempDir(t);
  const org = setupOrgDir(root, 'u', 'o');
  // Names must match /^local_[0-9a-f-]{8,}\.json$/ — hex + dash only
  fs.writeFileSync(path.join(org, 'local_aabbccdd-1111.json'), '{}');

  const r = findOrphans(root);
  assert.equal(r.orphanMetadata.length, 1);
  assert.equal(path.basename(r.orphanMetadata[0]), 'local_aabbccdd-1111.json');
  assert.deepEqual(r.orphanDirs, []);
});

test('findOrphans: storage dir without companion metadata → orphanDirs', (t) => {
  const root = makeTempDir(t);
  const org = setupOrgDir(root, 'u', 'o');
  fs.mkdirSync(path.join(org, 'local_eeff0011-2222'));

  const r = findOrphans(root);
  assert.equal(r.orphanDirs.length, 1);
  assert.equal(path.basename(r.orphanDirs[0]), 'local_eeff0011-2222');
  assert.deepEqual(r.orphanMetadata, []);
});

test('findOrphans: skips skills-plugin and sessions special dirs', (t) => {
  const root = makeTempDir(t);
  // These should NOT be walked even if they contain matching names
  fs.mkdirSync(path.join(root, 'skills-plugin', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills-plugin', 'sub', 'local_aaaaaaaa-1111.json'), '{}');

  const r = findOrphans(root);
  assert.deepEqual(r.orphanMetadata, []);
  assert.deepEqual(r.orphanDirs, []);
});

test('findOrphans: ignores files / dirs that do not match local_<uuid> pattern', (t) => {
  const root = makeTempDir(t);
  const org = setupOrgDir(root, 'u', 'o');
  fs.writeFileSync(path.join(org, 'cowork-gb-cache.json'), '{}');
  fs.writeFileSync(path.join(org, 'manifest.json'), '{}');
  fs.mkdirSync(path.join(org, 'random-dir'));

  const r = findOrphans(root);
  assert.deepEqual(r.orphanMetadata, []);
  assert.deepEqual(r.orphanDirs, []);
});

test('findOrphans: reports both kinds at once', (t) => {
  const root = makeTempDir(t);
  const org = setupOrgDir(root, 'u', 'o');
  fs.writeFileSync(path.join(org, 'local_aaaaaaaa-1111.json'), '{}');  // meta-only
  fs.mkdirSync(path.join(org, 'local_bbbbbbbb-2222'));                 // dir-only
  // And a healthy pair for good measure
  fs.writeFileSync(path.join(org, 'local_cccccccc-3333.json'), '{}');
  fs.mkdirSync(path.join(org, 'local_cccccccc-3333'));

  const r = findOrphans(root);
  assert.equal(r.orphanMetadata.length, 1);
  assert.equal(r.orphanDirs.length, 1);
  assert.match(r.orphanMetadata[0], /local_aaaaaaaa-1111\.json/);
  assert.match(r.orphanDirs[0], /local_bbbbbbbb-2222$/);
});
