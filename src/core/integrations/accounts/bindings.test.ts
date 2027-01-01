import { it, expect, vi } from 'vitest';
import { caller, other, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, form, readFlow, run, add } from './fixture';
const id = 'github';
it('L16 AC 23 and L16 AC 38: a different window cannot submit a name, observe or cancel a local flow', async () => {
  const { accounts } = fixture();
  const {
    value: { flowId },
  } = await accounts.startConnect({ id: 'figma', method: 'none', mode: { kind: 'new' } }, caller);
  await readFlow(accounts, flowId, 'needs-name');
  expect(() => accounts.nameAccount({ flowId, name: 'attempt', handle: 'wrong' }, other)).toThrow();
  await expect(accounts.cancelConnect({ flowId }, other)).rejects.toBeDefined();
  await expect(readFlow(accounts, flowId, undefined, other)).rejects.toBeDefined();
  await accounts.cancelClient(other.clientId);
  expect((await readFlow(accounts, flowId, 'needs-name'))?.state).toBe('needs-name');
  await accounts.cancelClient(caller.clientId);
  expect(await readFlow(accounts, flowId)).toEqual({ state: 'cancelled' });
  expect(accounts.view('figma').accounts).toHaveLength(0);
  f.t.clock.advance(600000);
  await expect(readFlow(accounts, flowId)).rejects.toBeDefined();
});
it('L16 AC 23: local-only enforcement runs before a CLI probe or secure-form read', async () => {
  const { accounts, identity, deps } = fixture();
  const read = vi.spyOn(deps.secrets.store, 'peekForm');
  const remote = { principal: 'device:dev_01JF0000000000000000000000', clientId: 'other' } as const;
  const request = { id, mode: { kind: 'new' } } as const;
  await expect(accounts.connectMethods(request, remote)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const secretFormId = await form();
  expect(() =>
    accounts.startConnect({ ...request, method: 'token', input: { secretFormId } }, remote),
  ).toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(identity).not.toHaveBeenCalled();
});
it('L16 AC 3 and L16 AC 23: failed preview publication rolls back credential adoption with the account', async () => {
  const { accounts, stage, deps } = fixture();
  const close = vi.fn(async () => {});
  stage.mockResolvedValueOnce({
    identity: { name: 'N', handle: 'H', externalId: 'id' },
    tools: [],
    close,
    commit() {
      throw new Error('rollback');
    },
  });
  const secretFormId = await form('fixture-token', 'linear');
  expect(
    (
      await run(accounts, {
        id: 'linear',
        mode: { kind: 'new' },
        method: 'token',
        input: { secretFormId },
      })
    )?.state,
  ).toBe('failed');
  expect(accounts.view('linear').accounts).toHaveLength(0);
  expect(deps.secrets.store.peekForm(secretFormId).token).toBeDefined();
  expect(close).toHaveBeenCalledOnce();
});
it('L16 AC 4: account ids cannot be rebound by substituting an unrelated integration', async () => {
  const { accounts } = fixture();
  const accountId = await add(accounts);
  await expect(
    accounts.disconnectAccount({ id: 'gitlab', accountId }, caller),
  ).rejects.toMatchObject({ code: 'integrations.account_not_found' });
  expect(accounts.account(id, accountId)).toMatchObject({ status: 'connected' });
});
