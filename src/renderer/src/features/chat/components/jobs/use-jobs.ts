import { useMemo } from 'react';
import { coreEntityId, useQuery, type OutputOf } from '@/services';
import { useChatStore } from '../../store/chat-store';

type SessionId = OutputOf<'sessions.list'>[number]['id'];

/** The session that ended last. Its jobs still run: only an archived or deleted chat ends them. */
function lastClosed(rows: OutputOf<'sessions.list'>): SessionId | undefined {
  return rows
    .filter((row) => row.status === 'closed')
    .reduce<(typeof rows)[number] | undefined>(
      (last, row) => (!last || (row.closedAt ?? '') > (last.closedAt ?? '') ? row : last),
      undefined,
    )?.id;
}

/** Background jobs of a chat, newest first: those of its session, then what an earlier one left. */
export function useJobs(conversationId: string) {
  const active = useChatStore((state) => state.chats[conversationId]?.asOf?.sessionId);
  const { data: closed } = useQuery(
    'sessions.list',
    { conversationId: coreEntityId('cnv', conversationId) as `cnv_${string}` },
    { select: lastClosed },
  );
  const current = useQuery(
    'shellJobs.list',
    { sessionId: active as SessionId },
    { enabled: active !== undefined },
  );
  const earlier = useQuery(
    'shellJobs.list',
    { sessionId: closed as SessionId },
    { enabled: closed !== undefined },
  );
  const now = active ? current.data?.items : undefined;
  const before = closed && closed !== active ? earlier.data?.items : undefined;
  return useMemo(
    () => [...(now ?? []), ...(before ?? []).filter((job) => job.status === 'running')],
    [now, before],
  );
}
