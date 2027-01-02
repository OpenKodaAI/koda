import { expect, onTestFinished, vi } from 'vitest';
import {
  authority,
  createConnectionTransport,
  listen,
  reply,
} from '../../../../test/fixtures/mcp-oauth';
import { createMcpAuthorization } from '../../mcp';
import { KodaError } from '../../kernel';
import { openChatTest } from '../testing';
import * as runners from './runner';
import * as engines from './engine';
import { createMcpSignIn } from './m5-sign-in';

export const desktop = { principal: 'local-desktop' as const, clientId: 'window' };
export const automated = { principal: 'system' as const, clientId: '' };
export async function signInChat(
  url: string,
  scopes?: string[],
  managed = false,
  runtime = 'native',
) {
  const makeRunner = vi.spyOn(runners, 'buildRunner');
  const makeSearch = vi.spyOn(engines, 'buildSearch');
  const t = await openChatTest(
    url,
    [
      { stream: [{ toolCall: { name: 'fixture_read', args: {} } }] },
      { stream: [{ text: 'done' }] },
    ],
    onTestFinished,
  );
  const call = makeRunner.mock.calls[0];
  const runner = makeRunner.mock.results[0]?.value;
  const inbox = makeSearch.mock.results[0]?.value?.inbox;
  makeRunner.mockRestore();
  makeSearch.mockRestore();
  if (!call || !runner || !inbox) throw new Error('missing engine');
  const [k, { secrets, m3, engineRuns }] = call;
  const sign = createMcpSignIn(k, { m3, engineRuns, runner, inbox });
  const as = await authority();
  const net = createConnectionTransport({
    clock: k.clock,
    resolver: async () => ['93.184.216.34'],
  });
  const browser = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    as.data.challenge = url.searchParams.get('code_challenge') ?? '';
    await reply(url);
  });
  const serverId = k.ids.next('mcp');
  const db = k.db.conn;
  const configHash = 'a'.repeat(64);
  db.prepare(
    `insert into mcp_servers(id,name,transport,url,enabled,consented_hash,config_hash,auth_kind,created_at,updated_at)
    values (?,'tools','http',?,1,?,?,'oauth',0,0)`,
  ).run(serverId, as.resource, configHash, configHash);
  const accountId = k.ids.next('acc');
  const method = { type: 'oauth-mcp' as const, issuer: as.origin };
  const account = {
    resource: as.resource,
    owner: { accountId },
    entry: {
      id: 'fixture',
      name: 'Fixture',
      brand: 'fixture',
      category: 'mcp' as const,
      kind: 'remote-mcp' as const,
      description: 'Fixture',
      multiAccount: true,
      delivery: 'm5' as const,
      auth: [method],
      identity: 'ask' as const,
      scopes: [],
      toolPolicy: [],
      mcp: { url: as.resource },
    },
  };
  const target = {
    resource: as.resource,
    owner: managed ? account.owner : { serverId },
    peer: { serverId, configHash },
    scopes,
  };
  const auth = createMcpAuthorization({
    ...k,
    // The catalogue fixture's authority runs on a random loopback port.
    net: managed
      ? {
          checkOAuth: (url, policy, signal) =>
            net.checkOAuth(url, { ...policy, serverOrigin: as.origin }, signal),
          send: (request, policy) =>
            net.send(
              request,
              policy.kind === 'mcp-oauth' ? { ...policy, serverOrigin: as.origin } : policy,
            ),
        }
      : net,
    listen,
    secrets,
    signIn: sign.signIn,
    openExternal: browser,
    random: (n) => Buffer.alloc(n, 5),
    oauthServer: async () => ({ resource: as.resource, configHash, allowedOrigins: [] }),
    confirmOAuthOrigin: async () => configHash,
  });
  onTestFinished(async () => {
    sign.close();
    await auth.close();
    net.close();
    as.close();
  });
  const start = async () =>
    managed
      ? auth.authorizeAccount(account, method, desktop)
      : (await auth.startAuth({ serverId }, desktop)).value;
  const finish = async (flowId: string) => {
    for await (const frame of await auth.authFlow({ flowId }, desktop)) {
      if (
        frame.type === 'items' &&
        frame.items.some(
          (e) => e.state === 'failed' || e.state === 'completed' || e.state === 'cancelled',
        )
      )
        return frame.items.at(-1)?.state;
    }
    return undefined;
  };
  const first = await start();
  expect(await finish(first.flowId)).toBe('completed');
  if (managed)
    await auth.adopt(first.flowId, accountId, desktop, (tx) => {
      tx.conn
        .prepare(
          "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,'fixture','external','n','h','oauth-mcp',0)",
        )
        .run(accountId);
      tx.conn
        .prepare("update mcp_servers set origin='integration',integration_account_id=? where id=?")
        .run(accountId, serverId);
    });
  as.data.scope = [...new Set(['read', ...(scopes ?? [])])].join(' ');
  browser.mockClear();
  const tool = m3.tools.registry.spec('fixture_read');
  if (!tool) throw new Error('missing fixture');
  const execute = vi.spyOn(tool, 'execute').mockImplementation(async (_args, ctx) => {
    // The native driver goes on with the run after the call, whoever asked for the call.
    const as = db.prepare('update runs set runtime=? where id=?');
    as.run(runtime, ctx.runId);
    try {
      await sign.authorize({ ...ctx, caller: automated }, target, ctx.signal);
    } finally {
      as.run('native', ctx.runId);
    }
    throw new KodaError('mcp.auth_required');
  });
  const release = vi.spyOn(m3.safety.limits.loop, 'leaveRunning');
  const runId = await t.send();
  const state = () => db.prepare('select status from runs where id=?').pluck().get(runId);
  await expect.poll(state).toBe('waiting_input');
  const inputs = () =>
    db
      .prepare(
        "select type,principal from session_events where run_id=? and json_extract(payload,'$.kind')='sign_in' order by seq",
      )
      .all(runId);
  const items = () => inbox.list({ filter: 'all', showRead: false }).items;
  return {
    auth,
    sign,
    release,
    serverId,
    accountId,
    runId,
    start,
    finish,
    browser,
    execute,
    state,
    inputs,
    items,
    db,
    t,
  };
}
