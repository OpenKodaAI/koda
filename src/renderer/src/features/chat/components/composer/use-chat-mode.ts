import { useState } from 'react';
import type { PermissionMode } from '@/domain';
import type { RuntimeTarget } from '@/features/providers';
import { coreEntityId, prefetch, useAgentViews, useQuery } from '@/services';
import { useChat } from '../chat-context';

/**
 * The permission mode of this chat as the Core has it now: what a person chose there, else the one
 * of its agent (L09 §5.1). It follows a change on the page of the agent or on another device, which
 * the settings that the chat was opened with do not. Until the Core has answered it is `loaded`.
 */
export function useChatMode(
  target: RuntimeTarget,
  loaded: PermissionMode,
  save: (mode: PermissionMode) => Promise<void>,
) {
  const input = { id: coreEntityId('cnv', useChat().conversation.id) as `cnv_${string}` };
  const chat = useQuery('conversations.get', input).data?.conversation;
  const agent = useAgentViews().data?.find(({ coreId }) => coreId === target.agentId);
  const [choice, setChoice] = useState<PermissionMode>();
  const stored = chat && (chat.permissionMode ?? agent?.permissions.mode);

  async function choose(mode: PermissionMode) {
    setChoice(mode);
    try {
      await save(mode);
      // Nothing else tells this view at once what the choice did to the mode that holds.
      await Promise.all([
        prefetch('conversations.get', input),
        prefetch('guardrails.enforcement', target),
      ]);
    } finally {
      setChoice(undefined);
    }
  }
  return { mode: choice ?? stored ?? loaded, choose };
}
