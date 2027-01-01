import type { Migration } from './types';

/**
 * L08 §2.2 `tool_call_sealed_args`: the exact validated arguments of a call whose stored
 * `args_json` is redacted or truncated, sealed under the vault's data key and bound to the step
 * (L08 §5.6 "Replay"; adv-m3 round 2 tools N7), so `run_again` and Retry run the call the user
 * approved, never its redacted copy. Deleted when the call concludes or its run ends.
 */
export const toolsSealedArgs: Migration = {
  id: '20261221001100_tools_sealed_args',
  sql: `
CREATE TABLE tool_call_sealed_args (
  step_id    TEXT    NOT NULL PRIMARY KEY REFERENCES tool_calls (step_id) ON DELETE CASCADE,
  key_id     TEXT    NOT NULL,
  sealed     BLOB    NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`,
};
