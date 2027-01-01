import { expect, it, vi } from 'vitest';
import { caller, f, redirectFixture } from '../../../../test/fixtures/mcp-oauth/harness';
import { add, fixture, form, readFlow, token, who } from './fixture';
import { KodaError } from '../../kernel';

it('L16 AC 3: cancellation during reindex cannot undo a committed reconnect', async () => {
  const { accounts, deps } = fixture();
  const accountId = await add(accounts);
  let notify = () => {};
  let release = () => {};
  const started = new Promise<void>((resolve) => {
    notify = resolve;
  });
  deps.reindex = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      notify();
    });
  const { value } = await accounts.startConnect(
    {
      id: 'github',
      method: 'token',
      mode: { kind: 'reconnect', accountId },
      input: { secretFormId: await form('fixture-replacement') },
    },
    caller,
  );
  await started;
  const closing = accounts.cancelConnect(value, caller);
  release();
  await closing;
  const result = await readFlow(accounts, value.flowId);
  expect(result).toMatchObject({ state: 'completed', accountId });
  expect(f.t.db.conn.prepare('SELECT id FROM integration_accounts').pluck().all()).toEqual([
    accountId,
  ]);
});

it('L16 AC 3: a reindex failure cannot turn an adopted account into a failed flow', async () => {
  const { accounts, deps } = fixture();
  const accountId = await add(accounts);
  deps.reindex = async () => {
    throw new KodaError('core.internal');
  };
  const result = await token(accounts, 'fixture-next', accountId);
  expect(result).toMatchObject({ state: 'completed', accountId });
});

it('L16 AC 16: a published MCP peer survives cancellation during registration cleanup', async () => {
  const { accounts, deps, stage } = fixture();
  const id = 'linear';
  const method = deps.catalogue.get(id).auth.find((m) => m.type === 'oauth-mcp');
  if (!method?.issuer) throw new Error('Missing issuer');
  redirectFixture(method.issuer);
  const live = vi.fn();
  stage.mockResolvedValueOnce({
    tools: [],
    identity: who,
    commit: (tx) => {
      tx.afterCommit(live);
    },
    close: async () => {},
  });
  const adopt = deps.auth.adopt;
  let ready = () => {};
  const cleanup = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let release = () => {};
  deps.auth.adopt = async (flow, owner, client, commit) => {
    const result = await adopt(flow, owner, client, commit);
    await new Promise<void>((resolve) => {
      release = resolve;
      ready();
    });
    return result;
  };
  const { value } = await accounts.startConnect(
    { id, method: 'oauth-mcp', mode: { kind: 'new' } },
    caller,
  );
  await cleanup;
  expect(live).toHaveBeenCalledOnce();
  const closing = accounts.cancelConnect(value, caller);
  release();
  await closing;
  const event = await readFlow(accounts, value.flowId);
  expect(event).toMatchObject({ state: 'completed', accountId: accounts.view(id).accounts[0]?.id });
  expect(f.as.data.revokes).toBe(0);
});
