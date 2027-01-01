import { join } from 'node:path';
import type { RunPrecheck } from '../../work/automations';
import { inheritedEnvironment, type Secrets } from '../../secrets';
import { gitDirsOf } from '../../sandbox';
import {
  createLocalWorkspace,
  isWithin,
  rootsGuard,
  type StreamingSpawner,
  type Workspace,
} from '../../workspace';
import { agentStorage } from './agent-scope';
import type { CoveredSigning } from './covered';
import { machineDenylist } from './guardrails';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/**
 * The precheck of an automation (L18 §4.2, §5.9): the user's own command, without a shell, in the
 * agent's folders, confined like every command of an agent. It gets no proxy credentials, so the
 * egress proxy refuses all of its connections (R4161).
 */

const TIMEOUT = 60_000;
/** A probe answers with a fingerprint or a short list. A run may read 8,000 characters of it. */
const OUTPUT_MAX = 1024 * 1024;

interface CheckAgent {
  id: string;
  outputDir: string;
}
type Check = Parameters<RunPrecheck>[0];

/** Where a check runs. Null where the policy or the machine lets no command run. */
export interface CheckRoom {
  workspace: Workspace;
  cwd: string;
  env: Record<string, string>;
  sandboxed: boolean;
}
export type CheckRooms = (
  hostId: string,
  agent: CheckAgent,
  check: Check,
) => Promise<CheckRoom | null>;

export function precheckRunner(
  k: Kernel,
  {
    m3,
    secrets,
    signing,
    roomOnHost,
  }: { m3: M3Area; secrets: Secrets; signing: CoveredSigning; roomOnHost: CheckRooms },
): RunPrecheck {
  const denylist = machineDenylist(k);
  const caseInsensitive = process.platform !== 'linux';

  async function roomHere(storage: ReturnType<typeof agentStorage>, cwd: string | null) {
    const admission = m3.procs.targets.admitExecute('local');
    if (admission.kind !== 'sandboxed' && admission.kind !== 'unsandboxed') return null;
    const sandboxed = admission.kind === 'sandboxed';
    const dirs = (access: 'read' | 'write') =>
      storage.extraDirs.filter((dir) => dir.access === access).map(({ path }) => path);
    const readRoots = dirs('read');
    const writeRoots = [storage.outputDir, ...dirs('write')];
    const dir = cwd ?? storage.outputDir;
    if (![...readRoots, ...writeRoots].some((root) => isWithin(dir, root, caseInsensitive)))
      return null;
    const spawner: StreamingSpawner = {
      async spawn(request) {
        if (!sandboxed) return m3.streamingSpawner.spawn(request);
        const profile = {
          readRoots,
          writeRoots,
          gitDirs: gitDirsOf(writeRoots),
          proxyPort: await m3.procs.egress.port(),
        };
        return m3.streamingSpawner.spawn({ ...request, profile });
      },
    };
    const workspace = createLocalWorkspace({
      guard: rootsGuard({ readRoots, writeRoots, caseInsensitive, denylist: denylist() }),
      clock: k.clock,
      token: () => k.ids.ulid(),
      trashDir: join(k.config.dataDir, 'trash'),
      sandbox: sandboxed ? 'active' : 'unsandboxed',
      spawner,
    });
    const env = inheritedEnvironment({
      source: process.env,
      platform: process.platform,
      redactor: secrets.redactor,
    });
    return { workspace, cwd: dir, env, sandboxed };
  }

  /** What the command says, or null when it was too slow, too long or stopped. */
  async function answer({ workspace, cwd, env, sandboxed }: CheckRoom, { argv, signal }: Check) {
    let late = false;
    const cancel = k.clock.setTimer(TIMEOUT, () => {
      late = true;
    });
    try {
      const child = await workspace.spawn(argv, {
        cwd,
        env,
        timeoutMs: TIMEOUT,
        signal,
        stdoutOnly: true,
        sandboxed,
      });
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of child.output) {
        size += chunk.byteLength;
        if (size > OUTPUT_MAX) {
          child.kill('SIGKILL');
          break;
        }
        chunks.push(chunk);
      }
      const { exitCode } = await child.exited;
      if (late || signal.aborted || size > OUTPUT_MAX || exitCode === null) return null;
      return { code: exitCode, stdout: Buffer.concat(chunks).toString('utf8') };
    } finally {
      cancel();
    }
  }

  return async (check) => {
    const { agentId, hostId, cwd } = check;
    try {
      const storage = agentStorage(k, agentId, signing.effective('agents', agentId));
      const room = await (hostId === null
        ? roomHere(storage, cwd)
        : roomOnHost(hostId, { id: agentId, outputDir: storage.outputDir }, check));
      if (!room) return { kind: 'failed' };
      if (cwd === null) await room.workspace.mkdir(room.cwd);
      const said = await answer(room, check);
      return said ? { kind: 'exit', ...said } : { kind: 'failed' };
    } catch (error) {
      k.logger.warn('precheck could not run', {
        agentId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { kind: 'failed' };
    }
  };
}
