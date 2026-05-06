// Tests for translateHostConfigDir — the function that rewrites the asar's
// VM-internal CLAUDE_CONFIG_DIR (/sessions/<name>/mnt/.claude) to a real
// host path before vm.spawn() hands envVars to the CLI.
//
// Regression coverage for the 2026-02-13 transcript-path bug where envVars
// were not being translated, so the CLI wrote transcripts under the raw
// /sessions/ symlink instead of the asar-expected per-session storage dir.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  translateHostConfigDir,
} = require('../../../stubs/cowork/session_orchestrator.js');

const SESSIONS_BASE = '/host/sessions-base';

function makeDeps(overrides = {}) {
  return {
    canonicalizePathForHostAccess: (p) =>
      typeof p === 'string' && p.startsWith('/sessions/')
        ? p.replace('/sessions', SESSIONS_BASE)
        : p,
    translateVmPathStrict: (p) => p.replace('/sessions', SESSIONS_BASE),
    trace: () => {},
    ...overrides,
  };
}

test('translateHostConfigDir rewrites /sessions/<name>/mnt/.claude to the host path', () => {
  const envVars = {
    CLAUDE_CONFIG_DIR: '/sessions/my-session/mnt/.claude',
    OTHER: 'unchanged',
  };
  const { translatedEnvVars, hostConfigDir } = translateHostConfigDir(envVars, makeDeps());
  assert.equal(hostConfigDir, `${SESSIONS_BASE}/my-session/mnt/.claude`);
  // envVars are returned shallow-cloned so caller can safely mutate
  assert.notEqual(translatedEnvVars, envVars);
  assert.equal(translatedEnvVars.OTHER, 'unchanged');
});

test('translateHostConfigDir leaves CLAUDE_CONFIG_DIR alone when it is already a host path', () => {
  const envVars = {
    CLAUDE_CONFIG_DIR: '/home/user/.config/Claude/something/.claude',
  };
  const { hostConfigDir } = translateHostConfigDir(envVars, makeDeps());
  assert.equal(hostConfigDir, '/home/user/.config/Claude/something/.claude');
});

test('translateHostConfigDir falls back to translateVmPathStrict when canonicalize throws', () => {
  const calls = { canonicalize: 0, strict: 0 };
  const deps = makeDeps({
    canonicalizePathForHostAccess: () => {
      calls.canonicalize += 1;
      throw new Error('canonicalize-failed');
    },
    translateVmPathStrict: (p) => {
      calls.strict += 1;
      return p.replace('/sessions', SESSIONS_BASE);
    },
  });
  const { hostConfigDir } = translateHostConfigDir(
    { CLAUDE_CONFIG_DIR: '/sessions/abc/mnt/.claude' },
    deps,
  );
  assert.equal(hostConfigDir, `${SESSIONS_BASE}/abc/mnt/.claude`);
  assert.equal(calls.canonicalize, 1);
  assert.equal(calls.strict, 1);
});

test('translateHostConfigDir warns and keeps the original VM path when both translators fail', () => {
  const traces = [];
  const deps = makeDeps({
    canonicalizePathForHostAccess: () => { throw new Error('one'); },
    translateVmPathStrict: () => { throw new Error('two'); },
    trace: (m) => traces.push(m),
  });
  const original = '/sessions/broken/mnt/.claude';
  const { hostConfigDir } = translateHostConfigDir({ CLAUDE_CONFIG_DIR: original }, deps);
  assert.equal(hostConfigDir, original, 'falls back to original VM path so spawn does not crash');
  assert.ok(
    traces.some(m => m.includes('Failed to translate CLAUDE_CONFIG_DIR')),
    'should emit a warning trace when translation fails',
  );
});

test('translateHostConfigDir is a no-op when CLAUDE_CONFIG_DIR is missing', () => {
  const { translatedEnvVars, hostConfigDir } = translateHostConfigDir({ FOO: 'bar' }, makeDeps());
  assert.equal(hostConfigDir, undefined);
  assert.deepEqual(translatedEnvVars, { FOO: 'bar' });
});

test('translateHostConfigDir tolerates null/non-object envVars input', () => {
  const result1 = translateHostConfigDir(null, makeDeps());
  assert.deepEqual(result1.translatedEnvVars, {});
  assert.equal(result1.hostConfigDir, undefined);

  const result2 = translateHostConfigDir(undefined, makeDeps());
  assert.deepEqual(result2.translatedEnvVars, {});
  assert.equal(result2.hostConfigDir, undefined);
});

test('translateHostConfigDir does not touch CLAUDE_CONFIG_DIR when value is non-string', () => {
  const envVars = { CLAUDE_CONFIG_DIR: 12345 };
  const { hostConfigDir } = translateHostConfigDir(envVars, makeDeps());
  assert.equal(hostConfigDir, 12345, 'non-string values pass through untouched');
});

test('translateHostConfigDir does not invoke translators for non-/sessions/ values', () => {
  const calls = { canonicalize: 0, strict: 0 };
  const deps = makeDeps({
    canonicalizePathForHostAccess: () => { calls.canonicalize += 1; return '/should-not-be-used'; },
    translateVmPathStrict: () => { calls.strict += 1; return '/should-not-be-used'; },
  });
  translateHostConfigDir({ CLAUDE_CONFIG_DIR: '/var/lib/something/.claude' }, deps);
  assert.equal(calls.canonicalize, 0, 'host paths must not be re-translated');
  assert.equal(calls.strict, 0);
});
