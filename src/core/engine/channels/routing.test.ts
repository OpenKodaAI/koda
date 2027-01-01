import { agentNameKey } from '@koda/contracts/entities/agent';
import type { Id } from '@koda/contracts/ids';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { parseMentions } from './mentions';
import { channelHarness, type ChannelHarness } from './testing';

let h: ChannelHarness;
let ada: Id<'agt'>;
let bob: Id<'agt'>;
let cleo: Id<'agt'>;
beforeEach(() => {
  h = channelHarness(migratedTestDb());
  ada = h.addAgent('Ada').agentId;
  bob = h.addAgent('Bob').agentId;
  cleo = h.addAgent('Cleo').agentId;
});
afterEach(() => h.close());

const agentsOf = (id: string) => h.runsOf(id).map((r) => r['agent_id']);

it('L19 AC 1: a message that names nobody starts one run, the lead, with the channel tools', () => {
  const team = h.team(ada, bob, cleo);
  const sent = h.send(team, 'How far is the report?');
  expect(agentsOf(team)).toEqual([ada]);
  expect(h.workers()).toEqual([]);
  expect(h.request(sent.messageId)).toMatchObject({ mode: 'routed', root_run_id: sent.runId });
  expect(h.available(sent.runId)).toEqual([
    'channel_assign',
    'channel_cancel',
    'channel_reply',
    'channel_transfer',
    'delegate',
  ]);
});

it('L19 AC 1: outside a channel the run gets none of the channel tools', () => {
  const dm = h.addAgent('Dora').conversationId;
  const sent = h.send(dm, 'Hi');
  expect(h.available(sent.runId)).toEqual(['delegate']);
  expect(h.db.conn.prepare('select count(*) from channel_requests').pluck().get()).toBe(0);
});

it('L19 AC 2: two mentioned members answer and the lead does not', () => {
  const team = h.team(ada, bob, cleo);
  const sent = h.send(team, '@cleo and @Bob: look at this. @cleo first.');
  expect(agentsOf(team)).toEqual([cleo, bob]);
  expect(h.request(sent.messageId)).toMatchObject({ mode: 'mentioned', root_run_id: null });
  expect(h.workers().map((w) => [w.origin, w.agent_id])).toEqual([
    ['mention', cleo],
    ['mention', bob],
  ]);
  expect(h.available(sent.runId)).toEqual(['delegate']);
  expect(h.eventNames('worker.')).toEqual([]);
});

it('L19 AC 3: @everyone answers one after another in member order, without cards', () => {
  const dora = h.addAgent('Dora').agentId;
  const team = h.team(ada, bob, cleo, dora);
  const sent = h.send(team, 'Hello @everyone');
  expect(h.request(sent.messageId)).toMatchObject({ mode: 'everyone' });
  const order: unknown[] = [];
  for (let i = 0; i < 4; i += 1) {
    const running = h.runsOf(team).filter((r) => r['status'] === 'running');
    expect(running).toHaveLength(1);
    order.push(running[0]?.['agent_id']);
    h.end(String(running[0]?.['id']), 'Hi');
  }
  expect(order).toEqual([ada, bob, cleo, dora]);
  expect(new Set(h.runsOf(team).map((r) => r['session_id'])).size).toBe(1);
  expect(h.messages(team).flatMap((m) => m.blocks.filter((b) => b.type === 'worker'))).toEqual([]);
  expect(h.request(sent.messageId)).toMatchObject({ state: 'settled', followup_run_id: null });
});

it('L19 AC 4: a mentioned agent from outside joins, with one notice after the message', () => {
  const team = h.team(ada);
  h.send(team, 'Can @Bob help?');
  h.send(team, 'And again, @Bob');
  expect(h.messages(team).map((m) => m.notice ?? m.text)).toEqual([
    'Can @Bob help?',
    { kind: 'agent-joined', agentId: bob },
    'And again, @Bob',
  ]);
  expect(agentsOf(team)).toEqual([bob, bob]);
  expect(h.core.channels.members.list(team).map((m) => m.agentId)).toEqual([ada, bob]);
  expect(h.eventNames('channel.member_added')).toHaveLength(2);
});

it('L19 AC 4: a mention that would be the thirteenth member writes nothing', () => {
  const more = Array.from({ length: 11 }, (_, i) => h.addAgent(`M${String(i)}`).agentId);
  const team = h.team(ada, ...more);
  expect(() => h.send(team, '@Bob hello')).toThrow(
    expect.objectContaining({ code: 'channel.too_many_members' }),
  );
  expect(h.messages(team)).toEqual([]);
  expect(h.runsOf(team)).toEqual([]);
});

it('L19 AC 13: a mention an agent writes starts nothing and adds nobody', async () => {
  const team = h.team(ada, bob);
  const sent = h.send(team, 'Go');
  await h.call('channel_reply', sent.runId, { markdown: '@Bob and @Cleo, please look' });
  h.end(sent.runId, 'I asked @Bob, @everyone');
  expect(h.runsOf(team)).toHaveLength(1);
  expect(h.workers()).toEqual([]);
  expect(h.core.channels.members.list(team)).toHaveLength(2);
});

it('L19 AC 22: a direct answer has no card and no caller, and neither has a transfer', async () => {
  const team = h.team(ada, bob, cleo);
  h.end(h.send(team, '@Bob hi').runId, 'Hi');
  const sent = h.send(team, 'Who owns this?');
  const { output } = await h.call('channel_transfer', sent.runId, {
    agentId: cleo,
    note: 'Yours, I think',
  });
  expect(output).toMatchObject({ transferred: true });
  const rows = h.workers();
  expect(rows.map((w) => [w.origin, w.agent_id, w.state])).toEqual([
    ['mention', bob, 'finished'],
    ['mention', cleo, 'queued'],
  ]);
  for (const row of rows)
    expect(row).toMatchObject({
      block_message_id: null,
      block_index: null,
      parent_run_id: null,
      worker_conversation_id: null,
    });
  expect(h.core.channels.hooks.endsRun(sent.runId)).toBe(true);
  await expect(
    h.call('channel_transfer', sent.runId, { agentId: bob, note: 'Or yours' }),
  ).rejects.toMatchObject({ code: 'channel.assign_limit' });
  h.end(sent.runId);
  const next = h.runsOf(team).at(-1);
  expect(next).toMatchObject({ agent_id: cleo, status: 'running', purpose: 'chat' });
  expect(h.core.channels.payload(String(next?.['id']))).toContain('Yours, I think');
});

it('L19 AC 25: an archived member is left out, and an archived lead refuses the message', async () => {
  const team = h.team(ada, bob, cleo);
  h.agents.set(bob, { ...h.agents.get(bob)!, state: 'archived' });
  h.send(team, '@everyone, status?');
  expect(agentsOf(team)).toEqual([ada, cleo]);
  const other = h.team(ada, cleo);
  h.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into conversation_members (conversation_id, agent_id, role, joined_at, joined_via,
           joined_by, position) values (?, ?, 'member', 0, 'added', 'local-desktop', 9)`,
      )
      .run(other, bob),
  );
  const lead = h.send(other, 'Go').runId;
  await expect(
    h.call('channel_assign', lead, { agentId: bob, instruction: 'x' }),
  ).rejects.toMatchObject({ code: 'channel.not_member' });
  await expect(h.call('delegate', lead, { agent_id: bob, instruction: 'x' })).rejects.toMatchObject(
    { code: 'worker.target_not_allowed' },
  );
  h.agents.set(ada, { ...h.agents.get(ada)!, state: 'archived' });
  expect(() => h.send(other, 'Hello?')).toThrow(
    expect.objectContaining({ code: 'agent.archived' }),
  );
});

it('a message for another agent waits behind the run instead of steering it', () => {
  const team = h.team(ada, bob);
  const first = h.send(team, 'Go');
  const extra = { delivery: 'steer' as const };
  expect(h.send(team, 'Faster', 'local-desktop', extra).disposition).toBe('steered');
  expect(h.send(team, '@Bob you too', 'local-desktop', extra).disposition).toBe('queued_no_steer');
  expect(h.db.conn.prepare('select count(*) from channel_requests').pluck().get()).toBe(2);
  expect(h.status(first.runId)).toBe('running');
});

it('names with spaces win over shorter ones, and an address or a longer word is no mention', () => {
  const known = ['ann', 'ann lee', 'ávila'].map((name) => ({
    ...h.agents.get(ada)!,
    id: name,
    name,
  }));
  const find = (key: string) => known.find((a) => agentNameKey(a.name) === key);
  const ids = (text: string) => parseMentions(text, find).agents.map((a) => a.id);
  expect(ids('@Ann Lee, please')).toEqual(['ann lee']);
  expect(ids('@Ann Leeds')).toEqual(['ann']);
  expect(ids('@Annabel')).toEqual([]);
  expect(ids('me@ann.example')).toEqual([]);
  expect(ids('(@ÁVILA) and @ann.')).toEqual(['ávila', 'ann']);
  expect(parseMentions('hi @Everyone!', find).everyone).toBe(true);
  expect(parseMentions('@everyones', find).everyone).toBe(false);
});

it('L19 AC 40: a member that fails does not silence the others who answer the same message', () => {
  const team = h.team(ada, bob, cleo);
  h.send(team, 'Hello @everyone');
  h.send(team, '@Bob: and another thing');
  const running = () => h.runsOf(team).find((r) => r['status'] === 'running');
  h.fail(String(running()?.['id']), 'provider.server_error');
  expect(running()).toMatchObject({ agent_id: bob });
  h.end(String(running()?.['id']), 'Hi');
  // The last answer to that message failed: now a person decides about what waits.
  h.fail(String(running()?.['id']), 'provider.server_error');
  expect(running()).toBeUndefined();
  expect(h.runsOf(team).filter((r) => r['status'] === 'queued')).toHaveLength(1);
});
