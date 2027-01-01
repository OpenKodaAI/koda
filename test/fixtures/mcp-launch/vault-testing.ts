import { createKernelMeta } from '../../../src/core/db';
import { KodaError } from '../../../src/core/kernel';
import { createSecrets } from '../../../src/core/secrets';
import { launchTestDb } from './testing';
export async function launchVault() {
  const t = launchTestDb();
  const vault = createSecrets({
    ...t,
    meta: createKernelMeta(t),
    bridge: {
      async call() {
        throw new KodaError('core.no_host');
      },
    },
    keyWrapper: undefined,
    dataDir: t.home,
    homeDir: async () => t.home,
    platform: process.platform,
    scryptCost: { N: 1024, r: 8, p: 1 },
  });
  await vault.api.vaultSetup(
    { method: 'passphrase', passphrase: 'synthetic fixture phrase' },
    'local-desktop',
  );
  return {
    ...t,
    vault,
    secrets: vault.store,
    forms: vault.api,
    redactor: vault.redactor,
    close() {
      vault.close();
      t.close();
    },
  };
}
