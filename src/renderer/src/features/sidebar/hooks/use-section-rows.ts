import type { Agent, Conversation, Repo } from '@/domain';
import { refKey, sortRows, type SidebarSectionState } from '../lib/sidebar-model';
import { effectiveUnread, useSidebarStore } from '../lib/sidebar-store';
import { useSidebarContext } from './sidebar-context';

export type SectionRow =
  | (RowBase<'conversation'> & { conversation: Conversation })
  | (RowBase<'agent'> & { agent: Agent })
  | (RowBase<'repo'> & { repo: Repo });

interface RowBase<K extends string> {
  kind: K;
  key: string;
  /** Position in the section's stored order (drop indexes refer to it). */
  index: number;
  title: string;
  unread: number;
  updatedAt?: string;
  pinned: boolean;
  muted: boolean;
}

/** Rows of a section, resolved, filtered (archived, unread-only) and sorted. */
export function useSectionRows(section: SidebarSectionState): {
  rows: SectionRow[];
  unread: number;
} {
  const { conversations, agents, repos } = useSidebarContext();
  const { pinned, muted, readOverride, archived, unreadOnly } = useSidebarStore();

  const rows: SectionRow[] = section.items.flatMap((ref, index): SectionRow[] => {
    const key = refKey(ref);
    if (archived[key]) return [];
    const flags = { key, index, pinned: Boolean(pinned[key]), muted: Boolean(muted[key]) };
    if (ref.kind === 'conversation') {
      const conversation = conversations.get(ref.conversationId);
      if (!conversation) return [];
      const unread = effectiveUnread(conversation.id, conversation.unread, readOverride);
      return [
        {
          kind: 'conversation',
          ...flags,
          conversation,
          title: conversation.title,
          unread,
          updatedAt: conversation.updatedAt,
        },
      ];
    }
    if (ref.kind === 'agent') {
      const agent = agents.get(ref.agentId);
      return agent ? [{ kind: 'agent', ...flags, agent, title: agent.name, unread: 0 }] : [];
    }
    const repo = repos.get(ref.repoId);
    return repo ? [{ kind: 'repo', ...flags, repo, title: repo.name, unread: 0 }] : [];
  });

  const unread = rows.reduce((sum, row) => sum + (row.muted ? 0 : row.unread), 0);
  const visible = unreadOnly ? rows.filter((row) => row.unread > 0) : rows;
  return { rows: sortRows(visible, section.sort), unread };
}
