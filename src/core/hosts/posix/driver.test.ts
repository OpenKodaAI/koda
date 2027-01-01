import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { buffer, text } from 'node:stream/consumers';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import type { HostDriver, HostFollow } from '../ports';
import { gone } from '../../../../test/fixtures/processes';
import { fakeDriver } from './testing';

const onPosix = describe.skipIf(process.platform === 'win32');
type Host = Awaited<ReturnType<typeof fakeDriver>>;

let t: Host;
let driver: HostDriver;
beforeEach(async () => {
  t = await fakeDriver();
  driver = t.driver;
});
afterEach(() => t.close());

const id = () => t.ids.next('prc');
const sh = (script: string, more: { cwd?: string; env?: Record<string, string> } = {}) => ({
  argv: ['/bin/sh', '-c', script],
  cwd: more.cwd ?? t.host.home,
  env: more.env ?? {},
});
async function all(job: HostFollow) {
  const [stdout, stderr, end] = await Promise.all([text(job.stdout), text(job.stderr), job.ended]);
  return { stdout, stderr, ...end };
}
const run = () => join(t.host.home, '.koda/n', driver.namespace, 'run');

onPosix('a job on a host', () => {
  it('gives both outputs and the exit code, and leads a group of its own', async () => {
    const job = await driver.start(
      id(),
      sh('echo out; echo err >&2; ps -o pgid= -p $$; exit 7'),
      {},
    );
    const end = await all(job);
    expect(end).toMatchObject({ stderr: 'err\n', code: 7, full: false });
    expect(end.stdout.split('\n')[0]).toBe('out');
    expect(Number(end.stdout.split('\n')[1])).toBe(job.identity.pgid);
  });

  it('reads its input, and nothing without one', async () => {
    const input = Buffer.from('one\ntwo');
    const job = await driver.start(id(), sh('cat'), { input });
    expect((await all(job)).stdout).toBe('one\ntwo');
    expect((await all(await driver.start(id(), sh('cat; echo end'), {}))).stdout).toBe('end\n');
  });

  it('carries every byte', async () => {
    const bytes = Buffer.from(Array.from({ length: 200_000 }, (_, n) => (n * 7) % 256));
    const job = await driver.start(id(), sh('cat'), { input: bytes });
    const [out] = await Promise.all([buffer(job.stdout), text(job.stderr)]);
    expect(out.equals(bytes)).toBe(true);
  });

  it('says that a folder or a program is not there', async () => {
    await expect(
      driver.start(id(), { ...sh('true'), cwd: '/not/there' }, {}),
    ).rejects.toMatchObject({ code: 'tool.unavailable' });
    await expect(
      driver.start(id(), { ...sh(''), argv: ['no-such-program'] }, {}),
    ).rejects.toMatchObject({ code: 'tool.unavailable' });
  });

  it('is stopped with all of its children', async () => {
    const job = await driver.start(id(), sh('sleep 300 & echo $!; wait'), {});
    const reader = all(job);
    await expect.poll(() => alive(job.identity.pgid)).toBe(true);
    await expect(driver.stop(job.identity, 2_000)).resolves.toBe(true);
    const end = await reader;
    expect(end.code).toBe(143);
    expect(alive(Number(end.stdout))).toBe(false);
    await expect(driver.stop(job.identity, 2_000)).resolves.toBe(false);
  });

  it('ends one that does not listen', async () => {
    const job = await driver.start(
      id(),
      sh("trap '' TERM; echo on; while :; do sleep 0.1; done"),
      {},
    );
    const reader = all(job);
    await expect(driver.stop(job.identity, 300)).resolves.toBe(true);
    expect((await reader).code).toBeNull();
    expect(alive(job.identity.pgid)).toBe(false);
  });

  it('goes on when nobody listens, and gives the rest later', async () => {
    const name = id();
    const job = await driver.start(name, sh('echo one; sleep 1; echo two; exit 3'), {});
    let first = '';
    job.stdout.on('data', (chunk: Buffer) => (first += chunk.toString()));
    job.stderr.resume();
    await expect.poll(() => first).toBe('one\n');
    job.leave();
    await expect(job.ended).rejects.toMatchObject({ code: 'host.offline' });
    const again = await driver.follow(name, { out: 4, err: 0 });
    if (!again) throw new Error('lost');
    expect(again.identity).toEqual(job.identity);
    expect(await all(again)).toMatchObject({ stdout: 'two\n', code: 3 });
    await driver.discard([name]);
    expect(readdirSync(run())).toEqual([]);
    await expect(driver.follow(name, { out: 0, err: 0 })).resolves.toBeUndefined();
  });

  it('is found by the next connection', async () => {
    const [done, runs, died] = [id(), id(), id()];
    await all(await driver.start(done, sh('true'), {}));
    const job = await driver.start(runs, sh("trap '' TERM; while :; do sleep 0.1; done"), {});
    writeFileSync(join(run(), `${died}.pid`), '999999 1\n');
    const next = await t.open();
    const state = new Map(next.found.map((one) => [one.id, one.state]));
    expect(state.get(done)).toBe('exited');
    expect(state.get(runs)).toBe('alive');
    expect(state.get(died)).toBe('lost');
    await driver.stop(job.identity, 100);
    expect((await driver.inspect([runs]))[0]?.state).toBe('lost');
  });

  it('L24b AC 12: another process with the same id is not the command, and nobody stops it', async () => {
    const [mine, other] = [id(), id()];
    const job = await driver.start(mine, sh('sleep 300'), {});
    const reader = all(job);
    const { pgid, startTime } = job.identity;
    const before = startTime - 1;
    writeFileSync(join(run(), `${other}.pid`), `${pgid} ${before}\n`);
    const next = await t.open();
    const states = await next.inspect([mine, other]);
    expect(states.map(({ state }) => state)).toEqual(['alive', 'lost']);
    await expect(next.stop({ ...job.identity, startTime: before }, 0)).resolves.toBe(false);
    expect(alive(pgid)).toBe(true);
    await expect(next.stop(job.identity, 0)).resolves.toBe(true);
    await reader;
  });

  it('keeps eight MiB of an output and lets the command end', { timeout: 60_000 }, async () => {
    const job = await driver.start(id(), sh('head -c 9000000 /dev/zero; echo done >&2'), {});
    const [out, err, end] = await Promise.all([buffer(job.stdout), text(job.stderr), job.ended]);
    expect({ err, end }).toMatchObject({ err: 'done\n', end: { code: 0, full: false } });
    expect(out.length).toBeGreaterThanOrEqual(8 * 1024 * 1024);
    expect(out.length).toBeLessThan(8 * 1024 * 1024 + 65_536);
  });
});

const alive = (pid: number) => !gone(pid);

onPosix('the folder of this desktop on a host', () => {
  it('is closed to everyone else, and loses what is too old', async () => {
    for (const folder of ['', 'run', 'trash'])
      expect(statSync(join(run(), '..', folder)).mode & 0o777).toBe(0o700);
    const trash = driver.trash;
    mkdirSync(join(trash, 'run_x', '1000-a'), { recursive: true });
    mkdirSync(join(trash, 'run_y', `${realClock.now()}-b`), { recursive: true });
    // What runs left in the common folder for temporary files.
    const temporary = ['OLD', 'NEW'].map((one) => `/tmp/koda-${t.ids.next('run')}${one}`);
    onTestFinished(() => {
      for (const path of temporary) rmSync(path, { recursive: true, force: true });
    });
    for (const path of temporary) mkdirSync(join(path, 'kept'), { recursive: true });
    const old = realClock.now() / 1000 - 9 * 86_400;
    utimesSync(temporary[0] ?? '', old, old);
    const next = await t.open();
    expect(readdirSync(next.trash)).toEqual(['run_y']);
    expect(existsSync(join(trash, 'run_y'))).toBe(true);
    expect(temporary.map((path) => existsSync(path))).toEqual([false, true]);
  });
});
