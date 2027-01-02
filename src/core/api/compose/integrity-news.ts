import { INTEGRITY_KEY, type InboxService } from '../../inbox';
import type { IntegrityFacade } from '../../secrets';
import type { Kernel } from './types';

/**
 * The item `inbox.integrity_failed` ends with the review that it asks for (L25 §5.2). No event says
 * that somebody reviewed, so the command does, and the boot for a review that an earlier Koda did
 * not tell the inbox about.
 */
export function integrityNews(
  k: Pick<Kernel, 'db'>,
  deps: {
    integrity: IntegrityFacade;
    view(): { reviewPending: boolean; resets: readonly unknown[] };
    inbox: Pick<InboxService, 'resolve'>;
  },
): { facade: IntegrityFacade; follow(): void } {
  function follow(): void {
    const { reviewPending, resets } = deps.view();
    if (!reviewPending && resets.length === 0)
      k.db.write((tx) => deps.inbox.resolve({ coalesceKey: INTEGRITY_KEY }, 'closed', tx));
  }
  return {
    follow,
    facade: {
      async reviewIntegrity(input, principal) {
        const state = await deps.integrity.reviewIntegrity(input, principal);
        follow();
        return state;
      },
    },
  };
}
