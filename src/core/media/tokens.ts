import { KodaError, type Clock } from '../kernel';

/** L03 §3: a `media.allowOnce` token is valid 10 min, for one URL. */
export const ALLOW_ONCE_TTL_MS = 10 * 60_000;

/** Parses a block's remote image URL: absolute `http(s)` only (`net.blocked_scheme` otherwise). */
export function remoteUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new KodaError('net.blocked_scheme', { detail: 'unparsable url' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new KodaError('net.blocked_scheme', { detail: url.protocol });
  }
  if (url.username !== '' || url.password !== '') {
    throw new KodaError('net.blocked_scheme', { detail: 'credentials in url' });
  }
  return url;
}

/**
 * Click-to-load tokens (L03 §3, §5.10). In memory only: a restart forgets them (the user clicks
 * again). A token is bound to its URL and used up by the first fetch that reaches the network;
 * the image it fetched stays served from the cache for the token's life, so a re-render does not
 * ask again.
 */
export function createAllowOnceTokens(deps: { clock: Clock; random(n: number): Uint8Array }) {
  const tokens = new Map<string, { url: string; expiresAt: number; used: boolean }>();

  const sweep = () => {
    const now = deps.clock.now();
    for (const [token, entry] of tokens) if (entry.expiresAt <= now) tokens.delete(token);
  };

  return {
    issue(url: string): string {
      sweep();
      const token = Buffer.from(deps.random(24)).toString('base64url');
      tokens.set(token, { url, expiresAt: deps.clock.now() + ALLOW_ONCE_TTL_MS, used: false });
      return token;
    },
    /** `fresh`: the token may reach the network; `cached`: only the cached copy may be served. */
    check(token: string | undefined, url: string): 'fresh' | 'cached' | null {
      if (token === undefined) return null;
      sweep();
      const entry = tokens.get(token);
      if (!entry || entry.url !== url) return null;
      return entry.used ? 'cached' : 'fresh';
    },
    use(token: string): void {
      const entry = tokens.get(token);
      if (entry) entry.used = true;
    },
  };
}
