import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import { beforeEach, afterEach, expect, vi } from 'vitest';
import type { McpAuthEvent } from '@koda/contracts/entities/connection-flows';
import { authority, createConnectionTransport, listen, reply, secretsHarness } from './index';
import { migratedTestDb } from '../../../src/core/db/testing';
import { createEventStore } from '../../../src/core/db';
import { createMcpAuthorization } from '../../../src/core/mcp/oauth';

export const caller = { principal: 'local-desktop', clientId: 'window-a' } as const;
export const other = { ...caller, clientId: 'window-b' };
async function setup() {
  const t = migratedTestDb();
  const as = await authority();
  const secrets = secretsHarness(t);
  await secrets.api.vaultSetup(
    { method: 'passphrase', passphrase: 'test-only-vault-passphrase' },
    caller.principal,
  );
  const serverId = t.ids.next('mcp');
  const target = { owner: { serverId }, resource: as.resource };
  t.db.write(({ conn }) =>
    conn
      .prepare(
        "INSERT INTO mcp_servers(id,name,transport,url,config_hash,consented_hash,auth_kind,created_at,updated_at) VALUES (?,'tools','http',?,?,?,'oauth',0,0)",
      )
      .run(serverId, as.resource, 'a'.repeat(64), 'a'.repeat(64)),
  );
  const net = createConnectionTransport({
    clock: t.clock,
    resolver: async () => ['93.184.216.34'],
  });
  const browser = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    as.data.challenge = url.searchParams.get('code_challenge') ?? '';
    await reply(url);
  });
  let configHash = 'a'.repeat(64);
  const allowedOrigins: string[] = [];
  const deps = {
    ...t,
    events: createEventStore(t),
    net,
    listen,
    secrets,
    openExternal: browser,
    random: (size: number) => Buffer.alloc(size, 7),
    oauthServer: async () => ({ resource: as.resource, configHash, allowedOrigins }),
    confirmOAuthOrigin: async (_id: string, _hash: string, origin: string) => {
      allowedOrigins.push(origin);
      configHash = 'b'.repeat(64);
      return configHash;
    },
  };
  const auth = createMcpAuthorization(deps);
  return {
    t,
    as,
    auth,
    serverId,
    target,
    browser,
    deps,
    async close() {
      await this.auth.close();
      net.close();
      secrets.close();
      as.close();
      t.close();
    },
  };
}
export let f: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  f = await setup();
});
afterEach(async () => {
  await f.close();
});
export async function read(flowId: string, until?: McpAuthEvent['state']) {
  const events: McpAuthEvent[] = [];
  for await (const frame of await f.auth.authFlow({ flowId }, caller)) {
    if (frame.type !== 'items') continue;
    events.push(...frame.items);
    if (until && events.some((e) => e.state === until)) break;
  }
  return events.at(-1);
}
export async function complete() {
  const { value } = await f.auth.startAuth({ serverId: f.serverId }, caller);
  expect(await read(value.flowId)).toEqual({ state: 'completed' });
}
export function count() {
  return f.t.db.conn.prepare('SELECT count(*) FROM mcp_oauth_grants').pluck().get();
}

export function accountTarget(url: string, issuer: string) {
  const entry: IntegrationEntry = {
    id: 'fixture',
    name: 'Fixture',
    brand: 'fixture',
    category: 'mcp',
    kind: 'remote-mcp',
    description: 'fixture',
    multiAccount: true,
    delivery: 'm5',
    auth: [{ type: 'oauth-mcp', issuer }],
    identity: 'ask',
    scopes: [],
    toolPolicy: [],
    mcp: { url },
  };
  return { resource: url, entry, owner: { accountId: f.t.ids.next('acc') } };
}
export function redirectFixture(issuer: string) {
  const net = f.deps.net;
  const send = net.send.bind(net);
  const local = f.as.origin;
  f.as.data.issuer = issuer;
  return vi.spyOn(net, 'send').mockImplementation(async (req, policy) => {
    if (policy.kind !== 'mcp-oauth') throw new Error('unexpected policy');
    await net.checkOAuth(req.url, policy, req.signal);
    const url = new URL(req.url);
    const mapped = new Request(local + url.pathname, {
      signal: req.signal,
      method: req.method,
      headers: req.headers,
      ...(req.body ? { body: await req.text() } : {}),
    });
    const result = await send(mapped, {
      kind: 'mcp-oauth',
      serverOrigin: local,
      allowedOrigins: [],
    });
    if (url.pathname === '/mcp')
      return new Response(null, {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer resource_metadata="' + url.origin + '/prm"' },
      });
    if (url.pathname === '/prm')
      return Response.json({ resource: url.origin + '/mcp', authorization_servers: [issuer] });
    return result;
  });
}
export async function enableCimd(testCimdUrl: string) {
  f.as.data.cimd = true;
  await f.auth.close();
  f.auth = createMcpAuthorization({ ...f.deps, testCimdUrl });
}
