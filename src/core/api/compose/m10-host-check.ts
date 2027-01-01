import { isWithin, rootsGuard, rulesOf } from '../../workspace';
import type { CheckRooms } from './m7-automation-precheck';
import type { HostRunsService } from './m10-host-runs';

/**
 * Where the check of an automation that works on a host runs (L18 §5.9, R4689): in the folder of
 * the agent there. It waits for the host, as its run would.
 */
export function checkRooms(hosts: () => HostRunsService): CheckRooms {
  return async (hostId, agent, { cwd, signal }) => {
    const { up, ground, workspaceOf } = hosts();
    const driver = await up(hostId, signal);
    // A host says where its folders are at the first connection.
    const { outputDir } = ground.folders(hostId, agent, null);
    const dir = rulesOf(outputDir).normalize(cwd ?? outputDir);
    const windows = driver.os === 'windows';
    if (!isWithin(dir, outputDir, windows)) return null;
    await ground.ready(hostId, { outputDir, tempDir: null }, driver, signal);
    const { realpath, denylist, caseInsensitive } = ground.machine(hostId);
    const roots = [realpath?.(outputDir) ?? outputDir];
    const closed = denylist();
    const workspace = workspaceOf(hostId, {
      guard: rootsGuard({
        readRoots: roots,
        writeRoots: roots,
        denylist: closed,
        caseInsensitive,
      }),
      principal: 'system',
      // The check of an automation has no network (R4161).
      room: { read: [], write: roots, denylist: closed },
    });
    const { sandbox } = workspace.capabilities;
    if (sandbox === 'unavailable') return null;
    return { workspace, cwd: dir, env: {}, sandboxed: sandbox === 'active' };
  };
}
