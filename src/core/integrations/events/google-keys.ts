import { send } from './http';
import type { AccountEventDeps } from './ports';

/** The public keys Google signs its push tokens with. The caller parses them. */
export async function fetchGoogleKeys(
  deps: Pick<AccountEventDeps, 'transport' | 'clock'>,
): Promise<unknown> {
  const { data } = await send(deps, {
    origin: 'https://www.googleapis.com',
    path: '/oauth2/v3/certs',
    headers: {},
    secret: '',
    signal: new AbortController().signal,
  });
  return data;
}
