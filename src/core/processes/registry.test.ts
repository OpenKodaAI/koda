import { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { realClock } from '../kernel';
import { createProcesses, type ProcInfo } from './index';
import { createProcInfo } from './proc-info';
import { fakeEnvPolicy } from './testing';

const linux = process.platform === 'linux';
const ENV = { PATH: process.env['PATH'] ?? '/usr/bin:/bin' };

let t: MigratedTestDb;

function build(bootId: string, procInfo?: ProcInfo, platform?: NodeJS.Platform) {
  return createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId,
    envPolicy: fakeEnvPolicy(),
    ...(procInfo ? { procInfo } : {}),
    ...(platform ? { platform } : {}),
  });
}

function spawnSleeper(bootId: string) {
  return build(bootId).spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    command: '/bin/sh',
    args: ['-c', 'sleep 30'],
    cwd: t.dir,
    env: ENV,
    sandboxed: false,
  });
}

function ended(id: string): { ended_at: number | null; exit_code: number | null } {
  return t.db.conn.prepare('SELECT ended_at, exit_code FROM processes WHERE id = ?').get(id) as {
    ended_at: number | null;
    exit_code: number | null;
  };
}

beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

describe.skipIf(!linux)('ProcessRegistry reaping (L06 §6.1 step 1)', () => {
  it('L06 AC 19: an orphan of another boot whose start time matches is killed and closed', async () => {
    const orphan = await spawnSleeper('boot-old');
    const registry = build('boot-new').registry;
    expect(registry.liveFromOtherBoots('boot-new').map((r) => r.id)).toEqual([orphan.processId]);
    expect(registry.liveFromOtherBoots('boot-old')).toEqual([]);

    const result = await registry.reapOrphans('boot-new', 1_000);
    expect(result).toEqual({ reaped: [orphan.processId], skipped: [] });
    await orphan.exited;
    expect(createProcInfo().groupAlive(orphan.pid)).toBe(false);
    expect(ended(orphan.processId).ended_at).not.toBeNull();
    expect(ended(orphan.processId).exit_code).toBeNull();
  });

  it('L06 AC 19: a live pid whose start time differs is not signalled; its row is closed', async () => {
    const stranger = await spawnSleeper('boot-old');
    t.db.conn
      .prepare('UPDATE processes SET proc_start_time = proc_start_time + 1 WHERE id = ?')
      .run(stranger.processId);
    const result = await build('boot-new').registry.reapOrphans('boot-new', 1_000);
    expect(result).toEqual({ reaped: [], skipped: [stranger.processId] });
    expect(createProcInfo().pidAlive(stranger.pid)).toBe(true);
    expect(ended(stranger.processId).ended_at).not.toBeNull();
    stranger.kill('SIGKILL');
    await stranger.exited;
  });

  it('a row whose pid is gone is closed without a signal', async () => {
    const gone = await spawnSleeper('boot-old');
    // The row stays open while the process is killed behind the registry's back.
    t.db.conn.prepare('UPDATE processes SET ended_at = NULL WHERE id = ?').run(gone.processId);
    process.kill(-gone.pid, 'SIGKILL');
    await gone.exited;
    t.db.conn
      .prepare('UPDATE processes SET ended_at = NULL, exit_code = NULL WHERE id = ?')
      .run(gone.processId);
    const result = await build('boot-new').registry.reapOrphans('boot-new', 1_000);
    expect(result).toEqual({ reaped: [], skipped: [gone.processId] });
    expect(ended(gone.processId).ended_at).not.toBeNull();
  });

  it('markEnded closes a row once', async () => {
    const child = await spawnSleeper('boot-old');
    const registry = build('boot-new').registry;
    registry.markEnded(child.processId, 7);
    child.kill('SIGKILL');
    await child.exited;
    expect(ended(child.processId).exit_code).toBe(7);
  });
});

describe.skipIf(!linux)('ProcessRegistry.adopt (L06 §2.6, L23 §5.1)', () => {
  const started: number[] = [];
  /** What a library does: a child of its own that leads a group and has a child too. */
  function library() {
    const child = spawn('/bin/sh', ['-c', 'sleep 30 & sleep 30'], {
      detached: true,
      env: ENV,
      stdio: 'ignore',
    });
    const pid = child.pid ?? 0;
    started.push(pid);
    return { pid, gone: new Promise<void>((resolve) => child.once('exit', () => resolve())) };
  }
  const adopt = (pid: number, boot = 'boot-old', info?: ProcInfo) =>
    build(boot, info).registry.adopt({ owner: 'browser', pid, command: 'chrome', args: ['-x'] });
  const count = () => t.db.conn.prepare('SELECT count(*) FROM processes').pluck().get();

  afterEach(() => {
    for (const pid of started.splice(0)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  });

  it('puts the child in the table and stops its whole group once', async () => {
    const child = library();
    const adopted = adopt(child.pid);
    const row = t.db.conn.prepare('SELECT * FROM processes').get();
    expect(row).toMatchObject({
      id: adopted.processId,
      owner: 'browser',
      run_id: null,
      step_id: null,
      pid: child.pid,
      pgid: child.pid,
      proc_start_time: createProcInfo().startTime(child.pid),
      boot_id: 'boot-old',
      ended_at: null,
    });
    const first = adopted.stop(1_000);
    expect(adopted.stop(1_000)).toBe(first);
    await first;
    await child.gone;
    expect(createProcInfo().groupAlive(child.pid)).toBe(false);
    adopted.ended(0);
    adopted.ended(9);
    expect(ended(adopted.processId)).toMatchObject({ exit_code: 0 });
    expect(ended(adopted.processId).ended_at).not.toBeNull();
  });

  it('signals nothing after the end, also when the pid is alive again', async () => {
    const child = library();
    const adopted = adopt(child.pid);
    adopted.ended(0);
    await adopted.stop(0);
    expect(createProcInfo().groupAlive(child.pid)).toBe(true);
  });

  it('signals nothing when the system gave the pid to another process', async () => {
    const child = library();
    const real = createProcInfo();
    let reused = false;
    const info: ProcInfo = {
      ...real,
      startTime: (pid) => (reused ? 1 : real.startTime(pid)),
    };
    const adopted = adopt(child.pid, 'boot-old', info);
    reused = true;
    await adopted.stop(0);
    expect(real.groupAlive(child.pid)).toBe(true);
  });

  it('closes the row of a child that is gone already', async () => {
    const child = library();
    process.kill(-child.pid, 'SIGKILL');
    await child.gone;
    const adopted = adopt(child.pid);
    expect(ended(adopted.processId).ended_at).not.toBeNull();
    await expect(adopted.stop(0)).resolves.toEqual({ escalated: false });
  });

  it('keeps the row open on Windows, which reports no start time', () => {
    const info: ProcInfo = { startTime: () => null, groupAlive: () => true, pidAlive: () => true };
    const adopted = build('boot-old', info, 'win32').registry.adopt({
      owner: 'browser',
      pid: 4_242,
      command: 'chrome.exe',
      args: [],
    });
    expect(ended(adopted.processId).ended_at).toBeNull();
    expect(t.db.conn.prepare('SELECT pgid FROM processes').pluck().get()).toBeNull();
  });

  it.each([0, 1, -5, 1.5, Number.NaN, process.pid])('refuses the pid %s', (pid) => {
    expect(() => adopt(pid)).toThrow('core.internal');
    expect(count()).toBe(0);
  });

  it('L06 AC 19: the next boot ends an adopted child that a dead Core left', async () => {
    const child = library();
    const adopted = adopt(child.pid);
    const result = await build('boot-new').registry.reapOrphans('boot-new', 1_000);
    expect(result).toEqual({ reaped: [adopted.processId], skipped: [] });
    await child.gone;
    expect(createProcInfo().groupAlive(child.pid)).toBe(false);
    expect(ended(adopted.processId).ended_at).not.toBeNull();
  });
});

describe('processes of a host (L24b §4.2)', () => {
  it('are found by their host, and a start of this computer leaves them alone', async () => {
    const before = build('boot-old');
    const row = {
      id: t.ids.next('prc'),
      hostId: 'hst_a',
      owner: 'tool' as const,
      runId: null,
      stepId: null,
      // This number is a live process here.
      identity: { pgid: process.pid, startTime: 7 },
      argv: ['sleep', '30'],
    };
    before.hosts.started(row);
    before.hosts.started({ ...row, id: t.ids.next('prc'), hostId: 'hst_b' });
    const { registry, hosts, owners } = build('boot-new');
    expect(registry.liveFromOtherBoots('boot-new')).toEqual([]);
    expect(await registry.reapOrphans('boot-new', 100)).toEqual({ reaped: [], skipped: [] });
    expect(before.owners.running()).toEqual([]);
    expect(owners.running()).toEqual([]);
    expect(hosts.open('hst_a')).toEqual([{ id: row.id, pgid: process.pid, startTime: 7 }]);
    hosts.ended(row.id, 3);
    expect(hosts.open('hst_a')).toEqual([]);
    expect(ended(row.id).exit_code).toBe(3);
  });
});
