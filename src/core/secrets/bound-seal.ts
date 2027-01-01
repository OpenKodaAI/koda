import { Buffer } from 'node:buffer';
import { openPacked, sealPacked, type RandomBytes } from './crypto';
import type { Vault } from './vault';

/**
 * Values another module must keep exactly but never store in the clear (L03 §5.1 "Bound
 * values"; adv-m3 round 2 tools N7): the exact arguments of a tool call kept for `run_again` and
 * Retry. Sealed under the vault's active data key with an AAD that binds the ciphertext to its
 * purpose and owner id (a sealed value cannot be moved to another call), opened only while the
 * vault is unlocked and holds that key. Nothing here is ever logged or returned outside the Core.
 */

export interface BoundSealed {
  keyId: string;
  /** `nonce ‖ ciphertext ‖ tag`. */
  packed: Buffer;
}

export type BoundOpen = { kind: 'ok'; value: string } | { kind: 'locked' } | { kind: 'gone' };

export interface BoundSealer {
  /** `null` while the vault is not unlocked (nothing can be sealed now). */
  seal(purpose: string, ownerId: string, value: string): BoundSealed | null;
  /** `locked`: the vault is not unlocked; `gone`: the key is not held or the bytes fail. */
  open(purpose: string, ownerId: string, sealed: BoundSealed): BoundOpen;
}

const aad = (purpose: string, ownerId: string, keyId: string) =>
  `koda-bound-v1|${purpose}|${ownerId}|${keyId}`;

export function createBoundSealer(
  vault: Pick<Vault, 'state' | 'activeKey' | 'keyFor'>,
  random: RandomBytes,
): BoundSealer {
  return {
    seal(purpose, ownerId, value) {
      if (vault.state() !== 'unlocked') return null;
      const { id, key } = vault.activeKey();
      const plain = Buffer.from(value, 'utf8');
      const packed = sealPacked(key, plain, aad(purpose, ownerId, id), random);
      plain.fill(0);
      return { keyId: id, packed };
    },
    open(purpose, ownerId, sealed) {
      if (vault.state() !== 'unlocked') return { kind: 'locked' };
      const key = vault.keyFor(sealed.keyId);
      if (!key) return { kind: 'gone' };
      const plain = openPacked(key, sealed.packed, aad(purpose, ownerId, sealed.keyId));
      if (!plain) return { kind: 'gone' };
      const value = plain.toString('utf8');
      plain.fill(0);
      return { kind: 'ok', value };
    },
  };
}
