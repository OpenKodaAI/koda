import { migratedTestDb } from '../../src/core/db/testing';
import { caller } from '../../src/core/runtimes/install/fixture';
import { hostLogin } from '../../src/core/runtimes/install/host-signin.testing';

export async function signInPeer(kind: 'codex' | 'claude-cli') {
  const kernel = migratedTestDb();
  const host = await hostLogin(kernel, kind);
  return { kernel, host, caller };
}
