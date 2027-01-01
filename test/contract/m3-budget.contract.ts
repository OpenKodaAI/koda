import { expect, it, onTestFinished } from 'vitest';
import { connectFakeCloud } from './fake-cloud';
import { agentForm } from './real-core';
import { REAL_CORE_LEG, realTransport } from './transport';

it.skipIf(!REAL_CORE_LEG)(
  'L28 S14, L06 AC 36: the agent-day budget holds the same run until its limit is raised',
  async () => {
    const backend = await realTransport('empty');
    onTestFinished(() => backend.close());
    const { client } = backend;
    const model = await connectFakeCloud(backend, 'anthropic');
    const { value: agent } = await client.agents.create({ form: agentForm(model, 'ask') });
    const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
    const daily = (limitMicroUsd: number) =>
      client.guardrails.setBudget({ scope: 'agent-day', agentId: agent.id, limitMicroUsd });
    await daily(200_000);

    // The initial projection fits. The first metered call crosses the daily limit at
    // two micro-USD per input token and seven per output token.
    await client.test.fakeModel.load({
      connectionId: model.providerId,
      script: {
        turns: [
          {
            stream: [{ toolCall: { name: 'list_dir', args: { path: '.' } } }],
            usage: { input: 120_000, output: 10 },
          },
          { stream: [{ text: 'Done.' }], usage: { input: 5, output: 1 } },
        ],
      },
    });
    const {
      value: { runId },
    } = await client.sessions.send({
      conversationId: dm.id,
      text: 'List the working directory and tell me when done.',
      uploadIds: [],
      delivery: 'queue',
    });
    const read = () => client.runs.get({ id: runId });
    const settled = () => expect.poll(async () => (await read()).state, { timeout: 15_000 });
    await settled().toMatch(/^(held|waiting_approval|completed|failed|cancelled)$/);
    expect(await read()).toMatchObject({ state: 'held', holdReason: 'budget' });
    expect(await client.usage.today({})).toMatchObject({ requests: 1, billedMicro: 240_070 });
    expect((await client.approvals.list({ state: 'pending' })).items).toEqual([]);
    expect(await client.guardrails.budgets({})).toContainEqual(
      expect.objectContaining({
        scope: 'agent-day',
        agentId: agent.id,
        spentMicroUsd: 240_070,
        state: 'exceeded',
      }),
    );

    await daily(225_000);
    expect(await read()).toMatchObject({ state: 'held', holdReason: 'budget' });
    await daily(500_000);
    await settled().toBe('completed');
    expect(await client.usage.today({})).toMatchObject({ requests: 2, billedMicro: 240_087 });
    const { calls } = await client.test.fakeModel.calls({ connectionId: model.providerId });
    expect(calls).toHaveLength(2);
  },
  45_000,
);
