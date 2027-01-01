import { execFile } from 'node:child_process';
import type { Clock } from '../kernel';
import type { ProcInfo } from './ports';

/**
 * Signalling a whole process group (L06 AC 9, L08 AC 11). POSIX children are spawned `detached`,
 * so each leads its own group (`pgid = pid`) and `kill(-pgid)` reaches grandchildren too.
 * Windows has no groups: `taskkill /T /F` ends the tree. The child is in a Job Object (`job.ts`),
 * so what it left behind goes too.
 */

export type GroupSignal = 'SIGTERM' | 'SIGKILL';

/** How often a stop checks whether the group is gone. */
const POLL_MS = 50;

export interface GroupKiller {
  signal(pgid: number, signal: GroupSignal): void;
  /** SIGTERM, then SIGKILL once `graceMs` passed with a member alive; resolves when none is. */
  stop(pgid: number, graceMs: number): Promise<{ escalated: boolean }>;
}

export function createGroupKiller(deps: {
  clock: Clock;
  procInfo: ProcInfo;
  platform: NodeJS.Platform;
}): GroupKiller {
  const { clock, procInfo, platform } = deps;

  function signalGroup(pgid: number, sig: GroupSignal): void {
    if (platform === 'win32') {
      // Both signals end the tree on Windows: there is no graceful group signal to send.
      execFile('taskkill', ['/PID', String(pgid), '/T', '/F'], { windowsHide: true }, () => {});
      return;
    }
    try {
      process.kill(-pgid, sig);
    } catch {
      // ESRCH: the group is already gone.
    }
  }

  function signalChildren(pids: readonly number[], sig: GroupSignal) {
    for (const pid of pids) {
      try {
        process.kill(pid, sig);
      } catch {
        // The child may have exited after the identity check.
      }
    }
  }

  function signal(pgid: number, sig: GroupSignal) {
    const children = procInfo.detachedChildren?.(pgid);
    if (children) signalChildren(children(), sig);
    signalGroup(pgid, sig);
  }

  function stop(pgid: number, graceMs: number): Promise<{ escalated: boolean }> {
    return new Promise((resolve) => {
      const start = clock.now();
      let escalated = false;
      const children = procInfo.detachedChildren?.(pgid) ?? (() => []);
      signalChildren(children(), 'SIGTERM');
      signalGroup(pgid, 'SIGTERM');
      const tick = () => {
        const groupAlive = procInfo.groupAlive(pgid);
        const survivors = children();
        if (!groupAlive && survivors.length === 0) {
          resolve({ escalated });
          return;
        }
        if (!escalated && clock.now() - start >= graceMs) {
          escalated = true;
          signalChildren(survivors, 'SIGKILL');
          if (groupAlive) signalGroup(pgid, 'SIGKILL');
        }
        clock.setTimer(POLL_MS, tick);
      };
      tick();
    });
  }

  return { signal, stop };
}
