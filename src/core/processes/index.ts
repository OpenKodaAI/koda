/** Processes (L06 §2.6): spawning, process groups and the `processes` table. */
import type { Db } from '../db';
import type { Clock, IdGenerator, Logger } from '../kernel';
import { createHostProcesses } from './hosts';
import { createGroupKiller } from './kill-tree';
import type { ChildEnvPolicy, Confiner, ProcInfo } from './ports';
import { createProbeRunner } from './probe';
import { createProcInfo } from './proc-info';
import type { ProcessOwners } from './tree-ports';
import { createProcessRegistry } from './registry';
import { createProcessRows } from './rows';
import { createProcessSpawner } from './spawner';

export type * from './ports';
export type * from './tree-ports';
export { askNow } from './ask-now';
export { batchArguments, isBatchInvocation } from './windows-batch';
export { DISCLAIM_RUN } from './disclaim';
export { commandHash } from './rows';
export type { HostProcesses } from './hosts';
export { createProbeRunner, type ProbeEnvironment } from './probe';
export { createProcInfo } from './proc-info';
export { createProcessProbe } from './tree';

export interface ProcessesDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  bootId: string;
  envPolicy: ChildEnvPolicy;
  platform?: NodeJS.Platform;
  procInfo?: ProcInfo;
  /** `koda-disclaim`: no child gets what somebody allowed to this Core (L23 §5.11). */
  disclaim?: string | undefined;
  /** `koda-winsup` on Windows: each child is in a Job Object that ends with this Core (R4562). */
  winsup?: string | undefined;
}

/**
 * Builds the module. The sandbox is attached afterwards (`setConfiner`): it is built from the
 * probe runner this module offers, and until it is attached every sandboxed request is refused.
 */
export function createProcesses(deps: ProcessesDeps) {
  const platform = deps.platform ?? process.platform;
  const procInfo = deps.procInfo ?? createProcInfo(platform);
  const rows = createProcessRows(deps.db);
  const killer = createGroupKiller({ clock: deps.clock, procInfo, platform });
  let confiner: Confiner | null = null;
  const spawner = createProcessSpawner({
    rows,
    clock: deps.clock,
    ids: deps.ids,
    logger: deps.logger,
    bootId: deps.bootId,
    platform,
    procInfo,
    killer,
    envPolicy: deps.envPolicy,
    disclaim: deps.disclaim,
    winsup: deps.winsup,
    get confiner() {
      return confiner;
    },
  });
  const registry = createProcessRegistry({
    rows,
    clock: deps.clock,
    ids: deps.ids,
    bootId: deps.bootId,
    logger: deps.logger,
    platform,
    procInfo,
    killer,
  });
  return {
    spawner,
    registry,
    hosts: createHostProcesses({ rows, clock: deps.clock, bootId: deps.bootId }),
    probe: createProbeRunner(process.env),
    owners: { running: () => rows.running(deps.bootId) } satisfies ProcessOwners,
    setConfiner(next: Confiner) {
      confiner = next;
    },
  };
}

export type ProcessesModule = ReturnType<typeof createProcesses>;
export { forkPtyHost } from './pty-fork';
