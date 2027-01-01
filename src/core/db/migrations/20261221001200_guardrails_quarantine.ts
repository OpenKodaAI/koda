import type { Migration } from './types';

/** A run may be purged before a file is reviewed. Only command-to-file ownership is a foreign key. */
export const guardrailsQuarantine: Migration = {
  id: '20261221001200_guardrails_quarantine',
  sql: `
CREATE TABLE sandbox_commands (
  id                 TEXT    NOT NULL PRIMARY KEY,
  run_id             TEXT,
  step_id            TEXT,
  roots              TEXT    NOT NULL CHECK (json_valid(roots) AND json_type(roots) = 'array'),
  started_at         INTEGER NOT NULL,
  finished_at        INTEGER,
  approval_id        TEXT,
  scan_complete      INTEGER NOT NULL DEFAULT 0 CHECK (scan_complete IN (0, 1)),
  git_before         TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(git_before) AND json_type(git_before) = 'array'),
  instruction_before TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(instruction_before) AND json_type(instruction_before) = 'array')
) STRICT;
CREATE INDEX sandbox_commands_pending ON sandbox_commands(scan_complete) WHERE scan_complete = 0;

CREATE TABLE sandbox_instruction_files (
  command_id  TEXT NOT NULL REFERENCES sandbox_commands(id),
  path        TEXT NOT NULL,
  identity    TEXT,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (command_id, path)
) STRICT;
CREATE INDEX sandbox_instruction_path ON sandbox_instruction_files(path);
CREATE INDEX sandbox_instruction_identity ON sandbox_instruction_files(identity) WHERE identity IS NOT NULL;
`,
};
