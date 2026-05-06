'use strict';

// Structured spawn-event diagnostics, written as JSONL to a single host
// log file under the cowork state dir. Each event captures one observable
// signal from the lifecycle of a CLI spawn — kind, processId, and details
// that are useful when a user reports "it just stopped working".
//
// Why a separate log from claude-swift-trace.log:
//   - the trace log is verbose and noisy; diagnostics is one event per line,
//     filterable by `kind`
//   - making it JSONL means a future tray indicator / webapp toast can tail
//     it and surface state changes without re-parsing free-form trace text
//
// Why no auto-mutation: this module records, it does not react. The auth
// flow is documented as DO NOT CHANGE in CLAUDE.md, so we only annotate
// observed conditions (e.g. a 401 in stream-json) — the user remains the
// actor that decides to relogin.

const fs = require('fs');
const path = require('path');

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

const KIND = Object.freeze({
  SPAWN_THROW: 'spawn_throw',           // synchronous throw from spawn()
  SPAWN_PROC_ERROR: 'spawn_proc_error', // proc.on('error', ...) — usually ENOENT / EACCES
  EXIT_NONZERO: 'exit_nonzero',         // process exited with non-zero status
  EXIT_SIGNALED: 'exit_signaled',       // process killed by signal
  AUTH_REJECTED: 'auth_rejected',       // CLI emitted an auth/401-flavoured result
  TOKEN_EXPIRING_SOON: 'token_expiring_soon', // OAuth JWT exp claim within threshold
  TOKEN_EXPIRED: 'token_expired',       // OAuth JWT exp claim already in the past
});

function createSpawnDiagnostics(opts) {
  const {
    logPath,
    trace = () => {},
    now = () => new Date().toISOString(),
    maxBytes = DEFAULT_MAX_BYTES,
    redact = (s) => String(s),
  } = opts || {};

  if (typeof logPath !== 'string' || !logPath.length) {
    return {
      enabled: false,
      record: () => {},
      KIND,
    };
  }

  function ensureDir() {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
    } catch (_) { /* fall through to append failure if any */ }
  }

  function rotateIfNeeded() {
    let st;
    try { st = fs.statSync(logPath); } catch (_) { return; }
    if (st.size <= maxBytes) return;
    const archive = logPath + '.1';
    try { fs.unlinkSync(archive); } catch (_) {}
    try { fs.renameSync(logPath, archive); } catch (_) {}
  }

  function record(kind, data) {
    if (typeof kind !== 'string' || !kind.length) return;
    const safeData = (data && typeof data === 'object') ? data : {};
    // Redact any free-form fields that may carry credentials. We only
    // redact strings — structured fields like `code`, `signal`, `pid`
    // pass through as-is.
    const cleaned = {};
    for (const [k, v] of Object.entries(safeData)) {
      cleaned[k] = (typeof v === 'string') ? redact(v) : v;
    }
    const entry = { ts: now(), kind, ...cleaned };
    let line;
    try {
      line = JSON.stringify(entry) + '\n';
    } catch (e) {
      trace('spawn_diagnostics: failed to serialise event ' + kind + ': ' + e.message);
      return;
    }
    ensureDir();
    rotateIfNeeded();
    try {
      fs.appendFileSync(logPath, line, { mode: 0o600 });
    } catch (e) {
      trace('spawn_diagnostics: appendFileSync failed: ' + e.message);
    }
  }

  return {
    enabled: true,
    record,
    KIND,
    _logPath: logPath, // exposed for tests
  };
}

// Detects auth/401-flavoured failure in a parsed stream-json line. The CLI
// surfaces auth rejection as a `result` event with `is_error:true` and a
// human-readable string in `result` / `error`. Be conservative: only return
// truthy when the text strongly suggests auth — otherwise we'd flag every
// transient failure as auth.
function detectAuthRejection(parsedLine) {
  if (!parsedLine || typeof parsedLine !== 'object') return null;
  if (parsedLine.type !== 'result' || parsedLine.is_error !== true) return null;
  const haystack = [
    parsedLine.result,
    parsedLine.error,
    parsedLine.message,
    parsedLine.subtype,
  ].filter(s => typeof s === 'string').join(' ');
  if (!haystack) return null;
  // Look for explicit auth signals. We deliberately don't match plain "401"
  // alone because the CLI sometimes echoes that for unrelated proxy issues.
  const authPattern = /\b(invalid[_ -]?api[_ -]?key|authentication|authentication[_ -]?error|unauthorized|oauth|expired token|token has expired|please log ?in)\b/i;
  if (!authPattern.test(haystack)) return null;
  return {
    snippet: haystack.length > 240 ? haystack.slice(0, 240) + '…' : haystack,
  };
}

module.exports = {
  createSpawnDiagnostics,
  detectAuthRejection,
  KIND,
};
