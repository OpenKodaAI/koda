import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { rememberApprovals, resetApprovalFacts } from '@/shared/lib/approval-facts';
import {
  answerEntry,
  dropHeldAnswer,
  flushHeldAnswers,
  resetAnswers,
  undoHeldAnswer,
  UNDO_WINDOW_MS,
} from '@/shared/lib/deferred-answers';
import { resetInboxStore, useInboxStore } from '../store';
import { answer, commandOf, routeOf, tomorrowMorning } from './commands';
import type { DecisionOption, InboxEntry } from './inbox-view';
import { entry } from './test-entry';

const decision = (approvalId: `apr_${string}`, options: DecisionOption[]) =>
  entry({ kind: 'decision', waiting: true, approvalId, decision: { approvalId, options } });
/** A pending request of the demo, and one that the Core does not know. */
const known = fixtureId('apr', 'in-4');
const unknown = fixtureId('apr', 'unknown');

let harness: Harness;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  resetInboxStore();
  resetAnswers();
  resetApprovalFacts();
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});
const answers = () => harness.callsTo('approvals.answer').map((call) => call.input);

describe('answering a decision (L09 §5.8, L06 §5.11.1)', () => {
  it('holds the chosen option for the undo window, then sends exactly that option', async () => {
    const item = decision(known, ['allow-once', 'always-allow', 'deny']);
    answer(item, 'deny');
    expect(useInboxStore.getState().selectedId).toBe(item.id);
    await vi.advanceTimersByTimeAsync(100);
    expect(answers()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(answers()).toEqual([expect.objectContaining({ approvalId: known, answer: 'deny' })]);
    expect(answerEntry(known)?.phase).toBe('sent');
  });

  it('Undo inside the window sends nothing', async () => {
    answer(decision(known, ['allow-once', 'deny']), 'deny');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(undoHeldAnswer(known)).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(answers()).toHaveLength(0);
    expect(answerEntry(known)).toBeUndefined();
  });

  it('puts the decision back when the Core refuses the answer', async () => {
    answer(decision(unknown, ['allow-once', 'deny']), 'deny');
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 100);
    expect(answers()).toHaveLength(1);
    expect(answerEntry(unknown)).toBeUndefined();
  });

  it('puts the decision back when another screen reports that it closed', () => {
    answer(decision(known, ['deny']), 'deny');
    expect(dropHeldAnswer(known)).toBe(true);
    expect(answerEntry(known)).toBeUndefined();
  });

  it('goes at once when the person leaves', async () => {
    answer(decision(known, ['allow-once', 'deny']), 'allow-once');
    await flushHeldAnswers();
    expect(answers()).toHaveLength(1);
  });

  it('is held no longer than the request lives, also when its details arrive after the click', async () => {
    const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
    answer(decision(known, ['extend', 'stop']), 'extend');
    rememberApprovals([{ id: known, expiresAt: soon(2_500), options: ['extend', 'stop'] }]);
    await vi.advanceTimersByTimeAsync(50);
    expect(answers().at(-1)).toMatchObject({ answer: 'extend' });
    rememberApprovals([{ id: unknown, expiresAt: soon(2_000), options: ['deny'] }]);
    answer(decision(unknown, ['deny']), 'deny');
    await vi.advanceTimersByTimeAsync(50);
    expect(answers()).toHaveLength(2);
  });

  it('answers only an open decision, with an option that it offers', () => {
    answer(decision(known, ['deny']), 'allow-once');
    answer(decision(known, []), 'deny');
    const over = decision(known, ['deny']);
    answer(
      { ...over, decision: { approvalId: known, options: ['deny'], resolvedOptionId: 'deny' } },
      'deny',
    );
    expect(answerEntry(known)).toBeUndefined();
  });
});

describe('the actions of an item (L25 §5.2.1)', () => {
  const ids = {
    approvalId: known,
    messageId: fixtureId('msg', 'm'),
    runId: fixtureId('run', 'r'),
    taskId: fixtureId('tsk', 'task-3'),
  } as const;
  it.each([
    ['approval-expired', 'retry', 'approvals.retry', { approvalId: ids.approvalId }],
    [
      'approval-expired',
      'continue-without',
      'approvals.continueWithout',
      { approvalId: ids.approvalId },
    ],
    ['approval-expired', 'stop', 'runs.stop', { runId: ids.runId }],
    ['budget', 'stop', 'runs.stop', { runId: ids.runId }],
    ['run-failed', 'retry', 'runs.retry', { runId: ids.runId }],
    ['interrupted', 'resume', 'runs.resume', { runId: ids.runId }],
    ['held', 'retry', 'runs.resume', { runId: ids.runId }],
    ['task-push', 'send-all', 'tasks.resolvePush', { id: ids.taskId, action: 'push' }],
    ['task-push', 'discard-all', 'tasks.resolvePush', { id: ids.taskId, action: 'discard' }],
  ] as const)('%s: %s calls %s', async (variant, action, path, input) => {
    await commandOf(entry({ ...ids, variant }), action)?.();
    expect(harness.callsTo(path).at(-1)?.input).toMatchObject(input);
  });

  it.each([
    ['deferred-write', 'apply', 'apply'],
    ['deferred-write', 'discard', 'discard'],
    ['deferred-worker', 'run-now', 'apply'],
  ] as const)('L25 AC 34: %s: %s answers the call of its host', async (variant, action, sent) => {
    const item = (await harness.core.client.inbox.list({ filter: 'needs-you' })).items.find(
      (row) => row.variant === variant,
    );
    const { deferred } = item ?? {};
    expect(await commandOf(entry({ variant, deferred }), action)?.()).toBe(true);
    expect(harness.callsTo('hosts.resolveDeferred').at(-1)?.input).toMatchObject({
      ...deferred,
      action: sent,
    });
    // It was settled, here or elsewhere: the words of the refusal come back, and nothing else.
    expect(await commandOf(entry({ variant, deferred }), action)?.()).toMatchObject({
      key: 'host.deferred_not_found',
    });
  });

  it('leaves out what it cannot run: an id that is missing', () => {
    const bare: InboxEntry = entry({ variant: 'run-failed' });
    expect(commandOf(bare, 'retry')).toBeUndefined();
    // A settled call has no ids, and a device that may not approve gets none.
    for (const action of ['apply', 'discard', 'run-now'] as const) {
      expect(commandOf(entry(ids), action)).toBeUndefined();
      expect(routeOf(entry(ids), action)).toBeUndefined();
    }
  });

  it('opens budgets in the reports, and everything else where the item goes', () => {
    expect(routeOf(entry(), 'open-budgets')).toBe('/reports');
    expect(routeOf(entry({ href: '/agents/nova?dialog=audience' }), 'review')).toBe(
      '/agents/nova?dialog=audience',
    );
  });

  it('snoozes until nine the next morning', () => {
    const until = new Date(tomorrowMorning(new Date(2026, 11, 31, 23, 30)));
    expect([until.getFullYear(), until.getMonth(), until.getDate(), until.getHours()]).toEqual([
      2027, 0, 1, 9,
    ]);
  });
});
