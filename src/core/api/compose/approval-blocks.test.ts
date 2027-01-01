import { describe, expect, it } from 'vitest';
import { resolvedOf } from './approval-blocks';

/** The projected decision block closes with the approval's real resolution (renderer fixer #7). */

const row = (over: Partial<Parameters<typeof resolvedOf>[0]> = {}) => ({
  id: 'apr_1',
  kind: 'tool',
  run_id: 'run_1',
  session_id: 'ses_1',
  details: '[]',
  options: '["allow-once","deny"]',
  state: 'cancelled',
  expires_at: null,
  answer: null,
  resolution_reason: null,
  ...over,
});

describe('resolvedOf', () => {
  it('is the answer when there is one, else the closing reason, else the state', () => {
    expect(resolvedOf(row({ state: 'pending' }))).toBeUndefined();
    expect(
      resolvedOf(row({ state: 'answered', answer: 'deny', resolution_reason: 'answered' })),
    ).toBe('deny');
    for (const reason of ['superseded', 'run_stopped', 'kill_switch', 'agent_deleted'])
      expect(resolvedOf(row({ resolution_reason: reason }))).toBe(reason);
    expect(resolvedOf(row({ state: 'expired', resolution_reason: 'expired' }))).toBe('expired');
    expect(resolvedOf(row())).toBe('cancelled');
  });
});
