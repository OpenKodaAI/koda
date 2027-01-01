import { it, expect, vi } from 'vitest';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { reply } from '../../../../test/fixtures/mcp-oauth';
import {
  f,
  caller,
  other,
  read,
  complete,
  count,
} from '../../../../test/fixtures/mcp-oauth/harness';
import { createMcpAuthorization } from './index';
it('L15 AC 7, L15 AC 8, L15 AC 9, L15 AC 28: loopback discovery, PKCE and callback isolation', async () => {
  f.browser.mockImplementationOnce(async (raw) => {
    const url = new URL(raw);
    expect(url.searchParams.get('resource')).toBe(f.as.resource);
    expect(url.searchParams.get('state')).toHaveLength(43);
    f.as.data.challenge = url.searchParams.get('code_challenge') ?? '';
    expect(await reply(url, { state: 'wrong' })).toBe(400);
    expect(count()).toBe(0);
    expect(await reply(url)).toBe(200);
  });
  await complete();
  expect(f.as.data.redirects).toEqual(KODA_OAUTH_REDIRECTS);
  expect(count()).toBe(1);
  expect(f.as.data.resources).toEqual([f.as.resource]);
});
it('L15 AC 11 and L15 AC 12: credential isolation, ten concurrent 401s rotate once and ignore late failures', async () => {
  await complete();
  const old = await f.auth.headers(f.target);
  for (const resource of ['https://other.test/mcp', f.as.resource + '2'])
    await expect(f.auth.headers({ ...f.target, resource })).rejects.toMatchObject({
      code: 'mcp.oauth_resource_mismatch',
    });
  await Promise.all(Array.from({ length: 10 }, () => f.auth.refresh(f.target, old)));
  const next = await f.auth.refresh(f.target, old);
  expect(next.get('authorization')).not.toBe(old.get('authorization'));
  expect(f.as.data.refreshes).toBe(1);
  const evidence = JSON.stringify([
    f.t.db.conn.prepare('SELECT payload FROM events').all(),
    f.t.sink,
    f.t.db.conn.prepare('SELECT * FROM mcp_oauth_grants').all(),
  ]);
  expect(evidence).not.toContain('synthetic-');
});
it('L15 AC 12 and L15 AC 43: only a terminal challenge for the current issued generation can expire it', async () => {
  await complete();
  const old = await f.auth.headers(f.target);
  const current = await f.auth.refresh(f.target, old);
  expect(f.auth.checkChallenge(f.target, old, 401)).toBe(false);
  expect(f.auth.checkChallenge(f.target, new Headers(current), 401)).toBe(false);
  expect(f.auth.checkChallenge(f.target, current, 403)).toBe(true);
  const next = await f.auth.headers(f.target);
  expect(f.auth.checkChallenge(f.target, next, 401)).toBe(true);
  expect(f.auth.checkChallenge(f.target, next, 401)).toBe(false);
  await expect(f.auth.headers(f.target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM events WHERE name='mcp.auth_required'").pluck().get(),
  ).toBe(1);
});
it('L15 AC 42 recovers one refresh with its original resource on restart', async () => {
  await complete();
  await f.auth.close();
  f.t.db.write(({ conn }) => conn.exec("UPDATE mcp_oauth_grants SET status='refreshing'"));
  const resumed = createMcpAuthorization(f.deps);
  try {
    expect(f.t.db.conn.prepare('SELECT status FROM mcp_oauth_grants').pluck().get()).toBe('valid');
    await Promise.all([resumed.headers(f.target), resumed.headers(f.target)]);
    expect(f.as.data.resources).toEqual([f.as.resource, f.as.resource]);
  } finally {
    await resumed.close();
  }
});
it('L15 AC 13 revokes both tokens and deletes the last DCR client even on failure', async () => {
  await complete();
  f.as.data.rejectRevoke = true;
  // Only the name says after a wipe which server is meant (L02 §5.11).
  const target = f.t.db.conn.prepare('SELECT name FROM mcp_servers').pluck().get();
  expect(await f.auth.revokeAll()).toEqual([
    { step: 'mcp', target, ok: false, errorKey: 'integrations.revoke_manually' },
  ]);
  expect(f.as.data.revokes).toBe(2);
  expect(f.as.data.deletes).toBe(1);
  expect(count()).toBe(0);
});
it('L15 AC 13 removes dispatch authority during an in-flight refresh', async () => {
  await complete();
  let release = () => {};
  f.as.data.pause = new Promise((resolve) => {
    release = () => resolve();
  });
  const refresh = f.auth.refresh(f.target, await f.auth.headers(f.target)).catch(() => null);
  await vi.waitFor(() => expect(f.as.data.refreshes).toBe(1));
  const removed = f.auth.revoke(f.target.owner);
  release();
  await removed;
  expect(await refresh).toBeNull();
  expect(count()).toBe(0);
});
it('L15 AC 9 and L15 AC 10 reject the wrong response issuer or audience', async () => {
  f.browser.mockImplementationOnce(async (raw) => {
    await reply(new URL(raw), { iss: 'wrong' });
  });
  for (const code of ['mcp.oauth_issuer_mismatch', 'mcp.oauth_audience_mismatch']) {
    const { flowId } = await f.auth.authorize(f.target, caller);
    expect(await read(flowId)).toMatchObject({ state: 'failed', error: { code } });
    expect(count()).toBe(0);
    f.as.data.wrongAudience = true;
  }
});
it('L15 AC 27, L15 AC 36, L03 AC 45: private issuer pauses before contact and cannot be confirmed by another client', async () => {
  f.as.data.issuer = 'https://10.0.0.5:8443';
  const send = vi.spyOn(f.deps.net, 'send');
  const { flowId } = await f.auth.authorize(f.target, caller);
  expect(await read(flowId, 'confirming-issuer')).toMatchObject({
    state: 'confirming-issuer',
    reason: 'private_origin',
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(f.browser).not.toHaveBeenCalled();
  await expect(f.auth.confirmAuthIssuer({ flowId }, other)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  await f.auth.cancelAuth({ flowId }, caller);
  expect(await read(flowId)).toMatchObject({ state: 'cancelled' });
});
it('L03 AC 45, L15 AC 36, L15 AC 38 reject metadata destinations and unsafe browser schemes without prompting', async () => {
  for (const key of ['prm', 'issuer', 'registration', 'authorize'] as const) {
    f.as.data[key] = key === 'authorize' ? 'file:///tmp/x' : 'https://169.254.169.254/x';
    const { flowId } = await f.auth.authorize(f.target, caller);
    expect(await read(flowId)).toMatchObject({
      state: 'failed',
      error: { code: key === 'authorize' ? 'mcp.oauth_metadata_invalid' : 'net.ssrf_blocked' },
    });
    f.as.data[key] = '';
  }
  expect(f.browser).not.toHaveBeenCalled();
});
it('L15 AC 28: ten minute deadline cancels listener, stale continuations and foreign streams', async () => {
  f.browser.mockImplementationOnce(async () => {});
  const { flowId } = await f.auth.authorize(f.target, caller);
  expect(await read(flowId, 'awaiting-browser')).toMatchObject({ state: 'awaiting-browser' });
  await expect(f.auth.authFlow({ flowId }, other)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  f.t.clock.advance(600000);
  expect(await read(flowId)).toMatchObject({ state: 'timed-out' });
  expect(count()).toBe(0);
});
it('L15 AC 11 rejects a substituted resource or missing binding before sending', async () => {
  await complete();
  f.t.db.write((tx) =>
    tx.conn.prepare('update mcp_oauth_grants set resource=?').run('https://substituted.test/mcp'),
  );
  await expect(
    f.auth.headers({ ...f.target, resource: 'https://substituted.test/mcp' }),
  ).rejects.toMatchObject({ code: 'mcp.auth_required' });
  f.t.db.write((tx) =>
    tx.conn
      .prepare('update mcp_oauth_grants set resource=?,endpoint_metadata_ref=NULL')
      .run(f.target.resource),
  );
  await expect(f.auth.headers(f.target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
  expect(f.as.data.refreshes).toBe(0);
});
it('L15 AC 9 BYO resumes once for the originating client only', async () => {
  f.as.data.dcr = false;
  const { flowId } = await f.auth.authorize(f.target, caller);
  expect(await read(flowId, 'needs-client')).toMatchObject({ state: 'needs-client' });
  const input = { flowId, clientId: 'public-fixture' };
  await expect(f.auth.provideAuthClient(input, other)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  await f.auth.provideAuthClient(input, caller);
  await expect(f.auth.provideAuthClient(input, caller)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  expect(await read(flowId)).toMatchObject({ state: 'completed' });
  expect(f.as.data.registers).toBe(0);
});
it('L15 AC 9 denial returns no grant and unregisters the client', async () => {
  f.browser.mockImplementationOnce(async (raw) => {
    await reply(new URL(raw), { code: '', error: 'access_denied' });
  });
  const { flowId } = await f.auth.authorize(f.target, caller);
  expect(await read(flowId)).toMatchObject({ state: 'denied' });
  await f.auth.close();
  expect(count()).toBe(0);
  expect(f.as.data.deletes).toBe(1);
});
it('L15 AC 28 replacement and client teardown invalidate only the active flow', async () => {
  f.browser.mockImplementation(async () => {});
  const [first, second] = await Promise.all([
    f.auth.authorize(f.target, caller),
    f.auth.authorize(f.target, caller),
  ]);
  expect(await read(first.flowId, 'awaiting-browser')).toMatchObject({ state: 'cancelled' });
  await f.auth.cancelClient(other.clientId);
  expect(await read(second.flowId, 'awaiting-browser')).toMatchObject({
    state: 'awaiting-browser',
  });
  await f.auth.cancelClient(caller.clientId);
  expect(await read(second.flowId)).toMatchObject({ state: 'cancelled' });
});
it('L15 AC 12 timer refresh rotates encrypted tokens and removes the former generation', async () => {
  await complete();
  const first = f.t.db.conn.prepare('SELECT id FROM mcp_oauth_grants').pluck().get();
  f.t.clock.advance(3300000);
  await f.auth.headers(f.target);
  expect(f.as.data.refreshes).toBe(1);
  expect(
    f.t.db.conn.prepare('SELECT count(*) FROM secrets WHERE owner_id=?').pluck().get(first),
  ).toBe(0);
});
it('L15 AC 9: only an active BYO continuation claims the submitted secret', async () => {
  f.as.data.dcr = false;
  const { api, store } = f.deps.secrets;
  const form = await api.createForm(
    {
      purposeKey: 'mcp.auth_required',
      target: { kind: 'mcp' },
      fields: [
        {
          name: 'clientSecret',
          kind: 'secret',
          required: true,
          label: 'OAuth',
          secretKind: 'generic',
        },
      ],
    },
    caller.principal,
  );
  const secretFormId = form.value.requestId;
  const { value } = await api.submitForm(
    { requestId: secretFormId, values: { clientSecret: 'synthetic-confidential' } },
    caller.principal,
  );
  const claim = vi.spyOn(store, 'claimForm');
  const stale = await f.auth.authorize(f.target, caller);
  await read(stale.flowId, 'needs-client');
  await f.auth.cancelAuth(stale, caller);
  const supplied = { clientId: 'confidential-fixture', secretFormId };
  await expect(f.auth.provideAuthClient({ ...stale, ...supplied }, caller)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  const current = await f.auth.authorize(f.target, caller);
  await read(current.flowId, 'needs-client');
  await expect(f.auth.provideAuthClient({ ...current, ...supplied }, other)).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  expect(claim).not.toHaveBeenCalled();
  await f.auth.provideAuthClient({ ...current, ...supplied }, caller);
  expect(await read(current.flowId)).toMatchObject({ state: 'completed' });
  expect(claim).toHaveBeenCalledOnce();
  expect(() =>
    store.resolve(value.refs.clientSecret ?? '', { targetOrigin: 'https://other.test' }),
  ).toThrow('secret.origin_mismatch');
  expect(f.as.data.authenticated).toBe(true);
});

it('L15 AC 28 cancelled sign-in releases the listener even if main never answers', async () => {
  let finish = () => {};
  f.browser.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const flow = await f.auth.authorize(f.target, caller);
  await read(flow.flowId, 'awaiting-browser');
  let done = false;
  const cancelled = f.auth.cancelAuth(flow, caller);
  try {
    void Promise.resolve(cancelled).then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(done).toBe(true));
  } finally {
    finish();
  }
  expect(done).toBe(true);
});
it('L15 AC 11 never copies a private resource URL into the browser or SQLite', async () => {
  const resource = f.as.resource + '?key=private-fixture';
  const url = await f.deps.secrets.api.setSecret(
    { kind: 'generic', value: resource, label: 'URL' },
    caller.principal,
  );
  f.t.db.write((tx) =>
    tx.conn
      .prepare('UPDATE mcp_servers SET url=?,url_ref=? WHERE id=?')
      .run(f.as.origin, url.value.ref, f.serverId),
  );
  f.deps.oauthServer = async () => ({ resource, configHash: 'a'.repeat(64), allowedOrigins: [] });
  await complete();
  expect(f.browser.mock.calls[0]?.[0]).not.toContain('private-fixture');
  expect(f.as.data.resources).toEqual([f.as.origin + '/']);
  expect(f.t.db.conn.prepare('SELECT resource FROM mcp_oauth_grants').pluck().get()).toBe(
    f.as.origin,
  );
  expect((await f.auth.headers({ ...f.target, resource })).has('authorization')).toBe(true);
  await expect(f.auth.headers(f.target)).rejects.toMatchObject({
    code: 'mcp.oauth_resource_mismatch',
  });
});
it('L15 AC 13 does not reuse a registration while a remote deletion is pending', async () => {
  await complete();
  let release = () => {};
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const send = f.deps.net.send.bind(f.deps.net);
  let deleting = false;
  vi.spyOn(f.deps.net, 'send').mockImplementation(async (request, policy) => {
    if (request.method === 'DELETE') {
      deleting = true;
      await delayed;
    }
    return send(request, policy);
  });
  const removed = f.auth.revoke(f.target.owner);
  try {
    await vi.waitFor(() => expect(deleting).toBe(true));
    await complete();
    expect(f.as.data.registers).toBe(2);
  } finally {
    release();
    await removed;
  }
  expect(count()).toBe(1);
});
