import { expect } from 'vitest';
import type { connectFakeCloud } from './fake-cloud';
import { agentForm } from './real-core';
import type { ContractBackend } from './transport';

export type Cloud = Awaited<ReturnType<typeof connectFakeCloud>>;

const turns = {
  dropped: { stream: [{ abortAfterChunks: 0 }, { text: 'never delivered' }] },
  reply: { stream: [{ text: 'ok' }], usage: { input: 5, output: 1 } },
  interrupted: { stream: [{ abortAfterChunks: 3 }, { text: 'partial '.repeat(5), chunkSize: 8 }] },
  provider: {
    stream: [{ text: 'ok' }],
    usage: { input: 2, output: 1, cacheRead: 3, cacheWrite: 1, costUsd: 0.000071 },
  },
};

export async function chat(
  backend: ContractBackend,
  model: Cloud,
  kind: keyof typeof turns = 'reply',
) {
  const { client, provider } = backend;
  const { value: agent } = await client.agents.create({
    form: { ...agentForm(model, 'ask'), name: model.price ? 'Priced ' + kind : 'Unpriced ' + kind },
  });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  // The real provider server replies over SSE with five input and one output token.
  // A scripted connection cut (L28 §5.2) has the same boundary on both transports.
  if (kind !== 'reply' || backend.name === 'mock') {
    await client.test.fakeModel.load({
      connectionId: model.providerId,
      script: { turns: [turns[kind]] },
    });
  }
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId: dm.id,
    text: 'Reply briefly.',
    uploadIds: [],
    delivery: 'queue',
  });
  const read = () => client.runs.get({ id: runId });
  await expect
    .poll(async () => (await read()).state, { timeout: 15_000 })
    .toMatch(/^(completed|failed|held|cancelled)$/);
  const run = await read();
  if (kind === 'interrupted' || kind === 'dropped') {
    if (run.state === 'held') {
      expect(run.holdReason).toBe('offline');
      await client.runs.stop({ runId });
    } else expect(run).toMatchObject({ state: 'failed', error: { code: 'provider.unreachable' } });
  } else {
    expect(run).toMatchObject({ state: 'completed', modelId: model.modelId });
    if (backend.name === 'real' && kind === 'reply') {
      const path = model.price ? '/v1/messages' : '/api/v1/chat/completions';
      expect(
        provider?.requests.filter((req) => req.method === 'POST' && req.path.split('?')[0] === path)
          .length,
      ).toBe(1);
    }
  }
  return runId;
}
