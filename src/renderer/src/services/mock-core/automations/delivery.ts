import type { Automation } from '@koda/contracts/entities/automations';
import type { MockContext } from '../handlers/types';
import { accountsOf, KODA_SOURCE, sourceOf } from './catalog';
import type { StoredAutomation } from './state';

/** Which path brings the events of a row now, and how soon (L18 §3.1, R4290). */
export function deliveryOf(
  { state }: MockContext,
  { trigger }: StoredAutomation,
): Pick<Automation, 'eventDelivery'> {
  if (trigger.kind !== 'event') return {};
  const mode = trigger.delivery;
  const instant = (active: 'webhook' | 'stream') => ({
    eventDelivery: { mode, active, latencyKey: 'automations.latency.instant' },
  });
  const source = trigger.integrationId;
  if (source === KODA_SOURCE) return instant('stream');
  const known = accountsOf(state, source);
  const account = known.find(({ id, isDefault }) =>
    trigger.accountId === undefined ? isDefault : id === trigger.accountId,
  );
  const definition = sourceOf(source);
  // What the catalogue shows as missing brings nothing.
  if (account?.status !== 'connected' || !definition?.paths.poll) return {};
  if (definition.ownCredential && !account.apiCredentialSet) return {};
  const ids = trigger.scope?.ids ?? [];
  const verified = [...state.automations.subscriptions.values()].filter(
    (row) => row.accountId === account.id && row.state === 'verified',
  );
  const watched = verified.map(({ resource }) => resource.slice(resource.indexOf(':') + 1));
  if (mode !== 'poll' && ids.length > 0 && ids.every((id) => watched.includes(id)))
    return instant('webhook');
  return {
    eventDelivery: {
      mode,
      active: 'poll',
      latencyKey: 'automations.latency.poll',
      pollSeconds: Number(state.setting('automations.eventPollSeconds')),
    },
  };
}
