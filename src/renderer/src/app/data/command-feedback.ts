import type { MessageRef } from '@/domain';
import { toast } from '@/design-system/primitives';
import type { CommandFeedback } from '@/services';
import { translateMessage, translateReason } from '@/shared/i18n/translate-message';

/** Reused toast id: a burst of conflicts shows one "Changed elsewhere" notice. */
export const CHANGED_ELSEWHERE_TOAST = 'data-layer.changed-elsewhere';

/**
 * The toast store (L30 §5.9 row 2) as the data layer's command sink (§5.4 rule 5): a failed
 * command shows one toast with its translated message; an edit conflict shows the "Changed
 * elsewhere" notice.
 */
export const toastFeedback: CommandFeedback = {
  toast: (message: MessageRef) => {
    const description = translateReason(message);
    toast({
      title: translateMessage(message),
      tone: 'danger',
      ...(description ? { description } : {}),
    });
  },
  notice: (message: MessageRef) => {
    toast({ id: CHANGED_ELSEWHERE_TOAST, title: translateMessage(message), tone: 'warning' });
  },
};
