import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import { fakeDriver } from '../../hosts/posix/testing';
import { POSIX_STREAM_SUPERVISOR } from '../streaming/posix';
import type { HostAround, HostProcessEnv } from './process-env';
import { hostWorkspace } from './testing';

/** What goes around a command of a host, from its start to the answer of its call (L09 §5.10). */
describe.skipIf(process.platform === 'win32')('around a command of a host', () => {
  let host: Awaited<ReturnType<typeof fakeDriver>>;
  let f: ReturnType<typeof hostWorkspace>;
  let cwd: string;
  const log: string[] = [];
  beforeEach(async () => {
    log.length = 0;
    host = await fakeDriver({ streamSupervisor: POSIX_STREAM_SUPERVISOR });
    cwd = realpathSync(host.host.home);
    f = hostWorkspace(host.driver, () => 'ok', { next: () => Promise.resolve(host.driver) });
  });
  afterEach(() => host.close());

  const opts = (more: object = {}) => ({
    ...{ cwd, env: {}, timeoutMs: 0, signal: new AbortController().signal, sandboxed: true },
    ...more,
  });
  const put = (more: Partial<HostAround> = {}) => {
    const around: NonNullable<HostProcessEnv['around']> = ({ command }) =>
      Promise.resolve({
        command: { ...command, argv: ['/usr/bin/env', 'AROUND=yes', ...command.argv] },
        egress: null,
        again: () => Promise.resolve(),
        after: (driver, code) => {
          log.push(`after ${driver ? 'there' : 'here'} ${code}`);
          return Promise.resolve();
        },
        ...more,
      });
    f.processes.around = around;
  };
  const shell = (script: string, more: object = {}) =>
    f.ws.exec('/bin/sh', ['-c', script], opts(more));

  it('L09 AC 48: a command that has to be confined does not start when nothing can do that', async () => {
    await expect(shell('touch ran')).rejects.toMatchObject({
      code: 'guardrail.denied',
      messageRef: { params: { reason: 'sandbox_unavailable' } },
    });
    f.processes.around = () => Promise.resolve(null);
    await expect(shell('touch ran')).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(existsSync(join(cwd, 'ran'))).toBe(false);
    expect(f.rows.size).toBe(0);
  });

  it('is looked at before the call hears how the command ended', async () => {
    let looking = false;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    put({
      after: async (driver, code) => {
        looking = true;
        if (driver) await held;
        log.push(`after ${driver ? 'there' : 'here'} ${code}`);
      },
    });
    const handle = await shell('echo $AROUND; exit 4');
    const output = text(Readable.from(handle.output)).then((said) => log.push(said.trim()));
    void handle.exited.then(() => log.push('ended'));
    await expect.poll(() => looking).toBe(true);
    expect(log).toEqual([]);
    release();
    expect(await handle.exited).toEqual({ exitCode: 4, signal: null });
    await output;
    // The last call puts away what this computer holds, whatever happened to the host.
    expect(log.slice(0, 2)).toEqual(['after there 4', 'after here null']);
    expect(log.slice(2).sort()).toEqual(['ended', 'yes']);
    expect([...f.rows.values()]).toMatchObject([{ state: 4 }]);
  });

  it('L24b AC 11: is looked at again when the host goes away meanwhile', async () => {
    let tries = 0;
    put({
      after: (driver, code) => {
        if (driver && (tries += 1) === 1) return Promise.reject(new KodaError('host.offline'));
        log.push(`after ${driver ? 'there' : 'here'} ${code}`);
        return Promise.resolve();
      },
    });
    const handle = await shell('exit 0');
    expect(await handle.exited).toEqual({ exitCode: 0, signal: null });
    expect(tries).toBe(2);
    expect(log).toEqual(['after there 0', 'after here null']);
  });

  it('L09 AC 48: what it says about the command is the answer of the call', async () => {
    const denied = new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
    put({ after: (driver) => (driver ? Promise.reject(denied) : Promise.resolve()) });
    await expect(shell('exit 125').then((handle) => handle.exited)).rejects.toBe(denied);
    expect([...f.rows.values()]).toMatchObject([{ state: 125 }]);
    expect(readdirSync(host.driver.scratch)).toEqual([]);
  });

  it('is put away when the command does not start', async () => {
    put();
    await expect(shell('exit 0', { cwd: join(cwd, 'missing') })).rejects.toMatchObject({
      code: 'tool.unavailable',
    });
    expect(log).toEqual(['after there null']);
    expect(readdirSync(host.driver.scratch)).toEqual([]);
  });

  it('goes around a terminal and around pipes too', async () => {
    put();
    const pipes = await f.ws.spawn(
      ['/bin/sh', '-c', 'echo $AROUND'],
      opts({ streaming: true, stdin: 'pipe', owner: 'mcp' }),
    );
    expect(await text(Readable.from(pipes.output))).toBe('yes\n');
    expect(await pipes.exited).toEqual({ exitCode: 0, signal: null });
    expect(log).toEqual(['after there 0']);
  });
});
