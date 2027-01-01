import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { after, calls, says, teamDesktop } from './m7-channels-fixture';

/** An agent makes agents and channels because the person asked (L19 §3.5), over a real Core. */

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));
type Desk = Awaited<ReturnType<typeof desktop>>;

const WRITER = {
  name: 'Lia',
  role: 'Writer',
  description: 'Writes the launch texts.',
  instructions: 'You write short launch texts. Ask when the audience is not clear.',
};
const REVIEWER = {
  name: 'Otto',
  role: 'Reviewer',
  instructions: 'You read each text once and name what is wrong with it.',
};

interface AgentRow {
  id: string;
  name: string;
  perm_mode: string;
  perm_audience: string;
  perm_send: number;
  model_id: string;
  provider_id: string;
  mascot_hue: string;
}
const agentsOf = (d: Desk) => d.rows<AgentRow>('select * from agents order by rowid');
const pending = (d: Desk) =>
  d.rows<{ id: string; kind: string; details: string; options: string }>(
    "select id, kind, details, options from approvals where state = 'pending'",
  );
async function dm(d: Desk, agentId: string): Promise<string> {
  const { value } = await d.t.client.conversations.create({
    kind: 'dm',
    agentIds: [agentId as `agt_${string}`],
  });
  return value.id;
}
async function answered(d: Desk, answer: 'allow-once' | 'deny') {
  await d.until(() => pending(d).length > 0);
  const [card] = pending(d);
  if (!card) throw new Error('nothing was asked');
  await d.t.client.approvals.answer({ approvalId: card.id as `apr_${string}`, answer });
  await d.settled();
  return card;
}
const errorsOf = (d: Desk) => d.rows('select tool_name, status, error_code from tool_calls');

it('L19 AC 32: one yes makes the agents that the card showed, and no wider than their maker', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada', 'auto-edit');
  // What a new agent of the person gets is wider than the agent that makes one.
  await d.t.client.settings.set({ key: 'permissionMode', value: 'full-access' });
  await d.t.load([
    calls('Build me a team', 'agent_create', { agents: [WRITER, REVIEWER] }),
    after('agent_create', 'They are ready.'),
  ]);
  const conversationId = await dm(d, ada);
  await d.send(conversationId, 'Build me a team');
  const card = await answered(d, 'allow-once');
  expect(card).toMatchObject({ kind: 'instructions.write', options: '["allow-once","deny"]' });
  expect(JSON.parse(card.details)).toEqual([
    { labelKey: 'approval.team.agent', value: 'Lia · Writer' },
    { labelKey: 'approval.team.about', value: WRITER.description },
    { labelKey: 'approval.team.instructions', value: WRITER.instructions },
    { labelKey: 'approval.team.agent', value: 'Otto · Reviewer' },
    { labelKey: 'approval.team.instructions', value: REVIEWER.instructions },
  ]);
  const [maker, lia, otto] = agentsOf(d);
  const plain = { perm_mode: 'auto-edit', perm_audience: 'only-me', perm_send: 0 };
  const brain = { model_id: maker?.model_id, provider_id: maker?.provider_id };
  expect(lia).toMatchObject({ name: 'Lia', ...plain, ...brain });
  expect(otto).toMatchObject({ name: 'Otto', ...plain, ...brain });
  expect(new Set([maker, lia, otto].map((one) => one?.mascot_hue)).size).toBe(3);
  const { items } = await d.t.client.messages.list({
    conversationId: conversationId as `cnv_${string}`,
  });
  expect(items.flatMap(({ blocks }) => blocks)).toContainEqual({
    type: 'agents',
    agentIds: [lia?.id, otto?.id],
  });
});

it('L19 AC 32: a no makes nothing, and the agent hears it', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada', 'full-access');
  await d.t.load([
    calls('Build me a team', 'agent_create', { agents: [WRITER] }),
    after('agent_create', 'Then I leave it.'),
  ]);
  await d.send(await dm(d, ada), 'Build me a team');
  await answered(d, 'deny');
  expect(agentsOf(d).map(({ name }) => name)).toEqual(['Ada']);
});

it('L19 AC 33: a name that is taken makes none of the agents', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([
    calls('Build me a team', 'agent_create', { agents: [WRITER, { ...REVIEWER, name: 'ada' }] }),
    after('agent_create', 'That name is taken.'),
  ]);
  await d.send(await dm(d, ada), 'Build me a team');
  await answered(d, 'allow-once');
  expect(agentsOf(d).map(({ name }) => name)).toEqual(['Ada']);
  expect(errorsOf(d)).toMatchObject([{ status: 'failed', error_code: 'agent.name_taken' }]);
});

it('L19 AC 34: makes a channel with itself in it, and invites others to it later', async () => {
  const d = await desktop();
  const [ada, bob, eve] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Eve')];
  await d.t.load([
    calls('Open a channel', 'channel_create', { title: '#Launch Day', agent_ids: [bob] }),
    after('channel_create', 'It is open.'),
  ]);
  const chat = await dm(d, ada);
  await d.send(chat, 'Open a channel');
  const card = await answered(d, 'allow-once');
  expect(JSON.parse(card.details)).toEqual([
    { labelKey: 'approval.team.channel', value: '#launch-day' },
    { labelKey: 'approval.team.members', value: 'Ada, Bob' },
    { labelKey: 'approval.team.lead', value: 'Ada' },
  ]);
  const [channel] = d.rows<{ id: string; lead_agent_id: string }>(
    "select id, lead_agent_id from conversations where kind = 'channel'",
  );
  expect(channel?.lead_agent_id).toBe(ada);
  const members = () =>
    d.rows('select agent_id from conversation_members where conversation_id = ?', channel?.id);
  expect(members()).toEqual([{ agent_id: ada }, { agent_id: bob }]);

  await d.t.load([
    calls('Bring Eve in', 'channel_invite', { conversation_id: channel?.id, agent_ids: [eve] }),
    after('channel_invite', 'She is in.'),
  ]);
  await d.send(chat, 'Bring Eve in');
  const invite = await answered(d, 'allow-once');
  expect(JSON.parse(invite.details)).toEqual([
    { labelKey: 'approval.team.invite', value: '#launch-day' },
    { labelKey: 'approval.team.members', value: 'Eve' },
  ]);
  expect(members()).toHaveLength(3);
});

it('L19 AC 34: an agent invites nobody to a channel that it is not in', async () => {
  const d = await desktop();
  const [ada, bob, eve] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Eve')];
  const theirs = await d.channel([bob]);
  await d.t.load([
    calls('Bring Eve in', 'channel_invite', { conversation_id: theirs, agent_ids: [eve] }),
    after('channel_invite', 'I am not in it.'),
  ]);
  await d.send(await dm(d, ada), 'Bring Eve in');
  await answered(d, 'allow-once');
  expect(errorsOf(d)).toMatchObject([{ status: 'failed', error_code: 'guardrail.denied' }]);
  expect(
    d.rows('select agent_id from conversation_members where conversation_id = ?', theirs),
  ).toEqual([{ agent_id: bob }]);
});

it('L19 AC 35: only a run that the person asked for is offered the tools', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([
    calls('Split it', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    says('Measure the wind', '14 knots.'),
  ]);
  await d.send(team, 'Split it');
  await d.settled();
  const offered = (await d.t.calls()).map((call) => ({
    worker: JSON.stringify(call['prompt']).includes('A lead gave you the work'),
    team: JSON.stringify(call['tools'] ?? []).includes('"agent_create"'),
  }));
  expect(offered.some(({ worker }) => worker)).toBe(true);
  for (const { worker, team: has } of offered) expect(has).toBe(!worker);
});
