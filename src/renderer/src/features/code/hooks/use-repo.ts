import { legacyEntityId } from '@/services';
import { useProject } from '@/services/code';
import { useChangesStore } from '../store/changes-store';

/** An explicit worktree id must never silently select a different checkout. */
export function useRepo(repoId: string, worktreeId?: string) {
  const query = useProject(repoId);
  const remembered = useChangesStore((state) => state.activeWorktree[repoId]);
  const repo = query.data;
  const selected = repo?.worktrees.find(
    (w) => w.id === (worktreeId ? legacyEntityId(worktreeId) : remembered),
  );
  const worktree = worktreeId
    ? selected
    : (selected ?? repo?.worktrees.find((w) => w.primary) ?? repo?.worktrees[0]);
  return { ...query, repo, worktree, unavailable: query.status === 'unavailable' };
}
