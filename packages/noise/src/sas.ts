import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * The six digits that both screens show while a device pairs (L24 §5.4): the first 8 bytes of
 * HKDF-SHA256 over the hash of the handshake, with the info `koda-sas`, modulo one million.
 */
export function sasOf(handshakeHash: Uint8Array): string {
  const info = new TextEncoder().encode('koda-sas');
  const bytes = hkdf(sha256, handshakeHash, undefined, info, 8);
  const value = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0);
  return (value % 1_000_000n).toString().padStart(6, '0');
}
