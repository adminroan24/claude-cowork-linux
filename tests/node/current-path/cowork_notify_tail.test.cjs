// Pure-logic tests for cowork-notify-tail. The tail/notify-send side is
// integration territory and depends on a desktop session, so we limit unit
// coverage to the parsers and helpers that decide what to surface.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseArgs,
  parseJsonlChunk,
  buildBody,
  readBackfill,
} = require('../../../cowork-notify-tail');

test('parseArgs: defaults', () => {
  const r = parseArgs([]);
  assert.deepEqual(r.kinds, ['auth_rejected']);
  assert.equal(r.notify, true);
  assert.equal(r.requireNotify, false);
  assert.equal(r.backfill, 0);
  assert.equal(r.help, false);
});

test('parseArgs: --kinds=a,b,c', () => {
  const r = parseArgs(['--kinds=auth_rejected,exit_nonzero']);
  assert.deepEqual(r.kinds, ['auth_rejected', 'exit_nonzero']);
});

test('parseArgs: --kinds (space form) and trims values', () => {
  const r = parseArgs(['--kinds', ' auth_rejected , exit_nonzero ']);
  assert.deepEqual(r.kinds, ['auth_rejected', 'exit_nonzero']);
});

test('parseArgs: --backfill, --no-notify, --require-notify, --log', () => {
  const r = parseArgs(['--backfill=5', '--no-notify', '--require-notify',
                       '--log=/tmp/x.jsonl']);
  assert.equal(r.backfill, 5);
  assert.equal(r.notify, false);
  assert.equal(r.requireNotify, true);
  assert.equal(r.log, '/tmp/x.jsonl');
});

test('parseArgs: unknown args trigger help (so user gets a message instead of silent ignore)', () => {
  const r = parseArgs(['--bogus']);
  assert.equal(r.help, true);
});

test('parseJsonlChunk: parses complete lines, holds onto partial trailing line', () => {
  const r1 = parseJsonlChunk('{"a":1}\n{"a":2}\n{"a":', '');
  assert.deepEqual(r1.events, [{ a: 1 }, { a: 2 }]);
  assert.equal(r1.partial, '{"a":');

  const r2 = parseJsonlChunk('3}\n{"a":4}\n', r1.partial);
  assert.deepEqual(r2.events, [{ a: 3 }, { a: 4 }]);
  assert.equal(r2.partial, '');
});

test('parseJsonlChunk: skips malformed lines instead of throwing', () => {
  const r = parseJsonlChunk('{"a":1}\nnot-json\n{"a":2}\n', '');
  assert.deepEqual(r.events, [{ a: 1 }, { a: 2 }]);
});

test('parseJsonlChunk: handles empty chunk', () => {
  const r = parseJsonlChunk('', 'leftover');
  assert.deepEqual(r.events, []);
  assert.equal(r.partial, 'leftover');
});

test('buildBody: assembles processId, code, signal, message, snippet', () => {
  const body = buildBody({
    processId: 'proc-1',
    code: 7,
    message: 'ENOENT',
    snippet: 'authentication failure',
  });
  assert.match(body, /process: proc-1/);
  assert.match(body, /code: 7/);
  assert.match(body, /error: ENOENT/);
  assert.match(body, /authentication failure/);
});

test('buildBody: graceful when nothing useful is set', () => {
  assert.equal(buildBody({}), '(no details)');
});

test('readBackfill: returns last N events that match given kinds', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-notify-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, 'spawn-diagnostics.jsonl');
  const events = [
    { ts: '2026-05-06T10:00:00Z', kind: 'exit_nonzero',  code: 1 },
    { ts: '2026-05-06T10:01:00Z', kind: 'auth_rejected', snippet: 'first' },
    { ts: '2026-05-06T10:02:00Z', kind: 'exit_nonzero',  code: 2 },
    { ts: '2026-05-06T10:03:00Z', kind: 'auth_rejected', snippet: 'second' },
    { ts: '2026-05-06T10:04:00Z', kind: 'auth_rejected', snippet: 'third' },
  ];
  fs.writeFileSync(logPath, events.map(e => JSON.stringify(e)).join('\n') + '\n');

  const r2 = readBackfill(logPath, 2, ['auth_rejected']);
  assert.equal(r2.length, 2);
  assert.equal(r2[0].snippet, 'second');
  assert.equal(r2[1].snippet, 'third');

  const rAll = readBackfill(logPath, 100, ['auth_rejected', 'exit_nonzero']);
  assert.equal(rAll.length, 5);
});

test('readBackfill: returns [] when log file does not exist', () => {
  const r = readBackfill('/no/such/path.jsonl', 5, ['auth_rejected']);
  assert.deepEqual(r, []);
});

test('readBackfill: returns [] when n <= 0', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-notify-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, 'log.jsonl');
  fs.writeFileSync(logPath, JSON.stringify({ kind: 'auth_rejected' }) + '\n');
  assert.deepEqual(readBackfill(logPath, 0, ['auth_rejected']), []);
  assert.deepEqual(readBackfill(logPath, -1, ['auth_rejected']), []);
});
