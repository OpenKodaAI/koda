import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createProcesses, type SpawnedProcess } from '../../processes';
import { superviseRuntime } from './pipe';
import { POSIX_STREAM_SUPERVISOR } from './posix';
import { interruptible, noHelperRuntime, resistant } from './runtime-fixture';

let t: MigratedTestDb;
let spawner: ReturnType<typeof createProcesses>['spawner'];
let children: SpawnedProcess[];

function pipes(proc: SpawnedProcess) {
  const { stdin, stdout, stderr, exited } = proc;
  if (!stdin || !stdout || !stderr) throw new Error('Missing fixture pipes');
  stdin.on('error', () => {});
  return { stdin, stdout, stderr, exited };
}

const shells = existsSync('/bin/dash')
  ? (['/bin/sh', '/bin/dash'] as const)
  : (['/bin/sh'] as const);
type Launch = (typeof shells)[number] | 'witness' | 'member' | 'occupied';

async function launch(script: string, mode: Launch = '/bin/sh') {
  const base = ['-c', script, 'fixture'];
  const dir = join(t.dir, 'private');
  const supervised = ['-c', POSIX_STREAM_SUPERVISOR, 'supervisor', dir, '/bin/sh', ...base];
  if (mode !== 'witness') mkdirSync(dir, { mode: 0o700 });
  if (mode === 'occupied') mkdirSync(join(dir, 'input'));
  const args =
    mode === 'member'
      ? ['-c', '/bin/sh "$@"; exit $?', 'owner', ...supervised]
      : mode === 'witness'
        ? base
        : supervised;
  const proc = await spawner.spawn({
    owner: 'runtime',
    runId: null,
    stepId: null,
    command: mode === '/bin/dash' ? mode : '/bin/sh',
    args,
    cwd: t.dir,
    env: { HOME: t.dir, PATH: '/usr/bin:/bin' },
    sandboxed: false,
  });
  children.push(proc);
  return { ...pipes(proc), pid: proc.pid };
}

function hasGroup(pid: number) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

async function started() {
  await vi.waitFor(() => expect(existsSync(join(t.dir, 'started'))).toBe(true), { timeout: 3000 });
}

async function alive() {
  const channel = await launch(resistant);
  const handle = await superviseRuntime(channel, t.clock, new AbortController().signal);
  await started();
  expect(handle.pgid).toBe(channel.pid);
  expect(
    t.db.conn.prepare('select proc_start_time from processes where pid=?').get(channel.pid),
  ).toEqual({ proc_start_time: handle.procStartTime });
  expect(hasGroup(channel.pid)).toBe(true);
  return { channel, handle };
}

async function ended(channel: Awaited<ReturnType<typeof launch>>) {
  await channel.exited;
  await vi.waitFor(() => expect(hasGroup(channel.pid)).toBe(false), { timeout: 2000 });
}

describe.skipIf(process.platform === 'win32')(
  'L05 AC 22, 37: POSIX stream under a synthetic host',
  () => {
    beforeEach(() => {
      t = migratedTestDb();
      children = [];
      spawner = createProcesses({
        ...t,
        bootId: 'pipe',
        envPolicy: { isAllowedName: (name) => ['HOME', 'PATH'].includes(name) },
      }).spawner;
    });

    afterEach(async () => {
      for (const proc of children) {
        proc.stdin?.end();
        await proc.exited;
      }
      t.close();
    });

    it.each(shells)(
      'the program makes files as it would without the supervisor (%s)',
      async (sh) => {
        const mask = async (mode: Launch) => {
          const channel = await launch('umask > mask', mode);
          if (mode !== 'witness')
            await superviseRuntime(channel, t.clock, new AbortController().signal);
          await ended(channel);
          return readFileSync(join(t.dir, 'mask'), 'utf8').trim();
        };
        const before = process.umask(0o027);
        try {
          expect(await mask('witness')).toBe('0027');
          expect(await mask(sh)).toBe('0027');
        } finally {
          process.umask(before);
        }
      },
    );

    it.each(['member', 'occupied'] as const)(
      'L05 AC 37: invalid setup (%s) leaves no CLI or watchdog',
      async (mode) => {
        const channel = await launch('touch unexpected', mode);
        await expect(
          superviseRuntime(channel, t.clock, new AbortController().signal),
        ).rejects.toMatchObject({ code: 'runtime.protocol_error' });
        expect((await channel.exited).exitCode).toBe(125);
        await ended(channel);
        expect(existsSync(join(t.dir, 'unexpected'))).toBe(false);
      },
    );

    it('L05 AC 22: a normally exiting CLI does not leave a resistant child holding stdout', async () => {
      const channel = await launch("trap '' TERM HUP; sleep 24 & exit 8");
      const handle = await superviseRuntime(channel, t.clock, new AbortController().signal);
      const began = realClock.now();
      await ended(channel);
      expect(realClock.now() - began).toBeLessThan(5000);
      expect((await handle.exited).exitCode).toBe(8);
    });

    it.each(shells)(
      'L05 AC 22: %s accepts binary data and closes input before the watchdog',
      async (shell) => {
        const channel = await launch('echo diagnostic >&2; cat; exit 7', shell);
        const proc = await superviseRuntime(channel, t.clock, new AbortController().signal);
        const bytes = Buffer.concat([
          Buffer.alloc(8192, 0xff),
          Buffer.from('\0\n$(touch unexpected)\r'),
        ]);
        proc.write(bytes);
        const closed = realClock.now();
        proc.endInput();
        const parts = [];
        for await (const chunk of proc.output) parts.push(Buffer.from(chunk));
        expect(Buffer.concat(parts)).toEqual(bytes);
        expect(await proc.exited).toEqual({ exitCode: 7, signal: null });
        expect(realClock.now() - closed).toBeLessThan(5000);
        expect(existsSync(join(t.dir, 'unexpected'))).toBe(false);
        await ended(channel);
      },
    );

    it.each(['stdin EOF', 'SIGHUP', 'hard kill'])(
      'L05 AC 37: %s stops the resistant group and spares a sibling',
      async (reason) => {
        const witness = await launch('read -r stop; [ "$stop" = finished ]', 'witness');
        const { channel, handle } = await alive();
        const start = realClock.now();
        if (reason === 'stdin EOF') channel.stdin.end();
        else if (reason === 'SIGHUP') process.kill(channel.pid, 'SIGHUP');
        else handle.kill('SIGKILL');
        await ended(channel);
        expect(realClock.now() - start).toBeLessThan(15000);
        expect(hasGroup(witness.pid)).toBe(true);
        witness.stdin.end('finished\n');
        expect(await witness.exited).toEqual({ exitCode: 0, signal: null });
      },
    );

    it('L05 AC 37: a silent pipe expires within 15 seconds without a reconnect or a desktop timer', async () => {
      const { channel, handle } = await alive();
      await new Promise<void>((resolve) => realClock.setTimer(5000, resolve));
      t.clock.advance(5000);
      const lastBeat = realClock.now();
      // The peer never reads stdin. A filled pipe cannot suspend the independent watchdog.
      handle.write(Buffer.alloc(256 * 1024));
      await ended(channel);
      const elapsed = realClock.now() - lastBeat;
      expect(elapsed).toBeGreaterThanOrEqual(10000);
      expect(elapsed).toBeLessThanOrEqual(15000);
    }, 60_000);

    it.each(['K0001\n', 'D4097:', 'D0004:W=AA\n', 'H0000\0\n', 'C0000\nD0004:AA==\n'])(
      'L05 AC 22: an invalid frame fails closed without waiting for timeout (%#)',
      async (frame) => {
        const { channel } = await alive();
        const start = realClock.now();
        channel.stdin.write(frame);
        await ended(channel);
        expect(realClock.now() - start).toBeLessThan(5000);
      },
    );

    it('L05 AC 22: dropping input during a live no-helper turn emits one exit before reconnect', async () => {
      const open = vi.fn(() => launch(resistant));
      const { registry, rt, start, expectExit } = noHelperRuntime(t.dir, t.clock, open);
      try {
        const h = await rt.start(start);
        await started();
        await rt.send(h, { runId: 'r', turnId: 't', message: 'go', signal: start.signal });
        const channel = await open.mock.results[0]?.value;
        if (!channel) throw new Error('Expected a supervised CLI');
        const dropped = realClock.now();
        channel.stdin.end();
        await ended(channel);
        await expectExit();
        expect(realClock.now() - dropped).toBeLessThan(15000);
        expect(open).toHaveBeenCalledOnce();
      } finally {
        await registry.close();
      }
    });

    it.each(['budget', 'kill-switch'] as const)(
      'L05 AC 37: Claude without a helper delivers %s interruption, then TERM and hard kill',
      async (reason) => {
        const open = vi.fn(() => launch(interruptible));
        const { registry, rt, start, expectExit } = noHelperRuntime(t.dir, t.clock, open);
        try {
          const h = await rt.start(start);
          await started();
          const channel = await open.mock.results[0]?.value;
          if (!channel) throw new Error('Expected a supervised CLI');
          await rt.send(h, { runId: 'r', turnId: 't', message: 'go', signal: start.signal });
          await rt.interrupt(h, reason);
          const seen = () => readFileSync(join(t.dir, 'observed'), 'utf8');
          await vi.waitFor(() => expect(seen()).toBe('interrupt\n'));
          t.clock.advance(4999);
          expect(seen()).toBe('interrupt\n');
          t.clock.advance(1);
          await vi.waitFor(() => expect(seen()).toBe('interrupt\nterm\n'));
          t.clock.advance(4999);
          expect(hasGroup(channel.pid)).toBe(true);
          t.clock.advance(1);
          await ended(channel);
          await expectExit();
          const events = [];
          for await (const event of rt.events(h)) events.push(event);
          expect(events.at(-1)).toMatchObject({
            type: 'turn.completed',
            stopReason: 'interrupted',
          });
        } finally {
          await registry.close();
        }
      },
    );
  },
);
