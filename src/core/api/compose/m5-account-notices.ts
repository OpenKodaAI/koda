import { accountNotice, type InboxService } from '../../inbox';
import type { IntegrationAccountDeps } from '../../integrations';
import type { Kernel } from './types';

export function accountNotices(
  k: Kernel,
  inbox: () => InboxService,
): IntegrationAccountDeps['notify'] {
  return (tx, input) => {
    if (input.reason === 'revoke_failed') {
      const { integrationId, revokeUrl } = input;
      inbox().add(
        {
          kind: 'failed',
          href: '/integrations?integration=' + encodeURIComponent(integrationId),
          titleKey: 'inbox.revoke_failed',
          titleParams: { integration: integrationId },
          ...(revokeUrl
            ? { bodyKey: 'inbox.revocation_guide', bodyParams: { url: revokeUrl } }
            : { bodyKey: 'integrations.revoke_manually' }),
          eventSeq: 0,
          at: k.clock.now(),
        },
        tx,
      );
      return;
    }
    // Failure events are durable, but an expiring token is still connected.
    if (input.reason !== 'token_expiring') return;
    const link = accountNotice(tx, input, 'connected', input.reason);
    if (link)
      inbox().add(
        {
          ...link,
          kind: 'notice',
          titleKey: 'inbox.token_expiring',
          coalesceKey: 'token-expiring:' + input.accountId,
          eventSeq: 0,
          at: k.clock.now(),
        },
        tx,
      );
  };
}
