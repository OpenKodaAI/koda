import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { after, calls, says, teamDesktop, type ChannelDesktop } from './m7-channels-fixture';

/** Agents that call the person by name, over a composed Core (L25 §5.2, R5678). */

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

const mentions = async (d: ChannelDesktop) =>
  (await d.t.client.inbox.list({ filter: 'mentions', showRead: true })).items;

it('L25 §5.2, R5678: a member that calls the person in a channel is one item with its place and its message', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await d.t.load([
    calls('Plan the regatta', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it. @Bob writes to you.'),
    says('Measure the wind', 'It blows with 14 knots. @you decide.'),
  ]);
  await d.send(team, 'Plan the regatta');
  await d.settled();
  await expect.poll(() => mentions(d), POLL).toHaveLength(1);
  const [item] = await mentions(d);
  const said = d.rows<{ id: string }>(
    'select id from messages where conversation_id = ? and author_agent_id = ?',
    team,
    bob,
  );
  expect(item).toMatchObject({
    kind: 'mention',
    title: { key: 'inbox.mention', params: { agent: 'Bob', place: 'Harbour' } },
    href: `/chat/${team}?message=${String(said.at(-1)?.id)}`,
  });
});

it('L25 §5.2, R5678: the first name of the person counts, and a comment on a task leads to the task', async () => {
  const d = await desktop();
  await d.t.client.profile.update({ name: 'Grace Hopper' });
  const ada = await d.agent('Ada');
  const { value: task } = await d.t.client.tasks.create({ title: 'Charts' });
  const { value: chat } = await d.t.client.conversations.create({
    kind: 'dm',
    agentIds: [ada],
  });
  await d.t.load([
    calls('Look at the charts', 'task_comment', { task_id: task.id, text: '@grace, two are old.' }),
    after('task_comment', 'I wrote it on the task.'),
  ]);
  await d.send(chat.id, 'Look at the charts');
  await d.settled();
  await expect.poll(() => mentions(d), POLL).toHaveLength(1);
  expect(await mentions(d)).toMatchObject([
    {
      title: { key: 'inbox.task_mention', params: { agent: 'Ada' } },
      body: { raw: '@grace, two are old.' },
      href: `/tasks/${task.id}`,
    },
  ]);
});
