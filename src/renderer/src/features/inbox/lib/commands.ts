import { toast } from '@/design-system/primitives';
import { errorMessage, ruleNotice, runCommand, type CoreInboxItem } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { approvalFacts } from '@/shared/lib/approval-facts';
import { answerEntry, holdAnswer, isUnloading } from '@/shared/lib/deferred-answers';
import { currentDates } from '@/shared/preferences';
import { useInboxStore } from '../store';
import type { DecisionOption, InboxAction, InboxEntry } from './inbox-view';

/** What the Core said when it refused, for the place that shows it. */
export type Refusal = NonNullable<ReturnType<typeof errorMessage>>;

/** The data layer tells the person why a command failed, so a caller only needs to know that. */
const settle = (sent: Promise<unknown>): Promise<boolean> =>
  sent.then(
    () => true,
    () => false,
  );

export const setRead = (id: CoreInboxItem['id'], read: boolean) =>
  settle(runCommand('inbox.markRead', { ids: [id], read }));

/** Marks what the filter shows as read, and folds the read items away once the Core did it. */
export async function markAllRead(): Promise<void> {
  const { filter } = useInboxStore.getState();
  if (await settle(runCommand('inbox.markAllRead', { filter })))
    useInboxStore.getState().setShowRead(false);
}

/** Takes the read items of the filter out of the inbox (L25 §3.2). */
export const clearEarlier = () =>
  settle(runCommand('inbox.clear', { filter: useInboxStore.getState().filter }));

/** 9:00 of the next day in the zone of the person. */
export function tomorrowMorning(now: Date = new Date(), dates = currentDates()): string {
  const today = Date.parse(dates.dayKey(now) ?? '');
  const tomorrow = new Date(today + 86_400_000).toISOString().slice(0, 10);
  return dates.momentOf(tomorrow, '09:00').toISOString();
}

/** Snoozes until tomorrow morning. The answer is the time the Core chose: a request can end first. */
export function snooze(id: CoreInboxItem['id']): Promise<string | undefined> {
  return runCommand('inbox.snooze', { id, until: tomorrowMorning() }).then(
    ({ until }) => until,
    () => undefined,
  );
}

export const unsnooze = (id: CoreInboxItem['id']) => settle(runCommand('inbox.unsnooze', { id }));

/**
 * Answers a decision. The first answer wins in the Core, so it waits for the undo window and goes
 * when that closes, or when the person leaves (L06 §5.11.1). The chat holds it under the same key.
 */
export function answer(item: InboxEntry, optionId: DecisionOption, clickAt?: number): void {
  const { decision } = item;
  if (!decision || decision.resolvedOptionId || !decision.options.includes(optionId)) return;
  const { approvalId } = decision;
  if (answerEntry(approvalId)) return;
  // The answered item leaves the list; the preview stays on it.
  useInboxStore.getState().select(item.id);
  holdAnswer(
    approvalId,
    { optionId },
    () =>
      settle(
        runCommand(
          'approvals.answer',
          { approvalId, answer: optionId, ...(clickAt === undefined ? {} : { clickAt }) },
          isUnloading() ? { immediate: true } : undefined,
        ).then((value) => {
          const notice = ruleNotice(value);
          if (notice) toast({ tone: 'warning', title: translateMessage(notice) });
        }),
      ),
    { expiresAt: approvalFacts(approvalId)?.expiresAt },
  );
}

/**
 * As `settle`, with the words of a refusal: the item stays, and says why (L25 §5.2.1). Nothing is said
 * about an error that is not of Koda.
 */
const attempt = (sent: Promise<unknown>): Promise<boolean | Refusal> =>
  sent.then(
    () => true,
    (error: unknown) => errorMessage(error) ?? false,
  );

/** The command of an action (L25 §5.2.1), or undefined for one that only opens a screen. */
export function commandOf(
  { variant, approvalId, runId, taskId, deferred }: InboxEntry,
  action: InboxAction['id'],
): (() => Promise<boolean | Refusal>) | undefined {
  switch (action) {
    case 'retry':
      if (variant === 'approval-expired')
        return approvalId && (() => settle(runCommand('approvals.retry', { approvalId })));
      // By run: `messageId` is what the person wrote, and only an answer can be retried (L06 §3).
      if (variant === 'run-failed')
        return runId && (() => settle(runCommand('runs.retry', { runId })));
      return runId && (() => settle(runCommand('runs.resume', { runId })));
    case 'continue-without':
      return approvalId && (() => settle(runCommand('approvals.continueWithout', { approvalId })));
    case 'resume':
      return runId && (() => settle(runCommand('runs.resume', { runId })));
    case 'stop':
      return runId && (() => settle(runCommand('runs.stop', { runId })));
    case 'send-all':
    case 'discard-all':
      return (
        taskId &&
        (() =>
          settle(
            runCommand('tasks.resolvePush', {
              id: taskId,
              action: action === 'send-all' ? 'push' : 'discard',
            }),
          ))
      );
    case 'apply':
    case 'run-now':
    case 'discard':
      return (
        deferred &&
        (() =>
          attempt(
            runCommand('hosts.resolveDeferred', {
              ...deferred,
              action: action === 'discard' ? 'discard' : 'apply',
            }),
          ))
      );
    default:
      return undefined;
  }
}

/** The screen an action opens, when it is not a command. */
export function routeOf(item: InboxEntry, action: InboxAction['id']): string | undefined {
  if (action === 'open-budgets') return '/reports';
  return action === 'open' || action === 'review' ? item.href : undefined;
}
