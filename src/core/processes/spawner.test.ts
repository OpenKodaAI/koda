import { BATCH_LINES } from '../../../test/fake-windows/batch-lines';
import { batchArguments, isBatchInvocation } from './windows-batch';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { realClock } from '../kernel';
import { createProcesses, type ProcessesModule } from './index';
import type { Confiner } from './ports';
import { createProcInfo, parseLinuxStat, trackLinuxChildren } from './proc-info';
import { fakeEnvPolicy, firstLine, readAll } from './testing';

const posix = process.platform !== 'win32';
const linux = process.platform === 'linux';
const SH = '/bin/sh';
const ENV = { PATH: process.env['PATH'] ?? '/usr/bin:/bin' };

let t: MigratedTestDb;
let mod: ProcessesModule;

function build(bootId = 'boot-a') {
  return createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId,
    envPolicy: fakeEnvPolicy(),
  });
}

function base(command: string, args: string[]) {
  return {
    owner: 'tool' as const,
    runId: 'run_01JM0CK0000000000000000001',
    stepId: 'stp_01JM0CK0000000000000000001',
    command,
    args,
    cwd: t.dir,
    env: ENV,
    sandboxed: false,
  };
}

interface Row {
  pid: number;
  pgid: number | null;
  proc_start_time: number | null;
  command_hash: string;
  boot_id: string;
  ended_at: number | null;
  exit_code: number | null;
  owner: string;
  run_id: string | null;
}

function row(id: string): Row {
  return t.db.conn.prepare('SELECT * FROM processes WHERE id = ?').get(id) as Row;
}

beforeEach(() => {
  t = migratedTestDb();
  mod = build();
});
afterEach(() => t.close());

it('signals a reparented session but never a reused PID or an unrelated session', () => {
  const leader = { pid: 10, pgrp: 10, parent: 2, start: 11 };
  const duringStop = { pid: 11, pgrp: 10, parent: 10, start: 12 };
  const nested = { pid: 12, pgrp: 12, parent: 11, start: 13 };
  const stranger = { pid: 13, pgrp: 13, parent: 2, start: 14 };
  const rows = [leader, duringStop, nested, stranger];
  const live = new Map(rows.map((row) => [row.pid, row]));
  const outside = trackLinuxChildren(10, rows, (pid) => live.get(pid) ?? null);
  expect(outside()).toEqual([12]);
  live.delete(10);
  live.set(11, { ...duringStop, parent: 1, pgrp: 11 });
  live.set(12, { ...nested, parent: 1, start: 25 });
  expect(outside()).toEqual([11]);
  live.delete(11);
  expect(outside()).toEqual([]);
});

describe.skipIf(!posix)('ProcessSpawner (L06 §2.6, L08 §5.10)', () => {
  it('records a processes row with pid, pgid, start time, command hash and boot id', async () => {
    const child = await mod.spawner.spawn(base(SH, ['-c', 'exit 3']));
    const live = row(child.processId);
    expect(live.pid).toBe(child.pid);
    expect(live.pgid).toBe(child.pid);
    expect(live.boot_id).toBe('boot-a');
    expect(live.owner).toBe('tool');
    expect(live.run_id).toBe('run_01JM0CK0000000000000000001');
    expect(live.command_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(child.processId).toMatch(/^prc_/);
    if (linux) expect(live.proc_start_time).not.toBeNull();
    const exit = await child.exited;
    expect(exit.exitCode).toBe(3);
    const ended = row(child.processId);
    expect(ended.exit_code).toBe(3);
    expect(ended.ended_at).not.toBeNull();
  });

  it('L08 AC 10: the child gets exactly the given environment, never the Core env', async () => {
    process.env['AWS_SECRET_ACCESS_KEY'] = 'canary-aws';
    process.env['GITHUB_TOKEN'] = 'canary-gh';
    process.env['SSH_AUTH_SOCK'] = '/tmp/canary.sock';
    try {
      const child = await mod.spawner.spawn(base('/usr/bin/env', []));
      const out = await readAll(child.stdout);
      await child.exited;
      expect(out.trim().split('\n').sort()).toEqual([`PATH=${ENV.PATH}`]);
    } finally {
      delete process.env['AWS_SECRET_ACCESS_KEY'];
      delete process.env['GITHUB_TOKEN'];
      delete process.env['SSH_AUTH_SOCK'];
    }
  });

  it('refuses a name outside the L03 §5.5 allow-list before spawning', async () => {
    await expect(
      mod.spawner.spawn({ ...base(SH, ['-c', 'true']), env: { ...ENV, SSH_AUTH_SOCK: '/x' } }),
    ).rejects.toMatchObject({ code: 'core.internal' });
    expect(t.db.conn.prepare('SELECT COUNT(*) AS n FROM processes').get()).toEqual({ n: 0 });
  });

  it('a binary that cannot start fails tool.unavailable and leaves no row', async () => {
    await expect(mod.spawner.spawn(base('/no/such/binary', []))).rejects.toMatchObject({
      code: 'tool.unavailable',
    });
    expect(t.db.conn.prepare('SELECT COUNT(*) AS n FROM processes').get()).toEqual({ n: 0 });
  });

  it('L08 AC 11: a stopped command is killed with its whole process group, grandchild included', async () => {
    const child = await mod.spawner.spawn(base(SH, ['-c', 'sleep 30 & echo $!; wait']));
    const grandchild = Number(await firstLine(child.stdout));
    const info = createProcInfo();
    expect(info.pidAlive(grandchild)).toBe(true);
    const stopped = await child.stop(1_000);
    expect(stopped.escalated).toBe(false);
    await child.exited;
    expect(info.groupAlive(child.pid)).toBe(false);
    expect(isGone(grandchild)).toBe(true);
  });

  it.skipIf(!linux)(
    'L09 AC 32: a Linux supervisor cannot leave a separate session holding the output pipe',
    async () => {
      const child = await mod.spawner.spawn(
        base(SH, ['-c', `setsid /bin/sh -c 'trap "" TERM; echo $$; exec sleep 15' & wait`]),
      );
      const pid = Number(await firstLine(child.stdout));
      expect(pid).toBeGreaterThan(1);
      try {
        const stopped = await child.stop(100);
        expect(stopped.escalated).toBe(true);
        expect(isGone(pid)).toBe(true);
        await child.exited;
        expect(row(child.processId).ended_at).not.toBeNull();
      } finally {
        if (!isGone(pid)) process.kill(pid, 'SIGKILL');
        await child.exited;
      }
    },
  );

  it('L06 AC 9: a group that ignores SIGTERM is SIGKILLed within 3 s', async () => {
    const child = await mod.spawner.spawn(
      // A shell whose last command is wait can exit normally as the child dies (R298).
      base(SH, ['-c', 'trap "" TERM; sleep 30 & echo $!; wait; read -r hold']),
    );
    const grandchild = Number(await firstLine(child.stdout));
    const started = realClock.now();
    const stopped = await child.stop();
    const elapsed = realClock.now() - started;
    expect(stopped.escalated).toBe(true);
    expect(elapsed).toBeLessThan(3_600);
    const exit = await child.exited;
    expect(exit.signal).toBe('SIGKILL');
    expect(isGone(grandchild)).toBe(true);
  }, 60_000);

  it('kill(signal) signals the group at once', async () => {
    const child = await mod.spawner.spawn(base(SH, ['-c', 'sleep 30']));
    child.kill('SIGKILL');
    expect((await child.exited).signal).toBe('SIGKILL');
  });

  it('a sandboxed request without a profile, or without a sandbox, is refused (fail closed)', async () => {
    await expect(
      mod.spawner.spawn({ ...base(SH, ['-c', 'true']), sandboxed: true }),
    ).rejects.toMatchObject({ code: 'guardrail.denied' });
    const profile = { readRoots: [], writeRoots: [t.dir], proxyPort: null };
    await expect(
      mod.spawner.spawn({ ...base(SH, ['-c', 'true']), sandboxed: true, profile }),
    ).rejects.toMatchObject({ code: 'guardrail.denied' });
  });

  it('L09 AC 35: exit waits for asynchronous Git protection even on a failed command', async () => {
    const events: string[] = [];
    mod.setConfiner({
      async confine() {
        return {
          command: SH,
          args: ['-c', 'exit 7'],
          env: ENV,
          async release() {
            await new Promise<void>((ready) => setImmediate(ready));
            events.push('checked');
          },
        };
      },
    });
    const proc = await mod.spawner.spawn({
      ...base(SH, []),
      sandboxed: true,
      profile: { writeRoots: [t.dir], readRoots: [], proxyPort: 4000 },
    });
    expect((await proc.exited).exitCode).toBe(7);
    expect(events).toEqual(['checked']);
  });

  it('a sandboxed request runs what the confiner returns and releases it after exit', async () => {
    const calls: string[] = [];
    const confiner: Confiner = {
      confine(input) {
        calls.push(`${input.command} ${input.args.join(' ')}`);
        return Promise.resolve({
          command: SH,
          args: ['-c', 'echo confined'],
          env: { ...input.env },
          release: () => void calls.push('release'),
        });
      },
    };
    mod.setConfiner(confiner);
    const profile = { readRoots: [], writeRoots: [t.dir], proxyPort: 1 };
    const child = await mod.spawner.spawn({
      ...base('/bin/echo', ['plain']),
      sandboxed: true,
      profile,
    });
    expect(await readAll(child.stdout)).toBe('confined\n');
    await child.exited;
    expect(calls).toEqual(['/bin/echo plain', 'release']);
  });
});

it('L22 §5.3: owners lists the children of this boot on this machine, until they end', async () => {
  const child = await mod.spawner.spawn({
    ...base(process.execPath, ['-e', 'process.stdin.resume()']),
  });
  expect(mod.owners.running()).toEqual([{ pid: child.pid, owner: 'tool' }]);
  expect(build('boot-b').owners.running()).toEqual([]);
  child.stdin?.end();
  await child.exited;
  expect(mod.owners.running()).toEqual([]);
});

// Runs on every platform: Windows CI reported this as an uncaught `write EPIPE` (R4048).
it.each(['still running', 'gone'])(
  'L05 AC 16, L06 §2.6: input written to a child that is %s but reads nothing never crashes the Core',
  async (state) => {
    const uncaught: unknown[] = [];
    const listen = (error: unknown) => uncaught.push(error);
    const existing = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', listen);
    try {
      const script =
        state === 'gone'
          ? "process.stdout.write('ready\\n',()=>process.exit(4))"
          : "require('node:fs').closeSync(0);process.stdout.write('ready\\n');setTimeout(()=>process.exit(4),500)";
      const child = await mod.spawner.spawn({ ...base(process.execPath, ['-e', script]) });
      const closed = new Promise((done) => child.stdin?.once('close', done));
      await firstLine(child.stdout);
      for (let i = 0; i < 64 && child.stdin?.writable; i++) {
        child.stdin.write(Buffer.alloc(64 * 1024));
        await new Promise((next) => setImmediate(next));
      }
      await closed;
      expect((await child.exited).exitCode).toBe(4);
      expect(uncaught).toEqual([]);
    } finally {
      process.removeListener('uncaughtException', listen);
      for (const handler of existing) process.on('uncaughtException', handler);
    }
  },
);

describe('proc-info parsing (m3-verify, docs/testing/verify-log.md)', () => {
  it('reads starttime (field 22) after the last parenthesis of /proc/<pid>/stat', () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
    fields[0] = 'S';
    const stat = `1234 (a) b (c)) ${fields.join(' ')}`;
    expect(parseLinuxStat(stat)).toBe(22);
  });

  it.skipIf(!linux)('reports the same start time for the same live pid', () => {
    const info = createProcInfo('linux');
    expect(info.startTime(process.pid)).toBe(info.startTime(process.pid));
    expect(info.startTime(process.pid)).not.toBeNull();
  });
});

/** No such pid, or (Linux) only a zombie left waiting for an init that may never reap it. */
function isGone(pid: number): boolean {
  if (!createProcInfo().pidAlive(pid)) return true;
  if (!linux) return false;
  try {
    return /\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return true;
  }
}

it('L15 AC 2: recognises only the line that it writes for a batch file', () => {
  const command = String.raw`C:\Windows\System32\cmd.exe`;
  const file = String.raw`C:\Profiles & 100%\handler.cmd`;
  const args = batchArguments(file, ['hello & goodbye', '%PATH%', 'a" & calc & "', '!x! ^', '']);
  if (!args) throw new Error('no line');
  const line = args.at(-1) ?? '';
  expect(isBatchInvocation({ command, args })).toBe(true);
  expect(isBatchInvocation({ command: 'cmd.exe', args })).toBe(false);
  expect(isBatchInvocation({ command, args: [...args, 'extra'] })).toBe(false);
  expect(isBatchInvocation({ command, args: args.slice(1) })).toBe(false);
  for (const other of [
    ...[line + ' & calc', line.replace('hello', '%PATH%'), line.replace('hello', 'a" & calc & "')],
    ...[line.replace('.cmd', '.exe'), line.replace('C:', ''), line.replace('hello', 'a\r\nb')],
  ])
    expect(isBatchInvocation({ command, args: [...args.slice(0, -1), other] }), other).toBe(false);
});

it('L15 §5.1, R5353: writes each argument of a batch file as a host does, or not at all', () => {
  const made = (values: readonly string[]) => batchArguments('C:\\it.cmd', values)?.at(-1);
  expect(made(BATCH_LINES.map(([arg]) => arg))).toBe(
    `""C:\\it.cmd" ${BATCH_LINES.map(([, text]) => text).join(' ')}"`,
  );
  for (const text of ['a\r\necho b', 'a\nb', 'a\rb']) expect(made([text])).toBeUndefined();
});
