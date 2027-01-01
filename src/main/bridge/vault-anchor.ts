import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';

/**
 * Main's side of the guardrail anchor (L01 §3.6, L03 §5.14): on macOS the Keychain item
 * `dev.koda.guardrail-anchor.<instance.id>` through the `koda-keychain` addon (`keychain.ts`); everywhere else,
 * and while no Keychain port is given, every call answers `{ unsupported: true }` and the Core
 * keeps the anchor in `kernel_meta`. The anchor is a state hash, never a secret; it is not logged.
 *
 * A Keychain failure (access denied after an update, a locked login keychain) rejects, so the Core
 * reads the anchor as unreadable ("Anchor unreadable", L03 AC 29/50) rather than as absent.
 */

export interface AnchorKeychain {
  /** The stored anchor of `instanceId`, or `null` when no item exists. */
  read(instanceId: string): Promise<string | null>;
  write(instanceId: string, anchor: string): Promise<void>;
  /** Removes the item of `instanceId` (a wipe or a new instance after import). */
  remove(instanceId: string): Promise<void>;
}

export interface VaultAnchorHandlers {
  'vault.anchorRead'(
    params: BridgeParams<'vault.anchorRead'>,
  ): Promise<BridgeResult<'vault.anchorRead'>>;
  'vault.anchorWrite'(
    params: BridgeParams<'vault.anchorWrite'>,
  ): Promise<BridgeResult<'vault.anchorWrite'>>;
  'vault.anchorDelete'(
    params: BridgeParams<'vault.anchorDelete'>,
  ): Promise<BridgeResult<'vault.anchorDelete'>>;
}

const UNSUPPORTED = { unsupported: true as const };
const OK = { ok: true as const };

/** `keychain` is given only on macOS with the addon loaded; `undefined` answers unsupported. */
export function createVaultAnchorHandlers(
  keychain: AnchorKeychain | undefined,
): VaultAnchorHandlers {
  if (!keychain) {
    return {
      'vault.anchorRead': () => Promise.resolve(UNSUPPORTED),
      'vault.anchorWrite': () => Promise.resolve(UNSUPPORTED),
      'vault.anchorDelete': () => Promise.resolve(UNSUPPORTED),
    };
  }
  return {
    async 'vault.anchorRead'({ instanceId }) {
      return { anchor: await keychain.read(instanceId) };
    },
    async 'vault.anchorWrite'({ instanceId, anchor }) {
      await keychain.write(instanceId, anchor);
      return OK;
    },
    async 'vault.anchorDelete'({ instanceId }) {
      await keychain.remove(instanceId);
      return OK;
    },
  };
}
