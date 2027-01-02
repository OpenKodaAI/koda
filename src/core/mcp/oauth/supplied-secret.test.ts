import { expect, it } from 'vitest';
import { createMcpAuthorization } from './index';
import {
  accountTarget,
  caller,
  f,
  read,
  redirectFixture,
} from '../../../../test/fixtures/mcp-oauth/harness';

const issuer = 'https://issuer.test';
const clientId = 'supplied-app';

/** Signs in as a desktop app that came with the build, and returns what reached the vendor. */
async function signIn(secret: string | undefined) {
  await f.auth.close();
  f.auth = createMcpAuthorization({ ...f.deps, suppliedSecret: () => secret });
  const target = accountTarget('https://tools.test/mcp', issuer);
  target.entry.auth = [{ type: 'oauth-mcp', issuer, clientId }];
  const requests: { url: string; headers: Headers; body: string }[] = [];
  const { net } = f.deps;
  const send = net.send.bind(net);
  // Below the fixture, which sends what it gets to the local server.
  net.send = async (req, policy) => {
    requests.push({ url: req.url, headers: req.headers, body: await req.clone().text() });
    return send(req, policy);
  };
  const mapped = redirectFixture(issuer);
  const { flowId } = await f.auth.authorize(target, caller);
  expect(await read(flowId)).toEqual({ state: 'completed' });
  mapped.mockRestore();
  net.send = send;
  const token = requests.find(({ url }) => new URL(url).pathname === '/token');
  if (!token) throw new Error('no token request');
  const basic = token.headers.get('authorization')?.replace('Basic ', '') ?? '';
  return token.body + ' ' + Buffer.from(basic, 'base64').toString();
}
const stored = () =>
  f.t.db.conn.prepare("select id from secrets where owner_kind='mcp' and owner_id glob 'oac_*'");

it('L16 AC 44: an app with a secret of its own shows it at the token endpoint, and keeps it in the vault', async () => {
  expect(await signIn('first-value')).toContain('first-value');
  expect(stored().all()).toHaveLength(1);
  const row = f.t.db.conn.prepare('select * from mcp_oauth_clients').all();
  expect(row).toMatchObject([
    { method: 'byo', client_id: clientId, bound_origin: 'https://tools.test' },
  ]);
  expect(JSON.stringify(row)).not.toContain('first-value');
  const again = await signIn('second-value');
  expect(again).toContain('second-value');
  expect(again).not.toContain('first-value');
  expect(stored().all()).toHaveLength(1);
});
it('L16 AC 44: an app that only has a public id stays a public client', async () => {
  expect(await signIn(undefined)).not.toMatch(/client_secret/);
  expect(stored().all()).toHaveLength(0);
});
