import { expect, it, vi } from 'vitest';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { discover, sameSite, resourceMatches } from './discovery';
import { authorizationUrl, callbackCode, readTokens, register } from './protocol';

const resource = 'https://tools.test/api';
const issuer = 'https://as.test/oauth';
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/auth',
  token_endpoint: issuer + '/token',
  registration_endpoint: issuer + '/register',
  code_challenge_methods_supported: ['S256'],
  authorization_response_iss_parameter_supported: true,
};
function fixture(overrides: Record<string, unknown> = {}) {
  const checked: string[] = [];
  const send = vi.fn(async (request: Request) => {
    if (request.url === resource)
      return new Response(null, {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Bearer resource_metadata="https://tools.test/prm", scope="read"',
        },
      });
    if (request.url === resource.replace('/api', '/prm'))
      return Response.json({ resource, authorization_servers: [issuer] });
    if (request.url === 'https://as.test/.well-known/oauth-authorization-server/oauth')
      return Response.json({ ...metadata, ...overrides });
    return Response.json({
      client_id: 'public',
      registration_client_uri: issuer + '/client',
      registration_access_token: 'registration',
    });
  });
  const io = {
    send,
    check: async (url: string) => {
      checked.push(url);
    },
  };
  return { io, checked, send };
}
it('L15 AC 7 and L15 AC 8: discover, S256, exact redirects and DCR', async () => {
  const { io, checked, send } = fixture();
  const result = await discover(io, resource, []);
  expect(result.scope).toBe('read');
  expect(checked).toContain(metadata.token_endpoint);
  const client = await register(
    io,
    metadata.registration_endpoint,
    [...KODA_OAUTH_REDIRECTS],
    result,
  );
  expect(client.client_id).toBe('public');
  expect(await send.mock.calls.at(-1)?.[0].json()).toMatchObject({
    client_name: 'Koda',
    redirect_uris: KODA_OAUTH_REDIRECTS,
    token_endpoint_auth_method: 'none',
    scope: 'read',
  });
  const url = authorizationUrl(result, {
    clientId: 'public',
    redirect: KODA_OAUTH_REDIRECTS[0],
    state: 'nonce',
    verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
  });
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    resource,
    code_challenge_method: 'S256',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  });
});
it.each([
  ['issuer', 'https://other.test', 'mcp.oauth_issuer_mismatch'],
  ['code_challenge_methods_supported', ['plain'], 'mcp.oauth_pkce_unsupported'],
  ['authorization_endpoint', 'file:///tmp/x', 'mcp.oauth_metadata_invalid'],
  ['authorization_endpoint', 'smb://h/x', 'mcp.oauth_metadata_invalid'],
] as const)('L15 AC 10, L15 AC 38 invalid %s', async (key, value, code) => {
  await expect(discover(fixture({ [key]: value }).io, resource, [])).rejects.toMatchObject({
    code,
  });
});
it('L15 AC 9 rejects missing, ambiguous and incorrect response issuers', () => {
  for (const value of ['code=x', 'code=x&iss=y', 'code=x&iss=y&iss=z'])
    expect(() => callbackCode(new URLSearchParams(value), { metadata })).toThrow(
      'mcp.oauth_issuer_mismatch',
    );
});
const jwt = (claims: object) =>
  'e30.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.sig';
const answer = (body: object, status = 200) => Response.json(body, { status });
const audience = { issuer, resources: [resource] };

it('L15 AC 10: a token of an unreviewed server may not name another audience or issuer', async () => {
  for (const claims of [
    { aud: 'https://other.test', iss: issuer },
    { aud: ['https://other.test/api', 'https://tools.test'], iss: issuer },
    { aud: resource, iss: 'https://other.test' },
  ])
    await expect(
      readTokens(answer({ access_token: jwt(claims), token_type: 'Bearer' }), audience),
    ).rejects.toMatchObject({ code: 'mcp.oauth_audience_mismatch' });
  for (const claims of [
    { aud: [resource + '/', 'https://tools.test/userinfo'], iss: issuer + '/' },
    { sub: 'person' },
    { aud: null, iss: null },
  ])
    await expect(
      readTokens(answer({ access_token: jwt(claims), token_type: 'Bearer' }), audience),
    ).resolves.toBeDefined();
});
it.each([
  ['three parts of Cloudflare', 'usr_1:grant_2:s3cret'],
  ['three parts of Dropbox', 'sl.u.AbCd-_e'],
  ['three parts that only look like a JWT', 'e30.e30x.sig'],
  ['a token of Slack', 'xoxp-1-2-3'],
  ['padding and slashes', 'ya29.a0/b+c=='],
])('L15 AC 45: accepts a token with %s as it is', async (_, access_token) => {
  for (const reader of [undefined, audience])
    expect((await readTokens(answer({ access_token }), reader)).access_token).toBe(access_token);
});
it('L15 AC 45: a catalogued vendor decides what its token says', async () => {
  const access_token = jwt({
    aud: '00000003-0000-0000-c000-000000000000',
    iss: 'https://sts.test',
  });
  expect((await readTokens(answer({ access_token, token_type: 'Bearer' }))).access_token).toBe(
    access_token,
  );
});
it.each(['Bearer', 'bearer', 'BEARER', 'Bearer ', null, undefined])(
  'L15 AC 45: reads token_type %j as a bearer token',
  async (token_type) => {
    await expect(readTokens(answer({ access_token: 'opaque', token_type }))).resolves.toMatchObject(
      { access_token: 'opaque' },
    );
  },
);
it('L15 AC 10: a token of another type, or one that could break out of its header, is refused', async () => {
  for (const body of [
    { access_token: 'x', token_type: 'mac' },
    { access_token: 'x', token_type: 'DPoP' },
    { access_token: 'a\r\nb', token_type: 'Bearer' },
    { access_token: 'a b', token_type: 'Bearer' },
    { access_token: '', token_type: 'Bearer' },
    { token_type: 'Bearer' },
  ])
    await expect(readTokens(answer(body))).rejects.toMatchObject({
      code: 'mcp.oauth_exchange_failed',
      messageRef: { params: { reason: 'unreadable' } },
    });
});
it.each([
  [3600, 3600],
  ['3600', 3600],
  [3599.5, 3599],
  [0, undefined],
  [-1, undefined],
  ['never', undefined],
  [null, undefined],
])('L15 AC 45: reads expires_in %j as %j', async (expires_in, seconds) => {
  const read = await readTokens(answer({ access_token: 'x', expires_in, refresh_token: null }));
  expect(read.expires_in).toBe(seconds);
  expect(read.refresh_token).toBeUndefined();
});
it.each([
  ['repo,gist', 'repo gist'],
  ['read  write', 'read write'],
  [['read', 'write'], 'read write'],
  ['', ''],
  [null, undefined],
])('L15 AC 45: reads the scope %j as %j', async (scope, expected) => {
  expect((await readTokens(answer({ access_token: 'x', scope }))).scope).toBe(expected);
});
it.each([
  [{ error: 'invalid_grant', error_description: 'private-fixture' }, 400, 'invalid_grant'],
  [{ error: 'invalid_client' }, 401, 'invalid_client'],
  [{ ok: false, error: 'invalid_code' }, 200, 'invalid_grant'],
  [{ error: 'incorrect_client_credentials' }, 200, 'invalid_client'],
  [{}, 503, 'server_error'],
  [{}, 429, 'temporarily_unavailable'],
])('L15 AC 46: %j with status %i says why there is no token', async (body, status, reason) => {
  const failed = await readTokens(answer(body, status)).catch((error: unknown) => error);
  expect(failed).toMatchObject({
    code: 'mcp.oauth_exchange_failed',
    messageRef: { params: { reason } },
  });
  expect(JSON.stringify(failed)).not.toContain('private-fixture');
});
it('L15 AC 46: what a vendor says in its own words stays in the Core', async () => {
  const failed = await readTokens(answer({ error: 'private-fixture' }, 400)).catch(
    (error: unknown) => error,
  );
  expect(JSON.stringify(failed)).not.toContain('private-fixture');
  expect(() =>
    callbackCode(new URLSearchParams({ error: 'private-fixture', iss: issuer }), { metadata }),
  ).toThrow(/^mcp\.oauth_refused$/);
});
it('L15 AC 9 and L15 AC 46: a refusal in the browser is not an unreadable answer', () => {
  const read = (params: Record<string, string>) =>
    callbackCode(new URLSearchParams({ iss: issuer, ...params }), { metadata });
  expect(read({ error: 'access_denied' })).toBeNull();
  expect(() => read({ error: 'invalid_scope' })).toThrow(
    expect.objectContaining({
      code: 'mcp.oauth_refused',
      messageRef: { key: 'mcp.oauth_refused', params: { reason: 'invalid_scope' } },
    }),
  );
  expect(() => read({ error: 'invalid_scope', code: 'x' })).toThrow('mcp.oauth_metadata_invalid');
});
it('L15 AC 9: without an issuer in the catalogue the answer has to come from the sign-in page', () => {
  const assumed = {
    assumedIssuer: true,
    metadata: { ...metadata, issuer: 'https://as.test' },
  };
  expect(callbackCode(new URLSearchParams({ code: 'x', iss: 'https://as.test/a' }), assumed)).toBe(
    'x',
  );
  expect(() =>
    callbackCode(new URLSearchParams({ code: 'x', iss: 'https://other.test' }), assumed),
  ).toThrow('mcp.oauth_issuer_mismatch');
});
function registrar(body: object, status = 201) {
  const send = vi.fn(async (_: Request) => answer(body, status));
  return { send, check: async () => {} };
}
const registration = (io: ReturnType<typeof registrar>, extra = {}) =>
  register(io, metadata.registration_endpoint, [...KODA_OAUTH_REDIRECTS], {
    scope: '',
    metadata: { ...metadata, ...extra },
  });
it.each([
  [['client_secret_basic', 'client_secret_post', 'none'], 'none', false],
  [['client_secret_basic', 'client_secret_post'], 'client_secret_basic', false],
  [['client_secret_post'], 'client_secret_post', true],
])('L15 AC 8: registers with %j as %s', async (methods, asked, post) => {
  const io = registrar({
    client_id: 'issued',
    client_secret: 'synthetic-secret',
    client_secret_expires_at: 0,
    token_endpoint_auth_method: asked,
    registration_client_uri: null,
    redirect_uris: [...KODA_OAUTH_REDIRECTS, 'https://more.test/callback'],
  });
  const client = await registration(io, {
    token_endpoint_auth_methods_supported: methods,
    grant_types_supported: ['authorization_code'],
  });
  expect(await io.send.mock.calls[0]?.[0].json()).toMatchObject({
    token_endpoint_auth_method: asked,
    grant_types: ['authorization_code'],
  });
  expect(client).toMatchObject({
    client_id: 'issued',
    secret: asked === 'none' ? undefined : 'synthetic-secret',
    secretExpiresAt: undefined,
    management: undefined,
  });
  expect(client.post).toBe(post);
});
it('L15 AC 8: the vendor may answer with another way to show the client', async () => {
  const body = { client_id: 'a', token_endpoint_auth_method: 'client_secret_post' };
  await expect(
    registration(registrar({ ...body, client_secret: 'synthetic-secret' })),
  ).resolves.toMatchObject({ secret: 'synthetic-secret', post: true });
  for (const [answered, reason] of [
    [body, 'unreadable'],
    [{ client_id: 'a', token_endpoint_auth_method: 'private_key_jwt' }, 'invalid_client_metadata'],
    [{ client_id: 'a', redirect_uris: ['https://other.test'] }, 'invalid_redirect_uri'],
    [{ error: 'invalid_redirect_uri' }, 'invalid_redirect_uri'],
  ] as const)
    await expect(registration(registrar(answered))).rejects.toMatchObject({
      code: 'mcp.oauth_registration_failed',
      messageRef: { params: { reason } },
    });
});
it('L15 AC 27: an address for the registration that may not be called is not kept', async () => {
  const io = {
    ...registrar({
      client_id: 'a',
      registration_client_uri: 'https://10.0.0.1/client',
      registration_access_token: 'synthetic',
    }),
    check: async () => {
      throw new Error('net.ssrf_blocked');
    },
  };
  await expect(registration(io)).resolves.toMatchObject({ client_id: 'a', management: undefined });
});
it('L15 AC 11, L15 AC 27 path boundaries and registrable domains', () => {
  expect(resourceMatches(resource, resource + '/child')).toBe(true);
  for (const other of [resource + '2', resource + '/%2f..', resource + '/%252f', issuer])
    expect(resourceMatches(resource, other)).toBe(false);
  expect(sameSite('https://a.github.io', 'https://b.github.io')).toBe(false);
  expect(sameSite('https://a.example.co.uk', 'https://b.example.co.uk')).toBe(true);
});
