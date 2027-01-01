import type { Migration } from './types';

/**
 * Browser profiles and the sessions of computer use (L23 §2.1, §2.2).
 *
 * The folder of a profile is `browser-profiles/<id>` on its machine, so no path is stored and a
 * restored row cannot point elsewhere (R4492). `host_id` has no table yet: hosts arrive in M10.
 * The Core creates the shared profile when it starts, because a migration makes no id.
 *
 * A session is one use of a browser or of the screen by one run. Its actions are in the session
 * log. `grants` holds what the person allowed for this session, as `[{ class, domain? }]` (R4448).
 *
 * `approvals.session_grant` is 1 when the answer was "Allow for this session" (R4585). `answer` then
 * says `allow-once`: its CHECK is published, and a rebuild of the table would touch every child of it.
 */
export const computerInit: Migration = {
  id: '20261230000000_computer_init',
  sql: `
CREATE TABLE browser_profiles (
  id           TEXT    NOT NULL PRIMARY KEY,
  kind         TEXT    NOT NULL CHECK (kind IN ('shared', 'agent', 'named')),
  name         TEXT    CHECK (name IS NULL OR length(name) BETWEEN 1 AND 60),
  name_key     TEXT,
  agent_id     TEXT    REFERENCES agents (id) ON DELETE CASCADE,
  host_id      TEXT,
  engine       TEXT    NOT NULL DEFAULT 'playwright-chromium'
                       CHECK (engine IN ('playwright-chromium', 'chrome', 'msedge')),
  size_bytes   INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  CHECK ((kind = 'named') = (name IS NOT NULL)),
  CHECK ((name IS NULL) = (name_key IS NULL)),
  CHECK ((kind = 'agent') = (agent_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX browser_profiles_agent ON browser_profiles (agent_id, ifnull(host_id, ''))
  WHERE kind = 'agent';
CREATE UNIQUE INDEX browser_profiles_shared ON browser_profiles (ifnull(host_id, ''))
  WHERE kind = 'shared';
CREATE UNIQUE INDEX browser_profiles_name ON browser_profiles (name_key, ifnull(host_id, ''))
  WHERE kind = 'named';

CREATE TABLE computer_sessions (
  id               TEXT    NOT NULL PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('browser', 'desktop')),
  run_id           TEXT    NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  session_id       TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  agent_id         TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  profile_id       TEXT    REFERENCES browser_profiles (id) ON DELETE SET NULL,
  display_id       TEXT,
  host_id          TEXT,
  driver           TEXT    NOT NULL CHECK (driver IN (
                     'native:anthropic', 'native:openai', 'native:google', 'generic',
                     'playwright')),
  input_backend    TEXT    CHECK (input_backend IS NULL OR input_backend IN (
                     'robotjs', 'wayland-portal', 'uinput', 'koda-desk')),
  state            TEXT    NOT NULL DEFAULT 'starting' CHECK (state IN (
                     'starting', 'active', 'awaiting_approval', 'taken_over', 'paused', 'ended')),
  pause_cause      TEXT    CHECK (pause_cause IS NULL OR
                     pause_cause IN ('user_input', 'display_changed')),
  takeover         TEXT    CHECK (takeover IS NULL OR json_valid(takeover)),
  end_reason       TEXT    CHECK (end_reason IS NULL OR end_reason IN (
                     'completed', 'stopped_by_user', 'hotkey', 'user_input', 'timeout',
                     'action_limit', 'failed', 'run_ended')),
  ask_every_action INTEGER NOT NULL DEFAULT 0 CHECK (ask_every_action IN (0, 1)),
  grants           TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(grants) = 'array'),
  action_count     INTEGER NOT NULL DEFAULT 0 CHECK (action_count >= 0),
  frame_count      INTEGER NOT NULL DEFAULT 0 CHECK (frame_count >= 0),
  frame_bytes      INTEGER NOT NULL DEFAULT 0 CHECK (frame_bytes >= 0),
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  CHECK ((driver = 'playwright') = (kind = 'browser')),
  CHECK (kind = 'desktop' OR (display_id IS NULL AND input_backend IS NULL)),
  CHECK (kind = 'browser' OR profile_id IS NULL),
  CHECK ((state = 'paused') = (pause_cause IS NOT NULL)),
  CHECK ((state = 'taken_over') = (takeover IS NOT NULL)),
  CHECK ((state = 'ended') = (end_reason IS NOT NULL)),
  CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
  CHECK (ask_every_action = 0 OR grants = '[]')
) STRICT;
CREATE INDEX computer_sessions_run ON computer_sessions (run_id);
CREATE INDEX computer_sessions_session ON computer_sessions (session_id, started_at);
CREATE INDEX computer_sessions_agent ON computer_sessions (agent_id);
CREATE INDEX computer_sessions_profile ON computer_sessions (profile_id)
  WHERE profile_id IS NOT NULL;
CREATE INDEX computer_sessions_started ON computer_sessions (started_at);
CREATE INDEX computer_sessions_live ON computer_sessions (state) WHERE state <> 'ended';
-- One run at a time has the screen of a machine (L23 §5.7).
CREATE UNIQUE INDEX computer_sessions_desktop ON computer_sessions (ifnull(host_id, ''))
  WHERE kind = 'desktop' AND state <> 'ended';

ALTER TABLE approvals ADD COLUMN session_grant INTEGER NOT NULL DEFAULT 0
  CHECK (session_grant = 0 OR (session_grant = 1 AND answer IS 'allow-once'));
`,
};
