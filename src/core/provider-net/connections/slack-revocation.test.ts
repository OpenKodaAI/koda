import { createServer } from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { access, connect } from '../../../../test/fixtures/mcp-oauth/slack';
import * as hops from '../guarded/guarded-fetch';

const id = 'slack';

async function vendor(payload: object, status = 200) {
  const received: {
    method: string | undefined;
    path: string | undefined;
    authorized: boolean;
  }[] = [];
  const server = createServer((request, response) => {
    received.push({
      method: request.method,
      path: request.url,
      authorized: request.headers.authorization === 'Bearer ' + access,
    });
    response.writeHead(status, { 'Content-Type': 'application/json', Location: '/again' });
    response.end(JSON.stringify(payload));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing server');
  const original = hops.guardedHop;
  const routes: string[] = [];
  // Remap after the production destination, DNS and header policies.
  const hop = vi
    .spyOn(hops, 'guardedHop')
    .mockImplementation((deps, url, target, headers, ...rest) => {
      routes.push(url.href);
      if (target.host !== 'slack.com' || target.port !== 443) throw new Error('unexpected host');
      const local = new URL(url.pathname + url.search, 'http://127.0.0.1:' + address.port);
      return original(
        deps,
        local,
        { host: '127.0.0.1', address: '127.0.0.1', port: address.port, loopback: true },
        headers,
        ...rest,
      );
    });
  onTestFinished(() => hop.mockRestore());
  return { received, routes };
}

for (const method of ['token', 'byo-oauth'] as const) {
  it.each(['disconnect', 'wipe'])(
    'L16 AC 12 and L16 AC 19: ' + method + ' sends only the Slack user bearer on %s',
    async (action) => {
      const { received, routes } = await vendor({ ok: true, revoked: true });
      const { accounts, accountId, notify } = await connect(method);
      // The sign-in reads the public metadata of the server first (L15 §5.8).
      routes.length = 0;
      const results =
        action === 'wipe'
          ? await accounts.revokeAll()
          : await accounts.disconnectAccount({ id, accountId }, caller);
      expect(routes).toEqual(['https://slack.com/api/auth.revoke']);
      expect(received).toEqual([{ method: 'GET', path: '/api/auth.revoke', authorized: true }]);
      expect(notify).not.toHaveBeenCalled();
      if (action === 'wipe') expect(results).toMatchObject([{ target: accountId, ok: true }]);
      const retained = action === 'wipe' ? 1 : 0;
      expect(accounts.view(id).accounts).toHaveLength(retained);
      expect(
        f.t.db.conn
          .prepare(
            "SELECT count(*) FROM secrets WHERE owner_kind='account' OR owner_id GLOB 'ogr_*'",
          )
          .pluck()
          .get(),
      ).toBe(method === 'token' ? retained : 2 * retained);
    },
  );
}

it.each([
  [200, { ok: false, revoked: true }],
  [200, { ok: true, revoked: false }],
  [200, { ok: true }],
  [302, { ok: true, revoked: true }],
  [500, { ok: true, revoked: true }],
] as const)(
  'L16 AC 12: unconfirmed Slack response %i %j leaves a warning and no credential',
  async (status, payload) => {
    const { received } = await vendor(payload, status);
    const { accounts, accountId, notify } = await connect('token');
    await accounts.disconnectAccount({ id, accountId }, caller);
    expect(received).toHaveLength(1);
    expect(notify).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'revoke_failed' }),
    );
    expect(
      f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='account'").pluck().get(),
    ).toBe(0);
  },
);
it('L16 AC 19: an old MCP-only binding does not grant Slack API access', async () => {
  const { routes } = await vendor({ ok: true, revoked: true });
  const { accounts, accountId } = await connect('token');
  f.t.db.write(({ conn }) =>
    conn
      .prepare('UPDATE secrets SET allowed_origins=? WHERE owner_id=?')
      .run(JSON.stringify(['https://mcp.slack.com']), accountId),
  );
  expect(await accounts.revokeAll()).toMatchObject([
    { target: accountId, ok: false, integrationId: id },
  ]);
  expect(routes).toEqual([]);
});
