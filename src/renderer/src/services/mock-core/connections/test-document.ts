import { expect, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { seededConnectionId } from '../providers-seed';
import { MockScripts } from '../simulator/scripted-model';

export const conversationId = fixtureId('cnv', 'dm-nova');
export const section = 'private fixture heading';

export async function scriptedRead(scope: 'workspace' | 'other' = 'workspace') {
  vi.useFakeTimers();
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => {
    core.dispose();
    vi.useRealTimers();
  });
  const { client, state } = core;
  const { mcp } = client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'test-reader',
    scope:
      scope === 'workspace'
        ? { kind: 'workspace' }
        : { kind: 'agent', id: fixtureId('agt', 'sage') },
    transport: 'http',
    url: 'https://documents.invalid/mcp',
  });
  await mcp.consent({ id, configHash });
  const {
    value: { toolsHash, tools },
  } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  await mcp.start({ id });
  const name = tools.find((t) => t.name === 'read_document')?.exposedName;
  if (!name) throw new Error('Expected a document tool');
  const providerId = seededConnectionId('ollama');
  const scripts = new MockScripts();
  Object.assign(state, { scripts });
  const conversation = state.conversation(conversationId);
  conversation.providerConnectionId = providerId;
  const [model] = state.providers.models;
  if (!model) throw new Error('Expected a demo model');
  conversation.modelId = model.id;
  const usage = { input: 1, output: 1 };
  scripts.load(providerId, {
    turns: [
      { stream: [{ toolCall: { name, args: {} } }], usage },
      { when: { toolResultFor: name }, stream: [{ text: 'Done.' }], usage },
    ],
  });
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId,
    text: 'Read',
    delivery: 'queue',
    uploadIds: [],
  });
  await vi.advanceTimersByTimeAsync(2_000);
  const log = core.sim.sessions.log(conversationId);
  const events = () => log.events.filter((e) => e.runId === runId);
  const blocks = () =>
    log.messages.filter((m) => m.runId === runId).flatMap((m) => m.message.blocks);
  const run = () => client.runs.get({ id: runId });
  return {
    core,
    run,
    runId,
    events,
    blocks,
    serverId: id,
    recorded: () => scripts.calls(providerId),
  };
}

export async function pending() {
  const t = await scriptedRead();
  expect((await t.run()).state).toBe('waiting_input');
  const card = t.blocks().find((b) => b.type === 'form');
  if (!card || !card.id.startsWith('eli_')) throw new Error('Expected an MCP form');
  const id = card.id as `eli_${string}`;
  const answer = () =>
    t.core.client.mcp.respondElicitation({ id, action: 'accept', values: { section } });
  return { ...t, id, answer, card };
}
