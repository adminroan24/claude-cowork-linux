# Changelog

All notable changes to claude-cowork-linux are tracked here. The format
follows the spirit of [Keep a Changelog](https://keepachangelog.com/),
with entries grouped by intent — `Added`, `Changed`, `Fixed`, `Tests`.

## [Unreleased]

A focused observability + lifecycle pass: nothing in the existing spawn
pipeline changed semantics, but cowork now ships a small CLI suite for
preflighting, surfacing problems early, cleaning up old data, and
bundling a session for support.

### Added — diagnostics module
- `stubs/cowork/spawn_diagnostics.js` — JSONL event log at
  `~/.local/state/claude-cowork/logs/spawn-diagnostics.jsonl` for spawn
  lifecycle errors. Five kinds: `spawn_throw`, `spawn_proc_error`,
  `exit_nonzero`, `exit_signaled`, `auth_rejected`. Auto-rotates at 10MB,
  perms 0o600, redacts credentials in string fields.
- `detectAuthRejection()` — conservative regex matcher for auth/oauth/
  unauthorized/expired tokens in stream-json result errors. Deliberately
  does not match plain "401" alone to avoid false positives on transient
  proxy issues.
- Wire-up in `stubs/@ant/claude-swift/js/index.js`: `spawn()` catch,
  `proc.on('error')`, `proc.on('exit')` (with code/signal partition),
  and `_handleProcessStdoutLine()` for the auth-rejection path. Detection
  is read-only — never mutates the auth flow (CLAUDE.md: DO NOT CHANGE).

### Added — diagnostic CLIs
All of these are pure Node, no extra deps. Read-only by default.

- `./cowork-doctor` — preflight health check. Verifies claude binary +
  `--version`, secret-service tooling responsiveness, state dirs writable,
  `/sessions/` symlink target, launch.sh executable, asar fingerprint
  status, `cowork-notify-tail.service` active+enabled, and recent
  diagnostics within last 24h. Exit 0/1, ANSI colour when on a TTY.
- `./cowork-stats` — session + diagnostics dashboard. Per-session
  `err:N` correlation against the diagnostics log, disk usage per
  session and across the local-agent-mode-sessions tree, per-day spawn
  event breakdown. `--days N` to widen the window, `--json` for
  scripting.
- `./cowork-asar-fingerprint` — SHA-256 baseline of the extracted
  `linux-app-extracted/index.js` + `package.json`, surfacing drift
  early when a Claude Desktop update shifts the asar under our stubs.
  Wired into `launch.sh` after the asar repack as a quiet preflight.
- `./cowork-notify-tail` — tails the diagnostics JSONL and pops
  `notify-send` for `auth_rejected` (other kinds opt-in via `--kinds`).
  `--backfill N` notifies for the last N matching events on startup.
  Sample systemd user unit at `docs/cowork-notify-tail.service`.
- `./cowork-archive` — CLI for the `isArchived` flag (asar UI does this
  one-by-one; this enables scripted `archive idle → wait → purge`).
  Three subcommands: `list`, `set <name|id> on|off`, `idle --older-than`.
  Refuses to act on ambiguous names. Recomputes `_checksum` so the
  asar still trusts the file on next hydration.
- `./cowork-purge` — cleans up archived sessions. Layered safety:
  dry-run by default, `--apply` opt-in, archived-only, path validated
  under `claudeLocalAgentRoot` via `path.resolve` + trailing-sep guard,
  audit trail at `purge.log`.
- `./cowork-export` — bundles metadata + transcripts + 7-day diagnostic
  events into a tar.gz for bug reports. Per-string `redactCredentials()`
  walk so JSON structure is preserved. `--no-redact` opt-out for raw
  output (with a "review before sharing" reminder).

### Added — tests
- 6 tests for `symlinkGlobalConfig` (idempotency, missing-dir, no-link
  for projects/plans/backups, no-overwrite of session-local copies).
- 8 tests for `translateHostConfigDir` (the 2026-02-13 transcript-path
  fix), covering successful translation, fallback to strict, warn-and-
  keep on dual failure, missing/null safety, no spurious calls for
  non-`/sessions/` values.
- 9 tests for the diagnostics module (rotation, redact applies to strings
  only, malformed input safety, auth-detection positive + negative
  cases, snippet truncation).
- 2 integration tests confirming the swift stub actually invokes
  `spawn_diagnostics.record()` for `exit_nonzero` and `auth_rejected`.
- 6 integration tests for `cowork-archive` confirming
  `verifyMetadataChecksum` still passes on files we wrote — i.e. the
  asar will trust our writes.
- Pure-helper coverage for every CLI: argv parsing, summarisation,
  correlation, plan-building, path-safety guards.

Suite: 215 → 565 tests (+350 across the new modules and CLIs).

### Fixed
- `frame-fix-wrapper.js` now installs no-op shims for macOS NSUserActivity
  Electron app APIs (`invalidateCurrentActivity`, `setUserActivity`,
  `updateCurrentActivity`, `resignCurrentActivity`) so the asar's
  Handoff code paths don't throw under spoofed `process.platform = 'darwin'`.
- `mkdir` parent dir in `createMountSymlinks` for nested mount keys.
- `auth_rejected` diagnostic events now carry `processName`, so they
  can be correlated with sessions just like every other event kind.

### Documentation
- New "Diagnostic Tools" section in README.md with one-row-per-tool
  table, default-mode column (read-only vs mutating), and a sample
  workflow snippet covering: fresh install → notify-tail systemd
  setup → triage → lifecycle archive → purge → export for bug reports.
- This CHANGELOG.

### File map
```
cowork-doctor                              executable
cowork-stats                               executable
cowork-asar-fingerprint                    executable
cowork-notify-tail                         executable
cowork-archive                             executable
cowork-purge                               executable
cowork-export                              executable
docs/cowork-notify-tail.service            sample systemd unit
stubs/cowork/spawn_diagnostics.js          new module
launch.sh                                  +6 lines (asar drift preflight)
stubs/@ant/claude-swift/js/index.js        diagnostics wire-up
stubs/cowork/session_orchestrator.js       export translateHostConfigDir,
                                           accept globalDir in symlinkGlobalConfig
stubs/frame-fix/frame-fix-wrapper.js       NSUserActivity shims
tests/node/current-path/                   +12 new test files
CHANGELOG.md                               this file
```
