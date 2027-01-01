import { channelDeps } from './m7-channels';
import type { Kernel } from './types';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { turn } from './m4-fixture';
import { after, calls, teamDesktop, says } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

/** L19 over a composed Core: the pipeline, the assembler, the ledger and the procedures. */

it('L19 AC 7: two assigned workers finish and the lead answers once with both results', async () => {
  const d = await desktop();
  const [ada, bob, cleo] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Cleo')];
  const team = await d.channel([ada, bob, cleo]);
  await d.t.load([
    {
      when: { lastUserIncludes: 'Plan the regatta' },
      ...turn([
        {
          toolCall: {
            name: 'channel_assign',
            args: { agentId: bob, instruction: 'Measure the wind', synthesize: true },
          },
        },
        {
          toolCall: {
            name: 'channel_assign',
            args: { agentId: cleo, instruction: 'Count the boats', synthesize: true },
          },
        },
      ]),
    },
    after('channel_assign', 'Bob and Cleo are on it.'),
    says('Measure the wind', 'Wind is 14 knots.'),
    says('Count the boats', 'There are 23 boats.'),
    says('The trigger payload says', 'With 14 knots and 23 boats we can sail.'),
  ]);
  const sent = await d.send(team, 'Plan the regatta');
  await d.settled();
  expect(d.workers()).toMatchObject([
    { agent_id: bob, state: 'finished', summary: 'Wind is 14 knots.' },
    { agent_id: cleo, state: 'finished', summary: 'There are 23 boats.' },
  ]);
  const followUp = d.rows<{ id: string; trigger: string }>(
    "select id, trigger from runs where start_key like 'followup:%'",
  );
  expect(followUp).toHaveLength(1);
  expect(
    d.rows('select state, followup_round from channel_requests where id = ?', sent.messageId),
  ).toEqual([{ state: 'settled', followup_round: 1 }]);
  const prompts = await d.prompts();
  const last = prompts.at(-1) ?? '';
  expect(last).toContain('Wind is 14 knots.');
  expect(last).toContain('There are 23 boats.');
  const { items } = await d.t.client.messages.list({ conversationId: team as `cnv_${string}` });
  const texts = items.map((m) =>
    m.blocks.flatMap((b) => (b.type === 'text' ? [b.markdown] : [])).join(''),
  );
  expect(texts).toEqual(
    expect.arrayContaining([
      'Wind is 14 knots.',
      'There are 23 boats.',
      'With 14 knots and 23 boats we can sail.',
    ]),
  );
  const cards = items.flatMap((m) => m.blocks.filter((b) => b.type === 'worker'));
  expect(cards).toMatchObject([{ event: 'finished' }, { event: 'finished' }]);
});

it('L19 AC 12: the ledger gives a worker its own agent and the request its whole cost', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([
    calls('Plan the regatta', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    says('Measure the wind', 'Wind is 14 knots.'),
    says('and you', 'I am here.'),
  ]);
  const sent = await d.send(team, 'Plan the regatta');
  await d.settled();
  const usage = d.rows<{ run_id: string; agent_id: string; purpose: string; root: string }>(
    `select u.run_id, u.agent_id, u.purpose, r.root_run_id as root
       from usage_events u join runs r on r.id = u.run_id order by u.rowid`,
  );
  const [worker] = d.workers();
  expect(usage).toEqual([
    { run_id: sent.runId, agent_id: ada, purpose: 'chat', root: sent.runId },
    { run_id: sent.runId, agent_id: ada, purpose: 'chat', root: sent.runId },
    { run_id: worker?.run_id, agent_id: bob, purpose: 'sub-agent', root: sent.runId },
  ]);
  const direct = await d.send(team, '@Bob, and you?');
  await d.settled();
  expect(
    d.rows(
      `select u.purpose, u.agent_id, r.parent_run_id from usage_events u join runs r on r.id = u.run_id
        where u.run_id = ?`,
      direct.runId,
    ),
  ).toEqual([{ purpose: 'chat', agent_id: bob, parent_run_id: null }]);
});

it('L19 AC 18: only the prompt a person wrote for a workspace automation names targets', async () => {
  const d = await desktop();
  const { db } = d.runs.ctx;
  const { automationPrompt } = channelDeps(
    { db, settings: { get: () => undefined } } as unknown as Kernel,
    {
      policy: { isReachable: () => true },
      redactor: { redact: (text: string) => ({ text }) },
    } as never,
  );
  const add = (n: number, owner: 'workspace' | 'agent', author: 'user' | 'agent') =>
    db.write(({ conn }) => {
      conn
        .prepare(
          `insert into automations (id, owner_kind, author_kind, name, prompt, trigger_kind, cron, tz,
             overlap, created_at, updated_at)
           values (?, ?, ?, 'Tide', 'Ask @Eve', 'schedule', '0 9 * * *', 'UTC', 'skip', 0, 0)`,
        )
        .run(`${owner === 'agent' ? 'rtn' : 'aut'}_${String(n)}`, owner, author);
      conn
        .prepare(
          `insert into automation_runs (id, automation_id, cause, status, created_at)
           select ?, id, 'manual', 'running', 0 from automations order by rowid desc limit 1`,
        )
        .run(`arn_${String(n)}`);
      return automationPrompt?.({ automation_run_id: `arn_${String(n)}`, root_run_id: '' });
    });
  expect(add(1, 'workspace', 'user')).toBe('Ask @Eve');
  expect(add(2, 'agent', 'agent')).toBeNull();
  // The table refuses this pair today. The rule does not lean on it.
  d.t.db.pragma('ignore_check_constraints = on');
  expect(add(3, 'workspace', 'agent')).toBeNull();
});
