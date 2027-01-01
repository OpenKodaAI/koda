import { coreEntityId, useQuery, type OutputOf } from '@/services';
import { useChat } from '../chat-context';

export function useConversationContext() {
  const { conversation } = useChat();
  const conversationId = coreEntityId('cnv', conversation.id) as `cnv_${string}`;
  return useQuery('context.usage', { conversationId });
}

export function hasUsage(usage: OutputOf<'context.usage'>) {
  return usage.usedTokens !== null && usage.limitTokens > 0 && usage.source !== 'unknown';
}
