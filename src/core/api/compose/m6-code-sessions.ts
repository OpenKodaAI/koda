import { pullSearchTarget } from '@koda/contracts/lib/pull-query';
import type { DiffNoteView } from '@koda/contracts/entities/code';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { createProjects, ProjectsDeps, ProjectService } from '../../code';
import type { Db } from '../../db';
import { activeCodingSession, type createForgeDispatch } from '../../engine';
import { eligibleAgent, reviewContext, type ForgeDeps, type createForge } from '../../forge';
import { KodaError } from '../../kernel';

interface CodeSessions {
  db: Db;
  projects(): ReturnType<typeof createProjects>;
  forge(): Pick<ReturnType<typeof createForge>, 'sendNotes'>;
  dispatch: ReturnType<typeof createForgeDispatch>;
}
function checkHead(notes: DiffNoteView[], head?: string) {
  if (notes.some((n) => n.commitSha !== undefined && n.commitSha !== head))
    throw new KodaError('forge.head_changed');
}
async function quotedDiff(
  service: ProjectService,
  worktreeId: string,
  notes: DiffNoteView[],
  caller: ConnectionCaller,
) {
  const state = await service.sourceControl({ worktreeId }, caller);
  checkHead(notes, state.recentCommits[0]?.sha);
  type File = Awaited<ReturnType<ProjectService['diff']>>;
  const byPath = new Map<string, File[]>();
  const selected = [];
  for (const { path, line, side, body } of notes) {
    let files = byPath.get(path);
    if (!files) {
      files = [];
      for (const staged of [false, true]) {
        const change = state.changes.find(
          (c) => c.staged === staged && (c.path === path || c.previousPath === path),
        );
        if (change)
          files.push(await service.diff({ worktreeId, path: change.path, staged }, caller));
      }
      byPath.set(path, files);
    }
    const codeContext = reviewContext(files, { path, line, side });
    selected.push({ path, line, side, body, codeContext });
  }
  const current = await service.log({ worktreeId, limit: 1 }, caller);
  checkHead(notes, current.items[0]?.sha);
  return JSON.stringify(selected);
}
export function codeSessions(d: CodeSessions) {
  const activeAgent = (id: string) => activeCodingSession(d.db, id)?.agentId ?? undefined;
  const run: ForgeDeps['run'] = async (input, signal) => {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    const { access, service } = d.projects();
    const { repoId, number, agentId, purpose, untrusted, caller } = input;
    const { principal } = caller;
    const worktreeId =
      input.worktreeId ??
      (number
        ? (
            await service.createWorktree(
              { repoId, from: { pull: number }, agentId },
              { ...caller, signal },
            )
          ).value.id
        : access.primary(repoId).worktreeId);
    if (access.sessionTarget(worktreeId).repoId !== repoId)
      throw new KodaError('code.worktree_not_found');
    return d.dispatch({ worktreeId, agentId, purpose, untrusted, principal }, signal);
  };
  const sendNotes: ProjectsDeps['sendNotes'] = async (scope, notes, caller) => {
    if (scope.startsWith('pr:')) {
      const target = pullSearchTarget(scope.slice(3));
      if (!target) throw new KodaError('rpc.invalid_input');
      return (await d.forge().sendNotes(target.repoId, target.number, notes, caller)).sessionId;
    }
    const { access, service } = d.projects();
    const { repoId } = access.sessionTarget(scope);
    const untrusted = await quotedDiff(service, scope, notes, caller);
    const reviewer = (await service.getRepo({ repoId }, caller)).reviewerAgentId;
    const agentId = activeAgent(scope) ?? eligibleAgent(d.db, reviewer);
    if (!agentId) throw new KodaError('code.no_session');
    const result = await run(
      {
        repoId,
        worktreeId: scope,
        agentId,
        purpose: 'comments',
        readOnly: false,
        ephemeral: false,
        caller,
        untrusted,
      },
      caller.signal ?? new AbortController().signal,
    );
    return result.sessionId;
  };
  return { activeAgent, run, sendNotes };
}
