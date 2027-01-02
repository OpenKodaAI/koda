import { expect, it, vi } from 'vitest';
import { reply } from '../../../../test/fixtures/mcp-oauth';
import { accountTarget, caller, f, read } from '../../../../test/fixtures/mcp-oauth/harness';
import { permissions } from './microsoft';

/** A Graph token of a work account: a JWT of the older form, which no client may check. */
const claims = { aud: '00000003-0000-0000-c000-000000000000', iss: 'https://sts.windows.net/t/' };
const jwt = (n: number) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig' + n].join('.');

const service = 'https://login.microsoftonline.com/';
function account() {
  const method = {
    type: 'oauth-pkce' as const,
    clientId: 'fixture-app',
    issuer: service + '{tenantid}/v2.0',
    authorizeUrl: service + 'common/oauth2/v2.0/authorize',
    tokenUrl: service + 'common/oauth2/v2.0/token',
    extraParams: { prompt: 'select_account' },
  };
  const { entry, owner } = accountTarget('https://graph.microsoft.com/', method.issuer);
  entry.native = { apiHosts: ['graph.microsoft.com'], tools: [] };
  entry.auth = [method];
  // Microsoft answers with a code, the state and a session, and names no issuer.
  f.browser.mockImplementation(async (raw) => {
    await reply(new URL(raw), { iss: '', session_state: 'fixture' });
  });
  const sent: URLSearchParams[] = [];
  vi.spyOn(f.deps.net, 'send').mockImplementation(async (request) => {
    expect(request.url).toBe(method.tokenUrl);
    sent.push(new URLSearchParams(await request.text()));
    return Response.json({
      ...{ token_type: 'Bearer', expires_in: 3600, access_token: jwt(sent.length) },
      ...{ refresh_token: 'refresh-' + sent.length, scope: 'Mail.Read User.Read' },
    });
  });
  const scopes = ['User.Read', 'offline_access', 'Mail.Read'];
  return {
    target: { resource: 'https://graph.microsoft.com/', entry, owner, scopes },
    method,
    sent,
  };
}

it('L16 AC 27, L15 AC 10 signs in at Microsoft by its scopes, and keeps a Graph token unread', async () => {
  const { target, method, sent } = account();
  const { flowId } = await f.auth.authorizeAccount(target, method, caller);
  expect(await read(flowId)).toMatchObject({ state: 'completed' });
  const page = new URL(f.browser.mock.calls[0]?.[0] ?? '').searchParams;
  expect(page.get('scope')).toBe('User.Read offline_access Mail.Read');
  expect(page.get('prompt')).toBe('select_account');
  expect(page.has('resource')).toBe(false);
  expect(sent[0]?.has('resource')).toBe(false);
  const held = (n: number) => 'Bearer ' + jwt(n);
  expect(f.auth.pendingHeaders(flowId, target.resource, caller).get('authorization')).toBe(held(1));
  const grant = await f.auth.adopt(flowId, target.owner.accountId, caller, (tx, adopted) => {
    tx.conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,'fixture','x','n','h','oauth-pkce',0)",
      )
      .run(target.owner.accountId);
    return adopted;
  });
  expect(grant.scope).toBe('Mail.Read User.Read offline_access');
  f.t.clock.advance(3_600_000);
  expect((await f.auth.headers(target)).get('authorization')).toBe(held(2));
  expect(sent[1]?.get('grant_type')).toBe('refresh_token');
  expect(sent[1]?.has('resource')).toBe(false);
});
it('L16 AC 27 reads a granted permission with or without the address of Graph', () => {
  expect(permissions('https://graph.microsoft.com/Mail.Read  User.Read openid')).toBe(
    'Mail.Read User.Read openid',
  );
  expect(permissions('https://graph.microsoft.com.example/Mail.Read')).toBe(
    'https://graph.microsoft.com.example/Mail.Read',
  );
});
