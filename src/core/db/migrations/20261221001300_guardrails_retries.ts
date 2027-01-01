import type { Migration } from './types';

/** L09 §5.8.2. Boot can require another decision without recovering a permission. */
export const guardrailsRetries: Migration = {
  id: '20261221001300_guardrails_retries',
  sql: `
CREATE TABLE approval_retry_waits (
  run_id TEXT NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE
) STRICT;
`,
};
