import { Fragment, useMemo } from 'react';
import { splitMentions } from '../../lib/mentions';
import { useChat } from '../chat-context';
import { ChatMention } from './ChatMention';

export interface MentionTextProps {
  text: string;
}

/** Plain text (previews, quotes) with everything that `@` names drawn as a read-only mention token. */
export function MentionText({ text }: MentionTextProps) {
  const { agents, references } = useChat();
  const targets = useMemo(() => [...agents, ...references], [agents, references]);
  return (
    <>
      {splitMentions(text, targets).map((segment, index) =>
        segment.kind === 'mention' ? (
          <ChatMention key={index} target={segment.target} />
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}
