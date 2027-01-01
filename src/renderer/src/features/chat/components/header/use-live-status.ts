import { useTranslation } from 'react-i18next';
import type { AgentMood } from '@/domain';
import { isBusyMood, resolveAgentLive, useAgentLiveStore } from '@/shared/agents';
import { useChatStore } from '../model';
import { useChat } from '../chat-context';

/**
 * The agent's mood and status line, from the live store (`@/shared/agents`): the replying agent
 * while a reply runs here, otherwise the lead, wherever its live state comes from.
 */
export function useLiveStatus(): { mood: AgentMood; line?: string; live: boolean } {
  const { t } = useTranslation('chat');
  const { conversation, lead, agentById } = useChat();
  const chat = useChatStore((state) => state.chats[conversation.id]);
  const phase = chat?.phase ?? 'idle';
  const active = (phase === 'idle' ? undefined : agentById(chat?.activeAgentId)) ?? lead;
  const entry = useAgentLiveStore((state) => (active ? state.live[active.id] : undefined));
  if (!active) return { mood: 'idle', live: false };
  const { mood, activity } = resolveAgentLive(active, entry);
  const run = chat?.run?.state;
  if (run === 'paused' || run === 'held' || run === 'interrupted')
    return { mood, line: t(`status.${run}`), live: false };
  if (chat?.listening) return { mood, line: t('status.listening'), live: true };
  if (phase === 'thinking')
    return { mood, line: t('status.thinking', { name: active.name }), live: true };
  if (phase === 'working') return { mood, line: activity ?? t('status.working'), live: true };
  if (phase === 'streaming')
    return { mood, line: t('status.replying', { name: active.name }), live: true };
  return { mood, line: activity, live: isBusyMood(mood) };
}
