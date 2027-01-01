import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEventStore, createSettingsRepository } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createProcesses } from '../../processes';
import { createRedactor } from '../../secrets';
import { createToolsModule, type AnyToolSpec, type ToolCtx } from '../../tools';
import { createLocalWorkspace, isWithin, rootsGuard } from '../../workspace';
import { childEnvironment } from './processes';
import { streamingSpawnerOf } from './streaming-spawner';

/**
 * L08 AC 11 with the real spawner (M3 P2): T's `shell` tool through T's `LocalWorkspace` and P's
 * spawner (`compose/streaming-spawner.ts`). The pipeline's timeout fires the call's signal; the
 * whole process group goes, grandchild included, also one that ignores SIGTERM after its leader
 * died. POSIX only: Windows has its own tree-kill test in `core/processes`.
 */

const posix = process.platform !== 'win32';
const linux = process.platform === 'linux';
let t: MigratedTestDb;
let spec: AnyToolSpec;
let ctxOf: (signal: AbortSignal) => ToolCtx;
let wt = '';

beforeAll(() => {
  if (!posix) return;
  t = migratedTestDb();
  wt = join(realpathSync(t.dir), 'wt');
  mkdirSync(wt, { recursive: true });
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const settings = createSettingsRepository({ db: t.db, feed: t.feed, clock: t.clock });
  const processes = createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId: 'boot-p2',
    envPolicy: childEnvironment,
  });
  const tools = createToolsModule({
    db: t.db,
    feed: t.feed,
    events,
    settings,
    clock: realClock,
    ids: t.ids,
    redactor: createRedactor(),
    covered: {
      vaultUnlocked: () => true,
      prepare: () => Promise.resolve({}),
      rowMac: () => undefined,
      narrow: () => undefined,
      overlay: () => null,
    },
    blobs: {
      put: () => Promise.resolve({ id: 'blb_x' }),
      size: () => null,
      read: () => Promise.resolve(new Uint8Array()),
    },
    dataDir: join(t.dir, 'data'),
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    platform: process.platform,
    shellPath: '/bin/sh',
  });
  const found = tools.registry.spec('shell');
  if (!found) throw new Error('no shell tool');
  spec = found;
  let n = 0;
  // An acknowledged unsandboxed target: the command runs with the user's rights (L09 §5.10).
  const workspace = createLocalWorkspace({
    guard: rootsGuard({ readRoots: [wt], writeRoots: [wt], denylist: [] }),
    clock: realClock,
    token: () => (n += 1).toString(16).padStart(8, '0'),
    trashDir: join(t.dir, 'trash'),
    sandbox: 'unsandboxed',
    spawner: streamingSpawnerOf(processes.spawner, process.platform),
  });
  ctxOf = (signal) => ({
    runId: 'run_01JM0CK0000000000000000001',
    stepId: t.ids.next('stp'),
    sessionId: 'ses_01JM0CK0000000000000000001',
    agentId: 'agt_01JM0CK0000000000000000001',
    signal,
    clock: realClock,
    emitOutput: () => undefined,
    scope: {
      workingRoot: wt,
      tempDir: wt,
      hostId: null,
      workspace,
      async resolvePath(path) {
        const real = await workspace.realpath(path.startsWith('/') ? path : join(wt, path));
        return { real, inRoots: isWithin(real, wt) };
      },
    },
  });
});

afterAll(() => {
  if (posix) t.close();
});

describe.skipIf(!posix)('variables of a command (L08 §5.10)', () => {
  it('R4971: what the call sets reaches the command, and no name that changes the program does', async () => {
    const command = 'printf "%s %s %s" "$STAGE" "$PATH" "${GIT_EXEC_PATH:-none}"';
    const env = { STAGE: 'test', PATH: '/elsewhere', GIT_EXEC_PATH: '/elsewhere' };
    const signal = new AbortController().signal;
    const { output } = await spec.execute(spec.input.parse({ command, env }), ctxOf(signal));
    const path = process.env['PATH'] ?? '/usr/bin:/bin';
    expect(output).toMatchObject({ output: `test ${path} none`, exit_code: 0 });
  });
});

/** Runs `command` as the pipeline would and fires its timeout after `timeoutMs`. */
async function timedOut(command: string, timeoutMs: number) {
  const controller = new AbortController();
  const cancel = realClock.setTimer(timeoutMs, () => controller.abort('timeout'));
  try {
    return await spec.execute(spec.input.parse({ command }), ctxOf(controller.signal));
  } finally {
    cancel();
  }
}

const grandchild = () => Number(readFileSync(join(wt, 'gc.pid'), 'utf8').trim());

/** Polls until `pid` is gone (or only a zombie of an init that does not reap), up to `ms`. */
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const until = realClock.now() + ms;
  for (;;) {
    if (isGone(pid)) return true;
    if (realClock.now() > until) return false;
    await new Promise<void>((resolve) => realClock.setTimer(50, resolve));
  }
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
  if (!linux) return false;
  try {
    return /\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return true;
  }
}

describe.skipIf(!posix)('shell timeout with the real spawner (L08 AC 11)', () => {
  it('L06 AC 9 and L08 AC 11: an abort during spawn closes the process and its row', async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const { workspace } = ctxOf(signal).scope;
    const pending = workspace.spawn(['/bin/sh', '-c', 'exec sleep 30'], {
      cwd: wt,
      env: {},
      signal,
      timeoutMs: 0,
    });
    controller.abort();
    const child = await pending;
    await expect(child.exited).resolves.toMatchObject({ signal: 'SIGTERM' });
    expect(isGone(child.pid)).toBe(true);
    const ended = t.db.conn
      .prepare('SELECT ended_at FROM processes WHERE pid = ?')
      .pluck()
      .get(child.pid);
    expect(ended).toEqual(expect.any(Number));
  });

  it('L08 AC 11: a shell that exits zero on TERM still reports its timeout', async () => {
    const result = await timedOut("trap 'exit 0' TERM; sleep 30 & wait", 400);
    expect(result.exitCode).toBeNull();
    expect(result.output).toMatchObject({ timed_out: true, exit_code: null });
  });

  it.skipIf(!linux)(
    'L08 AC 11: a detached session holding the pipes cannot keep the executor busy after cancellation',
    async () => {
      const started = realClock.now();
      try {
        const result = await timedOut(
          `setsid /bin/sh -c 'trap "" TERM; echo $$ > gc.pid; exec sleep 6' & wait`,
          400,
        );
        expect(result.output).toMatchObject({ timed_out: true });
        expect(realClock.now() - started).toBeLessThan(5_000);
        expect(await goneWithin(grandchild(), 500)).toBe(true);
      } finally {
        const pid = grandchild();
        if (pid > 1 && !isGone(pid)) process.kill(pid, 'SIGKILL');
      }
    },
    10_000,
  );

  it('L08 AC 11: a foreground command exceeding its timeout is killed with its whole group, grandchild included', async () => {
    const started = realClock.now();
    const result = await timedOut('sleep 30 & echo $! > gc.pid; wait', 400);
    expect(realClock.now() - started).toBeLessThan(10_000);
    expect(result.exitCode).not.toBe(0);
    expect(await goneWithin(grandchild(), 2_000)).toBe(true);
  }, 60_000);

  it('L08 AC 11: a grandchild that ignores SIGTERM and left the pipes is SIGKILLed after the grace', async () => {
    const result = await timedOut(
      "(trap '' TERM; exec sleep 30) >/dev/null 2>&1 </dev/null & echo $! > gc.pid; wait",
      400,
    );
    expect(result.exitCode).not.toBe(0);
    expect(await goneWithin(grandchild(), 8_000)).toBe(true);
  }, 60_000);
});
