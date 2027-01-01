import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('R5402: the chat with an agent gets the new name of the agent, but not over a title of a person', async () => {
  const { client, model } = await desktop();
  const rename = async (agentId: `agt_${string}`, name: string) => {
    const { rev } = await client.agents.get({ id: agentId });
    await client.agents.update({ id: agentId, rev, patch: { name } });
  };
  const titleOf = async (id: `cnv_${string}`) =>
    (await client.conversations.get({ id })).conversation.title;
  const made = async (name: string) => {
    const form = tableForm(model.providerId, { modelId: model.modelId, name });
    const { value } = await client.agents.create({ form });
    const dm = await client.conversations.create({ kind: 'dm', agentIds: [value.id] });
    return { agentId: value.id, id: dm.value.id };
  };

  const ada = await made('Ada');
  const eve = await made('Eve');
  await client.conversations.update({ id: eve.id, title: 'Release notes' });
  await rename(ada.agentId, 'Ada Lovelace');
  await rename(eve.agentId, 'Eva');

  expect(await titleOf(ada.id)).toBe('Ada Lovelace');
  expect(await titleOf(eve.id)).toBe('Release notes');
  // It follows again the next time.
  await rename(ada.agentId, 'Countess');
  expect(await titleOf(ada.id)).toBe('Countess');
});
