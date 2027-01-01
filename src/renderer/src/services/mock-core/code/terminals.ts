import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { ok, trusted, type Handlers } from './shared';

function target(
  ctx: MockContext,
  { repoId, worktreeId }: Pick<InputOf<'code.createTerminal'>, 'repoId' | 'worktreeId'>,
) {
  const { code } = ctx.state;
  if (!repoId && !worktreeId) return;
  const tree = worktreeId
    ? code.active(worktreeId)
    : code.repo(repoId ?? '').worktrees.find((w) => w.primary);
  if (!tree || tree.state !== 'ready') fail('code.worktree_not_found');
  if (repoId && tree.repoId !== repoId) fail('rpc.invalid_input');
  const repo = code.repo(tree.repoId);
  trusted(repo);
  return {
    worktreeId: tree.id,
    repoId: repo.id,
    ...(repo.hostId === 'hst_local' ? {} : { hostId: repo.hostId }),
  };
}
export const terminalHandlers = {
  'code.listTerminals': ({ worktreeId }, ctx) => ctx.state.code.terminals.list(worktreeId),
  'code.createTerminal': (i, ctx) => {
    const tree = target(ctx, i);
    const base = tree ? ctx.state.code.reviews.get(tree.repoId)?.realpath : undefined;
    const cwd = i.cwd ?? base ?? '/mock';
    if (
      !cwd.startsWith('/') ||
      cwd.split('/').includes('..') ||
      (base && cwd !== base && !cwd.startsWith(base + '/'))
    )
      fail('code.path_denied');
    const row = ctx.state.code.terminals.start({
      ...tree,
      cwd,
      title: 'zsh',
      kind: 'user',
      cols: i.cols,
      rows: i.rows,
    });
    return result(row, ctx.kernel.head);
  },
  'code.restartTerminal': ({ id }, ctx) => {
    const terminals = ctx.state.code.terminals;
    const { repoId, worktreeId } = terminals.get(id).row;
    target(ctx, { repoId, worktreeId });
    return result(terminals.restart(id, 'local-desktop'), ctx.kernel.head);
  },
  'code.writeTerminal': ({ id, data }, ctx) => {
    ctx.state.code.terminals.write(id, data);
    return result(ok, ctx.kernel.head);
  },
  'code.resizeTerminal': ({ id, cols, rows }, ctx) => {
    const t = ctx.state.code.terminals;
    Object.assign(t.active(id).row, { cols, rows });
    return result(ok, t.change(id));
  },
  'code.renameTerminal': ({ id, title }, ctx) => {
    const t = ctx.state.code.terminals;
    t.get(id).row.title = title;
    return result(ok, t.change(id));
  },
  'code.killTerminal': ({ id }, ctx) => {
    ctx.state.code.terminals.exit(id);
    return result(ok, ctx.kernel.head);
  },
  'code.closeTerminal': ({ id }, ctx) => result(ok, ctx.state.code.terminals.close(id)),
  'code.attachTerminal': ({ id, after, streamId, generation }, ctx) => {
    const screen = ctx.state.code.terminals.get(id);
    return screen.read(ctx, streamId, screen.row.generation === generation ? after : undefined);
  },
} satisfies Handlers;
