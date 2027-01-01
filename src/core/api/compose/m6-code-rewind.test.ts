import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL, turn } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';
import { localCheckout } from './m6-checkout-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function review(request: Promise<unknown>) {
  const error = await request.then(() => undefined, toKodaError);
  expect(error?.code).toBe('rewind.conflict');
  const { paths, digest } = error?.messageRef.params ?? {};
  expect(paths).toBe('a.md');
  if (typeof digest !== 'string') throw new Error('No review digest');
  return digest;
}
async function prepare(format: 'sha1' | 'sha256') {
  const t = await desktop();
  const { root, git, worktreeId } = await localCheckout(t, format, async ({ git, root }) => {
    await writeFile(join(root, 'a.md'), 'stash\n');
    await git('stash', 'push', '-m', 'retain');
    await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(root, 'a.md'), 'staged contents\n');
    await git('add', '--', 'a.md');
    await writeFile(join(root, 'a.md'), 'unstaged contents\n');
    await writeFile(join(root, 'ignored.txt'), 'ignored\n');
  });
  const { agent } = await t.chat('Developer', 'auto-edit');
  const {
    value: { id: conversationId },
  } = await t.client.conversations.create({ kind: 'session', agentIds: [agent.id], worktreeId });
  await t.client.conversations.update({ id: conversationId, permissionMode: 'auto-edit' });
  const index = join(root, '.git', 'index');
  const state = async () => ({
    head: await git('rev-parse', 'HEAD'),
    branch: await git('symbolic-ref', 'HEAD'),
    stash: await git('rev-parse', 'refs/stash'),
    index: await readFile(index),
  });
  return { t, root, worktreeId, conversationId, state };
}

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 39: a %s session fork uses the selected checkpoint and refuses a crossed host',
  async (format) => {
    const { t, root, conversationId, worktreeId, state } = await prepare(format);
    const initial = await state();
    await t.load([
      turn([call('read_file', { path: 'a.md' })]),
      turn([call('write_file', { path: 'a.md', content: 'at the end' })]),
      done,
    ]);
    const {
      value: { messageId, runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Update the file',
      delivery: 'queue',
      uploadIds: [],
    });
    await t.waitForRun(runId);
    await expect
      .poll(
        () => t.db.prepare('select end_ref from checkpoints where run_id=?').pluck().get(runId),
        POLL,
      )
      .toEqual(expect.stringContaining('refs/'));
    const answer = (await t.client.messages.list({ conversationId, limit: 20 })).items.find(
      (m) => m.author.kind === 'agent' && m.status === 'complete',
    );
    if (!answer) throw new Error('Missing completed response');
    await writeFile(join(root, 'a.md'), 'later edit');
    const fork = (fromMessageId: string) => t.client.conversations.fork({ fromMessageId });
    async function contents(point: string) {
      const { value } = await fork(point);
      expect(value.worktreeId).toBeDefined();
      expect(value.worktreeId).not.toBe(worktreeId);
      const dir = t.db
        .prepare(
          `select path from worktrees where id=? and repo_id=(
        select repo_id from worktrees where id=?) and origin_kind='checkpoint'`,
        )
        .pluck()
        .get(value.worktreeId, worktreeId);
      if (typeof dir !== 'string')
        throw new Error('Expected an independent checkout in the source repository');
      return readFile(join(dir, 'a.md'), 'utf8');
    }
    expect(await contents(messageId)).toBe('unstaged contents\n');
    expect(await contents(answer.id)).toBe('at the end');
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('later edit');
    expect(await state()).toEqual(initial);
    const count = () => t.db.prepare('select count(*) from worktrees').pluck().get();
    const before = count();
    t.db
      .prepare(
        `update sessions set host_id=?,mirror_of=?,sync_state='live'
      where id=(select session_id from runs where id=?)`,
      )
      .run('hst_' + '1'.repeat(26), 'ses_' + '2'.repeat(26), runId);
    const error = await fork(messageId).then(() => undefined, toKodaError);
    expect(error?.code).toBe('fork.invalid_point');
    expect(count()).toBe(before);
  },
);

it.each(['sha1', 'sha256'] as const)(
  'L06 AC 21, L06 AC 22: rewind %s file tools in the selected checkout after a restart',
  async (format) => {
    const { t, root, worktreeId, conversationId, state } = await prepare(format);
    const before = await state();
    const path = (name: string) => join(root, name);
    await t.load([
      turn([call('read_file', { path: 'a.md' })]),
      turn([
        call('write_file', { path: 'new.md', content: 'new' }),
        call('write_file', { path: 'a.md', content: 'changed' }),
      ]),
      done,
    ]);
    const {
      value: { messageId, runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Update the two files',
      delivery: 'queue',
      uploadIds: [],
    });
    await t.waitForRun(runId);
    const checkpoint = () =>
      t.db
        .prepare('select kind,worktree_id,ref,end_ref,status from checkpoints where run_id=?')
        .get(runId);
    await expect.poll(checkpoint, POLL).toMatchObject({
      kind: 'git',
      worktree_id: worktreeId,
      status: 'ok',
      ref: expect.stringContaining('refs/'),
      end_ref: expect.stringContaining('refs/'),
    });
    expect(await readFile(path('a.md'), 'utf8')).toBe('changed');
    expect(await readFile(path('new.md'), 'utf8')).toBe('new');
    await t.restart();
    await writeFile(path('mine.md'), 'mine');
    await writeFile(path('ignored.txt'), 'still ignored');
    await writeFile(path('a.md'), 'my edit');
    const input = { conversationId, toMessageId: messageId, files: 'restore' as const };
    const rewind = (digest?: string) =>
      t.client.sessions.rewind({
        ...input,
        ...(digest ? { force: true, expectedConflictDigest: digest } : {}),
      });
    const old = await review(rewind());
    await writeFile(path('a.md'), 'another edit');
    const fresh = await review(rewind(old));
    expect(fresh).not.toBe(old);
    expect(await readFile(path('a.md'), 'utf8')).toBe('another edit');
    expect(await readFile(path('new.md'), 'utf8')).toBe('new');
    expect((await rewind(fresh)).value.restoredPaths.sort()).toEqual(['a.md', 'new.md']);
    expect(await readFile(path('a.md'), 'utf8')).toBe('unstaged contents\n');
    await expect(readFile(path('new.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path('mine.md'), 'utf8')).toBe('mine');
    expect(await readFile(path('ignored.txt'), 'utf8')).toBe('still ignored');
    expect(await state()).toEqual(before);
  },
);

it('L06 AC 21: after reboot restore normalized files and retain newly excluded ones', async () => {
  const { t, root, conversationId, state } = await prepare('sha256');
  const path = (name: string) => join(root, name);
  await writeFile(path('.gitattributes'), '*.txt text eol=crlf\n');
  const before = await state();
  await t.load([
    turn([
      call('write_file', { path: 'crlf.txt', content: 'new\r\n' }),
      call('write_file', { path: 'cache.txt', content: 'retain\r\n' }),
    ]),
    done,
  ]);
  const {
    value: { messageId, runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Create two text files',
    delivery: 'queue',
    uploadIds: [],
  });
  await t.waitForRun(runId);
  await expect
    .poll(
      () => t.db.prepare('select end_ref from checkpoints where run_id=?').pluck().get(runId),
      POLL,
    )
    .toEqual(expect.stringContaining('refs/'));
  expect(await readFile(path('crlf.txt'), 'utf8')).toBe('new\r\n');
  await t.restart();
  await writeFile(path('.git/info/exclude'), 'cache.txt\n');
  const result = await t.client.sessions.rewind({
    conversationId,
    toMessageId: messageId,
    files: 'restore',
  });
  expect(result.value.restoredPaths).toEqual(['crlf.txt']);
  expect(await readFile(path('cache.txt'), 'utf8')).toBe('retain\r\n');
  await expect(readFile(path('crlf.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await state()).toEqual(before);
});
