import type { DiffNoteView } from '@koda/contracts/entities/code';
import { pullSearchTarget } from '@koda/contracts/lib/pull-query';
import { pull } from '../forge/lists';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { sendFeedback } from './feedback';
import { change, ok, safePath, type Handlers } from './shared';

function target(ctx: MockContext, scope: string) {
  const code = ctx.state.code;
  if (!scope.startsWith('pr:')) {
    const t = code.tree(scope);
    return { repoId: t.repoId, id: t.id };
  }
  const repoId = code.repo(scope.slice(3, scope.indexOf('#'))).id;
  return { repoId, id: undefined };
}
export function selected(ctx: MockContext, scope: string, ids: string[]) {
  const set = new Set(ids);
  const rows = ctx.state.code.scoped(scope).filter((n) => set.has(n.id));
  if (rows.length !== set.size) fail('rpc.invalid_input');
  return rows;
}
export const noteHandlers = {
  'code.listNotes': ({ scope }, ctx) => {
    target(ctx, scope);
    return ctx.state.code.scoped(scope);
  },
  'code.addNote': ({ scope, line, path, body, side }, ctx) => {
    const { repoId, id } = target(ctx, scope);
    const code = ctx.state.code;
    safePath(path);
    if (!body.trim() || code.scoped(scope).length >= 10000) fail('rpc.invalid_input');
    const sha = id ? code.panel(id).commits[0]?.sha : code.pulls.get(scope)?.headSha;
    const n: DiffNoteView = {
      scope,
      line,
      path,
      side,
      body: body.trim(),
      id: ctx.kernel.newId('rvn'),
      author: { kind: 'human', name: ctx.state.profile.name },
      at: ctx.kernel.iso(),
      sentToAgent: false,
      ...(sha ? { commitSha: sha } : {}),
    };
    code.notes.set(n.id, n);
    return result(n, change(ctx, repoId, id));
  },
  'code.deleteNote': ({ id }, ctx) => {
    const code = ctx.state.code,
      n = code.notes.get(id) ?? fail('rpc.invalid_input');
    const t = target(ctx, n.scope);
    code.notes.delete(id);
    return result(ok, change(ctx, t.repoId, t.id));
  },
  'code.sendNotes': ({ scope, noteIds }, ctx) => {
    const { repoId, id } = target(ctx, scope);
    const notes = selected(ctx, scope, noteIds);
    const subject = id
      ? ctx.state.code.active(id)
      : pull(ctx, pullSearchTarget(scope.slice(3)) ?? fail('rpc.invalid_input'));
    const { sessionId, worktreeId } = sendFeedback(ctx, subject, notes);
    for (const note of notes) note.sentToAgent = true;
    return result({ sessionId }, change(ctx, repoId, worktreeId));
  },
} satisfies Handlers;
