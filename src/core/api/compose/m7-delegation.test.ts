import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { turn } from './m4-fixture';
import { after, calls, teamDesktop, says } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

/** Who a worker answers for (L09 §5.1, §5.15, L19 §5.4), through the pipeline of a real Core. */

const agt = (id: string) => id as `agt_${string}`;
const cnv = (id: string) => id as `cnv_${string}`;

it('L09 AC 24: a worker of a tainted caller starts tainted, with the lower of the two modes', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada', 'ask');
  const bob = await d.agent('Bob', 'auto-edit');
  const eve = await d.agent('Eve', 'plan');
  const team = await d.channel([ada, bob, eve]);
  await d.t.load([says('Hello', 'Hello.')]);
  await d.send(team, 'Hello');
  await d.settled();
  const { sessionId } = d.rows<{ sessionId: string }>(
    'select active_session_id as sessionId from conversations where id = ?',
    team,
  )[0] ?? { sessionId: '' };
  d.runs.ctx.db.write((tx) => d.runs.ctx.taint.raise?.(sessionId, 'tainted', 'web', tx));
  await d.t.load([
    calls('Check the tide', 'delegate', { agent_id: bob, instruction: 'Read the tide table' }),
    says('Read the tide table', 'High at noon.'),
    {
      when: { toolResultFor: 'delegate' },
      ...turn([
        { toolCall: { name: 'delegate', args: { agent_id: eve, instruction: 'Read the chart' } } },
      ]),
    },
    says('Read the chart', 'Deep enough.'),
    after('delegate', 'High at noon, deep enough.'),
  ]);
  const sent = await d.send(team, 'Check the tide');
  await d.settled();
  const workers = d.rows(
    `select w.agent_id, w.state, r.permission_mode, r.mode_cap, r.mode_cap_from, r.instruction_source,
            r.parent_run_id, t.state as taint
       from workers w join runs r on r.id = w.run_id left join session_taint t on t.session_id = w.session_id
      order by w.rowid`,
  );
  expect(workers).toEqual([
    {
      agent_id: bob,
      state: 'finished',
      permission_mode: 'ask',
      mode_cap: 'ask',
      mode_cap_from: 'delegation',
      instruction_source: 'agent',
      parent_run_id: sent.runId,
      taint: 'tainted',
    },
    expect.objectContaining({ agent_id: eve, permission_mode: 'plan', taint: 'tainted' }),
  ]);
});

it('L09 AC 24, 60: delegate to an agent outside the conversation is denied and starts nothing', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const zoe = await d.agent('Zoe');
  const team = await d.channel([ada, bob]);
  await d.t.load([
    calls('Ask Zoe', 'delegate', { agent_id: zoe, instruction: 'Read the tide table' }),
    after('delegate', 'I cannot ask her.'),
  ]);
  const sent = await d.send(team, 'Ask Zoe');
  await d.settled();
  expect(d.workers()).toEqual([]);
  expect(
    d.rows('select status, error_code from tool_calls where run_id = ?', sent.runId),
  ).toMatchObject([{ error_code: 'worker.target_not_allowed' }]);
});

it('L09 AC 49: an anonymous worker cannot name a model outside its connection', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada', 'ask');
  const team = await d.channel([ada]);
  await d.t.load([
    calls('Look twice', 'delegate', {
      instruction: 'Read the tide table',
      model: 'prv_01JF0000000000000000000009:elsewhere',
    }),
    after('delegate', 'Not possible.'),
  ]);
  const sent = await d.send(team, 'Look twice');
  await d.settled();
  expect(d.workers()).toEqual([]);
  expect(d.rows('select error_code from tool_calls where run_id = ?', sent.runId)).toEqual([
    { error_code: 'worker.model_not_allowed' },
  ]);
});

it('L19 AC 17: a lead gives work to members whose audience is only the user', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([
    calls('Plan', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    says('Measure the wind', '14 knots.'),
  ]);
  const sent = await d.send(team, 'Plan');
  await d.settled();
  expect(d.rows('select status from tool_calls where run_id = ?', sent.runId)).toEqual([
    { status: 'done' },
  ]);
  expect(d.workers()).toMatchObject([{ agent_id: bob, state: 'finished' }]);
  const members = await d.t.client.channels.members({ conversationId: cnv(team) });
  expect(members).toEqual([
    { agentId: agt(ada), role: 'lead', busy: false },
    { agentId: agt(bob), role: 'member', busy: false },
  ]);
});
