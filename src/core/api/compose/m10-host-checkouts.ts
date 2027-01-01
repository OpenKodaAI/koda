import type { EnvironmentFacts } from '../../context';
import type { HostDriver } from '../../hosts';
import { isKodaError } from '../../kernel';
import { type rootsGuard, rulesOf, sha256Hex, type Workspace } from '../../workspace';
import type { HostGroundService } from './m10-host-ground';
import type { HostInstructions } from './m10-host-instructions';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/**
 * What an agent on a host is told about its checkout (L07 §5.1 row 6). A context is made at once,
 * so the instructions of the project are read before the run begins, and the run waits for them.
 */

type Instructions = EnvironmentFacts['projectInstructions'];
const FILES = ['AGENTS.md', 'CLAUDE.md'] as const;
/** Well over the 8,000 tokens that the context takes of it. */
const MOST = 128 * 1024;

export function hostCheckouts(
  k: Kernel,
  deps: {
    scope: M3Area['guardrails']['scope'];
    ground: Pick<HostGroundService, 'machine'>;
    instructions: Pick<HostInstructions, 'readable'>;
    /** The files of a host as Koda itself reads them. */
    files(hostId: string, guard: Parameters<typeof rootsGuard>[0]): Workspace;
    driver(hostId: string): Promise<HostDriver>;
    /** The run can begin. */
    done(): void;
  },
) {
  const runOf = k.db.conn.prepare<[string], { agent_id: string; session_id: string }>(
    'select agent_id, session_id from runs where id = ?',
  );
  const read = new Map<string, { worktreeId: string; text: Instructions } | null>();

  async function instructionsOf(hostId: string, root: string): Promise<Instructions> {
    // The folders of the host are looked at before their paths are compared.
    await deps.driver(hostId);
    const { denylist, caseInsensitive } = deps.ground.machine(hostId);
    const files = deps.files(hostId, {
      ...{ readRoots: [root], writeRoots: [], denylist: denylist(), caseInsensitive },
    });
    for (const file of FILES) {
      const path = rulesOf(root).join(root, file);
      // No link: it could lead to any file.
      if ((await files.lstat(path))?.kind !== 'file' || (await files.realpath(path)) !== path)
        continue;
      const bytes = await files.readFile(path);
      if (!deps.instructions.readable(hostId, { path, sha256: sha256Hex(bytes) })) continue;
      return { file, text: new TextDecoder().decode(bytes.subarray(0, MOST)) };
    }
    return null;
  }

  function checkoutOf(runId: string) {
    const run = runOf.get(runId);
    try {
      const scope = run && deps.scope(runId, run.session_id, run.agent_id);
      if (!scope?.worktreeId || !scope.hostId) return undefined;
      return { worktreeId: scope.worktreeId, hostId: scope.hostId, root: scope.cwd };
    } catch (error) {
      // A project without trust has nothing to tell. The run says so itself.
      if (isKodaError(error)) return undefined;
      throw error;
    }
  }

  return {
    /** Whether the run still waits for them. The first question asks the host. */
    waits(runId: string): boolean {
      if (read.has(runId)) return read.get(runId) === null;
      const checkout = checkoutOf(runId);
      if (!checkout) return false;
      read.set(runId, null);
      // The scheduler asks this inside its transaction.
      k.clock.setTimer(0, () => {
        const { worktreeId, hostId, root } = checkout;
        instructionsOf(hostId, root)
          .catch((error: unknown) => {
            // A run without its host is held, and this is asked again with it.
            k.logger.info('project instructions of a host not read', { hostId, error });
            return null;
          })
          .then(
            (text) => {
              read.set(runId, { worktreeId, text });
              deps.done();
            },
            () => undefined,
          );
      });
      return true;
    },
    of(runId: string, worktreeId: string): Instructions {
      const found = read.get(runId);
      return found?.worktreeId === worktreeId ? found.text : null;
    },
    /** Forgets the runs that ended. */
    sweep(ended: (runId: string) => boolean): void {
      for (const id of read.keys()) if (ended(id)) read.delete(id);
    },
  };
}
