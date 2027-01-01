import type { AgentMood, Message } from '@/domain';
import type { ChatPhase } from '../store/chat-store';

/**
 * The mood an agent's avatar shows beside its latest message: speaking while text streams,
 * working while tools run, waiting while a decision or form is unanswered, error after a failed
 * step it reported, otherwise idle.
 */
export function messageMood(message: Message, streaming: boolean, phase: ChatPhase): AgentMood {
  if (streaming) return phase === 'working' || phase === 'thinking' ? 'working' : 'speaking';
  const blocks = message.blocks;
  if (blocks.some((block) => block.type === 'work' && block.status === 'running')) return 'working';
  if (
    blocks.some(
      (block) =>
        (block.type === 'decision' && !block.resolvedOptionId) ||
        (block.type === 'form' && !block.submitted),
    )
  )
    return 'waiting';
  if (blocks.some((block) => block.type === 'error')) return 'error';
  return 'idle';
}
