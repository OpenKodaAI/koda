import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { checked } from './client-vendor';
import { tableForm } from '../agent-validation-table';

export const name = 'mcp__vendor__echo';

export async function requestEcho(
  client: KodaClient,
  model: { providerId: string; modelId: string },
  timeout: number,
) {
  const connectionId = model.providerId;
  const form = tableForm(connectionId, {
    modelId: model.modelId,
    permissions: {
      mode: 'ask',
      canSendMessages: true,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const { value: agent } = await client.agents.create({ form });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const usage = { input: 120, output: 14 };
  const turns = [
    { stream: [{ toolCall: { name, args: { text: 'roundtrip' } } }], usage },
    { stream: [{ text: 'Done.' }], usage },
  ];
  await client.test.fakeModel.load({ connectionId, script: { turns } });
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId: dm.id,
    text: 'Check echo',
    uploadIds: [],
    delivery: 'queue',
  });
  const pending = async () =>
    checked(await client.approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId);
  await expect.poll(pending, { timeout }).toBeDefined();
  const approval = await pending();
  if (!approval) throw new Error('Missing echo approval');
  const calls = async () => (await client.test.fakeModel.calls({ connectionId })).calls;
  expect(checked(await calls())[0]?.['tools']).toContainEqual(expect.objectContaining({ name }));
  const approve = () => client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
  return { approve, runId, calls };
}

export function expectEchoResult(calls: Record<string, unknown>[]) {
  const prompt = checked(calls).at(-1)?.['prompt'];
  expect(prompt).toContainEqual(
    expect.objectContaining({
      role: 'tool',
      content: expect.arrayContaining([
        expect.objectContaining({
          type: 'tool-result',
          toolName: name,
          output: expect.objectContaining({
            type: 'text',
            value: expect.stringContaining('roundtrip'),
          }),
        }),
      ]),
    }),
  );
}
