import { createHash, createHmac } from 'node:crypto';
import type { RandomBytes } from '@koda/noise';
import type { RemoteSecrets } from '../ports';

/** The room of this Core on a relay (L24 §5.8). The key proves it, and only its hash is told. */

const KEY_BYTES = 32;

/**
 * The key for this relay. The relay reads it, so each relay has one of its own, and one that the
 * person left can open nothing at the next (R5310). The secret behind them stays here. It is made
 * when an address of a relay is there for the first time. The vault must be open.
 */
export async function relayRoomKey(
  relayUrl: string,
  secrets: RemoteSecrets,
  random: RandomBytes,
): Promise<string> {
  let secret = secrets.read('relay_room_key');
  if (secret === undefined) {
    secret = Buffer.from(random(KEY_BYTES)).toString('base64url');
    await secrets.write('relay_room_key', secret);
  }
  return roomKeyAt(relayUrl, secret);
}
export const roomKeyAt = (relayUrl: string, secret: string): string =>
  createHmac('sha256', secret).update(new URL(relayUrl).origin).digest('base64url');

/** The relay hashes the text of the key and not its bytes. */
export const roomIdOf = (roomKey: string): string =>
  createHash('sha256').update(roomKey).digest('base64url');

/** As a browser writes it: the phone reads its origin from its address bar. A relay has no path. */
const baseOf = (relayUrl: string): string => new URL(relayUrl).origin;
/** What a phone opens, and what every handshake over this relay is bound to. */
export const roomOrigin = (relayUrl: string, roomId: string): string =>
  `${baseOf(relayUrl)}/r/${roomId}/`;
/** Where a vendor posts its webhooks (§5.8.1). */
export const webhookBase = (relayUrl: string, roomId: string): string =>
  `${baseOf(relayUrl)}/w/${roomId}`;
