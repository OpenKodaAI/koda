import type { HostDriver } from '../../hosts';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import type { ToolScope } from '../../tools';
import { isWithin, rootsGuard, rulesOf, type Workspace } from '../../workspace';
import type { M3Area } from './m3';
import type { HostGroundService } from './m10-host-ground';
import { shellOf } from './m10-host-platform';
import type { HostWorkspaces } from './m10-workspaces';

/** What the tools of a run on an SSH host act on (L08 §5.7, L09 §5.9, L24b §5.7). */

export interface HostRuns {
  clock: Clock;
  ground: HostGroundService;
  workspaceOf: HostWorkspaces;
  /** The driver for the next call of a run. It waits while the host is away. */
  reach(run: { id: string; hostId: string }, signal: AbortSignal): Promise<HostDriver>;
  /** The run waits for its host. */
  holdRun(runId: string): void;
}

const NEVER = new AbortController().signal;
/** How often a read starts. Each time it waits until the host is there. */
const READS = 4;

/**
 * A read that lost its host goes on with the next link, since nothing changes by reading again. One
 * that is refused time after time while the link is up ends with the error.
 */
function readAgain(clock: Clock, signal: AbortSignal) {
  return async <T>(read: () => Promise<T>): Promise<T> => {
    for (let left = READS; ; left -= 1) {
      try {
        return await read();
      } catch (error) {
        const lost = isKodaError(error) && error.code === 'host.offline';
        if (!lost || left <= 1 || signal.aborted) throw error;
        // The end of a channel is heard a moment before the end of its link.
        await new Promise<void>((resolve) => clock.setTimer(0, resolve));
      }
    }
  };
}

export async function hostToolScope(
  { clock, ground, workspaceOf, reach, holdRun }: HostRuns,
  guardrails: Pick<M3Area['guardrails'], 'scope'>,
  run: { runId: string; sessionId: string; agentId: string; hostId: string },
  signal = NEVER,
): Promise<Omit<ToolScope, 'renderArtifact' | 'checkpoints'> & { workspace: Workspace }> {
  const { runId, sessionId, agentId, hostId } = run;
  const place = { id: runId, hostId };
  const scopeNow = () => {
    const scope = guardrails.scope(runId, sessionId, agentId);
    if (!scope?.tempDir) throw new KodaError('db.conflict');
    return { ...scope, tempDir: scope.tempDir };
  };
  const reading = readAgain(clock, signal);
  const shell = await reading(async () => {
    const driver = await reach(place, signal);
    const { worktreeId, cwd, tempDir } = scopeNow();
    await ground.ready(hostId, { outputDir: worktreeId ? null : cwd, tempDir }, driver, signal);
    return shellOf(driver);
  });

  // The host has said where its folders lead, so these are the ones that its paths compare with.
  const scope = scopeNow();
  const { cwd: root, tempDir, caseInsensitive } = scope;
  const guard = rootsGuard({
    readRoots: scope.read,
    writeRoots: scope.write,
    denylist: scope.denylist,
    caseInsensitive,
  });
  const workspace = workspaceOf(hostId, {
    guard,
    principal: `agent:${agentId}`,
    tempDir,
    room: {
      ...{ read: scope.read, write: scope.write, denylist: scope.denylist },
      run: { runId, agentId, tempDir },
    },
    driver: (now = signal) => reach(place, now),
    reading,
    lost: () => {
      holdRun(runId);
    },
  });
  return {
    workingRoot: root,
    tempDir,
    hostId,
    workspace,
    shell,
    async resolvePath(path) {
      const real = await workspace.realpath(rulesOf(root).resolve(root, path));
      return { real, inRoots: scope.read.some((dir) => isWithin(real, dir, caseInsensitive)) };
    },
  };
}
