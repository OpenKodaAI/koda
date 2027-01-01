import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMockCore, type MockCore } from '../index';

let core: MockCore;
beforeEach(() => {
  core = createMockCore({ params: new URLSearchParams('live=off') });
});
afterEach(() => core.dispose());

const demo = async () => {
  const [link] = await core.client.taskSources.list({});
  if (!link) throw new Error('expected the demo link');
  return link;
};
const code = (value: string) => ({ code: value });
const linked = async (id: string) =>
  (await core.client.tasks.list({ limit: 200 })).items.filter((t) => t.external?.linkId === id);

it('L17 §3.1: a link counts what waits and what is in conflict', async () => {
  expect(await demo()).toMatchObject({ pendingPushes: 2, conflicts: 1, twoWay: true });
});

it('L17 §3.2: both ways and text of agents need an acknowledged risk', async () => {
  const { id } = await demo();
  const { taskSources } = core.client;
  const risky = taskSources.setTwoWay({ id, enabled: true, pushAgentText: true });
  await expect(risky).rejects.toMatchObject(code('rpc.invalid_input'));
  const off = (await taskSources.setTwoWay({ id, enabled: false })).value;
  expect(off).toMatchObject({ twoWay: false, pendingPushes: 0, conflicts: 0 });
  const on = taskSources.setTwoWay({ id, enabled: true });
  await expect(on).rejects.toMatchObject(code('rpc.invalid_input'));
  const { value } = await taskSources.setTwoWay({ id, enabled: true, acknowledge: true });
  expect(value.twoWay).toBe(true);
});

it('L17 §5.10.1: an account without a key only reads', async () => {
  const { id, accountId, scopeId } = await demo();
  const { integrations, taskSources } = core.client;
  await integrations.setApiCredential({ id: 'linear', accountId, secretFormId: null });
  const preview = await taskSources.preview({ source: 'linear', accountId, scopeId });
  expect(preview).toMatchObject({ transport: 'mcp', needs: 'api-credential' });
  await expect(taskSources.update({ id, patch: { importMode: 'auto' } })).rejects.toMatchObject(
    code('integrations.api_credential_required'),
  );
});

it('L17 §5.10.7: a removed link leaves its tasks here, unlinked', async () => {
  const { id, accountId, scopeId } = await demo();
  const before = await linked(id);
  expect(before.length).toBeGreaterThan(0);
  const again = { source: 'linear', accountId, scopeId, importMode: 'manual' } as const;
  await expect(core.client.taskSources.create(again)).rejects.toMatchObject(
    code('tasks.source_exists'),
  );
  await core.client.taskSources.remove({ id });
  expect(await linked(id)).toEqual([]);
  const [first] = before;
  expect((await core.client.tasks.get({ id: first?.id ?? '' })).external?.sync).toBe(
    'disconnected',
  );
  expect((await core.client.taskSources.create(again)).value).toMatchObject({ twoWay: false });
});

it('L17 §4.5: an account that is removed takes its links with it', async () => {
  const { accountId } = await demo();
  await core.client.integrations.disconnectAccount({ id: 'linear', accountId });
  expect(await core.client.taskSources.list({})).toEqual([]);
});
