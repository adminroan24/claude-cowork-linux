const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  symlinkGlobalConfig,
} = require('../../../stubs/cowork/session_orchestrator.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-symlink-global-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setupGlobal(globalDir, { dirs = [], files = {} } = {}) {
  fs.mkdirSync(globalDir, { recursive: true });
  for (const name of dirs) {
    fs.mkdirSync(path.join(globalDir, name), { recursive: true });
  }
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(globalDir, name), content);
  }
}

test('symlinkGlobalConfig links present global dirs and files into the session dir', (t) => {
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'home', '.claude');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  setupGlobal(globalDir, {
    dirs: ['commands', 'skills', 'agents', 'hooks', 'plugins'],
    files: {
      'CLAUDE.md': '# global memory\n',
      'settings.json': '{}\n',
      'settings.local.json': '{}\n',
    },
  });

  symlinkGlobalConfig(sessionDir, () => {}, globalDir);

  for (const name of ['commands', 'skills', 'agents', 'hooks', 'plugins',
                      'CLAUDE.md', 'settings.json', 'settings.local.json']) {
    const sessionPath = path.join(sessionDir, name);
    const stat = fs.lstatSync(sessionPath);
    assert.equal(stat.isSymbolicLink(), true, `${name} should be a symlink`);
    assert.equal(fs.readlinkSync(sessionPath), path.join(globalDir, name));
  }
});

test('symlinkGlobalConfig is a no-op when global dir does not exist', (t) => {
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'no-such-global');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  const traces = [];
  symlinkGlobalConfig(sessionDir, (m) => traces.push(m), globalDir);

  assert.equal(fs.readdirSync(sessionDir).length, 0, 'session dir should remain empty');
  assert.ok(traces.some(m => m.includes('No global .claude dir found')));
});

test('symlinkGlobalConfig skips entries that are missing on the global side', (t) => {
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'home', '.claude');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  setupGlobal(globalDir, {
    dirs: ['commands'],
    files: { 'CLAUDE.md': '# only this\n' },
  });

  symlinkGlobalConfig(sessionDir, () => {}, globalDir);

  assert.ok(fs.lstatSync(path.join(sessionDir, 'commands')).isSymbolicLink());
  assert.ok(fs.lstatSync(path.join(sessionDir, 'CLAUDE.md')).isSymbolicLink());
  for (const missing of ['skills', 'agents', 'hooks', 'plugins',
                         'settings.json', 'settings.local.json']) {
    assert.equal(fs.existsSync(path.join(sessionDir, missing)), false,
      `${missing} should not be linked when absent globally`);
  }
});

test('symlinkGlobalConfig is idempotent — re-running keeps the existing symlink', (t) => {
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'home', '.claude');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  setupGlobal(globalDir, {
    dirs: ['commands'],
    files: { 'CLAUDE.md': '# v1\n' },
  });

  symlinkGlobalConfig(sessionDir, () => {}, globalDir);
  // Capture inode before second pass
  const before = fs.lstatSync(path.join(sessionDir, 'CLAUDE.md'));

  symlinkGlobalConfig(sessionDir, () => {}, globalDir);
  const after = fs.lstatSync(path.join(sessionDir, 'CLAUDE.md'));

  assert.equal(after.ino, before.ino, 'symlink should be left untouched on re-run');
  assert.equal(fs.readlinkSync(path.join(sessionDir, 'CLAUDE.md')),
               path.join(globalDir, 'CLAUDE.md'));
});

test('symlinkGlobalConfig does NOT overwrite session-local copies that already exist', (t) => {
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'home', '.claude');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  setupGlobal(globalDir, { files: { 'CLAUDE.md': 'GLOBAL\n' } });

  // Session has its own real (non-symlink) CLAUDE.md
  const localPath = path.join(sessionDir, 'CLAUDE.md');
  fs.writeFileSync(localPath, 'SESSION-LOCAL\n');

  const traces = [];
  symlinkGlobalConfig(sessionDir, (m) => traces.push(m), globalDir);

  const stat = fs.lstatSync(localPath);
  assert.equal(stat.isSymbolicLink(), false, 'session-local file must not be replaced');
  assert.equal(fs.readFileSync(localPath, 'utf8'), 'SESSION-LOCAL\n');
  assert.ok(traces.some(m => m.includes('SKIP CLAUDE.md')));
});

test('symlinkGlobalConfig does not link session-specific dirs (projects, plans, backups)', (t) => {
  // This is a contract test: those names must NOT appear in the linked set,
  // because they hold per-session transcripts/state and cross-leakage would
  // break transcript isolation.
  const root = makeTempDir(t);
  const globalDir = path.join(root, 'home', '.claude');
  const sessionDir = path.join(root, 'session', '.claude');
  fs.mkdirSync(sessionDir, { recursive: true });

  setupGlobal(globalDir, {
    dirs: ['projects', 'plans', 'backups', 'commands'],
  });

  symlinkGlobalConfig(sessionDir, () => {}, globalDir);

  for (const forbidden of ['projects', 'plans', 'backups']) {
    assert.equal(
      fs.existsSync(path.join(sessionDir, forbidden)),
      false,
      `${forbidden} must NOT be symlinked from global — would corrupt per-session isolation`,
    );
  }
  assert.ok(fs.lstatSync(path.join(sessionDir, 'commands')).isSymbolicLink());
});
