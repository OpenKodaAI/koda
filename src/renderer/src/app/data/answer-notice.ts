import { toast } from '@/design-system/primitives';
import { i18n } from '@/shared/i18n';
import { flushBeforeExit, setAnswerDropSink } from '@/shared/lib/deferred-answers';

/** Reused toast id: several answers dropped together show one notice. */
export const ANSWER_DROPPED_TOAST = 'answers.dropped';

/**
 * Tells the person when a held answer was forgotten because its request closed under it (it
 * expired, or another window answered): never silently (L06 §5.11.1). Installed at start-up.
 */
export function connectAnswerNotice(): void {
  window.koda?.onAnswerFlush?.(flushBeforeExit);
  setAnswerDropSink(() => {
    toast({
      id: ANSWER_DROPPED_TOAST,
      title: i18n.t('answers.dropped', { ns: 'common' }),
      tone: 'warning',
    });
  });
}
