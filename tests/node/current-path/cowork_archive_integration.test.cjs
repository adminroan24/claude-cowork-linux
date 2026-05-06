// Integration test for cowork-archive end-to-end.
//
// The unit tests cover individual helpers; this one verifies the critical
// invariant the unit tests cannot: after `cowork-archive set X on` runs
// against a real metadata file, session_store.verifyMetadataChecksum still
// accepts the file. If we got the checksum recompute wrong, the asar would
// silently treat the file as tampered and ignore the change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  computeMetadataChecksum,
  verifyMetadataChecksum,
} = require('../../../stubs/cowork/session_store.js');

const ARCHIVE_BIN = path.resolve(__dirname, '..', '..', '..', 'cowork-archive');

function makeTempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-archive-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// findSessionMetadataFiles requires the filename to match
// /^local_[0-9a-f-]{8,}\.json$/ — i.e. UUID-looking. processName is the
// friendly slug stored INSIDE the metadata, but the filename uses sessionId.
let _sessionCounter = 0;
function makeUuidLike() {
  // Deterministic-but-unique 8-char hex chunk per call (via counter +
  // process.pid + Date.now), so multi-session tests get unique IDs.
  _sessionCounter += 1;
  return (Date.now().toString(16) + '0'.repeat(8)).slice(0, 8) +
         '-' + (_sessionCounter * 0x1234567 + process.pid).toString(16).slice(0, 8);
}

function setupSession(tempHome, processName, overrides = {}, orgIdOverride = null) {
  const userId = 'test-user-uuid';
  const orgId = orgIdOverride || 'test-org-uuid';
  const sessionId = `local_${makeUuidLike()}`;
  const orgDir = path.join(tempHome, '.config', 'Claude',
                            'local-agent-mode-sessions', userId, orgId);
  fs.mkdirSync(orgDir, { recursive: true });
  const metadataPath = path.join(orgDir, `${sessionId}.json`);
  const sessionDir = path.join(orgDir, sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const lastActivityAt = Date.now() - 60 * 86400e3; // 60 days ago
  const metadata = {
    sessionId,
    processName,
    cliSessionId: `cli-${processName}`,
    cwd: sessionDir,
    createdAt: lastActivityAt,
    lastActivityAt,
    model: 'claude-opus-4-7[1m]',
    isArchived: false,
    title: `Test session ${processName}`,
    ...overrides,
  };
  metadata._checksum = computeMetadataChecksum(metadata);
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + '\n');

  // Verify our seed file is itself valid — sanity check on the test fixture.
  const valid = verifyMetadataChecksum(metadata);
  assert.equal(valid.valid, true, 'seed metadata must be valid before the test runs');

  return { metadataPath, sessionDir, metadata };
}

function runArchive(args, tempHome) {
  return spawnSync(ARCHIVE_BIN, args, {
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      HOME: tempHome,
      XDG_CONFIG_HOME: path.join(tempHome, '.config'),
      XDG_DATA_HOME: path.join(tempHome, '.local', 'share'),
      XDG_STATE_HOME: path.join(tempHome, '.local', 'state'),
      // Don't let parent's XDG values leak through
      NO_COLOR: '1',
    },
  });
}

test('cowork-archive set <name> on: writes a metadata file the session_store still accepts', (t) => {
  const tempHome = makeTempHome(t);
  const { metadataPath } = setupSession(tempHome, 'integration-flip-on');

  const r = runArchive(['set', 'integration-flip-on', 'on'], tempHome);
  assert.equal(r.status, 0,
    `archive set should succeed. stderr=${r.stderr} stdout=${r.stdout}`);

  // Read back, verify the flag is flipped AND verifyMetadataChecksum still
  // says the file is valid (this is what the asar runs on hydration).
  const after = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  assert.equal(after.isArchived, true, 'isArchived should now be true');

  const valid = verifyMetadataChecksum(after);
  assert.equal(valid.valid, true,
    `session_store must trust the file after archive. reason=${valid.reason}`);

  // Other fields preserved
  assert.equal(after.processName, 'integration-flip-on');
  assert.equal(after.title, 'Test session integration-flip-on');
});

test('cowork-archive set <name> off: round-trip back to active also keeps checksum valid', (t) => {
  const tempHome = makeTempHome(t);
  const { metadataPath } = setupSession(tempHome, 'integration-flip-off',
                                         { isArchived: true });

  const r = runArchive(['set', 'integration-flip-off', 'off'], tempHome);
  assert.equal(r.status, 0, `archive set off should succeed: ${r.stderr}`);

  const after = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  assert.equal(after.isArchived, false);
  assert.equal(verifyMetadataChecksum(after).valid, true);
});

test('cowork-archive set: refuses to act on ambiguous name (multiple matches)', (t) => {
  const tempHome = makeTempHome(t);
  // Two sessions sharing a processName is artificial but possible if the
  // cute-name generator collides. Make sure we don't silently flip the
  // wrong one.
  const a = setupSession(tempHome, 'twin');
  const b = setupSession(tempHome, 'twin', {}, 'other-org-uuid');

  const r = runArchive(['set', 'twin', 'on'], tempHome);
  assert.equal(r.status, 1, 'expected non-zero exit on ambiguity');
  assert.match(r.stderr, /matches 2 sessions/);

  // Neither file should have been mutated
  for (const session of [a, b]) {
    const md = JSON.parse(fs.readFileSync(session.metadataPath, 'utf8'));
    assert.equal(md.isArchived, false, `${session.metadataPath} must remain untouched`);
  }
});

test('cowork-archive set: no-op when value already matches', (t) => {
  const tempHome = makeTempHome(t);
  const { metadataPath } = setupSession(tempHome, 'integration-noop',
                                         { isArchived: true });
  const before = fs.readFileSync(metadataPath, 'utf8');

  const r = runArchive(['set', 'integration-noop', 'on'], tempHome);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no-op|already archived/);

  // File should be byte-identical (no _checksum churn from rewriting same data)
  const after = fs.readFileSync(metadataPath, 'utf8');
  assert.equal(after, before, 'no-op must not rewrite the file');
});

test('cowork-archive idle --apply: bulk-archives idle sessions and keeps checksums valid', (t) => {
  const tempHome = makeTempHome(t);
  const idle1 = setupSession(tempHome, 'idle-one');     // 60d ago, not archived
  const idle2 = setupSession(tempHome, 'idle-two');
  const fresh = setupSession(tempHome, 'fresh', {
    lastActivityAt: Date.now() - 1000,                  // 1s ago, not archived
    createdAt: Date.now() - 1000,
  });
  // Recompute fresh._checksum because we changed the lastActivity values
  // before the seed pass would have stamped them. setupSession does compute,
  // but only after the spread, so it's fine — sanity check anyway:
  assert.equal(verifyMetadataChecksum(JSON.parse(fs.readFileSync(fresh.metadataPath, 'utf8'))).valid, true);

  const r = runArchive(['idle', '--older-than=30d', '--apply'], tempHome);
  assert.equal(r.status, 0, `idle --apply should succeed: ${r.stderr}`);

  for (const session of [idle1, idle2]) {
    const md = JSON.parse(fs.readFileSync(session.metadataPath, 'utf8'));
    assert.equal(md.isArchived, true, `${session.metadata.processName} should now be archived`);
    assert.equal(verifyMetadataChecksum(md).valid, true, `${session.metadata.processName} checksum`);
  }

  const freshMd = JSON.parse(fs.readFileSync(fresh.metadataPath, 'utf8'));
  assert.equal(freshMd.isArchived, false, 'fresh session must NOT be archived');
});

test('cowork-archive list: prints all sessions without modifying any of them', (t) => {
  const tempHome = makeTempHome(t);
  const a = setupSession(tempHome, 'alpha');
  const b = setupSession(tempHome, 'beta', { isArchived: true });

  const beforeA = fs.readFileSync(a.metadataPath, 'utf8');
  const beforeB = fs.readFileSync(b.metadataPath, 'utf8');

  const r = runArchive(['list'], tempHome);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /alpha/);
  assert.match(r.stdout, /beta/);

  assert.equal(fs.readFileSync(a.metadataPath, 'utf8'), beforeA);
  assert.equal(fs.readFileSync(b.metadataPath, 'utf8'), beforeB);
});
