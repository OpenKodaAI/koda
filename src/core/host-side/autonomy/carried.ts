import type { InstallContentV1 } from '@koda/contracts/link/automations';
import type { AutonomyDeps } from './ports';

const INSTALL = `select i.template_sha256 from runs r
    join link_runs root on root.run_id = r.root_run_id
    join link_installs i on i.install_id = root.install_id
  where r.id = ? and i.desired <> 'removed' and i.template_sha256 is not null`;

/**
 * What the desktop sent with the automation that this run belongs to. Undefined for every other
 * run: the install of another automation says nothing about it.
 */
export function createCarried({ db, installs }: Pick<AutonomyDeps, 'db' | 'installs'>) {
  const installed = db.conn.prepare(INSTALL).pluck();
  return async (runId: string): Promise<InstallContentV1 | undefined> => {
    const sha256 = installed.get(runId) as string | undefined;
    return sha256 === undefined ? undefined : installs.contentOf(sha256);
  };
}
export type Carried = ReturnType<typeof createCarried>;
