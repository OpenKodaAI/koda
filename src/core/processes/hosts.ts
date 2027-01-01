import type { ProcessOwner } from '@koda/contracts/entities/session';
import type { Clock } from '../kernel';
import { commandHash, type ProcessRows } from './rows';

/** The processes of a host in the same table (L24b §4.2). Who started them asks the host, not this. */

export interface HostProcesses {
  started(row: {
    id: string;
    hostId: string;
    owner: ProcessOwner;
    runId: string | null;
    stepId: string | null;
    identity: { pgid: number; startTime: number };
    argv: readonly string[];
  }): void;
  ended(id: string, exitCode: number | null): void;
  /** What nobody has closed yet, also of an earlier Core. */
  open(hostId: string): { id: string; pgid: number; startTime: number }[];
}

export function createHostProcesses(deps: {
  rows: ProcessRows;
  clock: Clock;
  bootId: string;
}): HostProcesses {
  const { rows, clock } = deps;
  return {
    started({ identity, argv, ...row }) {
      const [command = '', ...args] = argv;
      rows.insert({
        ...row,
        pid: identity.pgid,
        pgid: identity.pgid,
        procStartTime: identity.startTime,
        commandHash: commandHash(command, args),
        bootId: deps.bootId,
        startedAt: clock.now(),
      });
    },
    ended: (id, exitCode) => rows.end(id, exitCode, clock.now()),
    open: rows.openOnHost,
  };
}
