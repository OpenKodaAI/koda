import { createContext, use } from 'react';
import type { QueryResult } from '@/services';
import type {
  Agent,
  Conversation,
  Provider,
  Repo,
  SlashCommand,
  SourceControlState,
  Worktree,
} from '@/domain';
import type { ChatReference } from '../lib/references';
import type { HostLinkInfo } from '../lib/use-host-link';

export interface ChatContextValue {
  conversation: Conversation;
  readOnly?: boolean;
  /** Set for a conversation that is the copy of one on a host (L24b §9). */
  hostLink?: HostLinkInfo;
  /** Every agent in the workspace. */
  agents: Agent[];
  /** Agents taking part in this conversation. */
  members: Agent[];
  /** The agent the conversation is with (dm/session) or its lead (channel). */
  lead?: Agent;
  /** What `@` names besides agents: connections, tasks and sources (L19 §5.1.2). */
  references: ChatReference[];
  agentById: (id: string | undefined) => Agent | undefined;
  commands: SlashCommand[];
  providers: Provider[];
  repo?: Repo;
  worktree?: Worktree;
  sourceControl?: Pick<SourceControlState, 'changes'> & { truncated?: boolean };
  sourceQuery?: Pick<QueryResult<unknown>, 'status' | 'error' | 'refetch'>;
  /** Paths offered by the @ menu in sessions. */
  files: string[];
  /** Where an agent's avatar or name leads (its direct chat); undefined in its own chat. */
  agentHref: (agentId: string) => string | undefined;
}

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const value = use(ChatContext);
  if (!value) throw new Error('useChat must be used inside <ChatContext>.');
  return value;
}
