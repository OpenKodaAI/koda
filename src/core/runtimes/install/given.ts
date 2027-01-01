import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import { digest } from './authority';
import { binding, type Login } from './credentials';
import { runtime, setting } from './registry';

/**
 * What a login needs before it runs (L05 §5.4, §5.7): its own signature, and the consent to its
 * program. The Core of a host writes both from the bundle of a run, since the person gave them on
 * the desktop (L05 §5.14.3).
 */
export function givenLogin(
  login: Pick<Login, 'id' | 'connection_id' | 'config_dir'> & { installation: InstallKind },
  disclosureVersion: number,
) {
  const flag = setting(login.installation);
  const row = { ...login, runtime: runtime(login.installation), host_id: null };
  return {
    /** The setting that switches the program on. */
    flag,
    authorizations: [
      { id: login.id, digest: binding(row) },
      { id: flag, digest: digest([flag, disclosureVersion]) },
    ],
  };
}
