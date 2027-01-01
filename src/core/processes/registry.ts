import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import type { GroupKiller } from './kill-tree';
import type { AdoptedProcess, ProcInfo, ProcessRegistry } from './ports';
import { commandHash, type ProcessRows } from './rows';

/**
 * `ProcessRegistry` (L06 §6.1 step 1, AC 19 reap half): what a previous boot left running. A
 * group is signalled only when its pid is alive **and** reports the start time the row recorded,
 * so a pid the OS has since given to an unrelated process is never touched. Windows children die
 * with the old Core's tree, so there only the rows are closed.
 */
export function createProcessRegistry(deps: {
  rows: ProcessRows;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  bootId: string;
  platform: NodeJS.Platform;
  procInfo: ProcInfo;
  killer: GroupKiller;
}): ProcessRegistry {
  const { rows, clock, procInfo } = deps;
  const posix = deps.platform !== 'win32';

  function adopt(input: Parameters<ProcessRegistry['adopt']>[0]): AdoptedProcess {
    const { owner, pid } = input;
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
      throw new KodaError('core.internal', { detail: 'not a child to adopt' });
    // Windows reports no start time, so there only the pid tells.
    const procStartTime = procInfo.startTime(pid);
    const here = () =>
      posix
        ? procStartTime !== null && procInfo.startTime(pid) === procStartTime
        : procInfo.pidAlive(pid);
    const processId = deps.ids.next('prc');
    rows.insert({
      id: processId,
      owner,
      runId: null,
      stepId: null,
      hostId: null,
      pid,
      pgid: posix ? pid : null,
      procStartTime,
      commandHash: commandHash(input.command, input.args),
      bootId: deps.bootId,
      startedAt: clock.now(),
    });
    let closed = false;
    let stopping: Promise<{ escalated: boolean }> | undefined;
    const ended = (exitCode: number | null) => {
      if (closed) return;
      closed = true;
      rows.end(processId, exitCode, clock.now());
    };
    if (!here()) ended(null);
    return {
      processId,
      ended,
      stop(graceMs = 3_000) {
        if (!stopping && !closed && here()) stopping = deps.killer.stop(pid, graceMs);
        return stopping ?? Promise.resolve({ escalated: false });
      },
    };
  }

  return {
    adopt,
    liveFromOtherBoots: (bootId) => rows.openFromOtherBoots(bootId),
    markEnded: (id, exitCode) => rows.end(id, exitCode, clock.now()),
    async reapOrphans(bootId, graceMs = 5_000) {
      const reaped: string[] = [];
      const skipped: string[] = [];
      const stops: Promise<unknown>[] = [];
      for (const row of rows.openFromOtherBoots(bootId)) {
        const sameProcess =
          deps.platform !== 'win32' &&
          row.procStartTime !== null &&
          procInfo.pidAlive(row.pid) &&
          procInfo.startTime(row.pid) === row.procStartTime;
        if (sameProcess) {
          reaped.push(row.id);
          stops.push(deps.killer.stop(row.pgid ?? row.pid, graceMs));
        } else {
          skipped.push(row.id);
        }
      }
      await Promise.all(stops);
      for (const id of [...reaped, ...skipped]) rows.end(id, null, clock.now());
      if (reaped.length > 0 || skipped.length > 0) {
        deps.logger.info('processes.reaped', { reaped: reaped.length, closed: skipped.length });
      }
      return { reaped, skipped };
    },
  };
}
