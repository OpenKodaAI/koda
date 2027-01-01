import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import type { RefreshGrant } from './ports';

/**
 * A host renews its own grants at the vendor (L16 §5.11, L24b §5.33.3). The desktop has no part in
 * it, so the two never take each other's refresh token away.
 */

const SEND_MS = 30_000;
const LONGEST = 65_536;
const Tokens = z.object({
  access_token: z.string().min(1).max(LONGEST),
  refresh_token: z.string().min(1).max(LONGEST).optional(),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.int().positive().max(2_147_483_647).optional(),
});

export function refreshAtVendor(deps: {
  clock: Clock;
  transport: ConnectionTransport;
}): RefreshGrant {
  return async ({ tokenUrl, client, refreshToken }) => {
    const { origin, protocol } = new URL(tokenUrl);
    if (protocol !== 'https:') throw new KodaError('net.blocked_scheme');
    const abort = new AbortController();
    const cancel = deps.clock.setTimer(SEND_MS, () => abort.abort());
    const askedAt = deps.clock.now();
    try {
      const response = await deps.transport.send(
        new Request(tokenUrl, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            ...{ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.id },
            ...(client.secret === undefined ? {} : { client_secret: client.secret }),
          }),
          redirect: 'error',
          signal: abort.signal,
        }),
        { kind: 'integration', origins: [origin] },
      );
      // The answer may hold a token, so nothing of it goes into the error.
      const tokens = response.ok
        ? Tokens.safeParse(await response.json().catch(() => undefined))
        : undefined;
      if (!tokens?.success) throw new KodaError('host.credential_expired');
      const { access_token: accessToken, refresh_token: next, expires_in: seconds } = tokens.data;
      return {
        accessToken,
        expiresAt: seconds === undefined ? null : askedAt + seconds * 1_000,
        ...(next === undefined ? {} : { refreshToken: next }),
      };
    } finally {
      cancel();
    }
  };
}
