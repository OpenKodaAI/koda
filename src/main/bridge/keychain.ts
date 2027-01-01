import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { KodaError } from '@koda/contracts/errors';
import type { AnchorKeychain } from './vault-anchor';

/** What `helpers/keychain/main.c` exports. Each call is one of macOS and throws at once. */
export interface KeychainAddon {
  read(instanceId: string): string | null;
  write(instanceId: string, anchor: string): void;
  remove(instanceId: string): void;
}

export const KEYCHAIN_FILE = join('addons', 'koda-keychain.node');

const REASON = /^(?:-?\d{1,10}|argument|memory|foreign)$/;

/** The number of macOS says why, and never what the item holds. */
function failure(error: unknown): KodaError {
  const code: unknown = error instanceof Error && 'code' in error ? error.code : undefined;
  const reason = typeof code === 'string' && REASON.test(code) ? code : 'unknown';
  return new KodaError('core.internal', { detail: `keychain: ${reason}` });
}

export function keychainOf(addon: KeychainAddon): AnchorKeychain {
  const ask = <T>(call: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      try {
        resolve(call());
      } catch (error) {
        reject(failure(error));
      }
    });
  return {
    read: (instanceId) => ask(() => addon.read(instanceId)),
    write: (instanceId, anchor) => ask(() => addon.write(instanceId, anchor)),
    remove: (instanceId) => ask(() => addon.remove(instanceId)),
  };
}

const load = createRequire(import.meta.url);

/**
 * The Keychain of a packaged Koda on macOS (L03 §5.14, R5627). `resources` is `resources/` of the
 * app. Undefined on another system and in a build without the addon, where the Core keeps the anchor.
 * An addon that is there and does not load is a broken build: every call fails, so that no anchor of
 * the database is taken in its place.
 */
export function anchorKeychain(
  resources: string,
  platform: NodeJS.Platform,
  open: (file: string) => unknown = load,
): AnchorKeychain | undefined {
  const file = join(resources, KEYCHAIN_FILE);
  if (platform !== 'darwin' || !existsSync(file)) return undefined;
  try {
    return keychainOf(open(file) as KeychainAddon);
  } catch (error) {
    const broken = () => Promise.reject(failure(error));
    return { read: broken, write: broken, remove: broken };
  }
}
