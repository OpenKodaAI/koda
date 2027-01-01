import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { realClock } from '../kernel';
import { createProcesses, type ProcessesModule } from './index';
import { createProcInfo, parseLstart } from './proc-info';
import { fakeEnvPolicy, firstLine, readAll } from './testing';

/**
 * The per-OS halves of `m3-verify` item 7 (docs/testing/verify-log.md): the macOS start time
 * (`ps -o lstart`, `[macos-ci]`) and the Windows tree kill (`taskkill /T /F`, `[windows-ci]`).
 * Each block runs only on its OS; the parsing runs everywhere.
 */

const darwin = process.platform === 'darwin';
const win32 = process.platform === 'win32';

/** A Node leader that starts a Node grandchild, prints its pid, and waits. */
const TREE = [
  "const { spawn } = require('node:child_process');",
  "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  'console.log(c.pid);',
  'setInterval(() => {}, 1000);',
].join('\n');

let t: MigratedTestDb;
let mod: ProcessesModule;
beforeEach(() => {
  t = migratedTestDb();
  mod = createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId: 'boot-a',
    envPolicy: fakeEnvPolicy(['PATH', 'SYSTEMROOT', 'SystemRoot']),
  });
});
afterEach(() => t.close());

function env(): Record<string, string> {
  const out: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
  const root = process.env['SYSTEMROOT'] ?? process.env['SystemRoot'];
  if (root) out['SYSTEMROOT'] = root;
  return out;
}

function spawnTool(command: string, args: string[], link?: { runId: string; stepId: string }) {
  return mod.spawner.spawn({
    owner: 'tool',
    runId: link?.runId ?? null,
    stepId: link?.stepId ?? null,
    command,
    args,
    cwd: t.dir,
    env: env(),
    sandboxed: false,
  });
}

function spawnTree() {
  return spawnTool(process.execPath, ['-e', TREE]);
}

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const info = createProcInfo();
  const until = realClock.now() + ms;
  while (info.pidAlive(pid)) {
    if (realClock.now() > until) return false;
    await new Promise<void>((resolve) => realClock.setTimer(50, resolve));
  }
  return true;
}

describe('ps -o lstart parsing (m3-verify item 7)', () => {
  it('reads the C-locale UTC form field by field, the day space-padded or not', () => {
    expect(parseLstart('Sat Dec 12 04:19:03 2026\n')).toBe(Date.UTC(2026, 11, 12, 4, 19, 3) / 1000);
    expect(parseLstart('Wed Dec  2 23:59:59 2026')).toBe(Date.UTC(2026, 11, 2, 23, 59, 59) / 1000);
  });

  it('refuses anything else (another locale, a missing field, an impossible value)', () => {
    expect(parseLstart('')).toBeNull();
    expect(parseLstart('sáb 12 dez 04:19:03 2026')).toBeNull();
    expect(parseLstart('Sat Dec 12 04:19 2026')).toBeNull();
    expect(parseLstart('Sat Foo 12 04:19:03 2026')).toBeNull();
    expect(parseLstart('Sat Dec 12 25:19:03 2026')).toBeNull();
  });
});

it.skipIf(win32)('L24b §5.29: every other POSIX system asks `ps` when a process began', () => {
  // The `ps` of Linux knows the word as well, so the way of a BSD is measured here.
  const began = createProcInfo('freebsd').startTime(process.pid);
  const now = realClock.now() / 1_000;
  expect(began).toBeGreaterThan(now - process.uptime() - 5);
  expect(began).toBeLessThanOrEqual(now + 1);
  expect(createProcInfo('freebsd').startTime(process.pid)).toBe(began);
  expect(createProcInfo('freebsd').startTime(2 ** 22 + 1)).toBeNull();
  expect(createProcInfo('win32').startTime(process.pid)).toBeNull();
});

it.skipIf(win32)(
  'L01 §5.11: spawn returns with its owning step recorded and a private POSIX group',
  async () => {
    const link = { runId: t.ids.next('run'), stepId: t.ids.next('stp') };
    const child = await spawnTool('sleep', ['30'], link);
    try {
      const live = t.db.conn
        .prepare('select pid, pgid, owner, run_id, step_id, ended_at from processes where id = ?')
        .get(child.processId);
      expect(live).toEqual({
        pid: child.pid,
        pgid: child.pid,
        owner: 'tool',
        run_id: link.runId,
        step_id: link.stepId,
        ended_at: null,
      });
      const ps = await spawnTool('ps', ['-o', 'pgid=', '-p', String(child.pid)]);
      const reported = (await readAll(ps.stdout)).trim();
      expect((await ps.exited).exitCode).toBe(0);
      expect(reported).toBe(String(child.pid));
    } finally {
      await child.stop(1_000);
      await child.exited;
    }
    const row = t.db.conn
      .prepare('select ended_at from processes where id = ?')
      .get(child.processId);
    expect(row).toEqual({ ended_at: expect.any(Number) });
  },
);

describe.skipIf(!darwin)('macOS process facts (m3-verify item 7, [macos-ci])', () => {
  it('L06 AC 19: the start time of a live child is its OS start, stable across reads', async () => {
    const before = Math.floor(realClock.now() / 1000);
    const child = await spawnTree();
    const info = createProcInfo('darwin');
    const first = info.startTime(child.pid);
    expect(first).not.toBeNull();
    expect(Math.abs((first ?? 0) - before)).toBeLessThanOrEqual(5);
    expect(info.startTime(child.pid)).toBe(first);
    const row = t.db.conn
      .prepare('SELECT proc_start_time, pgid FROM processes WHERE id = ?')
      .get(child.processId) as { proc_start_time: number | null; pgid: number | null };
    expect(row).toEqual({ proc_start_time: first, pgid: child.pid });
    const grandchild = Number(await firstLine(child.stdout));
    await child.stop(1_000);
    expect(await goneWithin(grandchild, 5_000)).toBe(true);
  }, 60_000);
});

describe.skipIf(!win32)('Windows tree kill (m3-verify item 7, [windows-ci])', () => {
  it('L08 AC 11: stop ends the whole tree with taskkill /T /F, grandchild included', async () => {
    const child = await spawnTree();
    const grandchild = Number(await firstLine(child.stdout));
    const info = createProcInfo('win32');
    expect(info.pidAlive(grandchild)).toBe(true);
    expect(info.startTime(child.pid)).toBeNull();
    const row = t.db.conn
      .prepare('SELECT proc_start_time, pgid FROM processes WHERE id = ?')
      .get(child.processId) as { proc_start_time: number | null; pgid: number | null };
    expect(row).toEqual({ proc_start_time: null, pgid: null });
    await child.stop(1_000);
    await child.exited;
    expect(await goneWithin(grandchild, 10_000)).toBe(true);
  }, 60_000);

  it('kill(signal) ends the tree at once', async () => {
    const child = await spawnTree();
    const grandchild = Number(await firstLine(child.stdout));
    child.kill('SIGKILL');
    await child.exited;
    expect(await goneWithin(grandchild, 10_000)).toBe(true);
  }, 60_000);
});
