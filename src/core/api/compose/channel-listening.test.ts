import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { says, teamDesktop, type ChannelDesktop } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

/** L19 §5.1.1 over a composed Core: the role call, the turns that it starts, and the ledger. */

const authors = async (d: ChannelDesktop, conversationId: string) => {
  const list = { conversationId: conversationId as `cnv_${string}` };
  const { items } = await d.t.client.messages.list(list);
  return items.flatMap(({ author }) =>
    author.kind === 'system' ? [] : author.kind === 'agent' ? author.agentId : author.kind,
  );
};

const decides = (answer: string) => ({
  when: { systemIncludes: 'Decide which of them speak' },
  ...turn([{ text: answer }]),
});

it('L19 AC 36: one short call says who answers, and the member answers with its own voice', async () => {
  const d = await desktop();
  await d.listens(true);
  const ada = await d.agent('Ada', 'auto-edit', { role: 'Product' });
  const bob = await d.agent('Bob', 'auto-edit', { role: 'Design' });
  const team = await d.channel([ada, bob]);
  await d.t.load([decides('A2'), says('Is the button', 'The contrast is 7 to 1.')]);
  const sent = await d.send(team, 'Is the button easy to read?');
  await d.settled();

  const runs = d.rows<{ id: string; agent_id: string; status: string }>(
    'select id, agent_id, status from runs where conversation_id = ?',
    team,
  );
  expect(runs).toEqual([{ id: sent.runId, agent_id: bob, status: 'completed' }]);
  expect(await authors(d, team)).toEqual(['user', bob]);
  const [question, turnOfBob] = await d.prompts();
  expect(question).toContain('A1 Ada (lead): Product');
  expect(question).toContain('A2 Bob: Design');
  expect(turnOfBob).toContain('You read every message of the channel');
  // The run pays for the question, which is not a word of the conversation.
  expect(d.rows('select purpose, agent_id, run_id from usage_events order by purpose')).toEqual([
    { purpose: 'chat', agent_id: bob, run_id: sent.runId },
    { purpose: 'routing', agent_id: ada, run_id: sent.runId },
  ]);
});

it('L19 AC 36: a question to the whole group gets an answer from each, in one queue', async () => {
  const d = await desktop();
  await d.listens(true);
  const [ada, bob, cleo] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Cleo')];
  const team = await d.channel([ada, bob, cleo]);
  await d.t.load([
    decides('A1 A2 A3'),
    says('Who are you', 'I plan.'),
    // The last words before its turn are those of the member before it.
    says('I plan.', 'I design.'),
    says('I design.', 'I count.'),
  ]);
  await d.send(team, 'Who are you all?');
  await d.settled();
  expect(await authors(d, team)).toEqual(['user', ada, bob, cleo]);
  const last = (await d.prompts()).at(-1) ?? '';
  expect(last).toContain('one after another: Ada, Bob, Cleo (you)');
  expect(last).toContain('I design.');
});

it('L19 AC 37: a provider that fails leaves the message to the lead', async () => {
  const d = await desktop();
  await d.listens(true);
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([says('Who are you', 'I lead.')]);
  const sent = await d.send(team, 'Who are you?');
  await d.settled();
  expect(d.rows('select id, agent_id from runs where conversation_id = ?', team)).toEqual([
    { id: sent.runId, agent_id: ada },
  ]);
});
