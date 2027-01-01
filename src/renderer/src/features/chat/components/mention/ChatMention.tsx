import { AgentMention, type AvatarAgent } from '@/design-system/mascots';

/**
 * Mascot size of a mention in chat. The composer draws its mascot over the `@`
 * (the text must stay character-for-character the textarea's), so chat mentions everywhere use
 * this size, a 2px gap and the regular weight: the composer and the transcript match.
 */
export const MENTION_AVATAR_PX = 14;

export interface ChatMentionProps {
  agent: AvatarAgent;
}

/** `AgentMention` with chat's compact geometry (see `MENTION_AVATAR_PX`). */
export function ChatMention({ agent }: ChatMentionProps) {
  return <AgentMention agent={agent} size={MENTION_AVATAR_PX} className="gap-0.5 font-normal" />;
}
