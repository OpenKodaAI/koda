import { createHash, webcrypto } from 'node:crypto';

export function digest(value: string | Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

/** Below this size a hash takes less than a millisecond, and a thread is not worth its turn. */
export const HASH_HERE = 1_000_000;

/** The hash of a file. A big one is made in another thread, so the Core goes on (L27 B14). */
export async function digestFile(bytes: Uint8Array): Promise<string> {
  if (bytes.length <= HASH_HERE) return digest(bytes);
  // No file of the Core is in shared memory.
  const own = bytes as Uint8Array<ArrayBuffer>;
  return Buffer.from(await webcrypto.subtle.digest('SHA-256', own)).toString('hex');
}
