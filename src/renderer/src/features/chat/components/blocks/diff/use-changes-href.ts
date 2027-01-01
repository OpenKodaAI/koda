import { coreEntityId, legacyEntityId, useQuery } from '@/services';
import { useProjects } from '@/services/code';

export function useChangesHref(conversationId: string | undefined): string | undefined {
  const repos = useProjects();
  const detail = useQuery(
    'conversations.get',
    { id: coreEntityId('cnv', conversationId ?? '') as `cnv_${string}` },
    { enabled: !!conversationId },
  );
  const id = conversationId && detail.data?.conversation.worktreeId;
  if (!id) return undefined;
  const tree = legacyEntityId(id);
  const repo = repos.data?.find((r) => r.worktrees.some((w) => w.id === tree));
  return repo ? `/code/${repo.id}/changes/${tree}` : undefined;
}
