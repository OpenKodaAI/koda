import type { Id } from '@koda/contracts/ids';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createSessionsService } from '../runs/service';
import { channelHarness, type ChannelHarness } from './testing';

let h: ChannelHarness;
let ada: Id<'agt'>;
let bob: string;
let cleo: string;
let team: string;
beforeEach(() => {
  h = channelHarness(migratedTestDb());
  ada = h.addAgent('Ada').agentId;
  bob = h.addAgent('Bob').agentId;
  cleo = h.addAgent('Cleo').agentId;
  team = h.team(ada, bob, cleo);
});
afterEach(() => h.close());

const assign = async (runId: string, agentId: string, extra = {}) =>
  (
    (await h.call('channel_assign', runId, { agentId, instruction: 'Do it', ...extra })).output as {
      workerId: string;
    }
  ).workerId;

/** A lead that gave two members work, both of them running. */
async function two(extra = {}) {
  const sent = h.send(team, 'Compare the two');
  const a = await assign(sent.runId, bob, extra);
  const b = await assign(sent.runId, cleo, extra);
  h.pass();
  return { ...sent, a, b };
}
const followups = () =>
  h.runsOf(team).filter((r) => String(r['start_key']).startsWith('followup:'));

it('L19 AC 7: two results bring the lead back once, with both of them', async () => {
  const { runId, messageId, a, b } = await two();
  h.end(runId, 'Both are at it');
  h.end(a, 'Red is faster');
  expect(followups()).toEqual([]);
  h.end(b, 'Blue is cheaper');
  const [next, more] = followups();
  expect(more).toBeUndefined();
  expect(next).toMatchObject({
    agent_id: ada,
    purpose: 'chat',
    root_run_id: runId,
    parent_run_id: runId,
    status: 'running',
    trigger: 'channel',
  });
  const payload = h.core.channels.payload(String(next?.['id']));
  expect(payload).toContain('Red is faster');
  expect(payload).toContain('Blue is cheaper');
  expect(h.request(messageId)).toMatchObject({ state: 'open', followup_round: 1 });
  h.end(String(next?.['id']), 'Red it is');
  expect(h.request(messageId)).toMatchObject({ state: 'settled' });
  h.core.channels.tick();
  h.core.channels.recompute();
  expect(followups()).toHaveLength(1);
});

it('L19 AC 7: work the follow-up gives out brings it back once more, and no more', async () => {
  const { runId, messageId, a, b } = await two();
  h.end(runId);
  h.end(a, 'A');
  h.end(b, 'B');
  const first = String(followups()[0]?.['id']);
  const third = await assign(first, bob, { synthesize: true });
  h.pass();
  h.end(third, 'Third result');
  expect(followups()).toHaveLength(1);
  h.end(first, 'One more look');
  expect(followups()).toHaveLength(2);
  const second = String(followups()[1]?.['id']);
  const payload = h.core.channels.payload(second);
  expect(payload).toContain('Third result');
  expect(payload).not.toContain('Final message:\nA');
  h.end(second, 'Done');
  expect(followups()).toHaveLength(2);
  expect(h.request(messageId)).toMatchObject({ state: 'settled', followup_round: 2 });
});

it('L19 AC 7: a follow-up lost before it was queued is queued at the next start, once', async () => {
  const { runId, messageId, a, b } = await two();
  h.end(runId);
  h.end(a, 'A');
  // The Core died after the worker's run ended: its row and the request never heard of it.
  h.say(b, 'B');
  h.db.write((tx) =>
    tx.conn.prepare("update runs set status = 'completed', ended_at = 1 where id = ?").run(b),
  );
  expect(followups()).toEqual([]);
  h.core.channels.recompute();
  h.core.channels.recompute();
  expect(h.worker(b)).toMatchObject({ state: 'finished', summary: 'B' });
  expect(followups()).toHaveLength(1);
  expect(h.request(messageId)).toMatchObject({ followup_round: 1 });
});

it('L19 AC 7: the follow-up, the worker and the request commit together', async () => {
  const { runId, a, b } = await two();
  h.end(runId);
  h.end(a, 'A');
  h.say(b, 'B');
  expect(() =>
    h.db.write((tx) => {
      h.core.transitions.apply(b, 'final', 'system', {}, tx);
      throw new Error('killed');
    }),
  ).toThrow('killed');
  expect(h.status(b)).toBe('running');
  expect(h.worker(b).state).toBe('running');
  expect(followups()).toEqual([]);
});

it('L19 AC 7: while everything is stopped no follow-up starts, and it starts afterwards', async () => {
  const { runId, messageId, a, b } = await two();
  h.end(runId);
  h.end(a, 'A');
  h.engage(true);
  h.end(b, 'B');
  expect(followups()).toEqual([]);
  expect(h.request(messageId)).toMatchObject({ state: 'open' });
  h.core.channels.tick();
  expect(followups()).toEqual([]);
  h.engage(false);
  h.core.channels.tick();
  expect(followups()).toHaveLength(1);
});

it('L19 AC 7: a lead that said it needs no result back is not called again', async () => {
  const { runId, messageId, a, b } = await two({ synthesize: false });
  h.end(runId);
  h.end(a, 'A');
  h.end(b, 'B');
  expect(followups()).toEqual([]);
  expect(h.request(messageId)).toMatchObject({ state: 'settled' });
});

it('L19 AC 26: a follow-up that reads a tainted result starts tainted', async () => {
  const { runId, a, b } = await two();
  h.end(runId);
  h.taint(h.worker(a).session_id, 'tainted');
  h.end(a, 'A');
  const session = h.run(runId)['session_id'] as string;
  h.levels.set(session, 'clean');
  h.end(b, 'B');
  expect(followups()).toHaveLength(1);
  expect(h.levels.get(session)).toBe('tainted');
});

it('a follow-up keeps what the root run answers for', async () => {
  h.agents.set(ada, { ...h.agents.get(ada)!, permissionMode: 'plan' });
  const { runId, a, b } = await two();
  h.agents.set(ada, { ...h.agents.get(ada)!, permissionMode: 'full-access' });
  h.end(runId);
  h.end(a, 'A');
  h.end(b, 'B');
  expect(followups()[0]).toMatchObject({
    permission_mode: 'plan',
    initiating_principal: 'local-desktop',
    instruction_source: h.run(runId)['instruction_source'],
    unattended: 0,
  });
});

it('retrying a failed answer opens its request again', async () => {
  const sent = h.send(team, '@Bob, look');
  h.say(sent.runId, 'Let me');
  h.fail(sent.runId, 'provider.server_error');
  expect(h.request(sent.messageId)).toMatchObject({ state: 'settled' });
  const { runId } = (
    await createSessionsService(h.core, (id) => h.conversations.get(id)).retry(
      { runId: sent.runId },
      'local-desktop',
    )
  ).value;
  expect(h.request(sent.messageId)).toMatchObject({ state: 'open' });
  expect(h.workers()).toEqual([expect.objectContaining({ run_id: runId })]);
  h.core.commands.continueQueue(team, 'local-desktop');
  h.pass();
  h.end(runId, 'There');
  expect(h.workers()[0]).toMatchObject({ state: 'finished' });
  expect(h.request(sent.messageId)).toMatchObject({ state: 'settled' });
});
