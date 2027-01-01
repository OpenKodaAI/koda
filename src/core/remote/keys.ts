import { keyPairFrom, newKeyPair, type KeyPair, type RandomBytes } from '@koda/noise';
import type { Clock } from '../kernel';
import {
  makeCertificate,
  needsRenewal,
  readStored,
  storedForm,
  type ServerCertificate,
} from './certificate';
import type { RemoteSecrets } from './ports';

/** The two keys of the Core, made when they are needed the first time (L24 §2.5, §5.2). */

/** Every device is bound to this key. A new one would ask all of them to pair again. */
export async function coreKeys(secrets: RemoteSecrets, random: RandomBytes): Promise<KeyPair> {
  const stored = secrets.read('core_static_key');
  if (stored !== undefined) return keyPairFrom(Buffer.from(stored, 'base64url'));
  const keys = newKeyPair(random);
  await secrets.write('core_static_key', Buffer.from(keys.secretKey).toString('base64url'));
  return keys;
}

/** The stored certificate while it has the right name and enough time left, or a new one. */
export async function certificateFor(
  name: string,
  deps: { secrets: RemoteSecrets; clock: Clock; random: RandomBytes },
): Promise<ServerCertificate> {
  const now = deps.clock.now();
  const text = deps.secrets.read('tls_key');
  const stored = text === undefined ? undefined : readStored(text);
  if (stored && !needsRenewal(stored, name, now)) return stored;
  const made = await makeCertificate(name, now, deps.random);
  await deps.secrets.write('tls_key', storedForm(made));
  return made;
}
