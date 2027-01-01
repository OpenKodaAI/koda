import type { SourceControlView } from '@/services/code';

export function newPullInput(
  state: Pick<SourceControlView, 'worktreeId' | 'branch' | 'baseBranch' | 'recentCommits'>,
) {
  const latest = state.recentCommits[0]?.message ?? '';
  const [first, ...rest] = latest.split('\n');
  const title = first?.trim() || state.branch;
  const body =
    rest.join('\n').trim() ||
    state.recentCommits.map((c) => '- ' + c.message.split('\n')[0]).join('\n');
  return { worktreeId: state.worktreeId, title, body, base: state.baseBranch };
}
