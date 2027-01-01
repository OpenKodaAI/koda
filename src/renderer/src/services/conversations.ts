import { useMemo } from 'react';
import { getI18n, useTranslation } from 'react-i18next';
import { KodaError } from '@koda/contracts/errors';
import type { Conversation as CoreConversation } from '@koda/contracts/entities/conversation';
import type { Conversation } from '@/domain';
import { runCommand, usePagedQuery } from './data/hooks';
import { readQuery } from './data/read';
import { coreEntityId, legacyEntityId } from './legacy/fixture-ids';
import type { Resource } from './use-resource';

/**
 * Conversations for the screens (L30 §5.3): `conversations.list` / `conversations.get` (L06 M1)
 * mapped to the `Conversation` view. Replaces the legacy `services.chat.conversations/conversation`.
 */

/** The input `system.boot` seeds (L30 §5.8), shared by every list reader. */
export const CONVERSATIONS_INPUT = {} as const;

export function toConversationView(row: CoreConversation, untitled?: string): Conversation {
  return {
    id: legacyEntityId(row.id),
    kind: row.kind,
    title:
      row.kind === 'session' && row.titleSource === 'derived' && !row.title
        ? (untitled ?? getI18n().t('common:newSession'))
        : row.title,
    ...(row.tag ? { tag: row.tag } : {}),
    agentIds: row.agentIds.map((id) => legacyEntityId(id)),
    ...(row.leadAgentId ? { leadAgentId: legacyEntityId(row.leadAgentId) } : {}),
    preview: row.preview,
    updatedAt: row.lastMessageAt ?? row.updatedAt,
    unread: row.unread,
    ...(row.pinned ? { pinned: true } : {}),
    ...(row.worktreeId ? { worktreeId: legacyEntityId(row.worktreeId) } : {}),
    ...(row.notEnforced ? { notEnforced: row.notEnforced } : {}),
    ...(row.modelId ? { modelId: legacyEntityId(row.modelId) } : {}),
    ...(row.mirror ? { mirror: row.mirror } : {}),
  };
}

/** The first page of conversations (the sidebar's), as views. */
export function useConversationViews(): Resource<Conversation[]> {
  const { t } = useTranslation('common');
  const list = usePagedQuery('conversations.list', CONVERSATIONS_INPUT);
  return useMemo<Resource<Conversation[]>>(() => {
    if (list.status === 'ready')
      return {
        status: 'ready',
        data: list.items.map((row) => toConversationView(row, t('newSession'))),
        error: undefined,
      };
    if (list.status === 'loading') return { status: 'loading', data: undefined, error: undefined };
    return {
      status: 'error',
      data: undefined,
      error: list.error ?? new KodaError('rpc.not_found'),
    };
  }, [list.items, list.status, list.error, t]);
}

export async function loadConversationViews(): Promise<Conversation[]> {
  const page = await readQuery('conversations.list', CONVERSATIONS_INPUT);
  return page.items.map((row) => toConversationView(row));
}

/** One conversation by screen id (a fixture slug on the web target), or undefined. */
export async function loadConversationView(id: string): Promise<Conversation | undefined> {
  try {
    const detail = await readQuery('conversations.get', {
      id: coreEntityId('cnv', id) as CoreConversation['id'],
    });
    return toConversationView(detail.conversation);
  } catch (error) {
    if (
      error instanceof KodaError &&
      (error.code === 'conversation.not_found' || error.code === 'rpc.invalid_input')
    )
      return undefined;
    throw error;
  }
}

/**
 * The route of the direct chat with an agent. `conversations.create` of a DM answers the one that
 * exists (L06 §4.1); nothing when the Core refused, which the data layer tells the user.
 */
export async function directChatRoute(agentId: string): Promise<string | undefined> {
  try {
    const dm = await runCommand('conversations.create', {
      kind: 'dm',
      agentIds: [coreEntityId('agt', agentId) as CoreConversation['agentIds'][number]],
    });
    return `/chat/${legacyEntityId(dm.id)}`;
  } catch {
    return undefined;
  }
}
