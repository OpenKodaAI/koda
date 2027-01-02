import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { createConnectionTransport } from '../../../src/core/provider-net/connections';
import { bindOAuthCallback } from '../../../src/core/provider-net/connections/callback';
import type { OAuthListener } from '../../../src/core/provider-net';
import { secretsHarness } from '../../../src/core/secrets/test-harness';
export { createConnectionTransport, secretsHarness };

// Exercise the real listener without contending with the fixed-port reservation suite.
export const listen: OAuthListener = async ({ state, signal }) => {
  const result = await bindOAuthCallback(0, state, signal);
  if (!result) throw new Error('test listener unavailable');
  return { ...result, ephemeral: false };
};
export async function reply(url: URL, params: Record<string, string> = {}) {
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  redirect.search = new URLSearchParams({
    state: url.searchParams.get('state') ?? '',
    code: 'test-code',
    iss: url.origin,
    ...params,
  }).toString();
  if (params.error) redirect.searchParams.delete('code');
  // Most services name no issuer in their answer.
  if (params.iss === '') redirect.searchParams.delete('iss');
  const response = await fetch(redirect);
  await response.text();
  return response.status;
}
export async function authority(mcp?: (request: Request) => Promise<Response>) {
  const origin = { url: '' };
  const data = {
    dcr: true,
    scope: 'read',
    authenticated: false,
    cimd: false,
    challenge: '',
    refreshes: 0,
    registers: 0,
    deletes: 0,
    revokes: 0,
    redirects: [] as string[],
    resources: [] as string[],
    rejectRevoke: false,
    wrongAudience: false,
    /** Fields that this vendor answers with in place of the usual ones, at the token endpoint. */
    token: {} as Record<string, unknown>,
    /** Answers of the token endpoint that come before the real one. */
    outages: [] as { status: number; body: unknown }[],
    /** What the metadata lists. Without `none`, a registration gets a secret that is asked for. */
    methods: undefined as string[] | undefined,
    grantTypes: undefined as string[] | undefined,
    secretIn: [] as string[],
    registered: {} as Record<string, unknown>,
    issuer: '',
    prm: '',
    registration: '',
    authorize: '',
    pause: undefined as Promise<void> | undefined,
  };
  const confidential = () => !!data.methods && !data.methods.includes('none');
  /** Where the secret of the last registration was, or nothing when it was not the right one. */
  function shown(form: URLSearchParams, authorization: string | undefined) {
    const secret = 'synthetic-secret-' + data.registers;
    if (form.get('client_secret') === secret) return 'post';
    const basic = Buffer.from('client-' + data.registers + ':' + secret).toString('base64');
    return authorization === 'Basic ' + basic ? 'basic' : '';
  }
  async function tokens(
    form: URLSearchParams,
    authorization: string | undefined,
    json: (body: unknown, status?: number) => void,
  ) {
    data.authenticated = authorization?.startsWith('Basic ') ?? false;
    data.resources.push(form.get('resource') ?? '');
    const outage = data.outages.shift();
    if (outage) return json(outage.body, outage.status);
    data.secretIn.push(shown(form, authorization));
    if (confidential() && !data.methods?.includes('client_secret_' + data.secretIn.at(-1)))
      return json({ error: 'invalid_client' }, 401);
    if (form.get('grant_type') === 'refresh_token') {
      data.refreshes++;
      await data.pause;
    } else if (
      createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url') !== data.challenge
    ) {
      json({}, 400);
      return;
    }
    json({
      token_type: 'Bearer',
      access_token: data.wrongAudience
        ? 'e30.' + Buffer.from('{"aud":"https://other.test"}').toString('base64url') + '.sig'
        : 'synthetic-access-' + data.refreshes,
      refresh_token: 'synthetic-refresh-' + data.refreshes,
      scope: data.scope,
      expires_in: 3600,
      ...data.token,
    });
  }
  function metadata(issuer: string) {
    return {
      issuer,
      authorization_endpoint: data.authorize || issuer + '/authorize',
      token_endpoint: issuer + '/token',
      revocation_endpoint: issuer + '/revoke',
      registration_endpoint: data.dcr ? data.registration || issuer + '/register' : undefined,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: data.cimd,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: data.methods,
      grant_types_supported: data.grantTypes,
    };
  }
  function challenge(base: string) {
    return 'Bearer resource_metadata="' + (data.prm || base + '/prm') + '", scope="read"';
  }
  async function resource(req: IncomingMessage, res: ServerResponse, text: string) {
    const base = origin.url;
    if (mcp && req.headers.authorization === 'Bearer synthetic-access-' + data.refreshes) {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (typeof value === 'string') headers.set(name, value);
      const request = new Request(base + '/mcp', {
        method: req.method ?? 'GET',
        headers,
        ...(text ? { body: text } : {}),
      });
      try {
        const response = await mcp(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        res.end();
      } catch {
        res.destroy();
      }
      return;
    }
    res
      .writeHead(401, {
        'WWW-Authenticate': challenge(base),
      })
      .end();
  }
  function deleteClient(req: IncomingMessage) {
    if (req.method === 'DELETE' && req.headers.authorization === 'Bearer synthetic-management')
      data.deletes++;
  }
  const server = createServer(async (req, res) => {
    const base = origin.url;
    const issuer = data.issuer || base;
    const json = (value: unknown, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
    const text = Buffer.concat(chunks).toString();
    const form = new URLSearchParams(text);
    switch (req.url?.split('?')[0]) {
      case '/mcp':
        await resource(req, res, text);
        break;
      case '/prm':
        json({
          resource: base + '/mcp',
          authorization_servers: [issuer],
          scopes_supported: ['read', 'write'],
        });
        break;
      case '/.well-known/oauth-authorization-server':
        json(metadata(issuer));
        break;
      case '/register': {
        data.registers++;
        data.registered = JSON.parse(text) as Record<string, unknown>;
        data.redirects = data.registered.redirect_uris as string[];
        json(
          {
            client_id: 'client-' + data.registers,
            registration_client_uri: issuer + '/client',
            registration_access_token: 'synthetic-management',
            ...(confidential()
              ? { client_secret: 'synthetic-secret-' + data.registers, client_secret_expires_at: 0 }
              : {}),
          },
          201,
        );
        break;
      }
      case '/client':
        deleteClient(req);
        json({});
        break;
      case '/revoke':
        data.revokes++;
        json({}, data.rejectRevoke ? 500 : 200);
        break;
      case '/token': {
        await tokens(form, req.headers.authorization, json);
        break;
      }
      default:
        json({}, 404);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture unavailable');
  origin.url = 'http://127.0.0.1:' + address.port;
  return {
    origin: origin.url,
    resource: origin.url + '/mcp',
    data,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
