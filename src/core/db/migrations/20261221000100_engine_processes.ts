import type { Migration } from './types';

/**
 * `processes` (L06 §2.6): every child the Core spawns, so boot recovery (L06 §6.1) can find and
 * kill what a crashed Core left behind. `proc_start_time` guards against pid reuse.
 *
 * `run_id` / `step_id` are plain TEXT, not FKs: long-lived owners (mcp, lsp, embedder) have none, and
 * a row must outlive a deleted run until recovery has reaped the child. `host_id` stays plain TEXT
 * until `hosts` exists (L24b, M10).
 */
export const engineProcesses: Migration = {
  id: '20261221000100_engine_processes',
  sql: `
CREATE TABLE processes (
  id              TEXT    NOT NULL PRIMARY KEY,
  owner           TEXT    NOT NULL CHECK (owner IN (
                    'tool', 'runtime', 'mcp', 'terminal', 'browser', 'git', 'embedder', 'lsp')),
  run_id          TEXT,
  step_id         TEXT,
  host_id         TEXT,
  pid             INTEGER NOT NULL CHECK (pid > 0),
  pgid            INTEGER,
  win_job         TEXT,
  proc_start_time INTEGER,
  command_hash    TEXT    NOT NULL,
  boot_id         TEXT    NOT NULL,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  exit_code       INTEGER
) STRICT;
CREATE INDEX processes_live ON processes (boot_id) WHERE ended_at IS NULL;
CREATE INDEX processes_run ON processes (run_id);
`,
};
