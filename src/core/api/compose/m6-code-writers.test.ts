import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { toKodaError } from '@koda/contracts/errors';
import * as projectWiring from './m6-code';
import * as wiring from './m3';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';
import { localCheckout } from './m6-checkout-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
function project(t: Desktop, host: string, subdir?: string) {
  return localCheckout(
    t,
    'sha1',
    async ({ git }) => {
      await git('remote', 'add', 'origin', 'https://' + host + '/example/repo.git');
    },
    subdir,
  );
}

async function send(t: Desktop, worktreeId: string, name: string, mode: 'ask' | 'plan' = 'ask') {
  const { agent } = await t.chat(name);
  const { conversations, sessions } = t.client;
  const {
    value: { id: conversationId },
  } = await conversations.create({ kind: 'session', agentIds: [agent.id], worktreeId });
  await conversations.update({ id: conversationId, permissionMode: mode });
  const {
    value: { runId, messageId },
  } = await sessions.send({
    conversationId,
    text: 'Review this project for ' + name,
    uploadIds: [],
    delivery: 'queue',
  });
  return { runId, agentId: agent.id, conversationId, messageId };
}
async function approve(t: Desktop, runId: string) {
  const { approvals } = t.client;
  const item = (await approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId);
  if (!item) throw new Error('Missing local write approval');
  await approvals.answer({ approvalId: item.id, answer: 'allow-once' });
  await t.waitForRun(runId);
}
const write = (content: string) => turn([call('write_file', { path: 'result.md', content })]);

it('L20 AC 19 / L09 §5.11: hold only the next writer and isolate the two reviewed Git destinations', async () => {
  const opened = vi.spyOn(wiring, 'buildM3');
  onTestFinished(() => {
    opened.mockRestore();
  });
  const t = await desktop();
  const policy = opened.mock.results.at(-1)?.value?.egress;
  if (!policy) throw new Error('Missing egress policy');
  const origin = 'first.example.test',
    other = 'second.example.test';
  const a = await project(t, origin);
  const b = await project(t, other, 'another');
  const network = (v: { runId: string; agentId: string }, host: string) =>
    policy.decide({ ...v, host, port: 443 }).allow;
  await t.load([
    { when: { lastUserIncludes: 'project for First' }, ...write('one') },
    { when: { lastUserIncludes: 'project for Second' }, ...write('two') },
    { when: { lastUserIncludes: 'project for Reviewer' }, ...done },
    { when: { lastUserIncludes: 'project for Later' }, ...done },
    { when: { toolResultFor: 'write_file' }, ...done },
    { when: { toolResultFor: 'write_file' }, ...done },
  ]);
  const writer = await send(t, a.worktreeId, 'First');
  await t.waitForRun(writer.runId, 'waiting_approval');
  const waiting = await send(t, a.worktreeId, 'Later');
  await t.waitForRun(waiting.runId, 'held');
  const status = () =>
    t.db.prepare('select status,hold_reason from runs where id=?').get(waiting.runId);
  expect(status()).toMatchObject({ hold_reason: 'worktree-busy' });
  const reader = await send(t, a.worktreeId, 'Reviewer', 'plan');
  await t.waitForRun(reader.runId);
  expect(
    t.db.prepare("select id from checkpoints where run_id=? and kind='git'").get(reader.runId),
  ).toBeUndefined();
  const parallel = await send(t, b.worktreeId, 'Second');
  await t.waitForRun(parallel.runId, 'waiting_approval');
  expect([network(writer, origin), network(writer, other)]).toEqual([true, false]);
  expect([network(parallel, origin), network(parallel, other)]).toEqual([false, true]);
  expect(network(waiting, origin)).toBe(false);
  await approve(t, parallel.runId);
  expect(status()).toMatchObject({ status: 'held', hold_reason: 'worktree-busy' });
  await approve(t, writer.runId);
  await t.waitForRun(waiting.runId);
  expect(network(writer, origin)).toBe(false);
  expect(network(parallel, other)).toBe(false);
  expect(await readFile(join(a.root, 'result.md'), 'utf8')).toBe('one');
  expect(await readFile(join(b.root, 'result.md'), 'utf8')).toBe('two');
});

async function observeCheckout() {
  const opened = vi.spyOn(projectWiring, 'buildCode');
  onTestFinished(() => {
    opened.mockRestore();
  });
  const t = await desktop();
  const sessions = opened.mock.calls.at(-1)?.[1].runs.ctx.git;
  const result = opened.mock.results.at(-1);
  if (!sessions || result?.type !== 'return') throw new Error('Missing composed checkout');
  const { root, worktreeId, git } = await localCheckout(t, 'sha1', async ({ git, root }) => {
    await writeFile(join(root, 'mine.md'), 'retained');
    await git('stash', 'push', '--include-untracked', '-m', 'mine');
  });
  await t.load([done]);
  return { t, sessions, project: result.value, root, worktreeId, git };
}

it('L06 AC 21 / L20 AC 19: a stash applied during driver teardown survives rewind', async () => {
  const { t, sessions, project, root, worktreeId, git } = await observeCheckout();
  const release = sessions.leave.bind(sessions);
  const wait = vi.spyOn(sessions, 'leave').mockImplementation(() => {});
  let pending: string | undefined;
  try {
    const { runId, conversationId, messageId } = await send(t, worktreeId, 'Finishing');
    pending = runId;
    await t.waitForRun(runId);
    await expect.poll(() => wait.mock.calls).toContainEqual([runId]);
    expect(sessions.busy(worktreeId)).toBe(true);
    const applied = project.service.stashPop(
      { worktreeId, index: 0 },
      { clientId: 'test', principal: 'local-desktop' },
    );
    release(runId);
    pending = undefined;
    await Promise.all([applied, sessions.drain()]);
    expect(await git('stash', 'list')).toBe('');
    expect(await readFile(join(root, 'mine.md'), 'utf8')).toBe('retained');
    const result = await t.client.sessions.rewind({
      conversationId,
      toMessageId: messageId,
      files: 'restore',
    });
    expect(result.value.restoredPaths).toEqual([]);
    expect(await readFile(join(root, 'mine.md'), 'utf8')).toBe('retained');
  } finally {
    wait.mockRestore();
    if (pending) release(pending);
  }
});

it.each(['clear', 'delete message', 'delete conversation'] as const)(
  'L06 AC 21: %s cannot detach the conversation while Git restores the checkout',
  async (action) => {
    const { t, project, sessions, worktreeId } = await observeCheckout();
    const { runId, conversationId, messageId } = await send(t, worktreeId, 'Restoring');
    await t.waitForRun(runId);
    await sessions.drain();
    const access = project.projects.access;
    const restore = access.restoreCheckpoint.bind(access);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = vi.spyOn(access, 'restoreCheckpoint').mockImplementation(async (...args) => {
      await gate;
      return restore(...args);
    });
    const rewind = t.client.sessions
      .rewind({ conversationId, toMessageId: messageId, files: 'restore' })
      .catch(toKodaError);
    try {
      await expect.poll(() => pending.mock.calls.length).toBe(1);
      const competing = {
        clear: () => t.client.sessions.clear({ conversationId }),
        'delete message': () => t.client.messages.delete({ messageId }),
        'delete conversation': () => t.client.conversations.delete({ id: conversationId }),
      };
      const cleared = await competing[action]().catch(toKodaError);
      release();
      const result = await rewind;
      expect(cleared).toMatchObject({ code: 'conversation.busy' });
      expect(result).toMatchObject({
        value: { composerText: 'Review this project for Restoring' },
      });
      await expect(t.client.sessions.clear({ conversationId })).resolves.toHaveProperty(
        'value.sessionId',
      );
    } finally {
      release();
      await rewind;
      pending.mockRestore();
    }
  },
);
