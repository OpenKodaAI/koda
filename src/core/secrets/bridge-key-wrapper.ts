import type { SecretsHostBridge, VaultKeyWrapper } from './ports';

/**
 * The desktop key wrapper (L03 §5.1): main's `safeStorage` through the HostBridge
 * (`vault.backend`, `vault.wrap`, `vault.unwrap`, L01 §3.6). Main keeps no copy of the key; a wrap
 * main cannot decrypt comes back as `vault.unreadable`.
 */
export function bridgeKeyWrapper(bridge: SecretsHostBridge): VaultKeyWrapper {
  return {
    backend: () => bridge.call('vault.backend', {}),
    wrap: async (key) => (await bridge.call('vault.wrap', { key })).wrapped,
    unwrap: async (wrapped) => (await bridge.call('vault.unwrap', { wrapped })).key,
  };
}
