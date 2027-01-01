import type { Id } from '@koda/contracts/ids';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { LISTENING_MS } from './listening';
import type { ListeningCall } from './ports';
import { channelHarness, type ChannelHarness } from './testing';

/** L19 §5.1.1: every member reads a message that names nobody, and the ones it concerns answer. */

let h: ChannelHarness;
let ada: Id<'agt'>;
let bob: Id<'agt'>;
let cleo: Id<'agt'>;
let asked: ListeningCall[];
let answer: (text: string | null) => Promise<void>;
let listens: boolean;

beforeEach(() => {
  asked = [];
  listens = true;
  const waiting: ((text: string | null) => void)[] = [];
  h = channelHarness(migratedTestDb(), {
    deps: {
      listens: () => listens,
      listen: (call) =>
        new Promise((resolve) => {
          asked.push(call);
          waiting.push(resolve);
        }),
    },
  });
  answer = async (text) => {
    waiting.shift()?.(text);
    await vi.waitFor(() =>
      expect(h.core.channels.hooks.waits(asked.at(-1)?.runId ?? '')).toBe(false),
    );
    h.pass();
  };
  ada = h.addAgent('Ada').agentId;
  bob = h.addAgent('Bob').agentId;
  cleo = h.addAgent('Cléo').agentId;
});
afterEach(() => h.close());

const queue = (id: string) =>
  h.db.conn
    .prepare(
      `select a.name || ' ' || r.status from runs r join agents a on a.id = r.agent_id
        where r.conversation_id = ? order by r.queue_ord`,
    )
    .pluck()
    .all(id);
const running = (id: string) => h.runsOf(id).find((r) => r['status'] === 'running');

it('L19 AC 36: waits for the decision, and the member it names answers in place of the lead', async () => {
  const team = h.team(ada, bob, cleo);
  const sent = h.send(team, 'Is the contrast of the button enough?');
  expect(sent.disposition).toBe('queued');
  expect(queue(team)).toEqual(['Ada queued']);
  expect(asked[0]).toMatchObject({ runId: sent.runId });
  const open = () => h.core.store.nonTerminal(team);
  expect(open()).toMatchObject([{ id: sent.runId, listening: true }]);
  expect(asked[0]?.prompt).toContain('A1 Ada (lead)');
  expect(asked[0]?.prompt).toContain('New message:\nIs the contrast of the button enough?');
  await answer('A3');
  expect(queue(team)).toEqual(['Cléo running']);
  expect(open()[0]).not.toHaveProperty('listening');
  expect(running(team)).toMatchObject({ id: sent.runId, purpose: 'chat', trigger: 'channel' });
  expect(h.request(sent.messageId)).toMatchObject({ mode: 'routed', root_run_id: null });
  expect(h.workers()).toMatchObject([
    { origin: 'mention', agent_id: cleo, block_message_id: null },
  ]);
  h.end(sent.runId, 'It is.');
  expect(h.request(sent.messageId)).toMatchObject({ state: 'settled' });
});

it('L19 AC 36: the lead keeps its run and the others answer right behind it', async () => {
  const team = h.team(ada, bob, cleo);
  const sent = h.send(team, 'Everybody, say who you are');
  h.send(team, 'And @Bob: one more');
  await answer('A3, A1 and A2');
  expect(queue(team)).toEqual(['Ada running', 'Cléo queued', 'Bob queued', 'Bob queued']);
  expect(h.request(sent.messageId)).toMatchObject({ root_run_id: sent.runId, state: 'open' });
  expect(h.available(sent.runId)).toContain('channel_assign');
  expect(h.core.channels.turnNotes(sent.runId)).toContain('Ada (you), Cléo, Bob');
  h.end(sent.runId, 'Ada');
  const second = running(team);
  expect(second).toMatchObject({ agent_id: cleo });
  expect(h.core.channels.turnNotes(String(second?.['id']))).toContain('Ada, Cléo (you), Bob');
  h.end(String(second?.['id']), 'Cléo');
  expect(h.request(sent.messageId)).toMatchObject({ state: 'open' });
  h.end(String(running(team)?.['id']), 'Bob');
  expect(h.request(sent.messageId)).toMatchObject({ state: 'settled' });
});

it('L19 AC 37: the lead answers when nobody is chosen, and a name counts when no model can be asked', async () => {
  const team = h.team(ada, bob, cleo);
  h.end(h.send(team, 'Thanks!').runId);
  await answer('Nobody has to.');
  expect(queue(team)).toEqual(['Ada running']);
  h.end(String(running(team)?.['id']), 'Any time');

  h.send(team, 'What do you think, cleo? Not bobby.');
  await answer(null);
  expect(running(team)).toMatchObject({ agent_id: cleo });
});

it('L19 AC 37: after 15 seconds the lead answers, and a late decision changes nothing', async () => {
  const team = h.team(ada, bob);
  const sent = h.send(team, 'How far is the report?');
  h.clock.advance(LISTENING_MS - 1);
  expect(queue(team)).toEqual(['Ada queued']);
  h.clock.advance(1);
  await vi.waitFor(() => expect(h.core.channels.hooks.waits(sent.runId)).toBe(false));
  h.pass();
  expect(queue(team)).toEqual(['Ada running']);
  expect(asked[0]?.signal.aborted).toBe(true);
  await answer('A2');
  expect(queue(team)).toEqual(['Ada running']);
});

it('L19 AC 39: Stop ends the question, and nobody answers', async () => {
  const team = h.team(ada, bob);
  const sent = h.send(team, 'How far is the report?');
  h.core.commands.stop({ conversationId: team }, 'local-desktop');
  expect(asked[0]?.signal.aborted).toBe(true);
  await answer('A2');
  expect(queue(team)).toEqual(['Ada cancelled']);
  expect(h.request(sent.messageId)).toMatchObject({ state: 'cancelled' });
});

it('L19 AC 38: a member that left or sleeps does not answer', async () => {
  const team = h.team(ada, bob, cleo);
  h.send(team, 'Who can look at the chart?');
  h.core.channels.members.remove({ conversationId: team, agentId: bob }, 'local-desktop');
  await answer('A2');
  expect(queue(team)).toEqual(['Ada running']);
});

it('L19 AC 38: nobody is asked about a mention, a command, a lone lead, or with the setting off', () => {
  const team = h.team(ada, bob);
  h.send(team, '@Bob hi');
  h.send(team, '/plan the report');
  h.send(h.team(ada), 'Hello?');
  listens = false;
  h.send(team, 'How far is the report?');
  expect(asked).toEqual([]);
});
