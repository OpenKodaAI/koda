import type { EventIntakeDeps, EventResource, ReceiverResource } from './ports';
import type { Interests } from './interest';
import { resourceKey, resourceOf } from './rows';
import type { States } from './states';
import type { Subscriptions } from './subscriptions';

/**
 * Registrations whose deliveries arrive at another computer (L18 §5.16). They follow what is wanted
 * by themselves, and nothing about them touches the one of this computer.
 */

const FAILED_WAIT = 60 * 60_000;
const keyOf = (receiver: string, resource: EventResource) => `${receiver} ${resourceKey(resource)}`;

export function createOtherReceivers(
  deps: Pick<EventIntakeDeps, 'receivers' | 'accounts' | 'clock'> & {
    interests: Interests;
    states: States;
    subscriptions: Pick<Subscriptions, 'open' | 'discard'>;
  },
) {
  const { interests, states, subscriptions, clock } = deps;
  const refused = new Map<string, number>();

  function wanted(): Map<string, ReceiverResource> {
    const all = new Map<string, ReceiverResource>();
    for (const one of deps.receivers?.wanted() ?? []) {
      const key = keyOf(one.receiver, one);
      const events = [...new Set([...(all.get(key)?.events ?? []), ...one.events])].sort();
      all.set(key, { ...one, events });
    }
    return all;
  }

  /** A hook that Koda cannot make by itself is not missed: that computer polls (§5.7). */
  function possible({ source, accountId }: EventResource): boolean {
    const definition = interests.sourceOf(source);
    const webhook = definition?.webhook;
    return (
      webhook?.recorded === true &&
      webhook.koda === true &&
      definition?.adapter?.registerHook !== undefined &&
      definition.needs?.(accountId) === undefined &&
      deps.accounts.get(accountId)?.status === 'connected'
    );
  }

  return {
    /** `call` keeps one call per key on its way and logs what fails. */
    follow(call: (key: string, work: () => Promise<unknown>) => void): void {
      const all = wanted();
      const rows = states.all().filter(({ receiver }) => receiver !== 'desktop');
      const known = new Set(rows.map((row) => keyOf(row.receiver, resourceOf(row))));
      for (const row of rows)
        if (!all.has(keyOf(row.receiver, resourceOf(row))))
          call(row.id, () => subscriptions.discard(row, 'system'));
      for (const [key, one] of all) {
        if (known.has(key) || !possible(one) || (refused.get(key) ?? 0) > clock.now()) continue;
        call(key, async () => {
          try {
            await subscriptions.open(one, one.receiver, 'koda', 'system');
            refused.delete(key);
          } catch (error) {
            refused.set(key, clock.now() + FAILED_WAIT);
            throw error;
          }
        });
      }
    },
  };
}

export type OtherReceivers = ReturnType<typeof createOtherReceivers>;
