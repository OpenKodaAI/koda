import { existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { buffer, text } from 'node:stream/consumers';
import { join } from 'node:path';
import { spawn as spawnPty } from 'node-pty';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { HostDriver } from '../ports';
import { everyByte, liveSuite } from '../../../../test/fixtures/posix-driver';
import { gone } from '../../../../test/fixtures/processes';
import { TERMINAL_SUPERVISOR } from './live-scripts';
import { fakeDriver } from './testing';

const onPosix = describe.skipIf(process.platform === 'win32');
const shells = ['/bin/sh', '/bin/bash'].filter((path) => existsSync(path));

let t: Awaited<ReturnType<typeof fakeDriver>>;
let driver: HostDriver;
const opened: (typeof t)[] = [];
async function host(options: Parameters<typeof fakeDriver>[0] = {}) {
  t = await fakeDriver(options);
  opened.push(t);
  driver = t.driver;
}
afterEach(async () => {
  for (const one of opened.splice(0)) await one.close();
});
const id = () => t.ids.next('prc');
const command = (script: string, env: Record<string, string> = {}) => ({
  argv: ['/bin/sh', '-c', script],
  cwd: t.host.home,
  env,
});

onPosix.each(shells)('what a command sees, with %s as the login shell', (shell) => {
  it('is the environment that it was given, and nothing else (L24b AC 8)', async () => {
    const env = {
      SECRET_OF_HOST: 'no',
      HOST_LEAK: 'x\ny=z',
      LC_ALL: 'C',
      'BASH_FUNC_ls%%': '() { :; }',
    };
    await host({ shell, env });
    const given = { TOKEN: "a'b\n$HOME `x`", base: 'mine', k: '1', n: '2', PATH: '/usr/bin:/bin' };
    const channel = await driver.run(command('env -0', given), { class: 'short' });
    const [out] = await Promise.all([text(channel.stdout), text(channel.stderr)]);
    const seen = new Map(
      out.split('\0').flatMap((line) => {
        const at = line.indexOf('=');
        return at === -1 ? [] : [[line.slice(0, at), line.slice(at + 1)] as const];
      }),
    );
    for (const [name, value] of Object.entries(given)) expect(seen.get(name)).toBe(value);
    expect(seen.get('LC_ALL')).toBe('C');
    const others = [...seen.keys()].filter((name) => !(name in given));
    // The shell that runs the test command writes the last three itself.
    expect(others.sort()).toEqual(
      expect.arrayContaining(['HOME', 'LC_ALL', 'LOGNAME', 'SHELL', 'USER']),
    );
    expect(
      others.filter((name) => !/^(HOME|LC_ALL|LOGNAME|SHELL|USER|PWD|SHLVL|_|k_.*)$/.test(name)),
    ).toEqual([]);
    expect(others.filter((name) => name.startsWith('k_'))).toEqual([]);
  });

  it('is its words as they are (L24b AC 7)', async () => {
    await host({ shell });
    const word = "a'; rm -rf /tmp/x; '\n$(id) \\ \"";
    const argv = ['printf', '%s|', word, '', '*'];
    const job = await driver.start(id(), { argv, cwd: t.host.home, env: {} }, {});
    const [out] = await Promise.all([text(job.stdout), text(job.stderr), job.ended]);
    expect(out).toBe(`${word}||*|`);
  });
});

onPosix('a command of Koda itself', () => {
  beforeEach(() => host());

  it('leaves no file, and ends with its channel', async () => {
    const channel = await driver.run(command('echo $$; sleep 300'), { class: 'short' });
    channel.stderr.resume();
    let out = '';
    channel.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    await expect.poll(() => out).toMatch(/^\d+\n$/);
    expect(readdirSync(join(t.host.home, '.koda/n', driver.namespace, 'run'))).toEqual([]);
    channel.close();
    await expect.poll(() => gone(Number(out)), { timeout: 5_000 }).toBe(true);
  });

  it('gives every byte of an input, and then its end', async () => {
    const input = Buffer.from(Array.from({ length: 200_000 }, (_, n) => (n * 7) % 256));
    const ran = await driver.run(command('cat; echo end >&2'), { class: 'short', input });
    const [out, err, end] = await Promise.all([buffer(ran.stdout), text(ran.stderr), ran.exited]);
    expect(out.equals(input)).toBe(true);
    expect([err, end.code]).toEqual(['end\n', 0]);
    // It is not told of an input that it does not read.
    const deaf = await driver.run(command('exit 4'), { class: 'short', input });
    deaf.stdout.resume();
    deaf.stderr.resume();
    await expect(deaf.exited).resolves.toMatchObject({ code: 4 });
    expect(readdirSync(join(t.host.home, '.koda/n', driver.namespace, 'run'))).toEqual([]);
  });

  it('ends with its channel after it has read its input', async () => {
    const input = Buffer.from('hello');
    const channel = await driver.run(command('cat; echo; echo $$; sleep 300'), {
      class: 'short',
      input,
    });
    channel.stderr.resume();
    let out = '';
    channel.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    await expect.poll(() => out).toMatch(/^hello\n\d+\n$/);
    channel.close();
    await expect.poll(() => gone(Number(out.split('\n')[1])), { timeout: 5_000 }).toBe(true);
  });
});

onPosix('a program that lives with the link, under the shell (L24b §5.6)', () => {
  liveSuite(() => Promise.resolve(undefined));
});

// Theirs edit the line of a terminal themselves, and one of them keeps a history of it.
onPosix.each(['/bin/bash', '/bin/busybox'].filter((path) => existsSync(path)))(
  'a host whose `sh` is %s',
  (program) => {
    it('R5354: gives a program of a terminal every byte, and keeps nothing of it', async () => {
      await host();
      const { home } = t.host;
      const [sh, shell] = [join(home, 'sh'), join(home, 'login')];
      symlinkSync(program, sh);
      const command = `#!/bin/sh\nexec /bin/sh -c "$(printf %s "$2" | sed 's#/bin/sh#${sh}#g')"\n`;
      writeFileSync(shell, command, { mode: 0o755 });
      await host({ shell, home });
      await everyByte(t);
      expect(readdirSync(home).filter((name) => name.includes('history'))).toEqual([]);
    });
  },
);

onPosix('a login that prints', () => {
  it('has none of its words in an answer', async () => {
    await host();
    const shell = join(t.host.home, 'login');
    writeFileSync(
      shell,
      '#!/bin/sh\necho welcome; echo koda-; echo motd >&2\nexec /bin/sh "$@"\n',
      {
        mode: 0o755,
      },
    );
    await host({ shell });
    const job = await driver.start(id(), command('echo out; echo err >&2'), {});
    const [out, err] = await Promise.all([text(job.stdout), text(job.stderr), job.ended]);
    expect([out, err]).toEqual(['out\n', 'err\n']);
  });
});

onPosix('a terminal of a system without `/proc`', () => {
  /** A program that ignores every request, under its supervisor and in a terminal of its own. */
  async function deaf(name: string, first = '', change = (script: string) => script) {
    const [stamp, identity] = [join(t.host.home, name), join(t.host.home, `${name}.pid`)];
    writeFileSync(stamp, '');
    // As on macOS, which only knows by its terminal what belongs together.
    const supervisor = change(TERMINAL_SUPERVISOR.replaceAll('/proc/', '/none/'));
    const program = `trap '' HUP TERM INT; echo $$; ${first} while :; do sleep 1; done`;
    const terminal = spawnPty(
      '/bin/sh',
      ['-c', supervisor, 'koda', stamp, identity, '/bin/sh', '-c', program],
      { cwd: t.host.home, env: { PATH: '/usr/bin:/bin' } },
    );
    onTestFinished(() => terminal.kill('SIGKILL'));
    let out = '';
    terminal.onData((text) => (out += text));
    await expect.poll(() => out, { timeout: 10_000 }).toMatch(/^\d+\r\n/);
    const pid = Number.parseInt(out);
    onTestFinished(() => void (gone(pid) || process.kill(pid, 'SIGKILL')));
    return { stamp, terminal, pid };
  }

  it('R5243: ends a program that ignores every request, also when its terminal is gone', async () => {
    await host();
    const { stamp, terminal, pid } = await deaf('stamp');
    // The connection ends, and with it the login that had the terminal.
    terminal.kill('SIGKILL');
    rmSync(stamp);
    // It is asked for two seconds before it is ended, and each look at the table costs macOS more.
    await expect.poll(() => gone(pid), { timeout: 45_000, interval: 200 }).toBe(true);
  }, 90_000);

  it('R5243: ends it also when the terminal goes before its watchdog knows who it is itself', async () => {
    await host();
    const asks = `sh -c 'echo "$PPID"'`;
    expect(TERMINAL_SUPERVISOR).toContain(asks);
    const { stamp, terminal, pid } = await deaf('stamp', '', (script) =>
      script.replace(asks, `sh -c 'sleep 1; echo "$PPID"'`),
    );
    terminal.kill('SIGKILL');
    rmSync(stamp);
    await expect.poll(() => gone(pid), { timeout: 45_000, interval: 200 }).toBe(true);
  }, 90_000);

  it('R5243: leaves the terminal alone that got the name of one that is gone', async () => {
    await host();
    // It lets go of its terminal, so that the name is free once its login is over.
    const first = await deaf('first', 'exec < /dev/null > /dev/null 2>&1;');
    const over = new Promise((resolve) => void first.terminal.onExit(resolve));
    first.terminal.kill('SIGKILL');
    rmSync(first.stamp);
    await over;
    const second = await deaf('second');
    await expect.poll(() => gone(first.pid), { timeout: 45_000, interval: 200 }).toBe(true);
    expect(gone(second.pid)).toBe(false);
  }, 90_000);
});
