import { AgentMention, type AvatarAgent } from '@/design-system/mascots';
import type { ChatReference } from '../model';
import { ReferenceIcon } from './ReferenceIcon';

/**
 * Mascot size of a mention in chat. The composer draws its mascot over the `@`
 * (the text must stay character-for-character the textarea's), so chat mentions everywhere use
 * this size, a 2px gap and the regular weight: the composer and the transcript match.
 */
export const MENTION_AVATAR_PX = 14;

export interface ChatMentionProps {
  target: (AvatarAgent & { name: string; reference?: undefined }) | ChatReference;
}

/** A mention with chat's compact geometry (see `MENTION_AVATAR_PX`): an agent, or the logo and the
 * name of what else the text names. */
export function ChatMention({ target }: ChatMentionProps) {
  if (target.reference === undefined)
    return <AgentMention agent={target} size={MENTION_AVATAR_PX} className="gap-0.5 font-normal" />;
  return (
    <span className="inline-flex items-baseline gap-0.5 align-baseline text-info">
      <ReferenceIcon reference={target} size={MENTION_AVATAR_PX} className="self-center" />
      <span>{target.label ?? target.name}</span>
    </span>
  );
}
