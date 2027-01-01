import { AgentHomePanel, ConversationFiles } from '@/features/agents';
import { RightPanelContent } from '@/shared/layout';
import { useChat } from '../chat-context';
import { ConversationContextPanel } from '../context/ConversationContextPanel';
import { ChannelPanel } from './ChannelPanel';
import { SessionPanel } from './SessionPanel';
import { SharedFiles } from './SharedFiles';

/** Contextual side panel: the agent's Home for a dm, members + files for a channel, changes for a session. */
export function ChatRightPanel() {
  const { conversation, lead } = useChat();
  return (
    <RightPanelContent>
      {conversation.kind === 'dm' && lead ? (
        <AgentHomePanel
          agentId={lead.id}
          contextUsage={
            <ConversationContextPanel heading={false} variant="summary" className="px-2" />
          }
          madeHere={<ConversationFiles conversationId={conversation.id} />}
          sharedFiles={<SharedFiles hideWhenEmpty />}
        />
      ) : null}
      {conversation.kind === 'channel' ? <ChannelPanel /> : null}
      {conversation.kind === 'session' ? <SessionPanel /> : null}
    </RightPanelContent>
  );
}
