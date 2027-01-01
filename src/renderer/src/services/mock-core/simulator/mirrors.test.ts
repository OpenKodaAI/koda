import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { createMockCore, fixtureId } from '..';
import { dispatch } from '../runtimes/policy';

/** A conversation on `mac-mini`, which has a Koda of its own (L24b §5.24, §5.25). */

const host = fixtureId('hst', 'mac-mini') as `hst_${string}`;
const key = () => crypto.randomUUID();
const blank = { providerConnectionId: null, permissionMode: null } as Conversation;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-18T15:20:00') });
});
afterEach(() => {
  vi.useRealTimers();
});

async function open(runtime: 'native' | 'cli' = 'native') {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  const { client } = core;
  const agent = core.state.agents.find(
    ({ id, permissions }) =>
      (dispatch(core.state, id, blank, permissions.mode).runtime === 'native') ===
      (runtime === 'native'),
  );
  const { value } = await client.conversations.create({
    ...{ kind: 'session', title: 'On the mini', agentIds: [agent!.id], hostId: host },
    idempotencyKey: key(),
  });
  const conversationId = value.id;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    core,
    client,
    conversationId,
    pass,
    say: async (text: string) =>
      (
        await client.sessions.send({
          conversationId,
          text,
          delivery: 'queue',
          idempotencyKey: key(),
        })
      ).value,
    /** What the transcript shows, and how far each message of the person is. */
    said: async () =>
      (await client.messages.list({ conversationId })).items
        .filter((row) => row.author.kind === 'user')
        .map((row) => {
          const [block] = row.blocks;
          return [block?.type === 'text' ? block.markdown : '', row.pending?.state ?? 'there'];
        }),
    mirror: async () =>
      (await client.conversations.get({ id: conversationId })).conversation.mirror,
    async away() {
      await client.hosts.disconnect({ id: host, idempotencyKey: key() });
    },
    async back() {
      const connected = client.hosts.connect({ id: host, idempotencyKey: key() });
      await pass(2_000);
      await connected;
    },
  };
}

it('shows a message on its way until the host has it, and then the run', async () => {
  const t = await open();
  const sent = await t.say('Hello');
  expect(await t.said()).toEqual([['Hello', 'sending']]);
  expect(await t.mirror()).toEqual({ hostId: host, syncState: 'live' });
  await t.pass(300);
  expect(await t.said()).toEqual([['Hello', 'there']]);
  expect((await t.client.runs.get({ id: sent.runId })).inputMessageId).toBe(sent.messageId);
});

it('keeps what is said to a host that is away, in order, and gives it when it is back', async () => {
  const t = await open();
  await t.say('One');
  await t.pass(60_000);
  await t.away();
  expect(await t.mirror()).toMatchObject({ syncState: 'behind' });
  await t.say('Two');
  const three = await t.say('Three');
  await t.say('Four');
  await t.pass(60_000);
  const waits = [
    ['One', 'there'],
    ['Two', 'waiting'],
    ['Three', 'waiting'],
    ['Four', 'waiting'],
  ];
  expect(await t.said()).toEqual(waits);
  await t.client.messages.delete({ messageId: three.messageId, idempotencyKey: key() });
  await t.back();
  await t.pass(5_000);
  expect(await t.mirror()).toMatchObject({ syncState: 'live' });
  expect(await t.said()).toEqual([
    ['One', 'there'],
    ['Two', 'there'],
    ['Four', 'there'],
  ]);
});

it('refuses what only the host can do while it is away', async () => {
  const t = await open();
  const { messageId } = await t.say('One');
  await t.pass(60_000);
  await t.away();
  const { conversationId } = t;
  const again = { idempotencyKey: key() };
  const { client } = t;
  for (const work of [
    () => client.messages.react({ messageId, emoji: '🎉', on: true, ...again }),
    () =>
      client.sessions.rewind({ conversationId, toMessageId: messageId, files: 'keep', ...again }),
    () => client.queue.continue({ conversationId, ...again }),
    () => client.conversations.fork({ fromMessageId: messageId, ...again }),
    () => client.sessions.send({ conversationId, text: 'Now', delivery: 'steer', ...again }),
  ])
    await expect(work()).rejects.toMatchObject({ code: 'host.offline' });
});

it('nothing of a run arrives while the host is away', async () => {
  const t = await open();
  const { runId } = await t.say('Work');
  await t.pass(400);
  const { state } = await t.client.runs.get({ id: runId });
  expect(state).toBe('running');
  await t.away();
  await t.pass(120_000);
  expect((await t.client.runs.get({ id: runId })).state).toBe('running');
  await t.back();
  await t.pass(120_000);
  expect((await t.client.runs.get({ id: runId })).state).toBe('completed');
});

it('goes on from the copy after a cut', async () => {
  const t = await open();
  await t.say('One');
  await t.pass(60_000);
  const { state } = t.core;
  state.putConversation({
    ...state.conversation(t.conversationId),
    mirror: { hostId: host, syncState: 'detached' },
  });
  const { conversationId } = t;
  await t.client.hosts.reattachMirror({ conversationId, idempotencyKey: key() });
  expect(await t.mirror()).toMatchObject({ syncState: 'behind' });
  await t.pass(1_000);
  expect(await t.mirror()).toMatchObject({ syncState: 'live' });
});

it('says why a host does not take a message, and sends it again or takes it back', async () => {
  const t = await open('cli');
  const { runId, messageId } = await t.say('Hello');
  await t.pass(400);
  const waiting = async () =>
    (await t.client.messages.list({ conversationId: t.conversationId })).items;
  expect(await waiting()).toMatchObject([
    { id: messageId, pending: { state: 'failed', runId, code: 'runtime.host_login_missing' } },
  ]);
  const { value } = await t.client.runs.retry({ runId, idempotencyKey: key() });
  expect(await waiting()).toMatchObject([{ pending: { state: 'sending', runId: value.runId } }]);
  await t.pass(400);
  const [again] = await waiting();
  expect(again?.id).not.toBe(messageId);
  await t.client.messages.delete({ messageId: again!.id, idempotencyKey: key() });
  expect(await waiting()).toEqual([]);
});
