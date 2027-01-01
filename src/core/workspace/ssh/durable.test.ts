import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gone } from '../../../../test/fixtures/processes';
import { KodaError } from '../../kernel';
import type { HostDriver } from '../../hosts';
import { fakeDriver } from '../../hosts/posix/testing';
import { hostWorkspace } from './testing';

const offline = () => new KodaError('host.offline');

/** The link goes before the host said that a command began (L24b §4.2, `unknown`). */
describe.skipIf(process.platform === 'win32')('a command whose first word is lost', () => {
  let host: Awaited<ReturnType<typeof fakeDriver>>;
  let cwd: string;
  beforeEach(async () => {
    host = await fakeDriver();
    cwd = realpathSync(host.host.home);
  });
  afterEach(() => host.close());

  /** The command begins on the host, and its answer never comes. */
  const unheard = (): HostDriver => ({
    ...host.driver,
    async start(...given) {
      (await host.driver.start(...given)).leave();
      throw offline();
    },
  });
  const connect = (
    first: HostDriver,
    next: (signal: AbortSignal) => Promise<HostDriver> = () => Promise.resolve(host.driver),
  ) => hostWorkspace(first, () => 'ok', { next: (_, signal) => next(signal) });
  const shell = (f: ReturnType<typeof connect>, script: string, more: object = {}) =>
    f.ws.exec('/bin/sh', ['-c', script], {
      ...{ cwd, env: {}, timeoutMs: 0, signal: new AbortController().signal },
      ...more,
    });
  const said = (output: AsyncIterable<unknown>) => text(Readable.from(output));

  it('L24b AC 11: ended meanwhile, so its output and its code are collected', async () => {
    const ends = () => readdirSync(host.driver.scratch).filter((name) => name.endsWith('.status'));
    const f = connect(unheard(), async () => {
      await expect.poll(ends).toHaveLength(1);
      return host.driver;
    });
    const handle = await shell(f, 'echo said; exit 3');
    expect(await said(handle.output)).toBe('said\n');
    expect(await handle.exited).toEqual({ exitCode: 3, signal: null });
    expect(readdirSync(host.driver.scratch)).toEqual([]);
  });

  it('L24b AC 11: still goes on, so it is ended before its call is settled', async () => {
    const f = connect(unheard());
    const handle = await shell(f, 'echo $$ > pid; echo so far; exec sleep 60');
    expect(await said(handle.output)).toBe('so far\n');
    await expect(handle.exited).rejects.toMatchObject({ code: 'tool.terminated' });
    expect(gone(Number(readFileSync(join(cwd, 'pid'), 'utf8')))).toBe(true);
    expect(f.audited).toMatchObject([{ exitCode: 143 }]);
    expect(readdirSync(host.driver.scratch)).toEqual([]);
  });

  it('is a job of the background, so it goes on and is read again', async () => {
    const f = connect(unheard());
    const handle = await shell(f, 'sleep 0.5; echo later; exit 2', { background: true });
    expect(await said(handle.output)).toBe('later\n');
    expect(await handle.exited).toEqual({ exitCode: 2, signal: null });
    expect([...f.rows.values()]).toMatchObject([{ state: 2 }]);
  });

  it('never came to the host, and nobody can say so for sure', async () => {
    const f = connect({ ...host.driver, start: () => Promise.reject(offline()) });
    await expect(shell(f, 'touch ran')).rejects.toMatchObject({ code: 'tool.terminated' });
    expect(readdirSync(cwd)).not.toContain('ran');
    expect(f.rows.size).toBe(0);
    expect(f.audited).toMatchObject([{ exitCode: null }]);
  });

  it('is not waited for any more by a caller that leaves', async () => {
    const caller = new AbortController();
    const f = connect(
      unheard(),
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new KodaError('rpc.cancelled')));
          caller.abort();
        }),
    );
    await expect(shell(f, 'exit 0', { signal: caller.signal })).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    expect(f.rows.size).toBe(0);
  });

  it('L24b AC 11: is prepared again when the link goes before the command is sent', async () => {
    const f = connect(host.driver);
    let tries = 0;
    f.processes.around = ({ command }) => {
      if ((tries += 1) === 1) return Promise.reject(offline());
      const nothing = () => Promise.resolve();
      return Promise.resolve({ command, egress: null, again: nothing, after: nothing });
    };
    const handle = await shell(f, 'echo once >> ran; exit 0');
    expect(await handle.exited).toEqual({ exitCode: 0, signal: null });
    expect(tries).toBe(2);
    expect(readFileSync(join(cwd, 'ran'), 'utf8')).toBe('once\n');
  });
});
