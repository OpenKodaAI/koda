import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function maker() {
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Maker', 'auto-edit');
  const write = async (path: string, content: string, where: string = conversationId) => {
    const args = { title: path, type: 'markdown', summary: 'Plan', path, content };
    await t.load([
      turn([{ toolCall: { name: 'create_artifact', args } }]),
      turn([{ text: 'Done.' }]),
    ]);
    const { value } = await t.client.sessions.send({
      conversationId: where as typeof conversationId,
      text: 'Save it',
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
  };
  const files = async (id: string = conversationId) => {
    const page = await t.client.artifacts.ofConversation({
      conversationId: id as typeof conversationId,
    });
    return { total: page.total, titles: page.items.map(({ title }) => title) };
  };
  return { t, agent, conversationId, write, files };
}

it('L14 AC 38: a conversation lists what its agents made in it, newest first, and nothing else', async () => {
  const { t, agent, write, files } = await maker();
  expect(await files()).toEqual({ total: 0, titles: [] });
  await write('plan.md', 'One');
  t.clock.advance(60_000);
  await write('notes.md', 'Two');
  expect(await files()).toEqual({ total: 2, titles: ['notes.md', 'plan.md'] });

  const other = await t.client.channels.create({
    title: 'launch',
    agentIds: [agent.id],
    leadAgentId: agent.id,
  });
  expect(await files(other.value.id)).toEqual({ total: 0, titles: [] });
});

it('L14 AC 38: a file that another conversation made and this one changed is in both', async () => {
  const { t, agent, conversationId, write, files } = await maker();
  await write('plan.md', 'One');
  const second = (
    await t.client.channels.create({
      title: 'launch',
      agentIds: [agent.id],
      leadAgentId: agent.id,
    })
  ).value.id;
  t.clock.advance(60_000);
  await write('plan.md', 'Two', second);
  expect((await files(second)).titles).toEqual(['plan.md']);
  expect((await files(conversationId)).titles).toEqual(['plan.md']);
});

it('L14 AC 38: what a worker made shows in the conversation that asked for it', async () => {
  const { t, agent, conversationId, write, files } = await maker();
  const child = (
    await t.client.channels.create({
      title: 'worker',
      agentIds: [agent.id],
      leadAgentId: agent.id,
    })
  ).value.id;
  t.db
    .prepare('update conversations set parent_conversation_id = ? where id = ?')
    .run(conversationId, child);
  await write('result.md', 'Measured', child);
  expect((await files()).titles).toEqual(['result.md']);
});
