import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { it, expect, vi, onTestFinished } from 'vitest';
import { caller, setup } from '../../../../test/fixtures/m6-code-project';
import { migratedTestDb, seedSession } from '../../db/testing';
import type { createForgeDispatch } from '../../engine';
import { codeSessions } from './m6-code-sessions';

async function harness(format: 'sha1' | 'sha256') {
  const t = migratedTestDb(),
    { agentId, sessionId } = seedSession(t.db, t.ids);
  const f = await setup(t, format, onTestFinished);
  const { repoId, p, api, deps } = f;
  const runId = t.ids.next('run');
  const dispatch = vi.fn<ReturnType<typeof createForgeDispatch>>(async () => ({
    sessionId,
    runId,
  }));
  const sendNotes = vi.fn(async () => ({ sessionId }));
  const service = codeSessions({
    db: t.db,
    projects: () => p,
    forge: () => ({ sendNotes }),
    dispatch,
  });
  deps.sendNotes = service.sendNotes;
  const scope = p.access.primary(repoId).worktreeId;
  t.db.conn.prepare('update repos set reviewer_agent_id=? where id=?').run(agentId, repoId);
  const note = async (line = 2) =>
    (await api.addNote({ scope, path: 'a.md', side: 'new', line, body: 'double check' }, caller))
      .value;
  return { ...f, agentId, scope, dispatch, sendNotes, service, sessionId, note };
}
it.each(['sha1', 'sha256'] as const)(
  'L20 AC 13: quote the selected staged and working lines through a trusted %s checkout',
  async (format) => {
    const { api, root, scope, note, dispatch, sessionId, agentId } = await harness(format);
    await writeFile(join(root, 'a.md'), 'first\nsecond\nthird\nlast\n');
    const a = await note(),
      b = await note(3);
    const send = () => api.sendNotes({ scope, noteIds: [a.id] }, caller);
    expect((await send()).value.sessionId).toBe(sessionId);
    expect((await api.listNotes({ scope }, caller)).find((n) => n.id === a.id)?.sentToAgent).toBe(
      true,
    );
    const payload = dispatch.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      agentId,
      worktreeId: scope,
      principal: caller.principal,
      purpose: 'comments',
    });
    expect(JSON.parse(payload?.untrusted ?? '[]')).toEqual([
      {
        path: 'a.md',
        line: 2,
        side: 'new',
        body: 'double check',
        codeContext: ['first', 'second', 'third'],
      },
    ]);
    expect((await api.listNotes({ scope }, caller)).find((n) => n.id === b.id)?.sentToAgent).toBe(
      false,
    );
    await api.stage({ worktreeId: scope, paths: ['a.md'] }, caller);
    await api.sendNotes({ scope, noteIds: [b.id] }, caller);
    expect(dispatch).toHaveBeenCalledTimes(2);
  },
);
it('L20 AC 13: failed or superseded feedback never marks notes sent', async () => {
  const { api, root, scope, note, dispatch, git, repoId, t, service, agentId } =
    await harness('sha1');
  await writeFile(join(root, 'a.md'), 'changed\nsecond\n');
  const n = await note();
  const send = () => api.sendNotes({ scope, noteIds: [n.id] }, caller);
  const assign = t.db.conn.prepare('update repos set reviewer_agent_id=? where id=?');
  assign.run(null, repoId);
  await expect(send()).rejects.toMatchObject({ code: 'code.no_session' });
  expect(dispatch).not.toHaveBeenCalled();
  expect((await api.listNotes({ scope }, caller))[0]?.sentToAgent).toBe(false);
  assign.run(agentId, repoId);
  dispatch.mockRejectedValueOnce(new Error('rejected'));
  await expect(send()).rejects.toThrow('rejected');
  await git('add', 'a.md');
  await git('commit', '-m', 'another revision');
  await expect(send()).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect((await api.listNotes({ scope }, caller))[0]?.sentToAgent).toBe(false);
  const input = {
    agentId,
    repoId: t.ids.next('rep'),
    worktreeId: scope,
    purpose: 'comments' as const,
    untrusted: 'note',
    caller,
    readOnly: false,
    ephemeral: false,
  };
  await expect(service.run(input, new AbortController().signal)).rejects.toMatchObject({
    code: 'code.worktree_not_found',
  });
  await expect(service.run({ ...input, repoId }, AbortSignal.abort())).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
  expect(dispatch).toHaveBeenCalledTimes(1);
});
