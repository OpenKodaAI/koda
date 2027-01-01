import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { after, calls, teamDesktop, says, type ChannelDesktop } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

/** `channels.*` and `workers.*` as a client calls them (L19 §3). */

const agt = (id: string) => id as `agt_${string}`;
const cnv = (id: string) => id as `cnv_${string}`;
const wrk = (d: ChannelDesktop) => d.workers()[0]?.worker_id as `run_${string}`;
const code = (value: string) => ({ code: value });

/** Bob works for the lead and does not finish by himself. */
async function atWork(d: ChannelDesktop) {
  const [ada, bob, cleo] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Cleo')];
  const id = await d.channel([ada, bob, cleo]);
  await d.t.load([
    calls('Plan the regatta', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    { ...says('Measure the wind', '14 knots.'), delayMs: 600_000 },
  ]);
  const sent = await d.send(id, 'Plan the regatta');
  await d.until(() => d.workers()[0]?.state === 'running');
  await d.until(
    () => d.rows("select 1 from runs where id = ? and status = 'completed'", sent.runId)[0],
  );
  return { ada, bob, cleo, id, sent };
}

it('L19 AC 1: the lead gets the channel prompt with the members and the channel tools', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([says('Hello', 'Hello.')]);
  await d.send(team, 'Hello');
  await d.settled();
  expect(d.rows('select agent_id from runs')).toEqual([{ agent_id: ada }]);
  const [call] = await d.t.calls();
  const sent = JSON.stringify(call);
  expect(sent).toContain(`id ${bob}`);
  for (const name of ['channel_assign', 'channel_transfer', 'channel_reply', 'channel_cancel'])
    expect(sent).toContain(`"${name}"`);
  expect(sent).not.toContain('"channel_result"');
});

it('L19 AC 4, AC 22: a mention brings the agent in, and the members and the notice show it', async () => {
  const d = await desktop();
  const [ada, zoe] = [await d.agent('Ada'), await d.agent('Zoe')];
  const team = await d.channel([ada]);
  await d.t.load([says('look at this', 'Looking.')]);
  await d.send(team, '@Zoe look at this');
  await d.settled();
  expect(await d.t.client.channels.members({ conversationId: cnv(team) })).toEqual([
    { agentId: agt(ada), role: 'lead', busy: false },
    { agentId: agt(zoe), role: 'member', busy: false },
  ]);
  const { items } = await d.t.client.messages.list({ conversationId: cnv(team) });
  expect(items.slice(0, 3).map((m) => [m.author.kind, m.notice?.kind ?? null])).toEqual([
    ['user', null],
    ['system', 'agent-joined'],
    ['agent', null],
  ]);
  expect(d.workers()).toMatchObject([
    {
      agent_id: zoe,
      origin: 'mention',
      state: 'finished',
      block_message_id: null,
      block_index: null,
      parent_run_id: null,
    },
  ]);
  // The new member is a word to find the channel by.
  const { groups } = await d.t.client.search.query({ q: 'Zoe' });
  expect(groups.flatMap((g) => g.items.map((item) => item.entityId))).toContain(team);
});

it('L19 AC 9: Stop and Continue through the client keep one session', async () => {
  const d = await desktop();
  const { id } = await atWork(d);
  const { workers } = d.t.client;
  const workerId = wrk(d);
  const before = d.workers()[0];
  await workers.stop({ workerId });
  expect(await workers.list({ conversationId: cnv(id) })).toMatchObject({
    items: [{ workerId, state: 'stopped' }],
  });
  expect(d.rows('select status from runs where id = ?', before?.run_id)).toEqual([
    { status: 'interrupted' },
  ]);
  await expect(workers.stop({ workerId })).rejects.toMatchObject(code('worker.not_active'));
  await d.t.load([says('Near the pier', '9 knots there.')]);
  const { value } = await workers.continue({ workerId, text: 'Near the pier' });
  await d.settled();
  expect(d.workers()).toMatchObject([
    {
      worker_id: workerId,
      run_id: value.runId,
      session_id: before?.session_id,
      state: 'finished',
      summary: '9 knots there.',
    },
  ]);
  // The same session, so the model reads what it was asked first.
  const prompts = await d.prompts();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('Measure the wind');
  await expect(workers.continue({ workerId })).rejects.toMatchObject(code('worker.not_stopped'));
});

it('L19 AC 16: removing a member cancels its work here; the lead stays', async () => {
  const d = await desktop();
  const { ada, bob, id } = await atWork(d);
  const { channels } = d.t.client;
  await expect(
    channels.removeMember({ conversationId: cnv(id), agentId: agt(ada) }),
  ).rejects.toMatchObject(code('channel.cannot_remove_lead'));
  await channels.removeMember({ conversationId: cnv(id), agentId: agt(bob) });
  expect(d.workers()).toMatchObject([{ state: 'cancelled' }]);
  expect(
    (await channels.members({ conversationId: cnv(id) })).map((member) => member.agentId),
  ).not.toContain(bob);
  await d.settled();
});

it('L19 AC 25: an archived member is not asked, and an archived lead refuses the message', async () => {
  const d = await desktop();
  await d.agent('Lead of the workspace');
  const [ada, bob, cleo] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Cleo')];
  const team = await d.channel([ada, bob, cleo]);
  await d.t.client.agents.archive({ id: agt(bob) });
  await d.t.load([says('Hello', 'Hi.'), says('[Ada]: ', 'Hi too.')]);
  await d.send(team, '@everyone Hello');
  await d.settled();
  expect(d.rows('select agent_id, status from runs order by rowid')).toEqual([
    { agent_id: ada, status: 'completed' },
    { agent_id: cleo, status: 'completed' },
  ]);
  await d.t.client.agents.archive({ id: agt(ada) });
  await expect(d.send(team, 'And now?')).rejects.toMatchObject(code('agent.archived'));
  await d.t.client.channels.setLead({ conversationId: cnv(team), agentId: agt(cleo) });
  await d.t.load([says('And now?', 'Now me.')]);
  await d.send(team, 'And now?');
  await d.settled();
  expect(d.rows('select agent_id from runs order by rowid desc limit 1')).toEqual([
    { agent_id: cleo },
  ]);
});

it('L19 AC 30: a worker whose agent cannot start fails, and its card says so', async () => {
  const d = await desktop();
  const { id, cleo } = await atWork(d);
  await d.t.client.workers.cancel({ workerId: wrk(d) });
  await d.t.load([
    calls('Ask Cleo', 'channel_assign', { agentId: cleo, instruction: 'Count the boats' }),
    after('channel_assign', 'Cleo is on it.'),
    { when: { lastUserIncludes: 'Count the boats' }, error: { kind: 'context_length' } },
  ]);
  await d.send(id, 'Ask Cleo');
  await d.until(() => d.workers()[1]?.state === 'failed');
  const { items } = await d.t.client.messages.list({ conversationId: cnv(id) });
  expect(items.flatMap((m) => m.blocks.filter((b) => b.type === 'worker'))).toMatchObject([
    { event: 'cancelled' },
    { event: 'failed' },
  ]);
});

it('a deleted lead leaves the channel to its next member', async () => {
  const d = await desktop();
  await d.agent('Lead of the workspace');
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.client.agents.delete({ id: agt(ada), confirmName: 'Ada' });
  await d.until(
    () => d.rows('select 1 from conversations where id = ? and lead_agent_id = ?', team, bob)[0],
  );
  expect(await d.t.client.channels.members({ conversationId: cnv(team) })).toEqual([
    { agentId: agt(bob), role: 'lead', busy: false },
  ]);
});

it('L19 §5.5: an agent that delivers a result here joins after its message', async () => {
  const d = await desktop();
  const [ada, zoe] = [await d.agent('Ada'), await d.agent('Zoe')];
  const team = await d.channel([ada]);
  const own = await d.channel([zoe]);
  await d.t.load([says('Hello', 'Hi.')]);
  const { runId } = await d.send(own, 'Hello');
  await d.settled();
  const post = () =>
    d.runs.ctx.db.write((tx) =>
      d.runs.deliveries.post(tx, {
        conversationId: team,
        agentId: zoe,
        runId,
        taint: 'clean',
        content: { blocks: [{ type: 'text', markdown: 'The tide table.' }] },
      }),
    );
  expect([post().status, post().status]).toEqual(['posted', 'posted']);
  const { items } = await d.t.client.messages.list({ conversationId: cnv(team) });
  expect(items.map((m) => m.notice?.kind ?? m.author.kind)).toEqual([
    'agent',
    'agent-joined',
    'agent',
  ]);
  expect(
    d.rows('select agent_id, joined_via from conversation_members where conversation_id = ?', team),
  ).toEqual([
    { agent_id: ada, joined_via: 'created' },
    { agent_id: zoe, joined_via: 'destination' },
  ]);
});
