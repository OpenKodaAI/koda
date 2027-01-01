import { spawn as spawnChild, type ChildProcess } from 'node:child_process';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import { disclaimed } from './disclaim';
import { inJob } from './job';
import type { GroupKiller } from './kill-tree';
import type {
  ChildEnvPolicy,
  Confiner,
  ProcInfo,
  ProcessSpawner,
  SpawnRequest,
  SpawnedProcess,
} from './ports';
import { isBatchInvocation } from './windows-batch';
import { commandHash, type ProcessRows } from './rows';

/**
 * `ProcessSpawner` (L06 §2.6, L09 §5.10, breakdown §4.1 rules 1 and 5): the only way the Core
 * starts a child. Every child gets exactly the environment it is handed (never the Core's own),
 * whose names must pass the L03 §5.5 allow-list; POSIX children lead their own process group so a
 * stop reaches grandchildren; sandboxed requests are confined first and refused when they cannot
 * be (fail closed, R109); each child gets a `processes` row until it exits.
 */

export interface SpawnerDeps {
  rows: ProcessRows;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  bootId: string;
  platform: NodeJS.Platform;
  procInfo: ProcInfo;
  killer: GroupKiller;
  envPolicy: ChildEnvPolicy;
  /** P's sandbox; absent = every sandboxed request is refused. */
  confiner: Confiner | null;
  /** `koda-disclaim` of a host with macOS (`disclaim.ts`). */
  disclaim?: string | undefined;
  /** `koda-winsup` (`job.ts`). Without it a child on Windows has no job, and its row says so. */
  winsup?: string | undefined;
}

const DEFAULT_GRACE_MS = 3_000;

export function createProcessSpawner(deps: SpawnerDeps): ProcessSpawner {
  return {
    async spawn(request) {
      checkEnv(request, deps.envPolicy);
      const launch = await confineIfAsked(request, deps.confiner);
      const verbatim = deps.platform === 'win32' && isBatchInvocation(launch);
      const job =
        deps.platform === 'win32' && deps.winsup !== undefined
          ? inJob(deps.winsup, process.pid, launch, verbatim)
          : undefined;
      const child = await start(
        { ...launch, ...(job ?? disclaimed(deps.disclaim, launch)) },
        request,
        deps.platform,
        verbatim,
      ).catch(async (error: unknown) => {
        await launch.release();
        throw error;
      });
      const pid = child.pid;
      if (pid === undefined) {
        await launch.release();
        throw new KodaError('core.internal', { detail: 'child has no pid' });
      }
      const posix = deps.platform !== 'win32';
      const pgid = posix ? pid : null;
      const processId = deps.ids.next('prc');
      deps.rows.insert({
        id: processId,
        owner: request.owner,
        runId: request.runId,
        stepId: request.stepId,
        hostId: null,
        pid,
        pgid,
        winJob: job ? `pid:${pid}` : null,
        procStartTime: deps.procInfo.startTime(pid),
        commandHash: commandHash(request.command, request.args),
        bootId: deps.bootId,
        startedAt: deps.clock.now(),
      });
      const exited = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
        child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
      }).then(async (result) => {
        try {
          await launch.release();
          return result;
        } finally {
          deps.rows.end(processId, result.exitCode, deps.clock.now());
        }
      });
      const target = pgid ?? pid;
      const spawned: SpawnedProcess = {
        processId,
        pid,
        exited,
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        kill(signal = 'SIGTERM') {
          deps.killer.signal(target, signal);
        },
        stop(graceMs = DEFAULT_GRACE_MS) {
          return deps.killer.stop(target, graceMs);
        },
      };
      deps.logger.debug('process.spawned', { processId, owner: request.owner, pid });
      return spawned;
    },
  };
}

function checkEnv(request: SpawnRequest, policy: ChildEnvPolicy): void {
  const scope = {
    owner: request.owner,
    ...(request.runtimeEnvKeys ? { runtimeEnvKeys: request.runtimeEnvKeys } : {}),
    ...(request.shellEnvKeys ? { shellEnvKeys: request.shellEnvKeys } : {}),
  };
  for (const name of Object.keys(request.env)) {
    if (!policy.isAllowedName(name, scope)) {
      // A caller bug, never user input: the env must come from secrets' `buildChildEnv`.
      throw new KodaError('core.internal', { detail: `child env name not allow-listed: ${name}` });
    }
  }
}

interface Launch {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  argv0?: string;
  release(): void | Promise<void>;
}

async function confineIfAsked(request: SpawnRequest, confiner: Confiner | null): Promise<Launch> {
  if (!request.sandboxed) {
    return { command: request.command, args: request.args, env: request.env, release: () => {} };
  }
  if (!request.profile || !confiner) {
    throw new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
  }
  return confiner.confine({
    command: request.command,
    args: request.args,
    cwd: request.cwd,
    env: request.env,
    profile: request.profile,
  });
}

function start(
  launch: Launch,
  request: SpawnRequest,
  platform: NodeJS.Platform,
  verbatim: boolean,
): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawnChild(launch.command, [...launch.args], {
      cwd: request.cwd,
      // Built from nothing: the Core's own variables never reach a child (L03 §5.5).
      env: { ...launch.env },
      detached: platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      ...(launch.argv0 === undefined ? {} : { argv0: launch.argv0 }),
      shell: false,
      stdio: [request.stdin ?? 'pipe', 'pipe', 'pipe'],
    });
    let started = false;
    // The child decides when its pipes close (R4048). An asynchronous write that loses that race
    // reports here, after the caller returned. Exit is the outcome callers already observe.
    for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.on('error', () => {});
    child.once('spawn', () => {
      started = true;
      resolve(child);
    });
    // Stays registered: a later error (a failed signal) must not crash the Core.
    child.on('error', (error) => {
      if (started) return;
      reject(
        new KodaError('tool.unavailable', {
          detail: `spawn failed: ${(error as NodeJS.ErrnoException).code ?? 'unknown'}`,
        }),
      );
    });
  });
}
