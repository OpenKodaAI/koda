import { CodeXml, Hash, MessageSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { EmptyState, toast } from '@/design-system/primitives';
import type { ComposerSettings, Conversation, Agent } from '@/domain';
import {
  chatRoute,
  directChatRoute,
  errorCode,
  isLegacyUnavailable,
  loadAgentViews,
  loadConversationView,
  loadConversationViews,
  loadProviderViews,
  useQuery,
  useResource,
} from '@/services';
import { hasGit, treeInput, useProjects } from '@/services/code';
import { usePageTab } from '@/shared/layout';
import { askTranscript, loadTranscript } from '../store/chat-load';
import { ChatSkeleton } from './ChatSkeleton';
import { ChatView, type ChatViewProps } from './ChatView';

function defaultComposer(conversation: Conversation, agents: Agent[]): ComposerSettings {
  const lead = agents.find(
    (agent) => agent.id === (conversation.leadAgentId ?? conversation.agentIds[0]),
  );
  return {
    modelId: conversation.modelId ?? lead?.modelId ?? '',
    effort: lead?.effort ?? 'medium',
    // A chat in which nobody chose a mode has the one of its agent (L09 §5.1).
    permissionMode: lead?.permissions.mode ?? 'ask',
  };
}

/** Everything is asked for at once: a new window would otherwise wait for one answer after another. */
async function loadChat(conversationId: string) {
  askTranscript(conversationId);
  const lists = Promise.all([loadProviderViews().catch(() => []), loadConversationViews()]);
  // An unknown conversation is told as that, whatever the lists say.
  lists.catch(() => {});
  const [conversation, agents] = await Promise.all([
    loadConversationView(conversationId),
    loadAgentViews(),
  ]);
  if (!conversation) return undefined;
  await loadTranscript(conversationId, defaultComposer(conversation, agents));
  const [providers, conversations] = await lists;
  return { conversation, agents, providers, conversations };
}

/** The Core serves no `messages.list` yet (a build ahead of its Core): "Coming soon", not "lost". */
const isUnavailable = (error: unknown) =>
  isLegacyUnavailable(error) || errorCode(error) === 'rpc.not_found';

const kindIcon = {
  dm: <MessageSquare strokeWidth={1.75} />,
  channel: <Hash strokeWidth={1.75} />,
  session: <CodeXml strokeWidth={1.75} />,
} as const;

function MissingConversation({ id }: { id: string }) {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  const linked = Boolean(chatRoute(`koda://chat/${id}`));
  useEffect(() => {
    if (!linked) return;
    toast({ id: 'missing-conversation', title: t('notFound.title'), tone: 'warning' });
    void navigate('/home', { replace: true });
  }, [linked, navigate, t]);
  return linked ? null : <ConversationNotFound />;
}

/** `/chat/dm-<agent>`: links name the agent, because a screen of agents knows no conversation. */
const DIRECT = 'dm-';

/** The direct chat with an agent, made by the Core when there is none yet. */
function DirectChat({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let current = true;
    void directChatRoute(agentId).then((route) => {
      if (!current) return;
      if (route) void navigate(route, { replace: true });
      else setMissing(true);
    });
    return () => {
      current = false;
    };
  }, [agentId, navigate]);
  return missing ? <ConversationNotFound /> : <ChatSkeleton />;
}

function projectState(projects: ReturnType<typeof useProjects>): ChatViewProps['sourceQuery'] {
  if (projects.status !== 'ready' || projects.error) return projects;
  if (projects.hasMore || projects.refetching) return { ...projects, status: 'loading' };
  return undefined;
}

/** `/chat/:conversationId` — a dm, a channel or a coding session. */
export function ChatPage() {
  const { t } = useTranslation('chat');
  const { conversationId = '' } = useParams();
  const data = useResource(
    async () => ({ asked: conversationId, chat: await loadChat(conversationId) }),
    [conversationId],
  );
  const chat = data.data?.chat;
  const conversation = chat?.conversation;
  const repos = useProjects();
  const id = conversation?.worktreeId;
  const ready =
    !!id &&
    !!repos.data?.some(
      (repo) =>
        hasGit(repo) && repo.worktrees.some((tree) => tree.id === id && tree.state === 'ready'),
    );
  const source = useQuery('code.sourceControl', treeInput(id ?? ''), { enabled: ready });

  usePageTab({
    title: conversation
      ? conversation.kind === 'channel'
        ? `#${conversation.title}`
        : conversation.title
      : t('title'),
    icon: kindIcon[conversation?.kind ?? 'dm'],
  });

  if (data.status === 'loading') return <ChatSkeleton />;
  if (data.status === 'error' && isUnavailable(data.error)) {
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState title={t('common:coming_soon')} />
      </div>
    );
  }
  if (data.status === 'error') return <ConversationNotFound />;
  // The answer that is kept meanwhile is of the address before: that it found nothing says nothing here.
  if (!chat && data.data.asked !== conversationId) return <ChatSkeleton />;
  if (!chat && conversationId.startsWith(DIRECT))
    return <DirectChat key={conversationId} agentId={conversationId.slice(DIRECT.length)} />;
  if (!chat) return <MissingConversation id={conversationId} />;
  return (
    <ChatView
      key={chat.conversation.id}
      {...chat}
      repos={repos.data ?? []}
      sourceControl={ready && source.status === 'ready' && !source.error ? source.data : undefined}
      sourceQuery={ready ? source : id ? projectState(repos) : undefined}
    />
  );
}

function ConversationNotFound() {
  const { t } = useTranslation('chat');
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={
          <Mascot
            spec={{ seed: 'lost', shape: 'bean', hue: 'sky', accessory: 'none' }}
            mood="sleeping"
            size="xl"
          />
        }
        title={t('notFound.title')}
        description={t('notFound.description')}
      />
    </div>
  );
}
