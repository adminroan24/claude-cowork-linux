// Integration test for spawn diagnostics wire-up in the swift stub.
//
// Unit tests in spawn_diagnostics.test.cjs verify the diagnostics module
// itself; this test confirms the stub actually invokes it during real spawn
// lifecycle by running a minimal child process via addon.vm.spawn() and
// inspecting the JSONL log on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function createTempDir(t) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-diag-wireup-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  return tempRoot;
}

function setupPackedStubFixture(tempRoot) {
  const tempHome = path.join(tempRoot, 'home');
  const tempRepoRoot = path.join(tempRoot, 'packed-app');
  const tempCoworkRoot = path.join(tempRepoRoot, 'cowork');
  const tempStubDir = path.join(tempRepoRoot, 'stubs', '@ant', 'claude-swift', 'js');
  const modulePath = path.join(tempStubDir, 'index.js');

  fs.mkdirSync(tempHome, { recursive: true });
  fs.mkdirSync(tempStubDir, { recursive: true });
  const repoRoot = path.join(__dirname, '..', '..', '..');
  fs.cpSync(path.join(repoRoot, 'stubs', 'cowork'), tempCoworkRoot, { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'stubs', '@ant', 'claude-swift', 'js', 'index.js'), modulePath);

  return { tempHome, tempRepoRoot, modulePath };
}

function readJsonlEvents(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

test('spawn diagnostics: stub records exit_nonzero when CLI exits with non-zero status', (t) => {
  const tempRoot = createTempDir(t);
  const { tempHome, tempRepoRoot, modulePath } = setupPackedStubFixture(tempRoot);

  const workspaceDir = path.join(tempRoot, 'workspace');
  const sessionDirectory = path.join(tempRoot, 'local_demo_session');
  const configDir = path.join(sessionDirectory, '.claude');
  const fakeClaudePath = path.join(tempHome, '.local', 'bin', 'cowork-failing-cli');

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.dirname(fakeClaudePath), { recursive: true });

  // Fake CLI that exits 7 immediately. Stdout writes a result line so
  // the orchestrator's flatline-retry path is not triggered (otherwise
  // the stub would respawn instead of finalising the exit).
  fs.writeFileSync(fakeClaudePath, [
    '#!/bin/sh',
    'echo \'{"type":"result","subtype":"success","is_error":false,"num_turns":1,"session_id":"test-session-id"}\'',
    'exit 7',
  ].join('\n') + '\n', 'utf8');
  fs.chmodSync(fakeClaudePath, 0o755);

  const resultFile = path.join(tempRoot, 'result.json');

  const script = `
    const fs = require('fs');
    const addon = require(${JSON.stringify(modulePath)});
    const exits = [];
    const errors = [];
    addon.vm.setEventCallbacks(
      () => {},
      () => {},
      (id, code, signal) => {
        exits.push({ id, code, signal });
        // Give the diagnostics appendFileSync a moment in case it races
        setTimeout(() => {
          fs.writeFileSync(${JSON.stringify(resultFile)},
            JSON.stringify({ exits, errors }, null, 2));
          process.exit(0);
        }, 100);
      },
      (id, message) => errors.push({ id, message }),
      () => {},
      () => {}
    );
    const r = addon.vm.spawn(
      'proc-1', 'demo',
      ${JSON.stringify(fakeClaudePath)},
      [],
      {},
      { CLAUDE_CONFIG_DIR: ${JSON.stringify(configDir)} },
      null, false, [],
      ${JSON.stringify(workspaceDir)}
    );
    if (!r || r.success !== true) {
      fs.writeFileSync(${JSON.stringify(resultFile)},
        JSON.stringify({ spawnResult: r, errors }, null, 2));
      process.exit(2);
    }
    setTimeout(() => {
      fs.writeFileSync(${JSON.stringify(resultFile)},
        JSON.stringify({ exits, errors, timeout: true }, null, 2));
      process.exit(3);
    }, 5000);
  `;

  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: tempRepoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: tempHome,
      XDG_CONFIG_HOME: path.join(tempHome, '.config'),
      XDG_STATE_HOME: path.join(tempHome, '.local', 'state'),
    },
  });

  assert.equal(child.status, 0,
    'subprocess should exit cleanly. stderr=' + child.stderr + '\nstdout=' + child.stdout);

  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(result.exits.length, 1, 'expected exactly one exit event');
  assert.equal(result.exits[0].code, 7, 'fake CLI should exit with code 7');

  // Now check that the diagnostics JSONL was written with the correct event
  const diagPath = path.join(tempHome, '.local', 'state', 'claude-cowork',
                              'logs', 'spawn-diagnostics.jsonl');
  const events = readJsonlEvents(diagPath);
  assert.ok(events.length > 0, `expected diagnostics events at ${diagPath}, got none`);

  const exitEvent = events.find(e => e.kind === 'exit_nonzero' && e.processId === 'proc-1');
  assert.ok(exitEvent, `expected exit_nonzero event for proc-1, got: ${JSON.stringify(events)}`);
  assert.equal(exitEvent.code, 7);
  assert.equal(typeof exitEvent.ts, 'string');
});

test('spawn diagnostics: stub records auth_rejected when CLI emits auth-shaped error', (t) => {
  const tempRoot = createTempDir(t);
  const { tempHome, tempRepoRoot, modulePath } = setupPackedStubFixture(tempRoot);

  const workspaceDir = path.join(tempRoot, 'workspace');
  const sessionDirectory = path.join(tempRoot, 'local_demo_session');
  const configDir = path.join(sessionDirectory, '.claude');
  const fakeClaudePath = path.join(tempHome, '.local', 'bin', 'cowork-auth-fail-cli');

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.dirname(fakeClaudePath), { recursive: true });

  // CLI that emits an auth-shaped result, then exits 0 (so we test the
  // stdout-based auth detection independently of the exit-code path).
  fs.writeFileSync(fakeClaudePath, [
    '#!/bin/sh',
    'echo \'{"type":"result","is_error":true,"result":"authentication_error: invalid api key"}\'',
    'exit 0',
  ].join('\n') + '\n', 'utf8');
  fs.chmodSync(fakeClaudePath, 0o755);

  const resultFile = path.join(tempRoot, 'auth-result.json');
  const script = `
    const fs = require('fs');
    const addon = require(${JSON.stringify(modulePath)});
    addon.vm.setEventCallbacks(
      () => {},
      () => {},
      (id, code, signal) => {
        setTimeout(() => {
          fs.writeFileSync(${JSON.stringify(resultFile)},
            JSON.stringify({ exit: { id, code, signal } }, null, 2));
          process.exit(0);
        }, 100);
      },
      () => {},
      () => {},
      () => {}
    );
    addon.vm.spawn(
      'proc-auth', 'demo',
      ${JSON.stringify(fakeClaudePath)},
      [], {},
      { CLAUDE_CONFIG_DIR: ${JSON.stringify(configDir)} },
      null, false, [],
      ${JSON.stringify(workspaceDir)}
    );
    setTimeout(() => process.exit(3), 5000);
  `;

  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: tempRepoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: tempHome,
      XDG_CONFIG_HOME: path.join(tempHome, '.config'),
      XDG_STATE_HOME: path.join(tempHome, '.local', 'state'),
    },
  });

  assert.equal(child.status, 0,
    'subprocess should exit cleanly. stderr=' + child.stderr);

  const diagPath = path.join(tempHome, '.local', 'state', 'claude-cowork',
                              'logs', 'spawn-diagnostics.jsonl');
  const events = readJsonlEvents(diagPath);
  const authEvent = events.find(e => e.kind === 'auth_rejected' && e.processId === 'proc-auth');
  assert.ok(authEvent,
    `expected auth_rejected event for proc-auth, got: ${JSON.stringify(events)}`);
  assert.match(authEvent.snippet, /authentication/i);
});
