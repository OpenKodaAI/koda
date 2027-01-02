import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import type { Path } from './shared';

/** What only a Git repository can answer (L20 §5.1, ADR 0212). */
const NEEDS_GIT: ReadonlySet<Path> = new Set<Path>([
  ...(['code.sourceControl', 'code.diff', 'code.log', 'code.stashList'] as const),
  ...(['code.stage', 'code.unstage', 'code.discard', 'code.commit'] as const),
  ...(['code.fetch', 'code.push', 'code.stash', 'code.stashPop'] as const),
  ...(['code.createWorktree', 'code.runWorktreeScript', 'code.addNote'] as const),
  ...(['code.confirmGitConfig', 'code.approveScripts'] as const),
]);

/** A project that is a folder without Git says so for each of these, before anything else. */
export function refusePlain(path: Path, input: Record<string, unknown>, ctx: MockContext) {
  if (!NEEDS_GIT.has(path) && !(path === 'code.updateProject' && input['remoteName'])) return;
  const { repos } = ctx.state.code;
  const tree = input['worktreeId'] ?? input['scope'];
  const repo = [...repos.values()].find(
    ({ id, worktrees }) => id === input['repoId'] || worktrees.some((w) => w.id === tree),
  );
  if (repo?.git === false) fail('git.not_a_repository');
}
