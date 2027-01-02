import { ConversationTaint } from './ConversationTaint';
import { useMemo } from 'react';
import type {
  Agent,
  Conversation,
  Provider,
  Repo,
  SlashCommand,
  SourceControlState,
} from '@/domain';
import { coreEntityId, ON_THIS_COMPUTER, toSlashCommandView, useQuery } from '@/services';
import { agentHref } from '../lib/agent-links';
import { linkMentions, mentionId } from '../lib/mentions';
import { useHostLink, type HostLinkInfo } from '../lib/use-host-link';
import { useReferences } from '../lib/use-references';
import { MentionsContext, type MentionsValue } from './blocks';
import { useChatStore } from '../store/chat-store';
import { ChatContext, type ChatContextValue } from './chat-context';
import { ChatSession } from './ChatSession';
import { ComposerDock } from './composer/ComposerDock';
import { ChatHeader } from './header/ChatHeader';
import { HostMirrorBanner } from './header/HostMirrorBanner';
import { ChatRightPanel } from './panel/ChatRightPanel';
import { Mention } from './transcript/Mention';
import { LinkedHistory } from './transcript/LinkedHistory';
import { WorkerConversation } from './WorkerConversation';
import { Transcript } from './transcript/Transcript';

const noCommands: SlashCommand[] = [];

export interface ChatViewProps {
  conversation: Conversation;
  agents: Agent[];
  providers: Provider[];
  repos: Repo[];
  sourceControl?: Pick<SourceControlState, 'changes'> & { truncated?: boolean };
  sourceQuery?: ChatContextValue['sourceQuery'];
  /** Every conversation in the workspace (to find an agent's direct chat). */
  conversations: Conversation[];
}

const NO_JOINED: string[] = [];

/** The loaded chat: header, transcript (or empty state), composer and right panel. */
export function ChatView({
  conversation,
  agents,
  providers,
  repos,
  sourceControl,
  sourceQuery,
  conversations,
}: ChatViewProps) {
  const joined = useChatStore((state) => state.chats[conversation.id]?.joined ?? NO_JOINED);
  const { data: commands = noCommands } = useQuery(
    'chat.slashCommands',
    { conversationId: coreEntityId('cnv', conversation.id) as `cnv_${string}` },
    {
      select: (rows) =>
        // The Core writes the file of `/export` only for the person at this computer (L06 AC 31).
        rows.filter((row) => ON_THIS_COMPUTER || row.name !== 'export').map(toSlashCommandView),
    },
  );
  const link: Partial<HostLinkInfo> = useHostLink(conversation) ?? {};
  const { hostId, name: hostName, phase, error: hostError, killSwitchOn } = link;
  const references = useReferences(conversation.leadAgentId ?? conversation.agentIds[0]);
  const value = useMemo<ChatContextValue>(() => {
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    const memberIds = [...new Set([...conversation.agentIds, ...joined])];
    const members = memberIds.flatMap((id) => byId.get(id) ?? []);
    const worktree = repos
      .flatMap((repo) => repo.worktrees)
      .find((w) => w.id === conversation.worktreeId);
    const repo = repos.find((r) => r.id === worktree?.repoId);
    const files = [...new Set(sourceControl?.changes.map((change) => change.path) ?? [])];
    return {
      conversation,
      ...(hostId && hostName && phase
        ? {
            hostLink: {
              ...{ hostId, name: hostName, phase },
              ...(hostError ? { error: hostError } : {}),
              ...(killSwitchOn ? { killSwitchOn } : {}),
            },
          }
        : {}),
      agents,
      references,
      members,
      lead: byId.get(conversation.leadAgentId ?? conversation.agentIds[0] ?? ''),
      agentById: (id) => (id ? byId.get(id) : undefined),
      commands,
      providers,
      repo,
      worktree,
      sourceControl,
      sourceQuery,
      files: conversation.kind === 'session' ? files : [],
      agentHref: (id) => agentHref(id, conversation, conversations),
    };
  }, [
    conversation,
    agents,
    references,
    commands,
    providers,
    repos,
    sourceControl,
    sourceQuery,
    conversations,
    joined,
    hostId,
    hostName,
    phase,
    hostError,
    killSwitchOn,
  ]);

  const mentions = useMemo<MentionsValue>(() => {
    const targets = [...agents, ...references];
    return {
      link: (markdown) => linkMentions(markdown, targets),
      render: (href, children) => {
        const id = mentionId(href);
        return id ? <Mention id={id}>{children}</Mention> : null;
      },
    };
  }, [agents, references]);

  const empty = useChatStore((state) => {
    const chat = state.chats[conversation.id];
    return !chat || (chat.messages.length === 0 && chat.phase === 'idle');
  });

  return (
    <ChatContext value={value}>
      <MentionsContext value={mentions}>
        <div data-chat-view className="flex h-full min-h-0 flex-col bg-canvas">
          <ChatSession conversationId={conversation.id} />
          <LinkedHistory>
            <ChatHeader />
            <HostMirrorBanner />
            <WorkerConversation composer={<ComposerDock />}>
              <div className="relative flex min-h-0 flex-1 flex-col">
                <ConversationTaint conversationId={conversation.id}>
                  <Transcript empty={empty} />
                </ConversationTaint>
              </div>
            </WorkerConversation>
            <ChatRightPanel />
          </LinkedHistory>
        </div>
      </MentionsContext>
    </ChatContext>
  );
}
