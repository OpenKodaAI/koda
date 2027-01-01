import { it, expect } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, form, run, readFlow } from './fixture';

const id = 'github';
it('L16 AC 4: a self-managed host remains part of account identity across reconnects', async () => {
  const { accounts } = fixture();
  const attempt = async (site: string, accountId?: string) =>
    run(accounts, {
      id,
      method: 'token',
      mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
      input: { secretFormId: await form(), baseUrl: site },
    });
  const result = await attempt('https://code.test');
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  expect(await attempt('https://other.test', result.accountId)).toMatchObject({
    state: 'failed',
    error: { code: 'integrations.account_mismatch' },
  });
  expect(
    await accounts.getForgeCredential({
      accountId: result.accountId,
      protocol: 'https',
      host: 'code.test',
    }),
  ).toBe('fixture-token-alpha');
  expect(
    await accounts.getForgeCredential({
      accountId: result.accountId,
      protocol: 'https',
      host: 'github.com',
    }),
  ).toBeNull();
});
it('L16 AC 23: multi-field regional credentials survive form cleanup and reject a method change', async () => {
  const { accounts } = fixture();
  const id = 'datadog';
  const api = f.deps.secrets.api;
  const {
    value: { requestId },
  } = await api.createForm(
    {
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: ['token', 'applicationKey'].map((name) => ({
        name,
        label: name,
        kind: 'secret' as const,
        secretKind: 'api-key' as const,
        required: true,
      })),
    },
    caller.principal,
  );
  await api.submitForm(
    { requestId, values: { token: 'fixture-api', applicationKey: 'fixture-app' } },
    caller.principal,
  );
  const {
    value: { flowId },
  } = await accounts.startConnect(
    {
      id,
      method: 'token',
      mode: { kind: 'new' },
      input: { region: 'us1', secretFormId: requestId },
    },
    caller,
  );
  expect((await readFlow(accounts, flowId, 'needs-name'))?.state).toBe('needs-name');
  await accounts.nameAccount({ flowId, name: 'Team', handle: 'ops' }, caller);
  const result = await readFlow(accounts, flowId);
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  f.t.db.write(({ conn }) => conn.prepare('DELETE FROM secure_forms WHERE id=?').run(requestId));
  const ctx = await accounts.nativeContext(result.accountId);
  expect(ctx.methodIndex).toBe(2);
  expect(ctx.fields).toEqual({ token: 'fixture-api', applicationKey: 'fixture-app' });
  f.t.db.write(({ conn }) =>
    conn
      .prepare('UPDATE integration_connection_details SET method_index=1 WHERE account_id=?')
      .run(result.accountId),
  );
  await expect(accounts.nativeContext(result.accountId)).rejects.toMatchObject({
    code: 'integrations.method_unavailable',
  });
});
it.each([
  'http://127.0.0.1/private',
  'https://evil.test/token',
  'https://me:pass@mcp.zapier.com/private',
])(
  'L16 AC 23: rejects a secret URL outside the reviewed origin before preview (%s)',
  async (url) => {
    const { accounts, stage, deps } = fixture();
    const target = 'zapier';
    const {
      value: { requestId },
    } = await deps.secrets.api.createForm(
      {
        purposeKey: 'integrations.connect',
        target: { kind: 'integration-connect', id: target },
        fields: [
          { name: 'url', label: 'URL', kind: 'secret', secretKind: 'generic', required: true },
        ],
      },
      caller.principal,
    );
    await deps.secrets.api.submitForm({ requestId, value: url }, caller.principal);
    const result = await run(accounts, {
      id: target,
      mode: { kind: 'new' },
      method: 'secret-url',
      input: { secretFormId: requestId },
    });
    expect(result?.state).toBe('failed');
    expect(JSON.stringify(result)).not.toContain(url);
    expect(stage).not.toHaveBeenCalled();
  },
);
