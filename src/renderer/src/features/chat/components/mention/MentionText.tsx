import { Fragment } from 'react';
import { splitMentions } from '../../lib/mentions';
import { useChat } from '../chat-context';
import { ChatMention } from './ChatMention';

export interface MentionTextProps {
  text: string;
}

/** Plain text (previews, quotes) with every `@Agent` drawn as a read-only mention token. */
export function MentionText({ text }: MentionTextProps) {
  const { agents } = useChat();
  return (
    <>
      {splitMentions(text, agents).map((segment, index) =>
        segment.kind === 'mention' ? (
          <ChatMention key={index} agent={segment.target} />
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}
