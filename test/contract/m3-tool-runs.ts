import { agentForm } from './real-core';
import type { ContractBackend } from './transport';

/** Run a tool request and a follow-up that requires its result through the public client. */
export async function startTool(backend: ContractBackend, name: string, args: object) {
  const { client, model } = backend;
  if (!model) throw new Error('expected the active test model');
  const usage = { input: 1, output: 1 };
  await client.test.fakeModel.load({
    connectionId: model.providerId,
    script: {
      turns: [
        { stream: [{ toolCall: { name, args } }], usage },
        { when: { toolResultFor: name }, stream: [{ text: 'Acknowledged.' }], usage },
      ],
    },
  });
  const form = { ...agentForm(model, 'ask'), name: 'Tool helper' };
  const { value: agent } = await client.agents.create({ form });
  const {
    value: { id: conversationId },
  } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId,
    text: 'Use the requested tool.',
    uploadIds: [],
    delivery: 'queue',
  });
  const readRun = () => client.runs.get({ id: runId });
  const blocks = async () =>
    (await client.messages.list({ conversationId })).items.flatMap((message) => message.blocks);
  return { client, runId, readRun, blocks };
}
