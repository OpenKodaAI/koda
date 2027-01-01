import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { realClock } from '../../src/core/kernel';
import { POSIX_STREAM_SUPERVISOR, superviseRuntime } from '../../src/core/workspace';
import type { HostChannel, HostDriver, HostTerminal } from '../../src/core/hosts/ports';
import type { PosixDriverDeps } from '../../src/core/hosts/posix/driver';
import { fakeDriver } from '../../src/core/hosts/posix/testing';
import { gone } from './processes';

const never = new AbortController().signal;
const asRuntime = (channel: HostChannel) => ({
  ...channel,
  exited: channel.exited.then(({ code, signal }) => ({ exitCode: code, signal })),
});

const screen = (terminal: HostTerminal) => {
  let seen = '';
  terminal.stdout.on('data', (chunk: Buffer) => (seen += chunk.toString()));
  terminal.stderr.resume();
  return () => seen;
};
const pty = { cols: 80, rows: 24, term: 'xterm-256color' };

/** Enter, tab, interrupt, quit, suspend, end, stop, start, and the key that takes the next one as it is. */
export const ODD = 'a\r\t\t\x03\x1c\x1a\x04\x13\x11\x16\x0fb';

/** A program of a terminal gets what it was given, and finds the terminal as usual (R5315). */
export async function everyByte({ driver, ids, host }: Awaited<ReturnType<typeof fakeDriver>>) {
  const script = 'printf %s "$X$1" | od -An -v -tx1 | tr -d " \\n"; echo; stty -a; echo end';
  const terminal = await driver.terminal(
    ids.next('prc'),
    { argv: ['/bin/sh', '-c', script, 'x', ODD], cwd: host.home, env: { X: ODD } },
    { ...pty, cols: 200 },
  );
  const seen = screen(terminal);
  await expect.poll(seen).toContain('end\r\n');
  const [bytes = '', ...rules] = seen().split('\r\n');
  expect(bytes).toBe(Buffer.from(ODD + ODD).toString('hex'));
  for (const rule of ['echo', 'icanon', 'icrnl', 'isig', 'iexten', 'ixon'])
    expect(rules.join(' ')).toMatch(new RegExp(`(?:^| )${rule}[ ;]`));
}

/** What both supervisors of a POSIX host do (L24b §5.6): the helper, and the shell without it. */
export function liveSuite(helper: PosixDriverDeps['helper']): void {
  let t: Awaited<ReturnType<typeof fakeDriver>>;
  let driver: HostDriver;
  beforeEach(async () => {
    t = await fakeDriver({ streamSupervisor: POSIX_STREAM_SUPERVISOR, helper });
    driver = t.driver;
  });
  afterEach(() => t.close());
  const id = () => t.ids.next('prc');
  const command = (script: string) => ({
    argv: ['/bin/sh', '-c', script],
    cwd: t.host.home,
    env: {},
  });

  it('talks over its pipes and gives its exit code', async () => {
    const channel = await driver.pipes(
      id(),
      command('read a; echo "<$a>"; echo no >&2; cat; exit 4'),
    );
    const proc = await superviseRuntime(asRuntime(channel), realClock, never);
    proc.write(Buffer.from('hello\nrest'));
    proc.endInput();
    let out = '';
    for await (const chunk of proc.output) out += Buffer.from(chunk).toString();
    expect(out).toBe('<hello>\nrest');
    await expect(proc.exited).resolves.toEqual({ exitCode: 4, signal: null });
    expect(readdirSync(join(t.host.home, '.koda/n', driver.namespace, 'run'))).toEqual([]);
  });

  it('ends when the link is lost', async () => {
    const channel = await driver.pipes(id(), command('echo $$; sleep 300 & wait'));
    const proc = await superviseRuntime(asRuntime(channel), realClock, never);
    proc.exited.catch(() => undefined);
    const first = await proc.output[Symbol.asyncIterator]().next();
    const pid = Number(Buffer.from(first.value as Uint8Array).toString());
    expect(gone(pid)).toBe(false);
    t.host.link.cut();
    await expect.poll(() => gone(pid), { timeout: 15_000, interval: 200 }).toBe(true);
  }, 20_000);

  it('owns a terminal of the size that was asked for', async () => {
    const script =
      'stty size; stty -a | grep -q " icanon" && stty -a | grep -q " echo " && echo as usual; read a; echo "<$a>"; exit 3';
    const terminal = await driver.terminal(id(), command(script), pty);
    const seen = screen(terminal);
    await expect.poll(seen).toContain('as usual\r\n');
    expect(seen()).toMatch(/^24 80\r\n/);
    terminal.stdin.write('hi\n');
    await expect(terminal.exited).resolves.toMatchObject({ code: 3 });
    expect(seen()).toBe('24 80\r\nas usual\r\nhi\r\n<hi>\r\n');
  });

  it('R5315: gives a program of a terminal every byte of its arguments and variables', () =>
    everyByte(t));

  it('ends a terminal and its background jobs when nobody touches the file', async () => {
    const shell = { argv: ['/bin/bash', '--norc', '-i'], cwd: t.host.home, env: {} };
    // Another run of this test may be at work on the same computer.
    const jobs = (name: string) =>
      execFileSync('ps', ['-eo', 'pid=,args='])
        .toString()
        .split('\n')
        .filter((line) => line.endsWith(`sleep ${process.pid}${name}`)).length;
    const open = async (name: string) => {
      const terminal = await driver.terminal(id(), shell, pty);
      // The supervisor is a `sh`, and one that is a bash gives no `PS1` on.
      await expect.poll(screen(terminal)).toMatch(/[$#] $/);
      terminal.stdin.write(`sleep ${process.pid}${name} & sleep ${process.pid}${name}\n`);
      await expect.poll(() => jobs(name)).toBe(2);
      return terminal;
    };
    const kept = await open('01');
    await open('02');
    await vi.waitFor(
      async () => {
        await kept.touch();
        expect(jobs('02')).toBe(0);
      },
      { timeout: 20_000, interval: 1_000 },
    );
    expect(jobs('01')).toBe(2);
    kept.stdin.end();
    kept.close();
    await expect.poll(() => jobs('01'), { timeout: 20_000, interval: 200 }).toBe(0);
  }, 45_000);

  it('ends a terminal whose program ignores every request', async () => {
    const deaf = "trap '' HUP TERM INT; echo $$; while :; do sleep 1; done";
    const open = async () => {
      const terminal = await driver.terminal(id(), command(deaf), pty);
      const seen = screen(terminal);
      await expect.poll(seen).toMatch(/^\d+\r\n/);
      return { terminal, pid: Number.parseInt(seen()) };
    };
    const [closed, stopped] = [await open(), await open()];
    closed.terminal.exited.catch(() => undefined);
    closed.terminal.close();
    // The next connection knows only the program that leads the terminal.
    expect(await driver.stop(stopped.terminal.identity, 200)).toBe(true);
    const ended = () => [closed, stopped].map(({ pid }) => gone(pid));
    await expect.poll(ended, { timeout: 8_000, interval: 200 }).toEqual([true, true]);
  }, 20_000);
}
