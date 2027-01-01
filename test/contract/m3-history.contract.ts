import { describe, expect, it } from 'vitest';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { RunView } from '@koda/contracts/entities/session';
import { agentForm } from './real-core';
import { LEGS, freshTeam, type ContractBackend } from './transport';

const current = (message: MessageEntity) => message.branch !== 'rewound' && !message.notice;

async function open(backend: ContractBackend, ...answers: string[]) {
  const { client, model } = backend;
  if (!model) throw new Error('expected the active test model');
  await client.test.fakeModel.load({
    connectionId: model.providerId,
    script: {
      turns: answers.map((text) => ({ stream: [{ text }], usage: { input: 1, output: 1 } })),
    },
  });
  const form = { ...agentForm(model, 'ask'), name: 'History' };
  const { value: agent } = await client.agents.create({ form });
  const {
    value: { id: conversationId },
  } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const list = () => client.messages.list({ conversationId });
  async function completed(id: RunView['id']) {
    await expect
      .poll(async () => (await client.runs.get({ id })).state, { timeout: 15_000 })
      .toBe('completed');
    const messages = (await list()).items.filter(current);
    const answer = messages.at(-1);
    if (answer?.author.kind !== 'agent') throw new Error('expected an agent reply');
    return answer;
  }
  async function send(text: string) {
    const { value } = await client.sessions.send({
      conversationId,
      text,
      uploadIds: [],
      delivery: 'queue',
    });
    return { ...value, answer: await completed(value.runId) };
  }
  return { client, conversationId, list, completed, send };
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`version history on the ${leg.name} Core`, () => {
    const team = freshTeam(leg.factory);
    it('L06 §3.2: a session is independent of its agent DM and never accepts an unknown checkout', async () => {
      const { client } = team();
      const [agent] = (await client.agents.list({})).items;
      if (!agent) throw new Error('expected a team');
      const body = { kind: 'session' as const, agentIds: [agent.id] };
      const { value: one } = await client.conversations.create(body);
      const { value: two } = await client.conversations.create({ ...body, title: 'Review' });
      expect(one).toMatchObject({ kind: 'session', title: '', titleSource: 'derived' });
      expect(two).toMatchObject({ kind: 'session', title: 'Review', titleSource: 'user' });
      expect(one.id).not.toBe(two.id);
      expect((await client.conversations.get({ id: two.id })).conversation).toEqual(two);
      await expect(
        client.conversations.create({ ...body, worktreeId: 'wtr_01JH0000000000000000000000' }),
      ).rejects.toMatchObject({ code: 'code.worktree_not_found' });
      expect((await client.conversations.finish({ id: one.id })).value.status).toBe('finished');
    });
    it('L06 §5.7: retry by message and by run keeps one version chain with one visible reply', async () => {
      const { client, conversationId, send, list, completed } = await open(
        team(),
        'first reply',
        'second reply',
        'final reply',
      );
      const original = await send('try this');
      const { value: second } = await client.runs.retry({ messageId: original.answer.id });
      expect(second.rewound).toBe(false);
      const next = await completed(second.runId);
      expect(next.versionOf).toBe(original.answer.id);
      const { value: last } = await client.runs.retry({ runId: second.runId });
      const final = await completed(last.runId);
      expect(final.versionOf).toBe(original.answer.id);
      const versions = await client.messages.versions({ messageId: final.id });
      expect(versions.map((row) => [row.id, row.status])).toEqual([
        [original.answer.id, 'superseded'],
        [next.id, 'superseded'],
        [final.id, 'complete'],
      ]);
      expect(await client.messages.versions({ messageId: original.answer.id })).toEqual(versions);
      const visible = [original.messageId, final.id];
      expect((await list()).items.filter(current).map((row) => row.id)).toEqual(visible);
      const around = await client.messages.around({ conversationId, messageId: final.id });
      expect(around.items.filter(current).map((row) => row.id)).toEqual(visible);
      await expect(client.runs.retry({ messageId: original.answer.id })).rejects.toMatchObject({
        code: 'message.not_retryable',
      });
      await expect(client.runs.retry({ messageId: original.messageId })).rejects.toMatchObject({
        code: 'message.not_retryable',
      });
      await expect(client.runs.retry({ runId: original.runId })).rejects.toMatchObject({
        code: 'message.not_retryable',
      });
    });

    it('L06 §5.7: retry of an earlier answer rewinds before its prompt and resends only that prompt', async () => {
      const { client, send, list, completed } = await open(team(), 'old', 'later', 'replacement');
      const first = await send('start');
      const later = await send('later');
      const before = await list();
      const { value: retry } = await client.runs.retry({ messageId: first.answer.id });
      expect(retry.rewound).toBe(true);
      const reply = await completed(retry.runId);
      expect(reply.versionOf).toBeUndefined();
      const after = await list();
      expect(after.asOf.sessionId).not.toBe(before.asOf.sessionId);
      expect(
        after.items.filter((row) => row.branch === 'rewound' && !row.notice).map((row) => row.id),
      ).toEqual([first.messageId, first.answer.id, later.messageId, later.answer.id]);
      const active = after.items.filter(current);
      expect(active).toHaveLength(2);
      expect(active[0]?.blocks).toEqual([{ type: 'text', markdown: 'start' }]);
      expect(active[1]?.blocks).toEqual([{ type: 'text', markdown: 'replacement' }]);
    });

    it('L06 §5.7: refusing a retry leaves the original branch and session intact', async () => {
      const { client, send, list } = await open(team(), 'old', 'later');
      const first = await send('start');
      await send('later');
      await client.guardrails.engageKillSwitch({});
      const before = await list();
      await expect(client.runs.retry({ messageId: first.answer.id })).rejects.toMatchObject({
        code: 'guardrail.killed',
      });
      expect(await list()).toEqual(before);
    });

    it('L06 AC 43: deleting a prompt in a closed session removes its body from cursor replay', async () => {
      const { client, conversationId, send, list } = await open(team(), 'short reply');
      const { asOf: after } = await list();
      const prompt = 'discard this example';
      const { messageId } = await send(prompt);
      await client.sessions.clear({ conversationId });
      await client.messages.delete({ messageId });
      const events = await client.sessions.events({ conversationId, after });
      const previous = [];
      for await (const frame of events) {
        if (frame.kind === 'session.switched') break;
        if (frame.kind === 'event' && frame.sessionId === after.sessionId) previous.push(frame);
      }
      expect(previous).toContainEqual(
        expect.objectContaining({ type: 'message.deleted', payload: { messageId } }),
      );
      expect(JSON.stringify(previous)).not.toContain(prompt);
      const page = await client.messages.list({ conversationId, sessionId: after.sessionId });
      expect(page.items.find((row) => row.id === messageId)).toMatchObject({
        status: 'deleted',
        blocks: [],
      });
    });

    it.each(['finish', 'archive'] as const)(
      'L06 §4.3: %s on a fork is idempotent and a new message reopens it',
      async (command) => {
        const { client, conversationId, send } = await open(team(), 'first', 'second');
        const source = await send('start');
        await expect(client.conversations.finish({ id: conversationId })).rejects.toMatchObject({
          code: 'conversation.kind_unsupported',
        });
        const { value: fork } = await client.conversations.fork({
          fromMessageId: source.answer.id,
        });
        const key = { id: fork.id };
        const { value: finished } = await client.conversations.finish(key);
        expect(finished).toMatchObject({
          status: 'finished',
          finishedAt: expect.any(String),
          archivedAt: null,
        });
        expect((await client.conversations.finish(key)).value).toEqual(finished);
        const { value: archived } = await client.conversations.archive(key);
        expect(archived).toMatchObject({
          status: 'archived',
          finishedAt: finished.finishedAt,
          archivedAt: expect.any(String),
        });
        expect((await client.conversations.archive(key)).value).toEqual(archived);
        expect((await client.conversations.finish(key)).value).toEqual(archived);
        const active = { status: 'active', finishedAt: null, archivedAt: null };
        const { value: reopened } = await client.conversations.reopen(key);
        expect(reopened).toMatchObject(active);
        expect((await client.conversations.reopen(key)).value).toEqual(reopened);
        await client.conversations[command](key);
        const { value: sent } = await client.sessions.send({
          conversationId: fork.id,
          text: 'continue',
          uploadIds: [],
          delivery: 'queue',
        });
        await expect
          .poll(async () => (await client.runs.get({ id: sent.runId })).state, { timeout: 15_000 })
          .toBe('completed');
        expect((await client.conversations.get(key)).conversation).toMatchObject(active);
      },
    );

    it('L06 AC 23, 24, 71: a fork survives source rewind and clear, and the old transcript stays readable', async () => {
      const { client, conversationId, send, list } = await open(team(), 'reply 1', 'reply 2');
      const first = await send('question 1');
      const later = await send('question 2');
      const original = await list();
      const { value: fork } = await client.conversations.fork({ fromMessageId: first.answer.id });
      expect(fork).toMatchObject({ origin: 'fork', parentConversationId: conversationId });
      const readFork = async () =>
        (await client.messages.list({ conversationId: fork.id })).items.filter(current);
      const copied = await readFork();
      expect(copied.map((row) => row.blocks)).toEqual(
        original.items.slice(0, 2).map((row) => row.blocks),
      );
      expect(copied.map((row) => row.id)).not.toContain(first.messageId);
      const rewind = (toMessageId: MessageEntity['id']) =>
        client.sessions.rewind({ conversationId, toMessageId, files: 'keep' });
      const { value: back } = await rewind(later.messageId);
      expect(back).toMatchObject({ composerText: 'question 2', restoredPaths: [] });
      expect((await list()).items.filter(current).map((row) => row.id)).toEqual([
        first.messageId,
        first.answer.id,
      ]);
      const active = async () =>
        (await client.sessions.list({ conversationId })).find((row) => row.status === 'active');
      expect(await active()).toMatchObject({
        id: back.sessionId,
        reason: 'rewind',
        seed: 'inherit',
      });
      const { value: ancestor } = await rewind(first.messageId);
      expect(ancestor.composerText).toBe('question 1');
      const folded = await list();
      expect(folded.items.filter(current)).toHaveLength(0);
      expect(folded.items.filter((row) => row.branch === 'rewound').map((row) => row.id)).toEqual(
        original.items.map((row) => row.id),
      );
      const { value: cleared } = await client.sessions.clear({ conversationId });
      expect(await active()).toMatchObject({
        id: cleared.sessionId,
        reason: 'clear',
        seed: 'empty',
      });
      await expect(rewind(first.messageId)).rejects.toMatchObject({ code: 'rewind.invalid_point' });
      expect((await list()).items.filter(current)).toHaveLength(0);
      const old = await client.messages.list({
        conversationId,
        sessionId: original.asOf.sessionId,
      });
      expect(old.items.map((row) => row.id)).toEqual(original.items.map((row) => row.id));
      const around = await client.messages.around({ conversationId, messageId: first.messageId });
      expect(around.items).toEqual(old.items);
      await expect(
        client.messages.list({ conversationId: fork.id, sessionId: original.asOf.sessionId }),
      ).rejects.toMatchObject({ code: 'session.not_found' });
      expect(await readFork()).toEqual(copied);
    });
  });
}
