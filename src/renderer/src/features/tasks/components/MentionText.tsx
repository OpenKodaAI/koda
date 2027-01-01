import type { Agent } from '@/domain';
import { splitMentions } from '../lib/mentions';
import { MentionChip } from './MentionChip';

export interface MentionTextProps {
  text: string;
  agents: Agent[];
}

/** Plain text with `@Name` mentions of known agents drawn as quiet links to their chat. */
export function MentionText({ text, agents }: MentionTextProps) {
  return (
    <>
      {splitMentions(text, agents).map((segment, index) =>
        segment.kind === 'mention' ? (
          <MentionChip key={index} agentId={segment.id}>
            {segment.text}
          </MentionChip>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}
