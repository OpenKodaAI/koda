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
  const client = await register(io, metadata.registration_endpoint, [...KODA_OAUTH_REDIRECTS]);
  expect(client.client_id).toBe('public');
  expect(await send.mock.calls.at(-1)?.[0].json()).toMatchObject({
    client_name: 'Koda',
    redirect_uris: KODA_OAUTH_REDIRECTS,
    token_endpoint_auth_method: 'none',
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
    expect(() => callbackCode(new URLSearchParams(value), metadata)).toThrow(
      'mcp.oauth_issuer_mismatch',
    );
});
it('L15 AC 10 checks JWT audience, issuer and Bearer type', async () => {
  const token = (aud: string, iss: string) =>
    Response.json({
      token_type: 'Bearer',
      access_token:
        'e30.' + Buffer.from(JSON.stringify({ aud, iss })).toString('base64url') + '.sig',
    });
  for (const response of [token('other', issuer), token(resource, 'other')])
    await expect(readTokens(response, resource, issuer)).rejects.toMatchObject({
      code: 'mcp.oauth_audience_mismatch',
    });
});
it('L15 AC 11, L15 AC 27 path boundaries and registrable domains', () => {
  expect(resourceMatches(resource, resource + '/child')).toBe(true);
  for (const other of [resource + '2', resource + '/%2f..', resource + '/%252f', issuer])
    expect(resourceMatches(resource, other)).toBe(false);
  expect(sameSite('https://a.github.io', 'https://b.github.io')).toBe(false);
  expect(sameSite('https://a.example.co.uk', 'https://b.example.co.uk')).toBe(true);
});
