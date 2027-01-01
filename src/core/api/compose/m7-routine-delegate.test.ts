import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { after, calls, says } from './m7-channels-fixture';
import { hourly, routineDesktop } from './m7-routine-fixture';

const desktop = routineDesktop(() => startFakeProviderServer([...defaultRoutes]));

it.each([
  ['a person', null],
  ['an agent', 'worker.target_not_allowed'],
])(
  'L18 §5.8, L09 §5.6.2: a routine written by %s names whom it may ask, or not',
  async (who, refused) => {
    const d = await desktop();
    const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
    const { value } = await d.t.client.routines.create({
      name: 'Tides',
      agentId: ada as `agt_${string}`,
      prompt: 'Ask @Bob for the tide table',
      trigger: hourly,
    } as never);
    if (who === 'an agent')
      d.t.db.prepare("update automations set author_kind = 'agent' where id = ?").run(value.id);
    await d.t.load([
      calls('Ask @Bob', 'delegate', { agent_id: bob, instruction: 'Read the tide table' }),
      says('Read the tide table', 'High at noon.'),
      after('delegate', 'Asked.'),
    ]);
    await d.t.client.automations.runNow({ id: value.id });
    const run = await d.ran(value.id);
    await d.settled();
    const [asked] = d.callsOf(run.run_id ?? '').filter((call) => call.tool_name === 'delegate');
    expect(asked?.error_code ?? null).toBe(refused);
    expect(d.workers()).toHaveLength(refused === null ? 1 : 0);
  },
);
