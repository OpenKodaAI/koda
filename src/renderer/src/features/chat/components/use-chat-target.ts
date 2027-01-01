import type { RuntimeTarget } from '@/features/providers';
import { coreEntityId } from '@/services';
import { useChat } from './chat-context';
import { useChatStore } from './model';

export function useChatTarget(): RuntimeTarget | undefined {
  const { conversation, lead } = useChat();
  const sessionId = useChatStore((state) => state.chats[conversation.id]?.asOf?.sessionId);
  const agent = lead?.id ?? conversation.leadAgentId ?? conversation.agentIds[0];
  if (!agent) return;
  const agentId = coreEntityId('agt', agent) as RuntimeTarget['agentId'];
  return { agentId, ...(sessionId ? { sessionId } : {}) };
}
