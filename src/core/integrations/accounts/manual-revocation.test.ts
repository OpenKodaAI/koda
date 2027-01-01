import { it, expect, vi } from 'vitest';
import { caller, count, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { add, fixture, readFlow, who } from './fixture';

it.each([undefined, 'https://private-forge.test'])(
  'L16 AC 12 and L16 AC 19: GitHub device grant with no endpoint requires manual revocation (%s)',
  async (baseUrl) => {
    const { accounts, deps, notify } = fixture();
    deps.auth = f.auth;
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          user_code: 'ABCD',
          device_code: 'fixture-device',
          verification_uri: 'https://github.com/login/device',
          expires_in: 60,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ access_token: 'synthetic-access', token_type: 'Bearer' }),
      );
    deps.net = { send, checkOAuth: vi.fn() };
    const id = 'github';
    const {
      value: { flowId },
    } = await accounts.startConnect(
      {
        id,
        method: 'device',
        mode: { kind: 'new' },
        input: { clientId: 'public-app', baseUrl },
      },
      caller,
    );
    expect((await readFlow(accounts, flowId, 'awaiting-user'))?.state).toBe('awaiting-user');
    f.t.clock.advance(5000);
    const result = await readFlow(accounts, flowId);
    if (result?.state !== 'completed') throw new Error('missing device grant');
    const wipe = await accounts.revokeAll();
    expect(count()).toBe(1);
    await accounts.disconnectAccount({ id, accountId: result.accountId }, caller);
    expect(count()).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    const revokeUrl = baseUrl
      ? 'https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/reviewing-your-authorized-oauth-apps'
      : 'https://github.com/settings/applications';
    expect(notify).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'revoke_failed', revokeUrl }),
    );
    expect(wipe).toMatchObject([{ ok: false, integrationId: id, revokeUrl }]);
  },
);

it('L16 AC 19: orphaned vendor metadata cannot enter the wipe result or mask another failure', async () => {
  const { accounts, revoke, identity } = fixture();
  const first = await add(accounts);
  identity.mockResolvedValueOnce({ ...who, externalId: 'second' });
  const second = await add(accounts);
  f.t.db.write(({ conn }) => {
    conn.prepare('DELETE FROM integration_activity WHERE account_id=?').run(first);
    conn
      .prepare('UPDATE integration_accounts SET integration_id=? WHERE id=?')
      .run('private / untrusted', first);
  });
  revoke.mockResolvedValueOnce('manual');
  const results = await accounts.revokeAll();
  expect(results).toContainEqual({
    step: 'integrations',
    target: first,
    ok: false,
    errorKey: 'integrations.revoke_manually',
  });
  expect(results).toContainEqual(
    expect.objectContaining({
      target: second,
      integrationId: 'github',
      revokeUrl: 'https://github.com/settings/tokens',
    }),
  );
});
