import { expect } from 'vitest';
import type { ContractBackend } from './transport';
import { agentForm } from './real-core';
import { refusal } from './m5-servers';

async function documentRun({ client, model }: ContractBackend) {
  if (!model) throw new Error('Expected the team model');
  const { mcp } = client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'documents',
    transport: 'http',
    url: 'https://documents.invalid/mcp',
    scope: { kind: 'workspace' },
  });
  await mcp.consent({ id, configHash });
  const {
    value: { toolsHash },
  } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  await mcp.start({ id });
  const { tools } = await mcp.listTools({ serverId: id });
  const read = tools.find((t) => t.name === 'read_document' && t.enabled && t.state === 'approved');
  if (!read) throw new Error('Expected the reviewed document tool');
  const name = read.exposedName;
  const usage = { input: 1, output: 1 };
  await client.test.fakeModel.load({
    connectionId: model.providerId,
    script: {
      turns: [
        { stream: [{ toolCall: { name, args: {} } }], usage },
        { when: { toolResultFor: name }, stream: [{ text: 'Ready.' }], usage },
      ],
    },
  });
  const { value: agent } = await client.agents.create({ form: agentForm(model, 'ask') });
  const {
    value: { id: conversationId },
  } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId,
    text: 'Read the document.',
    uploadIds: [],
    delivery: 'queue',
  });
  const run = () => client.runs.get({ id: runId });
  const blocks = async () =>
    (await client.messages.list({ conversationId })).items.flatMap((row) => row.blocks);
  await expect.poll(async () => (await run()).state).not.toBe('running');
  expect((await run()).state).toBe('waiting_input');
  const card = (await blocks()).find((b) => b.type === 'form');
  if (!card || !card.id.startsWith('eli_')) throw new Error('Expected a live MCP question');
  expect(card.fields).toMatchObject([{ id: 'section', required: true }]);
  return { run, blocks, card, id: card.id, serverId: id };
}

export async function mockQuestion(backend: ContractBackend) {
  const {
    client: { mcp },
  } = backend;
  const { id, run, blocks } = await documentRun(backend);
  const input = { id, action: 'accept' as const, values: { section: 'summary' } };
  await refusal(mcp.respondElicitation({ ...input, values: {} }), 'rpc.invalid_input');
  if (!backend.reconnect) throw new Error('Expected a second browser client');
  const other = await backend.reconnect();
  await refusal(other.mcp.respondElicitation(input), 'rpc.forbidden');
  expect((await run()).state).toBe('waiting_input');
  expect((await mcp.respondElicitation(input)).value).toEqual({ ok: true });
  await refusal(mcp.respondElicitation(input), 'mcp.elicitation_expired');
  await expect.poll(async () => (await run()).state).toBe('completed');
  expect(await blocks()).toContainEqual(
    expect.objectContaining({ type: 'form', id, submitted: true }),
  );
  expect((await blocks()).at(-1)).toEqual({ type: 'text', markdown: 'Ready.' });
}

// Mirrors the renderer's timestamp and nonce format. The native input source is tested in Electron.
function fixtureGesture() {
  return Date.now() + ':' + crypto.randomUUID().replaceAll('-', '');
}

export async function mockApp(backend: ContractBackend) {
  const { client } = backend;
  const { mcp } = client;
  await client.settings.set({ key: 'labs.mcpApps', value: true });
  await refusal(
    mcp.appToolCall({ frameToken: 'unknown', tool: 'read_document', args: {} }),
    'mcp.app_tool_foreign',
  );
  const { id, run, blocks, serverId } = await documentRun(backend);
  await mcp.respondElicitation({ id, action: 'accept', values: { section: 'summary' } });
  await expect.poll(async () => (await run()).state).toBe('completed');
  const block = (await blocks()).find((b) => b.type === 'mcp-app');
  if (!block?.toolCallId) throw new Error('Expected a frame bound to the document step');
  expect(block.serverId).toBe(serverId);
  const produced = (await run()).steps.find((s) => s.id === block.toolCallId);
  expect(produced).toMatchObject({ kind: 'tool', status: 'done' });
  const blob = { blobId: block.frameBlobId, offset: 0, length: 2048 };
  const frame = await client.blobs.read(blob);
  expect(frame.mime).toBe('text/html');
  expect(atob(frame.bytes)).toBe('<p>Fixture document</p>');
  const request = {
    frameToken: block.toolCallId + ':' + block.frameBlobId,
    tool: 'read_document',
    args: {},
  };
  const binding = { frameToken: request.frameToken };
  expect(await mcp.appAvailable(binding)).toEqual({ available: true });
  await refusal(mcp.appToolCall(request), 'mcp.app_gesture_required');
  await refusal(
    mcp.appToolCall({ ...request, tool: 'write_document', gestureToken: fixtureGesture() }),
    'mcp.app_tool_foreign',
  );
  const input = { ...request, gestureToken: fixtureGesture() };
  if (!backend.reconnect) throw new Error('Expected a second browser client');
  const other = await backend.reconnect();
  await refusal(other.blobs.read(blob), 'blob.not_found');
  expect(await other.mcp.appAvailable(binding)).toEqual({ available: false });
  await refusal(other.mcp.appToolCall(input), 'rpc.forbidden');
  expect((await mcp.appToolCall(input)).value).toEqual({
    content: [{ type: 'text', text: 'Fixture document' }],
  });
  await refusal(mcp.appToolCall(input), 'mcp.app_gesture_required');
  const step = (await run()).steps.at(-1);
  expect(step).toMatchObject({ kind: 'tool', toolName: produced?.toolName, status: 'done' });
  expect(step?.id).not.toBe(block.toolCallId);
  await mcp.stop({ id: serverId });
  expect(await mcp.appAvailable(binding)).toEqual({ available: false });
  await refusal(
    mcp.appToolCall({ ...request, gestureToken: fixtureGesture() }),
    'mcp.app_tool_foreign',
  );
}
