import type { Conversation } from '@/domain';
import { refKey } from '../lib/sidebar-model';
import { effectiveUnread, useSidebarStore } from '../lib/sidebar-store';
import { useSidebarContext } from './sidebar-context';

export interface RailConversation {
  conversation: Conversation;
  unread: number;
}

/** Pinned and unread conversations, in sidebar order, for the collapsed rail. */
export function useRailConversations(): RailConversation[] {
  const { conversations } = useSidebarContext();
  const { sections, pinned, muted, archived, readOverride } = useSidebarStore();

  return (sections ?? []).flatMap((section) =>
    section.items.flatMap((ref): RailConversation[] => {
      if (ref.kind !== 'conversation') return [];
      const key = refKey(ref);
      const conversation = conversations.get(ref.conversationId);
      if (!conversation || archived[key]) return [];
      const unread = muted[key]
        ? 0
        : effectiveUnread(conversation.id, conversation.unread, readOverride);
      return pinned[key] || conversation.pinned || unread > 0 ? [{ conversation, unread }] : [];
    }),
  );
}
