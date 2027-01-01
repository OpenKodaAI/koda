import type { RunView } from '@koda/contracts/entities/session';
import type { codeMeta } from '@koda/contracts/code-meta';
import type { RepoView, WorktreeView } from '@koda/contracts/entities/code';
import type { InputOf, OutputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
export type Path = keyof typeof codeMeta | 'providers.subscriptionOptions';
type Reply<P extends Path> =
  OutputOf<P> extends AsyncIterable<infer F> ? AsyncIterable<F> : OutputOf<P>;
export type Handlers = {
  [P in Path]?: (i: InputOf<P>, ctx: MockContext) => Reply<P> | Promise<Reply<P>>;
};
export const ok = { ok: true } as const;
export function safePath(path: string) {
  if (/^(?:[\\/]|[a-z]:)|(?:^|[\\/])(?:\.{1,2}|\.git)(?:[\\/]|$)|\p{Cc}/iu.test(path))
    fail('code.path_denied');
}
export function trusted(repo: RepoView) {
  if (repo.trust !== 'trusted') fail('code.untrusted');
}
export function inUse(ctx: MockContext, t: WorktreeView) {
  return (
    ctx.state.code.terminals.list(t.id).some((x) => x.state === 'running') ||
    ctx.sim.sessions
      .all()
      .some(
        (log) =>
          ctx.state.conversations.get(log.conversationId)?.worktreeId === t.id &&
          ctx.sim.runs.head(log),
      )
  );
}
function activity(
  runs: RunView[],
  now: number,
  seed: WorktreeView['status'],
): WorktreeView['status'] {
  if (runs.some((r) => r.state === 'waiting_approval' || r.state === 'waiting_input'))
    return 'needs-you';
  if (runs.some((r) => r.state === 'running' || r.state === 'queued')) return 'working';
  const [last] = runs.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
  );
  if (!last) return seed;
  if (last.state === 'failed') return 'failed';
  if (last.state === 'completed' && last.endedAt && Date.parse(last.endedAt) > now - 86_400_000)
    return 'done';
  return 'idle';
}
export function current(ctx: MockContext, repo: RepoView) {
  const conversations = [...ctx.state.conversations.values()];
  const worktrees = repo.worktrees.map((tree) => {
    const logs = conversations
      .filter((c) => c.worktreeId === tree.id)
      .map((c) => ctx.sim.sessions.log(c.id));
    const sessions = logs.flatMap((log) => [
      { id: log.sessionId, createdAt: log.createdAt },
      ...log.closed,
    ]);
    sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return {
      ...tree,
      sessionIds: sessions.map((s) => s.id),
      status: activity(
        logs.flatMap((log) => log.runs),
        ctx.kernel.now(),
        tree.status,
      ),
    };
  });
  return { ...repo, worktrees };
}
export function change(ctx: MockContext, repoId: string, worktreeId?: string, remove = false) {
  const op = remove ? 'delete' : 'upsert';
  if (worktreeId) {
    ctx.kernel.change('worktrees', worktreeId, op);
  }
  const repoOp = worktreeId ? 'invalidate' : op;
  return ctx.kernel.change('repos', repoId, repoOp);
}
export const prKey = (repoId: string, n: number) => 'pr:' + repoId + '#' + n;
export const issueKey = (repoId: string, n: number) => repoId + '#' + n;
export function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}
export function reveal(path: string, bytes?: Uint8Array) {
  if (
    !/\.(md|txt|csv|tsv|json|toml|yaml|yml|xml|pdf|png|jpg|jpeg|gif|webp|ts|tsx|jsx|css|rs|go|java|cpp|c|h)$/i.test(
      path,
    ) ||
    /\.app\//i.test(path)
  )
    return true;
  if (!bytes) return false;
  const head = Array.from(bytes.slice(0, 4), (v) => v.toString(16).padStart(2, '0')).join('');
  return /^(2321|4d5a|7f454c46|feedfac[ef]|c[ef]faedfe|cafebabe)/.test(head);
}
