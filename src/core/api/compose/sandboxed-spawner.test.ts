import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { EgressListener } from '../../egress-proxy';
import { KodaError } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import { tempDir, testKernel } from '../../kernel/testing';
import type { StreamingProcess, StreamingSpawner } from '../../workspace';
import { readExtraOf, sandboxedSpawnerOf, type SandboxScope } from './sandboxed-spawner';
import { streamingSpawnerOf, TERM_GRACE_MS } from './streaming-spawner';

/**
 * M3 P2: the spawner of a run's scope (L09 §5.10, §5.11, §5.15) over a recording base spawner and
 * a recording egress proxy. Platform-free: the Linux and macOS suites run it for real.
 */

const RUN = 'run_01JM0CK0000000000000000001';
const STEP = 'stp_01JM0CK0000000000000000001';
type Request = Parameters<StreamingSpawner['spawn']>[0];

function harness(
  options: {
    connect?: boolean;
    failSpawn?: boolean;
    failTaint?: boolean;
    roots?: Pick<SandboxScope, 'writeRoots' | 'runTempDir'>;
    changedFiles?: (runId: string, changed: readonly string[]) => Promise<void>;
  } = {},
) {
  const requests: Request[] = [];
  const opened: { stepId?: string; runId: string; agentId: string }[] = [];
  const closed: string[] = [];
  const tainted: string[] = [];
  let exit: (code: number) => void = () => undefined;
  const base: StreamingSpawner = {
    spawn(request) {
      requests.push(request);
      if (options.failSpawn) {
        return Promise.reject(new KodaError('guardrail.denied', { params: { reason: 'x' } }));
      }
      const exited = new Promise<{ exitCode: number | null; signal: string | null }>((r) => {
        exit = (code) => r({ exitCode: code, signal: null });
      });
      const proc: StreamingProcess = {
        processId: 'prc_fake',
        pid: 1,
        pgid: 1,
        kill: () => undefined,
        exited,
        stdin: null,
        stdout: null,
        stderr: null,
        stop: () => Promise.resolve({ escalated: false }),
        output: (async function* () {})(),
        write: () => undefined,
        endInput: () => undefined,
      };
      return Promise.resolve(proc);
    },
  };
  let n = 0;
  const spawner = sandboxedSpawnerOf(
    base,
    {
      egress: {
        open(input) {
          opened.push(input);
          const id = `l${(n += 1)}`;
          const listener: EgressListener = {
            port: 4100,
            proxyUrl: `http://koda:tok-${id}@127.0.0.1:4100`,
            connected: () => options.connect === true,
            blockedHosts: () => ['evil.test'],
            close: () => {
              closed.push(id);
              return Promise.resolve();
            },
          };
          return Promise.resolve(listener);
        },
      },
      taint: {
        connected(runId) {
          if (options.failTaint) throw new KodaError('core.internal');
          tainted.push(runId);
        },
      },
      ...(options.changedFiles ? { changedFiles: options.changedFiles } : {}),
      readExtra: () => ['/opt/extra'],
      gitDirs: (roots) => roots.map((r) => `${r}/.git`),
      logger: testKernel().logger,
    },
    { ...scope(), ...options.roots },
  );
  return { spawner, requests, opened, closed, tainted, exit: (code: number) => exit(code) };
}

function scope(): SandboxScope {
  return {
    runId: RUN,
    agentId: 'agt_01JM0CK0000000000000000001',
    readRoots: ['/w/src'],
    writeRoots: ['/w/src/app'],
    runTempDir: '/t/run_1',
    cacheDir: '/t/cache/wtr_1',
  };
}

const request = (over: Partial<Request> = {}): Request => ({
  owner: 'tool',
  runId: RUN,
  stepId: STEP,
  command: '/bin/bash',
  args: ['-c', 'true'],
  cwd: '/w/src/app',
  env: { PATH: '/usr/bin' },
  sandboxed: true,
  stdin: 'null',
  ...over,
});

describe('sandboxedSpawnerOf (M3 P2)', () => {
  it('builds the profile from the scope, with its own listener, gitdirs and the overlay caches', async () => {
    const h = harness();
    const proc = await h.spawner.spawn(request());
    const sent = h.requests[0];
    expect(h.opened).toEqual([{ runId: RUN, agentId: scope().agentId, stepId: STEP }]);
    expect(sent?.profile).toEqual({
      readRoots: ['/w/src'],
      writeRoots: ['/w/src/app'],
      proxyPort: 4100,
      proxyUrl: 'http://koda:tok-l1@127.0.0.1:4100',
      runTempDir: '/t/run_1',
      cacheDir: '/t/cache/wtr_1',
      gitDirs: ['/w/src/app/.git'],
      runId: RUN,
      stepId: STEP,
      onExit: expect.any(Function),
      readExtra: ['/opt/extra'],
    });
    expect(sent?.env).toMatchObject({
      PATH: '/usr/bin',
      npm_config_cache: '/t/cache/wtr_1/npm',
      MAVEN_OPTS: '-Dmaven.repo.local=/t/cache/wtr_1/m2',
    });
    expect(proc.egress?.blockedHosts()).toEqual(['evil.test']);
    h.exit(0);
    await proc.exited;
    expect(h.closed).toEqual(['l1']);
  });

  it('passes the command identity for a separate post-exit review', async () => {
    const h = harness();
    await h.spawner.spawn(request({ stepId: 'stp_01JM0CK000000000000000000Z' }));
    expect(h.requests[0]?.profile?.stepId).toBe('stp_01JM0CK000000000000000000Z');
  });

  it('L08 AC 24: a command whose group connected taints its run when it exits, not before', async () => {
    const h = harness({ connect: true });
    const proc = await h.spawner.spawn(request());
    expect(h.tainted).toEqual([]);
    h.exit(0);
    await proc.exited;
    expect(h.tainted).toEqual([RUN]);
  });

  it('L08 AC 24: publishes network taint before classifying files from the same command', async () => {
    const h = harness({ connect: true });
    const proc = await h.spawner.spawn(request());
    expect(h.tainted).toEqual([]);
    await h.requests[0]?.profile?.onExit?.();
    expect(h.tainted).toEqual([RUN]);
    h.exit(0);
    await proc.exited;
    expect(h.closed).toEqual(['l1']);
    expect(h.tainted).toEqual([RUN]);
  });

  it('L08 AC 24: a command that made no connection does not taint', async () => {
    const h = harness({ connect: false });
    const proc = await h.spawner.spawn(request());
    h.exit(0);
    await proc.exited;
    expect(h.tainted).toEqual([]);
  });

  it('a taint that cannot be recorded fails the command rather than returning its output clean', async () => {
    const h = harness({ connect: true, failTaint: true });
    const proc = await h.spawner.spawn(request());
    h.exit(0);
    await expect(proc.exited).rejects.toMatchObject({ code: 'core.internal' });
  });

  it('a refused spawn closes its listener and keeps the refusal', async () => {
    const h = harness({ failSpawn: true });
    const code = await h.spawner.spawn(request()).then(
      () => 'ok',
      (error: unknown) => toKodaError(error).code,
    );
    expect(code).toBe('guardrail.denied');
    expect(h.closed).toEqual(['l1']);
  });

  it('L08 AC 24: outside confinement taints before observing scoped writes, including a failed job', async () => {
    const fixture = tempDir();
    try {
      const root = realpathSync(fixture.path);
      const work = join(root, 'output');
      const temp = join(root, 'temp');
      const elsewhere = join(root, 'elsewhere');
      for (const dir of [work, temp, elsewhere]) mkdirSync(dir);
      const changed = join(work, 'copy');
      const added = join(temp, 'fresh');
      writeFileSync(changed, 'before');
      writeFileSync(join(work, 'unchanged'), 'same');
      if (process.platform !== 'win32') symlinkSync(elsewhere, join(work, 'alias'));
      const observed: string[] = [];
      const h = harness({
        roots: { writeRoots: [work], runTempDir: temp },
        changedFiles: async (run, paths) => {
          expect(run).toBe(RUN);
          expect(h.tainted).toEqual([RUN]);
          observed.push(...paths);
        },
      });
      const proc = await h.spawner.spawn(request({ sandboxed: false, cwd: work }));
      expect(h.tainted).toEqual([]);
      writeFileSync(changed, 'after!');
      writeFileSync(added, 'temporary');
      writeFileSync(join(elsewhere, 'untouched'), 'other');
      h.exit(1);
      expect((await proc.exited).exitCode).toBe(1);
      expect(h.tainted).toEqual([RUN]);
      expect(observed.sort()).toEqual([added, changed].sort());
      expect(h.opened).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it('L08 AC 24: helper processes without a tool step never taint or observe user files', async () => {
    const h = harness({
      changedFiles: async () => {
        throw new Error('unexpected helper observation');
      },
    });
    const child = await h.spawner.spawn(request({ sandboxed: false, runId: null, stepId: null }));
    h.exit(0);
    await child.exited;
    expect(h.tainted).toEqual([]);
  });

  it('an unconfined request passes through without a listener; another run is refused', async () => {
    const h = harness();
    const plain = await h.spawner.spawn(request({ sandboxed: false }));
    expect(plain.egress).toBeNull();
    expect(h.requests[0]?.profile).toBeUndefined();
    expect(h.opened).toEqual([]);
    await expect(
      h.spawner.spawn(request({ runId: 'run_01JM0CK000000000000000000Z' })),
    ).rejects.toMatchObject({ code: 'core.internal' });
    expect(h.opened).toEqual([]);
  });
});

describe('guardrails.sandboxReadExtra (L09 §5.10)', () => {
  it('expands ~ and keeps absolute paths only', () => {
    expect(readExtraOf(['~/data', '~', '/opt/x', 'rel/x', 3, 'C:\\tools'], '/home/u')).toEqual([
      '/home/u/data',
      '/home/u',
      '/opt/x',
      'C:\\tools',
    ]);
    expect(readExtraOf(null, '/home/u')).toEqual([]);
  });
});

describe('streamingSpawnerOf kill (L06 AC 9, L08 AC 11)', () => {
  it('L08 AC 11: a pipe closed before output consumption cannot strand a stopped executor', async () => {
    const stderr = new PassThrough();
    stderr.resume();
    stderr.end();
    await finished(stderr);
    const spawner: ProcessSpawner = {
      spawn: () =>
        Promise.resolve({
          processId: 'prc_stopped',
          pid: 7,
          kill: () => undefined,
          stop: () => Promise.resolve({ escalated: false }),
          exited: Promise.resolve({ exitCode: null, signal: 'SIGTERM' }),
          stdin: null,
          stdout: Readable.from(['last output']),
          stderr,
        }),
    };
    const proc = await streamingSpawnerOf(spawner, 'linux').spawn(request({ sandboxed: false }));
    const output = proc.output[Symbol.asyncIterator]();
    expect((await output.next()).value).toEqual(new TextEncoder().encode('last output'));
    expect(await Promise.race([output.next(), tick('still waiting')])).toMatchObject({
      done: true,
    });
  });

  it.each([
    ['runtime', 5000],
    ['tool', 3000],
  ] as const)(
    'L05 AC 11 / L08 AC 11: %s gets its full group-stop grace and immediate hard stop',
    async (owner, grace) => {
      const calls: string[] = [];
      const spawner: ProcessSpawner = {
        spawn: () =>
          Promise.resolve({
            processId: 'prc_fake',
            pid: 7,
            kill: (signal) => calls.push(`kill ${signal ?? 'SIGTERM'}`),
            stop: (grace) => {
              calls.push(`stop ${grace ?? 'default'}`);
              return Promise.resolve({ escalated: false });
            },
            exited: Promise.resolve({ exitCode: 0, signal: null }),
            stdin: null,
            stdout: null,
            stderr: null,
          }),
      };
      const proc = await streamingSpawnerOf(spawner, 'linux').spawn({
        ...request(),
        sandboxed: false,
        owner,
      });
      proc.kill('SIGTERM');
      proc.kill();
      proc.kill('SIGKILL');
      expect(calls).toEqual([`stop ${grace}`, `stop ${grace}`, 'kill SIGKILL']);
      expect(TERM_GRACE_MS).toBe(3_000);
    },
  );
});
