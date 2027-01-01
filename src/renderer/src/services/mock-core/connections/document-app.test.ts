import { expect, it, vi } from 'vitest';
import { installCrypto } from '../context/test-files';
import { decodeBase64, sha256 } from '../../binary';
import { TOOL_STEP_MS } from '../simulator/playback';
import { conversationId, pending, section } from './test-document';

installCrypto();

function fixtureGesture(now: number) {
  return now + ':' + crypto.randomUUID().replaceAll('-', '');
}

async function mounted(wait = 2000) {
  const t = await pending();
  const { client } = t.core;
  await client.settings.set({ key: 'labs.mcpApps', value: true });
  await t.answer();
  await vi.advanceTimersByTimeAsync(wait);
  const block = t.blocks().find((b) => b.type === 'mcp-app');
  if (!block?.toolCallId) throw new Error('Expected a frame for a completed step');
  const request = {
    frameToken: block.toolCallId + ':' + block.frameBlobId,
    tool: 'read_document',
    args: {},
  };
  const click = () => ({ ...request, gestureToken: fixtureGesture(t.core.kernel.timers.now()) });
  const blob = () => client.blobs.read({ blobId: block.frameBlobId, offset: 0, length: 2048 });
  return { ...t, click, request, block, blob };
}

it('L15 AC 17 binds an inert document to its step and consumes a recent gesture once', async () => {
  const t = await mounted();
  const {
    client: { mcp },
  } = t.core;
  const blob = await t.blob();
  expect(blob.mime).toBe('text/html');
  expect(atob(blob.bytes)).toBe('<p>Fixture document</p>');
  expect('blb_' + (await sha256(decodeBase64(blob.bytes)))).toBe(t.block.frameBlobId);
  const now = t.core.kernel.timers.now();
  for (const gestureToken of [
    undefined,
    'invalid',
    fixtureGesture(now - 5_001),
    fixtureGesture(now + 1),
  ]) {
    await expect(mcp.appToolCall({ ...t.request, gestureToken })).rejects.toMatchObject({
      code: 'mcp.app_gesture_required',
    });
  }
  const other = t.core.connect();
  await expect(
    other.blobs.read({ blobId: t.block.frameBlobId, offset: 0, length: 2048 }),
  ).rejects.toMatchObject({ code: 'blob.not_found' });
  const input = t.click();
  await expect(other.mcp.appToolCall(input)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await expect(
    mcp.appToolCall({ ...input, frameToken: 'stale:' + t.block.frameBlobId }),
  ).rejects.toMatchObject({ code: 'mcp.app_tool_foreign' });
  await expect(mcp.appToolCall({ ...t.click(), args: { section } })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
  await expect(mcp.appToolCall({ ...t.click(), tool: 'write_document' })).rejects.toMatchObject({
    code: 'mcp.app_tool_foreign',
  });
  const prior = await t.run();
  const before = t.recorded().length;
  const { value } = await mcp.appToolCall(input);
  expect(value).toEqual({ content: [{ type: 'text', text: 'Fixture document' }] });
  await expect(mcp.appToolCall(input)).rejects.toMatchObject({ code: 'mcp.app_gesture_required' });
  const run = await t.run();
  expect(run.stepsCount).toBe(prior.stepsCount + 1);
  const step = run.steps.at(-1);
  expect(step).toMatchObject({ kind: 'tool', status: 'done' });
  expect(t.core.state.policy.audit[0]).toMatchObject({
    runId: t.runId,
    principal: 'agent:' + run.agentId,
    stepId: step?.id,
    classes: ['read'],
    taintState: 'tainted',
  });
  expect(JSON.stringify([t.events(), t.core.state.policy.audit])).not.toContain(section);
  expect(t.recorded()).toHaveLength(before);
});

it('L15 AC 17 spends a five-second gesture even when a live rule requires approval', async () => {
  const t = await mounted();
  const { mcp, guardrails } = t.core.client;
  const name = (await t.run()).steps.find((s) => s.id === t.block.toolCallId)?.toolName;
  if (!name) throw new Error('Expected the originating tool');
  const rule = await guardrails.createRule({
    rule: { effect: 'ask', matcher: { kind: 'tool' }, toolName: name },
  });
  const input = { ...t.request, gestureToken: fixtureGesture(t.core.kernel.timers.now() - 5_000) };
  await expect(mcp.appToolCall(input)).rejects.toMatchObject({ code: 'guardrail.denied' });
  await guardrails.deleteRule({ ruleId: rule.value.id });
  await expect(mcp.appToolCall(input)).rejects.toMatchObject({ code: 'mcp.app_gesture_required' });
  expect((await mcp.appToolCall(t.click())).value).toMatchObject({ content: [{ type: 'text' }] });
});

it.each(['stop', 'restart', 'read-disabled', 'risk', 'session', 'flag', 'kill', 'config'] as const)(
  'L15 AC 17 rejects an old block after %s',
  async (mode) => {
    const t = await mounted();
    const { client } = t.core;
    const { mcp } = client;
    const id = t.serverId;
    if (mode === 'stop') {
      await mcp.stop({ id });
      await mcp.start({ id });
    }
    if (mode === 'restart') await mcp.restart({ id });
    if (mode === 'read-disabled') {
      await mcp.setToolEnabled({ serverId: id, name: 'read_document', enabled: false });
      await mcp.setToolEnabled({ serverId: id, name: 'read_document', enabled: true });
    }
    if (mode === 'risk') {
      const { toolsHash } = await mcp.listTools({ serverId: id });
      await mcp.reviewTools({
        serverId: id,
        toolsHash,
        approve: [],
        reject: [],
        raise: [{ name: 'read_document', classes: ['write'] }],
      });
    }
    if (mode === 'session') await client.sessions.clear({ conversationId });
    if (mode === 'flag') await client.settings.set({ key: 'labs.mcpApps', value: false });
    if (mode === 'kill') await client.guardrails.engageKillSwitch({});
    if (mode === 'config')
      await mcp.updateServer({ id, patch: { url: 'https://changed.invalid/mcp' } });
    await expect(mcp.appToolCall(t.click())).rejects.toMatchObject({
      code: mode === 'flag' ? 'mcp.app_disabled' : 'mcp.app_tool_foreign',
    });
    await expect(t.blob()).rejects.toMatchObject({ code: 'blob.not_found' });
  },
);

it('L15 AC 18 preserves text and notice with Labs off and never publishes a frame', async () => {
  const t = await pending();
  await t.answer();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.blocks()).toContainEqual({ type: 'text', markdown: 'mcp.app_available_off' });
  expect(t.blocks().some((b) => b.type === 'mcp-app')).toBe(false);
  const step = (await t.run()).steps.find((s) => s.kind === 'tool');
  if (!step) throw new Error('Expected a document read');
  expect(t.core.state.tools.call(step.id).preview).toBe('Fixture document');
});

it('L15 AC 17 keeps the producing step valid beyond the last twenty run steps', async () => {
  const t = await mounted();
  const before = (await t.run()).stepsCount;
  for (let n = 0; n < 21; n++) await t.core.client.mcp.appToolCall(t.click());
  const run = await t.run();
  expect(run.stepsCount).toBe(before + 21);
  expect(run.steps).toHaveLength(20);
  expect(run.steps.some((step) => step.id === t.block.toolCallId)).toBe(false);
  expect(new Set(run.steps.map((step) => step.ord)).size).toBe(20);
});

it('L15 AC 17 drops a frame when the server stops during preparation', async () => {
  const t = await pending();
  const { settings, mcp } = t.core.client;
  await settings.set({ key: 'labs.mcpApps', value: true });
  const results = await Promise.allSettled([t.answer(), mcp.stop({ id: t.serverId })]);
  expect(results).toMatchObject([
    { status: 'rejected', reason: { code: 'mcp.elicitation_expired' } },
    { status: 'fulfilled' },
  ]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.events().filter((event) => event.type === 'input.expired')).toHaveLength(1);
  expect(t.blocks().some((block) => block.type === 'mcp-app')).toBe(false);
});

it('L15 AC 17 orders an app read before the running model resumes', async () => {
  const t = await mounted(TOOL_STEP_MS);
  expect((await t.run()).state).toBe('running');
  await t.core.client.mcp.appToolCall(t.click());
  await vi.advanceTimersByTimeAsync(2_000);
  const run = await t.run();
  expect(run.state).toBe('completed');
  expect(run.steps.map((step) => [step.kind, step.ord])).toEqual([
    ['model', 1],
    ['tool', 2],
    ['tool', 3],
    ['model', 4],
  ]);
  expect(t.recorded()).toHaveLength(2);
});
