import type { EventPath, EventTrigger } from '../automations';
import { KODA_SOURCE } from './catalog';
import type { Interests } from './interest';
import type { EventIntakeDeps, EventResource } from './ports';

/** Which of the paths of L18 §5.7.1 brings the events of one trigger now, and how soon. */
export function createPaths({
  accounts,
  interests,
  delivered,
  pollSeconds,
}: Pick<EventIntakeDeps, 'accounts'> & {
  interests: Interests;
  /** A subscription of this receiver has proved that deliveries arrive. */
  delivered(resource: EventResource, receiver: string): boolean;
  pollSeconds(resource: EventResource): number;
}) {
  return (trigger: EventTrigger, receiver: string): EventPath | undefined => {
    if (trigger.source === KODA_SOURCE.source) return { active: 'stream' };
    const definition = interests.sourceOf(trigger.source);
    const targets = interests.targetsOf(trigger);
    const [first] = targets ?? [];
    if (!definition?.adapter || !targets || !first) return undefined;
    // What the catalogue shows as missing brings nothing either.
    if (accounts.get(first.accountId)?.status !== 'connected') return undefined;
    if (definition.needs?.(first.accountId) !== undefined) return undefined;
    if (definition.stream) return { active: 'stream' };
    const all = targets.every((resource) => delivered(resource, receiver));
    if (trigger.delivery !== 'poll' && all) return { active: 'webhook' };
    return { active: 'poll', pollSeconds: pollSeconds(first) };
  };
}
