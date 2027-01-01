import { createPublicKey, verify } from 'node:crypto';
import * as z from 'zod';

/** The bearer token of a Google Pub/Sub push: an RS256 JWT of Google's own keys (L18 §5.5). */

const HOUR = 3_600_000;
/** For a clock that is a little wrong. */
const SKEW_S = 60;
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export const KeySetSchema = z.object({
  keys: z
    .array(z.object({ kid: z.string(), kty: z.literal('RSA'), n: z.string(), e: z.string() }))
    .max(20),
});
export type KeySet = z.infer<typeof KeySetSchema>;

const HeaderSchema = z.object({ alg: z.literal('RS256'), kid: z.string() });
const ClaimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  iat: z.number(),
  email: z.string(),
  email_verified: z.literal(true),
});

function decode<T>(schema: z.ZodType<T>, part: string | undefined): T | undefined {
  try {
    return schema.safeParse(JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8'))).data;
  } catch {
    return undefined;
  }
}

export function createGoogleTokens(deps: { googleKeys: () => Promise<KeySet>; now(): number }) {
  let cached: { keys: KeySet; at: number } | undefined;

  async function keyFor(kid: string) {
    if (!cached || deps.now() - cached.at >= HOUR)
      cached = { keys: await deps.googleKeys(), at: deps.now() };
    return cached.keys.keys.find((key) => key.kid === kid);
  }

  return {
    async verify(
      authorization: string | undefined,
      wanted: { audience: string; email: string },
    ): Promise<boolean> {
      const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? '')?.[1];
      const [head, body, signature] = token?.split('.') ?? [];
      const header = decode(HeaderSchema, head);
      const claims = decode(ClaimsSchema, body);
      if (!header || !claims || signature === undefined) return false;
      const key = await keyFor(header.kid);
      if (!key) return false;
      const signed = verify(
        'RSA-SHA256',
        Buffer.from(`${head}.${body}`),
        createPublicKey({ key: { kty: key.kty, n: key.n, e: key.e }, format: 'jwk' }),
        Buffer.from(signature, 'base64url'),
      );
      const now = deps.now() / 1_000;
      return (
        signed &&
        ISSUERS.has(claims.iss) &&
        claims.aud === wanted.audience &&
        claims.email === wanted.email &&
        claims.exp > now - SKEW_S &&
        claims.iat < now + SKEW_S
      );
    },
  };
}
