import { isPondering, messageMood, useChatStore, type MessageGroupItem } from '../model';
import { useChat } from '../chat-context';
import { AgentMessage } from './AgentMessage';
import { SystemMessage } from './SystemMessage';
import { UserMessage } from './UserMessage';

export interface MessageGroupProps {
  item: MessageGroupItem;
  streamingId?: string;
}

/**
 * Messages from one author in a row; only the first shows the avatar and name. The avatar's mood
 * follows the group's latest message (speaking, working, waiting on you…).
 */
export function MessageGroup({ item, streamingId }: MessageGroupProps) {
  const { agentById, conversation } = useChat();
  const phase = useChatStore((state) => state.chats[conversation.id]?.phase ?? 'idle');
  const { author, messages } = item;

  if (author.kind === 'user') {
    return (
      <div className="flex flex-col items-end gap-0.5">
        {messages.map((message) => (
          <UserMessage key={message.id} message={message} />
        ))}
      </div>
    );
  }
  if (author.kind === 'system') {
    return (
      <div className="flex flex-col gap-1">
        {messages.map((message) => (
          <SystemMessage key={message.id} message={message} />
        ))}
      </div>
    );
  }
  const agent = agentById(author.agentId);
  const last = messages.at(-1);
  const mood = last ? messageMood(last, last.id === streamingId, phase) : 'idle';
  return (
    <div className="flex flex-col">
      {messages.map((message, index) => (
        <AgentMessage
          key={message.id}
          message={message}
          agent={agent}
          showHeader={index === 0}
          mood={mood}
          streaming={message.id === streamingId}
          pondering={isPondering(message, message.id === streamingId, phase)}
        />
      ))}
    </div>
  );
}
