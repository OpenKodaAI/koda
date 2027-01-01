import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeDisclaim } from '../../../test/fixtures/fake-disclaim';
import { migratedTestDb } from '../db/testing';
import { realClock } from '../kernel';
import { disclaimed } from './disclaim';
import { createProcesses } from './index';
import { forkPtyHost } from './pty-fork';
import { fakeEnvPolicy, readAll } from './testing';

/** A child of a Mac host answers for itself (L23 §5.11). The real program: `test/helpers`. */

describe.skipIf(process.platform === 'win32')('koda-disclaim before each child', () => {
  function setUp() {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const disclaim = fakeDisclaim(t.dir);
    const { spawner } = createProcesses({
      ...{ db: t.db, clock: realClock, ids: t.ids, logger: t.logger, bootId: 'a' },
      ...{ envPolicy: fakeEnvPolicy(), disclaim: disclaim.program },
    });
    const run = async (command: string, args: string[], env: Record<string, string> = {}) => {
      const child = await spawner.spawn({
        ...{ owner: 'tool', runId: null, stepId: null, sandboxed: false, command, args },
        ...{ cwd: t.dir, env: { PATH: '/usr/bin:/bin', ...env } },
      });
      const out = await readAll(child.stdout);
      return { out, pid: child.pid, ...(await child.exited) };
    };
    return { t, disclaim, run };
  }

  it('L23 AC 32: starts every child through it, as the same process with the same end', async () => {
    const { disclaim, run } = setUp();
    const { out, pid, exitCode } = await run('/bin/sh', ['-c', 'echo $$ "$1"; exit 7', '-', 'a b']);
    expect(out).toBe(`${pid} a b\n`);
    expect(exitCode).toBe(7);
    // A name without a folder is looked up for it, in the environment of the child.
    expect((await run('sh', ['-c', 'echo hello'])).out).toBe('hello\n');
    expect(disclaim.started()).toEqual([
      expect.stringMatching(/^\/bin\/sh -c echo/),
      expect.stringMatching(/^(\/usr)?\/bin\/sh -c echo hello$/),
    ]);
  });

  it('a program that is not there fails like without it', async () => {
    const { t, disclaim, run } = setUp();
    const none = { code: 'tool.unavailable' };
    await expect(run('koda-none', [])).rejects.toMatchObject(none);
    await expect(run(join(t.dir, 'none'), [])).rejects.toMatchObject(none);
    // A folder and a text file are no program either.
    mkdirSync(join(t.dir, 'folder'));
    writeFileSync(join(t.dir, 'text'), 'text');
    for (const name of ['folder', 'text'])
      await expect(run(join(t.dir, name), [])).rejects.toMatchObject(none);
    expect(disclaim.started()).toEqual([]);
  });

  it('starts nothing in its own way elsewhere', () => {
    const launch = { command: 'git', args: ['status'], env: {} };
    expect(disclaimed(undefined, launch)).toEqual({ command: 'git', args: ['status'] });
  });

  it('L23 AC 32: the host of the terminals is behind it too, with its channel', async () => {
    const { t, disclaim } = setUp();
    const entry = join(t.dir, 'entry.cjs');
    writeFileSync(entry, "process.on('message', ({ data }) => process.send({ got: data }));");
    const port = forkPtyHost({}, entry, disclaim.program);
    const got = new Promise((done) => port.on('message', done));
    port.postMessage('hello');
    expect(await got).toEqual({ got: 'hello' });
    const closed = new Promise<void>((done) => port.on('close', () => done()));
    port.close();
    await closed;
    expect(disclaim.started()).toEqual([`${process.execPath} ${entry}`]);
    expect(readFileSync(entry, 'utf8')).toContain('got');
  });
});
