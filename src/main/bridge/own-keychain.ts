import { join } from 'node:path';
import { app } from 'electron';
import { anchorKeychain } from './keychain';
import type { AnchorKeychain } from './vault-anchor';

/** The Keychain of this app. A build of a developer has another signature each time, so it has none. */
export const ownKeychain = (): AnchorKeychain | undefined =>
  app.isPackaged
    ? anchorKeychain(join(process.resourcesPath, 'resources'), process.platform)
    : undefined;
