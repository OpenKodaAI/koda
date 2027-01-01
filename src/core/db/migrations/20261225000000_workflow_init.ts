import type { Migration } from './types';

/**
 * The team's board (L17 §2.4): states, labels and the rules that move a task by itself. The seven
 * built-in states keep their kind as id, so old `::status:<kind>` codes still resolve. One partial
 * index keeps the single `needs-you` state.
 */
export const workflowInit: Migration = {
  id: '20261225000000_workflow_init',
  sql: `
CREATE TABLE workflow_states (
  id          TEXT    NOT NULL PRIMARY KEY,
  name        TEXT    CHECK (name IS NULL OR length(name) BETWEEN 1 AND 40),
  category    TEXT    NOT NULL CHECK (category IN (
    'backlog', 'needs-you', 'planned', 'in-progress', 'in-review', 'done', 'cancelled')),
  hue         INTEGER CHECK (hue IS NULL OR hue BETWEEN 0 AND 359),
  description TEXT    CHECK (description IS NULL OR length(description) <= 200),
  position    INTEGER NOT NULL CHECK (position >= 0),
  built_in    INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1))
) STRICT;
CREATE INDEX workflow_states_order ON workflow_states (category, position);
CREATE UNIQUE INDEX workflow_states_needs_you ON workflow_states (category)
  WHERE category = 'needs-you';

CREATE TABLE workflow_labels (
  id          TEXT    NOT NULL PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 40),
  hue         INTEGER NOT NULL CHECK (hue BETWEEN 0 AND 359),
  description TEXT    CHECK (description IS NULL OR length(description) <= 200),
  group_name  TEXT    CHECK (group_name IS NULL OR length(group_name) BETWEEN 1 AND 40)
) STRICT;

CREATE TABLE workflow_rules (
  trigger  TEXT NOT NULL PRIMARY KEY CHECK (trigger IN (
    'agent-started', 'agent-question', 'agent-finished', 'agent-failed', 'branch-created', 'pr-draft',
    'pr-opened', 'review-requested', 'changes-requested', 'pr-approved', 'checks-failed', 'pr-merged',
    'pr-closed')),
  state_id TEXT REFERENCES workflow_states (id) ON DELETE SET NULL
) STRICT;
CREATE INDEX workflow_rules_state ON workflow_rules (state_id);

INSERT INTO workflow_states (id, category, hue, position, built_in) VALUES
  ('backlog', 'backlog', NULL, 0, 1),
  ('needs-you', 'needs-you', 75, 0, 1),
  ('planned', 'planned', NULL, 0, 1),
  ('in-progress', 'in-progress', 85, 0, 1),
  ('in-review', 'in-review', 245, 0, 1),
  ('done', 'done', 155, 0, 1),
  ('cancelled', 'cancelled', NULL, 0, 1);

INSERT INTO workflow_rules (trigger, state_id) VALUES
  ('agent-started', 'in-progress'),
  ('agent-question', 'needs-you'),
  ('agent-finished', 'in-review'),
  ('agent-failed', 'needs-you'),
  ('branch-created', 'in-progress'),
  ('pr-draft', NULL),
  ('pr-opened', 'in-review'),
  ('review-requested', 'in-review'),
  ('changes-requested', 'in-progress'),
  ('pr-approved', NULL),
  ('checks-failed', NULL),
  ('pr-merged', 'done'),
  ('pr-closed', 'cancelled');
`,
};
