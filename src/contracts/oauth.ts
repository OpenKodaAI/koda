import * as z from 'zod';

// A project-controlled, reviewed origin is required before publishing or presenting this client.
export const KODA_CIMD_URL: string | undefined = undefined;
export const KODA_OAUTH_REDIRECTS = [
  'http://127.0.0.1:47613/oauth/callback',
  'http://127.0.0.1:47614/oauth/callback',
  'http://127.0.0.1:47615/oauth/callback',
] as const;

const projectUrl = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).refine((input) => {
  const url = new URL(input);
  return input === url.origin + '/oauth/client.json' && !url.port;
});

export function oauthClientDocument(config: string) {
  const client_id = projectUrl.parse(config);
  const base = new URL(client_id).origin;
  return {
    client_id,
    client_name: 'Koda',
    client_uri: base + '/',
    logo_uri: base + '/oauth/logo.png',
    redirect_uris: [...KODA_OAUTH_REDIRECTS],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  } as const;
}

export function validateClientDocument(config: string | undefined, input: unknown): boolean {
  if (config === undefined) return input === undefined;
  if (!projectUrl.safeParse(config).success) return false;
  const {
    client_id,
    client_name,
    client_uri,
    logo_uri,
    redirect_uris,
    grant_types,
    response_types,
    token_endpoint_auth_method,
  } = oauthClientDocument(config);
  return z
    .strictObject({
      client_id: z.literal(client_id),
      client_name: z.literal(client_name),
      client_uri: z.literal(client_uri),
      logo_uri: z.literal(logo_uri),
      redirect_uris: z.tuple([
        z.literal(redirect_uris[0]),
        z.literal(redirect_uris[1]),
        z.literal(redirect_uris[2]),
      ]),
      grant_types: z.tuple([z.literal(grant_types[0]), z.literal(grant_types[1])]),
      response_types: z.tuple([z.literal(response_types[0])]),
      token_endpoint_auth_method: z.literal(token_endpoint_auth_method),
    })
    .safeParse(input).success;
}
