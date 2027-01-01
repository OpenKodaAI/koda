import { expect, it, vi } from 'vitest';
import {
  accountTarget,
  caller,
  complete,
  f,
  read,
  redirectFixture,
} from '../../../../test/fixtures/mcp-oauth/harness';
import { createMcpAuthorization } from './index';

async function attach(scopes: string[]) {
  await f.auth.close();
  const attempt = {
    signal: new AbortController().signal,
    scopes,
    check: vi.fn(),
    commit: vi.fn(),
    cancel: vi.fn(),
  };
  const signIn = vi.fn(() => attempt);
  f.auth = createMcpAuthorization({ ...f.deps, signIn });
  return { signIn, attempt };
}
it('L15 AC 43: only a local sign-in can attach the requested scopes and a narrowed grant fails closed', async () => {
  await complete();
  const old = f.t.db.conn.prepare('select id from mcp_oauth_grants').pluck();
  const generation = old.get();
  const { signIn, attempt } = await attach(['write']);
  await expect(
    f.auth.startAuth({ serverId: f.serverId }, { ...caller, principal: 'system' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(signIn).not.toHaveBeenCalled();
  const { value } = await f.auth.startAuth({ serverId: f.serverId }, caller);
  expect(await read(value.flowId)).toMatchObject({
    state: 'failed',
    error: { code: 'mcp.auth_required' },
  });
  expect(new URL(f.browser.mock.calls.at(-1)?.[0] ?? '').searchParams.get('scope')).toBe(
    'read write',
  );
  expect(old.get()).toBe(generation);
  expect(attempt.commit).not.toHaveBeenCalled();
  expect(attempt.cancel).toHaveBeenCalledOnce();
});
it('L15 AC 43: reconnect answers only at account adoption and cancellation discards a staged attempt', async () => {
  const issuer = 'https://issuer.test';
  const target = accountTarget('https://tools.test/mcp', issuer);
  redirectFixture(issuer);
  const method = target.entry.auth[0];
  if (method?.type !== 'oauth-mcp') throw new Error('missing fixture method');
  const { attempt } = await attach(['read']);
  const start = async () => {
    const { flowId } = await f.auth.authorizeAccount(target, method, caller);
    expect(await read(flowId)).toMatchObject({ state: 'completed' });
    expect(attempt.commit).not.toHaveBeenCalled();
    return flowId;
  };
  await f.auth.discard(await start(), caller);
  expect(attempt.cancel).toHaveBeenCalledOnce();
  await f.auth.adopt(await start(), target.owner.accountId, caller, (tx) => {
    tx.conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,'fixture','same','n','h','oauth-mcp',0)",
      )
      .run(target.owner.accountId);
  });
  expect(attempt.commit).toHaveBeenCalledOnce();
});
it('L15 AC 43: issuer drift is rejected before opening the authorization page', async () => {
  await complete();
  f.browser.mockClear();
  const { attempt } = await attach(['read']);
  const issuer = 'https://unrelated.test';
  redirectFixture(issuer);
  const { value } = await f.auth.startAuth({ serverId: f.serverId }, caller);
  expect(await read(value.flowId, 'confirming-issuer')).toMatchObject({
    state: 'failed',
    error: { code: 'mcp.oauth_issuer_mismatch' },
  });
  expect(f.browser).not.toHaveBeenCalled();
  expect(attempt.cancel).toHaveBeenCalledOnce();
});
it('L15 AC 43: a standalone account draft cannot claim the pending reconnect', async () => {
  const target = accountTarget('https://tools.test/mcp', 'https://issuer.test');
  await f.auth.close();
  const signIn = vi.fn(() => undefined);
  f.auth = createMcpAuthorization({ ...f.deps, signIn, accountDraft: async () => target });
  const { value } = await f.auth.startAuth(
    { accountDraft: { integrationId: 'fixture', accountId: target.owner.accountId } },
    caller,
  );
  await f.auth.cancelAuth(value, caller);
  expect(signIn).not.toHaveBeenCalled();
});
