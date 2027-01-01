import type { Conversation } from '@/domain';
import { hostState, useHostName, useHosts } from '@/features/hosts';
import { coreEntityId, useQuery } from '@/services';

/**
 * How far the copy of a conversation on a host is (L24b §9): nothing to say (`live`), on its way
 * (`behind`), as old as the last connection (`away`), or cut from the host for good (`detached`,
 * and `removed` when Koda has no such host any more).
 */
export type HostPhase = 'live' | 'behind' | 'away' | 'detached' | 'removed';

export interface HostLinkInfo {
  hostId: string;
  name: string;
  phase: HostPhase;
  /** Why the host does not answer, when the connection knows it. */
  error?: { key: string };
  /** Its own kill switch is on: nothing goes on there until a person releases it. */
  killSwitchOn?: boolean;
  /** The host on the way that the reason is about. */
  via?: string;
}

/** The host whose copy the conversation is. Undefined for one that lives on this computer. */
export function useHostLink(conversation: Conversation): HostLinkInfo | undefined {
  // The page loads its conversation once, and the copy falls behind and catches up while it is open.
  const { data: mirror } = useQuery(
    'conversations.get',
    { id: coreEntityId('cnv', conversation.id) as `cnv_${string}` },
    { select: (row) => row.conversation.mirror },
  );
  const nameOf = useHostName();
  const { all } = useHosts();
  if (!mirror || !all) return undefined;
  const host = all.find(({ id }) => id === mirror.hostId);
  const info = {
    ...{ hostId: mirror.hostId, name: nameOf(mirror.hostId) },
    ...(host?.killSwitchOn ? { killSwitchOn: true } : {}),
  };
  if (mirror.syncState === 'detached')
    return { ...info, phase: host && !host.archivedAt ? 'detached' : 'removed' };
  if (mirror.syncState === 'live' || !host) return { ...info, phase: 'live' };
  // The copy catches up only while the Koda of the host answers.
  if (hostState(host) === 'online' && !host.error) return { ...info, phase: 'behind' };
  return {
    ...info,
    phase: 'away',
    ...(host.error ? { error: host.error } : {}),
    ...(host.via ? { via: nameOf(host.via) } : {}),
  };
}
