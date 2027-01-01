import { describe, expect, it } from 'vitest';
import { INBOX_VARIANTS, type InboxVariant } from '@koda/contracts/entities/inbox';
import { actionsOf, type ActionFacts } from './actions';

/** The reason of the needs-you row while the item of each variant waits. */
const WAITING: Record<InboxVariant, string | null> = {
  'approval-expired': 'expired',
  budget: null,
  'run-failed': null,
  interrupted: 'interrupted',
  held: 'credentials',
  'external-runtime': null,
  'task-push': 'push',
  'deferred-write': 'deferred',
  'deferred-worker': 'deferred',
};

const ids = (facts: Partial<ActionFacts>) =>
  actionsOf({
    variant: null,
    title_key: 'inbox.run_failed',
    runtime: 'native',
    message_id: null,
    run_id: 'run_1',
    reason: null,
    last_answer: 1,
    ...facts,
  }).map(({ id }) => id);

describe('item actions', () => {
  it('L25 AC 28: an expired approval offers Retry on the native runtime only', () => {
    const expired = { variant: 'approval-expired', reason: 'expired' };
    expect(ids(expired)).toEqual(['retry', 'continue-without', 'stop']);
    for (const runtime of ['claude-cli', 'codex', 'copilot', 'acp', null])
      expect(ids({ ...expired, runtime })).toEqual(['continue-without', 'stop']);
  });

  it('L25 §5.2.1: every variant offers what its table row says', () => {
    expect(
      Object.fromEntries(
        INBOX_VARIANTS.map((variant) => [variant, ids({ variant, reason: WAITING[variant] })]),
      ),
    ).toEqual({
      'approval-expired': ['retry', 'continue-without', 'stop'],
      budget: ['open-budgets', 'stop'],
      'run-failed': ['open'],
      interrupted: ['resume', 'stop'],
      held: ['open', 'stop'],
      'external-runtime': ['review', 'open'],
      'task-push': ['send-all', 'discard-all', 'open'],
      'deferred-write': ['apply', 'discard', 'open'],
      'deferred-worker': ['run-now', 'discard'],
    });
    expect(ids({ variant: 'run-failed', message_id: 'msg_1' })).toEqual(['retry', 'open']);
    expect(
      ids({ variant: 'held', title_key: 'inbox.run_held.usage-limit', reason: 'usage' }),
    ).toEqual(['retry', 'open', 'stop']);
    expect(ids({ variant: 'budget', run_id: null })).toEqual(['open-budgets']);
    expect(ids({})).toEqual(['open']);
  });

  it('a settled question only opens', () => {
    for (const variant of ['approval-expired', 'interrupted', 'held', 'task-push'])
      expect(ids({ variant })).toEqual(['open']);
  });

  it('a question that became another one only opens', () => {
    expect(ids({ variant: 'approval-expired', reason: 'approval' })).toEqual(['open']);
    expect(ids({ variant: 'held', reason: 'input' })).toEqual(['open']);
    expect(ids({ variant: 'run-failed', message_id: 'msg_1', last_answer: 0 })).toEqual(['open']);
  });
});
