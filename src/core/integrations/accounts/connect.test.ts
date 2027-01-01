import { it, expect, vi } from 'vitest';
import { caller, other, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { seedToolRun } from '../../db/testing';
import { fixture, add, token, form, run, readFlow, who } from './fixture';
import { ConnectionOptionsSchema } from '@koda/contracts/entities/integrations';

const id = 'github';
it('L16 AC 3: adopts a duplicate into its original id without revoking a sibling grant', async () => {
  const { accounts, revoke } = fixture();
  const accountId = await add(accounts);
  expect(await token(accounts, 'fixture-replacement')).toMatchObject({
    state: 'completed',
    accountId,
    notice: { key: 'integrations.account_exists' },
  });
  expect(accounts.view(id).accounts).toHaveLength(1);
  expect((await accounts.nativeContext(accountId)).token).toBe('fixture-replacement');
  expect(revoke).not.toHaveBeenCalled();
});
it('L16 AC 4: mismatch rolls back and a subsequent reconnect preserves links and default', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const { agentId } = seedToolRun(f.t);
  f.t.db.write(({ conn }) =>
    conn.prepare('INSERT INTO integration_account_agents VALUES(?,?)').run(accountId, agentId),
  );
  identity.mockResolvedValueOnce({ ...who, externalId: '99' });
  expect(await token(accounts, 'fixture-other', accountId)).toMatchObject({
    state: 'failed',
    error: { code: 'integrations.account_mismatch' },
  });
  expect((await accounts.nativeContext(accountId)).token).toBe('fixture-token-alpha');
  expect(await token(accounts, 'fixture-new', accountId)).toMatchObject({
    state: 'completed',
    accountId,
  });
  expect(accounts.account(id, accountId)).toMatchObject({ agentIds: [agentId], isDefault: true });
});
it('L16 AC 11 and L16 AC 18: gh reuse stores no token and only serves the exact HTTPS forge', async () => {
  const { accounts } = fixture();
  const result = await run(accounts, { id, method: 'cli', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  const request = { accountId: result.accountId, protocol: 'https', host: 'github.com' };
  expect(await accounts.getForgeCredential(request)).toBe('fixture-cli-credential');
  for (const change of [{ host: 'github.com.evil.test' }, { protocol: 'http' }])
    expect(await accounts.getForgeCredential({ ...request, ...change })).toBeNull();
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='account'").pluck().get(),
  ).toBe(0);
  expect(
    JSON.stringify(f.t.db.conn.prepare('SELECT * FROM integration_accounts').all()),
  ).not.toContain('fixture-cli-credential');
});
it('L16 AC 23: rejects inline tokens and an API credential form used for connection', async () => {
  expect(ConnectionOptionsSchema.safeParse({ token: 'inline' }).success).toBe(false);
  const { accounts } = fixture();
  const secretFormId = await form('fixture-other', id, 'integrations.apiCredential');
  expect(
    await run(accounts, { id, method: 'token', mode: { kind: 'new' }, input: { secretFormId } }),
  ).toMatchObject({ state: 'failed' });
  expect(accounts.view(id).accounts).toHaveLength(0);
});
it('L16 AC 38: superseding a pending probe cancels only its owner and prevents late publication', async () => {
  const { accounts, identity } = fixture();
  let release: (value: typeof who) => void = () => {};
  const promise = new Promise<typeof who>((resolve) => {
    release = resolve;
  });
  identity.mockReturnValueOnce(promise);
  const {
    value: { flowId },
  } = await accounts.startConnect(
    { id, method: 'token', mode: { kind: 'new' }, input: { secretFormId: await form() } },
    caller,
  );
  await readFlow(accounts, flowId, 'probing-identity');
  await expect(readFlow(accounts, flowId, undefined, other)).rejects.toBeDefined();
  const second = await add(accounts);
  release({ ...who, externalId: '99' });
  expect(await readFlow(accounts, flowId)).toEqual({ state: 'cancelled' });
  expect(accounts.view(id).accounts.map((a) => a.id)).toEqual([second]);
});
it('L16 AC 38: an eleventh account fails without disturbing the ten connected accounts', async () => {
  const { accounts, identity } = fixture();
  for (let i = 0; i < 10; i++) {
    identity.mockResolvedValueOnce({ ...who, externalId: String(i) });
    await add(accounts);
  }
  expect(await token(accounts)).toMatchObject({
    state: 'failed',
    error: { code: 'integrations.limit_reached' },
  });
  expect(accounts.view(id).accounts).toHaveLength(10);
});
it('L16 AC 3: an MCP preview and a supplied name publish together at the selected regional resource', async () => {
  const { accounts, stage, deps } = fixture();
  const tool = {
    name: 'events',
    exposedName: 'datadog__events',
    description: 'Events',
    state: 'changed' as const,
    enabled: false,
    risk: [],
  };
  const commit = vi.fn(() => [tool]);
  const reindex = vi.fn(async () => {
    expect(accounts.view('datadog').accounts).toHaveLength(1);
  });
  Object.assign(deps, { reindex });
  stage.mockResolvedValueOnce({ tools: [], commit, close: async () => {} });
  const id = 'datadog';
  const {
    value: { flowId },
  } = await accounts.startConnect(
    {
      id,
      method: 'token',
      mode: { kind: 'new' },
      input: { region: 'us1', secretFormId: await form('fixture-token', id) },
    },
    caller,
  );
  expect((await readFlow(accounts, flowId, 'needs-name'))?.state).toBe('needs-name');
  expect(commit).not.toHaveBeenCalled();
  await accounts.nameAccount({ flowId, name: 'Ops', handle: 'team' }, caller);
  expect(await readFlow(accounts, flowId)).toMatchObject({ state: 'completed', tools: [tool] });
  expect(commit).toHaveBeenCalledOnce();
  expect(reindex).toHaveBeenCalledExactlyOnceWith(id);
  const accountId = accounts.view(id).accounts[0]!.id;
  const check = vi.fn(async () => {});
  deps.mcp.test = check;
  await accounts.checkAccount({ id, accountId }, caller);
  expect(check).toHaveBeenCalledWith(
    expect.objectContaining({ accountId, region: 'us1' }),
    expect.stringContaining('https://'),
    expect.any(AbortSignal),
  );
  expect(accounts.view(id).accounts[0]?.region).toBe('us1');
});
it('L16 AC 23: a forged cross-account field ref cannot select another account credential', async () => {
  const { accounts, identity } = fixture();
  const original = await add(accounts);
  identity.mockResolvedValueOnce({ ...who, externalId: '102' });
  const second = await add(accounts);
  f.t.db.write(({ conn }) =>
    conn
      .prepare(
        'UPDATE integration_connection_details SET fields_json=(SELECT fields_json FROM integration_connection_details WHERE account_id=?) WHERE account_id=?',
      )
      .run(second, original),
  );
  await expect(accounts.nativeContext(original)).rejects.toMatchObject({
    code: 'secret.not_found',
  });
});
it('L16 AC 23: forged unclaimed fields cannot adopt an already-owned secret', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const secretFormId = await form();
  f.t.db.write(({ conn }) =>
    conn
      .prepare(
        'UPDATE secure_forms SET result_refs=(SELECT fields_json FROM integration_connection_details WHERE account_id=?) WHERE id=?',
      )
      .run(accountId, secretFormId),
  );
  expect(
    await run(accounts, { id, method: 'token', mode: { kind: 'new' }, input: { secretFormId } }),
  ).toMatchObject({ state: 'failed' });
  expect(identity).toHaveBeenCalledTimes(1);
});
it('L16 AC 38: a stalled identity probe expires after 15 s and emits a redacted terminal error', async () => {
  const { accounts, identity } = fixture();
  identity.mockImplementationOnce(() => new Promise(() => {}));
  const {
    value: { flowId },
  } = await accounts.startConnect(
    { id, method: 'token', mode: { kind: 'new' }, input: { secretFormId: await form() } },
    caller,
  );
  await readFlow(accounts, flowId, 'probing-identity');
  f.t.clock.advance(15000);
  expect(await readFlow(accounts, flowId)).toMatchObject({
    state: 'failed',
    error: { code: 'net.timeout' },
  });
  identity.mockRejectedValueOnce(new Error('fixture-only-canary'));
  expect(JSON.stringify(await token(accounts))).not.toContain('fixture-only-canary');
});
it('L16 AC 23: rejects a reflected credential in account metadata before writing or emitting it', async () => {
  const { accounts, identity } = fixture();
  const sensitive = 'fixture-reflected-credential';
  identity.mockResolvedValueOnce({ ...who, name: 'Hello ' + sensitive });
  const result = await token(accounts, sensitive);
  expect(result?.state).toBe('failed');
  expect(JSON.stringify(result)).not.toContain(sensitive);
  expect(accounts.view(id).accounts).toHaveLength(0);
});

it('L16 AC 18: changing the selected account while its CLI resolves a Git request invalidates the response', async () => {
  const { accounts, deps } = fixture();
  const result = await run(accounts, { id, method: 'cli', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  const { accountId } = result;
  deps.cliToken = async () => {
    f.t.db.write(({ conn }) =>
      conn.prepare("UPDATE integration_accounts SET external_id='peer' WHERE id=?").run(accountId),
    );
    return 'fixture-replaced';
  };
  const request = { accountId, protocol: 'https', host: 'github.com' };
  expect(await accounts.getForgeCredential(request)).toBeNull();
});
it('L16 AC 18: a connected but expired Git identity cannot provide a credential', async () => {
  const { accounts, deps } = fixture();
  const accountId = await add(accounts);
  f.t.db.write(({ conn }) =>
    conn
      .prepare('UPDATE integration_accounts SET expires_at=? WHERE id=?')
      .run(deps.clock.now(), accountId),
  );
  expect(
    await accounts.getForgeCredential({ accountId, protocol: 'https', host: 'github.com' }),
  ).toBeNull();
});
