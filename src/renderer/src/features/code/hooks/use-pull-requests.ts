import { usePagedQuery } from '@/services';
import { projectInput, useOpenPulls } from '@/services/code';
export function usePullRequests(repoId: string) {
  const input = projectInput(repoId);
  const { open, draft } = useOpenPulls(repoId);
  const merged = usePagedQuery('code.listPulls', { ...input, state: 'merged' });
  const closed = usePagedQuery('code.listPulls', { ...input, state: 'closed' });
  return { open, draft, merged, closed };
}
