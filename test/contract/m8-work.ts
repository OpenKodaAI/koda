import { expect, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { connectedLocal } from './seed';

/** Money of the ledger, as each report spells it: nothing was paid for local work. */
export const FREE = { billedUsd: 0, equivalentUsd: 0, unpricedRequests: 0 };

/** One local agent whose scripted calls are 40 tokens in and 5 out. */
export async function localWork(client: KodaClient, name: string) {
  const { connection, model } = await connectedLocal(client);
  const { value: agent } = await client.agents.create({
    form: {
      templateId: null,
      name,
      role: 'Helper',
      description: '',
      mascot: { seed: 'm8', shape: 'cloud', hue: 'moss', accessory: 'none' },
      providerId: connection.id,
      modelId: model.id,
      effort: 'medium',
      instructions: 'Answer every question briefly and plainly, in one or two sentences.',
      tools: [],
      skills: [],
      disabledSkills: [],
      knowledge: [],
    },
  });
  /** One finished call in a session of its own: an agent has one chat, and `clear` ends a session. */
  async function call(text: string) {
    const { value: chat } = await client.conversations.create({
      kind: 'dm',
      agentIds: [agent.id],
    });
    await client.sessions.clear({ conversationId: chat.id });
    await client.test.fakeModel.load({
      connectionId: connection.id,
      script: { turns: [{ stream: [{ text: 'Fine.' }], usage: { input: 40, output: 5 } }] },
    });
    const sent = await client.sessions.send({
      conversationId: chat.id,
      text,
      uploadIds: [],
      delivery: 'queue',
    });
    const { runId } = sent.value;
    await vi.waitFor(
      async () => expect((await client.runs.get({ id: runId })).state).toBe('completed'),
      { timeout: 15_000, interval: 50 },
    );
    return { runId, sessionId: (await client.runs.get({ id: runId })).sessionId };
  }
  return { agent, connection, model, call };
}
