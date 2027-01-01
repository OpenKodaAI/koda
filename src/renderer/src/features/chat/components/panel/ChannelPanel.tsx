import { ConversationFiles } from '@/features/agents';
import { useChat } from '../chat-context';
import { ChannelMembers } from './ChannelMembers';
import { SharedFiles } from './SharedFiles';

/** Channel side panel: what the agents made here, who is here and what has been shared. */
export function ChannelPanel() {
  const { conversation } = useChat();
  return (
    <div className="flex flex-col gap-7 p-4">
      <ConversationFiles conversationId={conversation.id} />
      <ChannelMembers />
      <SharedFiles hideWhenEmpty />
    </div>
  );
}
