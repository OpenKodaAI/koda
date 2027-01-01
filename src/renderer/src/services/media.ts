import { allowsImage } from '@koda/contracts/security/media-host';
import type { MediaHost } from '@koda/contracts/rpc/media';
import { KodaError, toKodaError } from '@koda/contracts/errors';
import { commandFeedback } from './data/feedback';
import { getDataLayer } from './data/runtime';

/** How long a click waits for the link to the Core (the same as a command, L30 §4.2). */
const READY_MS = 5_000;

/**
 * `media.allowOnce` (L03 §3): a token for one remote URL, served through `koda-img`. It answers a
 * `CommandResult` whose value is `{ token }`; it is called directly (not through the command
 * runner) because the token is the answer the click waits for; the failure shows the same toast
 * every command's does.
 * A token is sensitive in effect: it is kept in memory, never persisted or logged.
 */
export async function allowRemoteImageOnce(url: string): Promise<string> {
  const layer = getDataLayer();
  if (!layer.connection.isReady() && !(await layer.connection.waitReady(READY_MS))) {
    const error = new KodaError('core.unavailable', { detail: 'not sent' });
    commandFeedback().toast(error.messageRef);
    throw error;
  }
  try {
    const { value } = await layer.transport.client.media.allowOnce({ url });
    return value.token;
  } catch (caught) {
    const error = toKodaError(caught);
    commandFeedback().toast(error.messageRef);
    throw error;
  }
}

/** A denied hop belongs to one attempt. Never reuse a cached response for the same URL. */
export async function blockedImageHost(url: string): Promise<string | null> {
  const layer = getDataLayer();
  if (!layer.connection.isReady()) return null;
  try {
    const { host } = await layer.transport.client.media.blockedRedirect({ url });
    return host;
  } catch {
    // Older Cores have no lookup. Leave the original placeholder and its explicit retry.
    return null;
  }
}

export function hostAllows(url: string, grants: MediaHost[]): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return grants.some((grant) => allowsImage(parsed, grant));
}
