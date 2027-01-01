import { describe, expect, it } from 'vitest';
import { createVaultAnchorHandlers, type AnchorKeychain } from './vault-anchor';

function memoryKeychain(): AnchorKeychain & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    read: (instanceId) => Promise.resolve(items.get(instanceId) ?? null),
    write(instanceId, anchor) {
      items.set(instanceId, anchor);
      return Promise.resolve();
    },
    remove(instanceId) {
      items.delete(instanceId);
      return Promise.resolve();
    },
  };
}

describe('vault anchor handlers (L03 §5.14)', () => {
  it('L03 AC 50: without a Keychain port (Linux, Windows, no addon) every call answers unsupported', async () => {
    const h = createVaultAnchorHandlers(undefined);
    expect(await h['vault.anchorRead']({ instanceId: 'inst' })).toEqual({ unsupported: true });
    expect(await h['vault.anchorWrite']({ instanceId: 'inst', anchor: '{"v":1}' })).toEqual({
      unsupported: true,
    });
    expect(await h['vault.anchorDelete']({ instanceId: 'inst' })).toEqual({ unsupported: true });
  });

  it('L03 AC 36 [macos-ci fake]: with a Keychain the anchor is written, read back and removed', async () => {
    const keychain = memoryKeychain();
    const h = createVaultAnchorHandlers(keychain);
    expect(await h['vault.anchorRead']({ instanceId: 'inst' })).toEqual({ anchor: null });
    expect(await h['vault.anchorWrite']({ instanceId: 'inst', anchor: '{"v":1}' })).toEqual({
      ok: true,
    });
    expect(await h['vault.anchorRead']({ instanceId: 'inst' })).toEqual({ anchor: '{"v":1}' });
    // Each data dir's instance has its own item: another instance reads nothing.
    expect(await h['vault.anchorRead']({ instanceId: 'other' })).toEqual({ anchor: null });
    expect(await h['vault.anchorDelete']({ instanceId: 'inst' })).toEqual({ ok: true });
    expect(await h['vault.anchorRead']({ instanceId: 'inst' })).toEqual({ anchor: null });
  });

  it('L03 AC 29 [macos-ci fake]: a Keychain that denies access rejects, so the Core reads the anchor as unreadable', async () => {
    const denied: AnchorKeychain = {
      read: () => Promise.reject(new Error('errSecAuthFailed')),
      write: () => Promise.reject(new Error('errSecAuthFailed')),
      remove: () => Promise.reject(new Error('errSecAuthFailed')),
    };
    const h = createVaultAnchorHandlers(denied);
    await expect(h['vault.anchorRead']({ instanceId: 'inst' })).rejects.toThrow();
    await expect(h['vault.anchorWrite']({ instanceId: 'inst', anchor: 'x' })).rejects.toThrow();
  });
});
