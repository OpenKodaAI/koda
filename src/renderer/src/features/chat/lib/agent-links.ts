import type { Conversation } from '@/domain';

/** The direct chat with one agent, if the workspace has one. */
export function directChatOf(
  agentId: string,
  conversations: Pick<Conversation, 'id' | 'kind' | 'agentIds'>[],
): string | undefined {
  return conversations.find(
    (c) => c.kind === 'dm' && c.agentIds.length === 1 && c.agentIds[0] === agentId,
  )?.id;
}

/**
 * Where clicking an agent's avatar or name goes: its direct chat, or its page when there is no
 * direct chat yet. Undefined inside that agent's own direct chat (nothing to open).
 */
export function agentHref(
  agentId: string,
  current: Pick<Conversation, 'id' | 'kind' | 'agentIds'>,
  conversations: Pick<Conversation, 'id' | 'kind' | 'agentIds'>[],
): string | undefined {
  const dm = directChatOf(agentId, conversations);
  if (dm === current.id) return undefined;
  if (current.kind === 'dm' && current.agentIds[0] === agentId && !dm) return undefined;
  return dm ? `/chat/${dm}` : `/agents/${agentId}`;
}
