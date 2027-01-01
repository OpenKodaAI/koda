import { writeFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../src/core/db/testing';
import { realClock } from '../../src/core/kernel';
import { batchArguments, createProcesses } from '../../src/core/processes';
import { fakeEnvPolicy, firstLine, readAll } from '../../src/core/processes/testing';
import { program, run, windows } from './program';
import { folder } from './winsup';

/** The children of the Core on Windows (L01 §5.11, R4562). Only the real system has `taskkill`. */
const native = process.platform === 'win32';
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const gone = (pid: number) =>
  vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 15_000, interval: 50 });

/** Starts another program, says its number and ends. */
const LEAVES = [
  "const { spawn } = require('node:child_process');",
  "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });",
  'c.unref();',
  "process.stdout.write(c.pid + '\\n');",
].join('\n');
const STAYS = LEAVES + '\nsetInterval(() => {}, 1000);';

describe.skipIf(!windows)('koda-winsup own', { timeout: 60_000 }, () => {
  it('refuses a request without an owner or a program', async () => {
    expect((await run('koda-winsup', ['own', 'x', 'cmd.exe'], '')).code).toBe(2);
    expect((await run('koda-winsup', ['own', '1'], '')).code).toBe(2);
    // Nobody has this number, so nothing would end the program.
    const lost = await run(
      'koda-winsup',
      ['own', '4294967292', 'C:\\windows\\system32\\cmd.exe'],
      '',
    );
    expect(lost).toMatchObject({ code: 127, out: '' });
    expect(lost.err).toContain('did not start');
  });
});

describe.skipIf(!native)('L01 AC 18: a child of the Core on Windows', { timeout: 60_000 }, () => {
  function setUp({ helper = true } = {}) {
    const winsup = helper ? program('koda-winsup') : undefined;
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const names = ['PATH', 'SystemRoot'];
    const { spawner } = createProcesses({
      ...{ db: t.db, clock: realClock, ids: t.ids, logger: t.logger, bootId: 'a', winsup },
      envPolicy: fakeEnvPolicy(names),
    });
    const env = { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' };
    const spawn = (command: string, args: readonly string[], more: Record<string, string> = {}) =>
      spawner.spawn({
        ...{ owner: 'mcp', runId: null, stepId: null, sandboxed: false, command, args },
        ...{ cwd: t.dir, env: { ...env, ...more } },
      });
    const jobOf = (id: string) =>
      t.db.conn.prepare('SELECT win_job FROM processes WHERE id = ?').pluck().get(id);
    return { spawn, jobOf };
  }

  it('is in its Job Object and has its row before the call returns', async () => {
    const { spawn, jobOf } = setUp();
    const child = await spawn(process.execPath, ['-e', STAYS]);
    expect(jobOf(child.processId)).toBe(`pid:${child.pid}`);
    const grandchild = Number(await firstLine(child.stdout));
    expect(alive(grandchild)).toBe(true);
    // Only the process that holds the job ends here, and the system takes the rest.
    process.kill(child.pid);
    await child.exited;
    await gone(grandchild);
  });

  it('keeps its arguments, its input, its output and its code', async () => {
    const { spawn } = setUp();
    const args = ['', 'a b', 'c"d', 'e\\', 'f\\\\"g h\\', '%PATH%', '^&|<>', 'ção', '*', "'"];
    const show =
      "process.stdin.on('data', (d) => process.stdout.write(JSON.stringify([d + '', ...process.argv.slice(1)]))).on('end', () => process.exit(300))";
    const child = await spawn(process.execPath, ['-e', show, '--', ...args]);
    child.stdin?.end('in');
    expect(JSON.parse(await readAll(child.stdout))).toEqual(['in', ...args]);
    expect((await child.exited).exitCode).toBe(300);
  });

  it('runs a batch file with the line of the Core', async () => {
    const { spawn } = setUp();
    const dir = folder('with space');
    writeFileSync(dir.inside('show it.cmd'), '@echo off\r\necho [%1]\r\n');
    const args = batchArguments(dir.there('show it.cmd'), ['x^y !z! & echo broken']) ?? [];
    const shell = `${process.env.SystemRoot}\\System32\\cmd.exe`;
    const child = await spawn(shell, args);
    expect((await readAll(child.stdout)).trim()).toBe('["x^y !z! & echo broken"]');
    await child.exited;
  });

  it('ends with the Core, also what a finished command left behind', async () => {
    // This one stands for the Core: it starts both commands and tells their numbers.
    const owner = [
      "const { spawn } = require('node:child_process');",
      'const [helper, ...scripts] = process.argv.slice(1);',
      'for (const script of scripts)',
      "  spawn(helper, ['own', String(process.pid), process.execPath, '-e', script],",
      "    { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })",
      "    .on('exit', (code) => console.log('ended ' + code));",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const { spawn } = setUp({ helper: false });
    const core = await spawn(process.execPath, [
      ...['-e', owner, '--', program('koda-winsup'), STAYS, LEAVES],
    ]);
    let said = '';
    core.stdout?.on('data', (part: Buffer) => (said += part.toString()));
    await vi.waitFor(() => expect(said).toContain('ended 0'), { timeout: 15_000 });
    const pids = said.split('\n').filter((line) => /^\d+$/.test(line));
    expect(pids).toHaveLength(2);
    for (const pid of pids) expect(alive(Number(pid))).toBe(true);
    process.kill(core.pid);
    await core.exited;
    for (const pid of pids) await gone(Number(pid));
  });

  it('without the helper it has no job, and the row says so', async () => {
    const { spawn, jobOf } = setUp({ helper: false });
    const child = await spawn(process.execPath, ['-e', STAYS]);
    expect(jobOf(child.processId)).toBeNull();
    const grandchild = Number(await firstLine(child.stdout));
    await child.stop();
    await child.exited;
    // It works in the folder of this test, which cannot go before it.
    await gone(grandchild);
  });
});
