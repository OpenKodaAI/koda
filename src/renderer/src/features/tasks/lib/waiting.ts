import type { TFunction } from 'i18next';
import type { Task } from '@/domain';

/**
 * Why a task waits for the person: the words of its agent, except for the one value that the Core
 * sets itself. Agents started each other too often, and the next run is not made (L17 §5.13).
 */
export function waitingText(
  task: Pick<Task, 'waitingReason'>,
  t: TFunction<'tasks'>,
): string | undefined {
  return task.waitingReason === 'chain_limit' ? t('waiting.chainLimit') : task.waitingReason;
}
