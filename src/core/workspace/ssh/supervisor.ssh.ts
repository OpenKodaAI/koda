import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { fakeBuilds, smallBundle } from '../../../../test/fixtures/folder-host';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type ContainerUser,
  type SshContainer,
} from '../../../../test/ssh-container';
import { migratedTestDb } from '../../db/testing';
import { createHostDrivers, createHostInstaller, openPosixDriver } from '../../hosts';
import { driverOn, linkTo } from '../../hosts/posix/testing';
import { createIdGenerator, realClock } from '../../kernel';
import { rootsGuard } from '../../workspace/guard';
import { POSIX_STREAM_SUPERVISOR } from '../../workspace/streaming/posix';
import { hostWorkspace } from '../../workspace/ssh/testing';

/**
 * The two supervisors of a POSIX host against OpenSSH and the tools of Debian 11 (L24b §5.6): the
 * helper, and the shell where the home folder runs no program.
 */

const never = new AbortController().signal;
const ids = createIdGenerator(realClock);
const HELPERS = join(import.meta.dirname, '../../../../out/helpers/linux-x64');
const built = existsSync(join(HELPERS, 'koda-hook'));
const pty = { cols: 80, rows: 24, term: 'xterm-256color' };
/** From the loss of the link until the last process is gone (L24b §5.6). */
const GONE = { timeout: 15_000, interval: 250 };

/** An MCP server over its pipes, with a program of its own next to it. */
const SERVER = `#!/bin/sh
sleep "$1" &
while read -r line; do
  id=\${line#*\\"id\\":}
  id=\${id%%[!0-9]*}
  case $line in
    *'"initialize"'*) result='{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}' ;;
    *'"tools/call"'*) result='{"content":[{"type":"text","text":"from the host"}]}' ;;
    *) continue ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\\n' "$id" "$result"
done
`;
/** A CLI that ignores its input, a request to end and the loss of its output. */
const CLI = `#!/bin/sh
trap '' TERM PIPE
sleep "$1" &
while :; do echo '{"type":"tick"}' 2> /dev/null; sleep 1; done
`;

describeSsh.each([
  { tier: 'hook', noexec: false },
  { tier: 'sh', noexec: true },
] as const)('The $tier supervisor over OpenSSH (L24b §5.6)', ({ tier, noexec }) => {
  let container: SshContainer;
  let serial = 1_000;
  beforeAll(async () => {
    const homes = ['dev', 'fish', 'csh'].map((user) => `/home/${user}`);
    container = await startSshContainer({
      image: await buildImage('host'),
      ...(noexec ? { noexec: homes } : {}),
    });
    for (const home of homes) {
      const user = home.slice('/home/'.length);
      // A disk of its own belongs to nobody yet, and the server takes no key from such a home.
      await container.run(['sh', '-c', 'chown "$1:$1" "$2" && chmod 700 "$2"', 'sh', user, home]);
    }
    for (const [name, text] of Object.entries({ server: SERVER, cli: CLI }))
      await container.run(['sh', '-c', `cat > /opt/${name} && chmod 755 /opt/${name}`], {
        input: text,
      });
  }, 600_000);
  afterAll(() => container?.close());

  const read = (name: string) => readFileSync(join(HELPERS, name));
  const installer = createHostInstaller({
    builds: fakeBuilds(smallBundle(), {
      helpers: built
        ? { kodaHook: read('koda-hook'), kodaNetbridge: read('koda-netbridge') }
        : { kodaHook: Buffer.from('not a program') },
    }),
    ids,
  });
  const deps = {
    ids,
    clock: realClock,
    streamSupervisor: POSIX_STREAM_SUPERVISOR,
    helper: installer.ensureHelper,
  };
  async function link(user: ContainerUser) {
    const { host, port } = container.link;
    const { privateKey } = container.key;
    const opened = await linkTo({ host, port, username: user, privateKey });
    onTestFinished(opened.end);
    return opened.link;
  }
  async function open(user: ContainerUser = 'dev') {
    onTestFinished(() => container.link.restore());
    const driver = await driverOn(await link(user), deps);
    const cwd = `/home/${user}`;
    const guard = rootsGuard({ readRoots: [], writeRoots: [cwd], denylist: [] });
    const { ws, rows } = hostWorkspace(driver, guard);
    const opts = { cwd, env: {}, timeoutMs: 0, signal: never };
    const piped = (argv: string[], owner: 'mcp' | 'runtime' = 'mcp') =>
      ws.spawn(argv, { ...opts, streaming: true, stdin: 'pipe', owner });
    const screen = async (argv: string[]) => {
      const handle = await ws.spawn(argv, { ...opts, pty, owner: 'terminal' });
      let seen = '';
      void (async () => {
        for await (const part of handle.output) seen += Buffer.from(part).toString();
      })().catch(() => undefined);
      handle.exited.catch(() => undefined);
      return { handle, seen: () => seen };
    };
    return { driver, rows, piped, screen, run: driver.scratch };
  }
  /** A number that the arguments of the programs of one test have and no other program has. */
  const next = () => String((serial += 1));
  /** The processes with this argument, as the computer itself sees them. */
  const running = async (tag: string) => {
    const { out } = await container.exec(['ps', '-eo', 'pid=,ppid=,pgid=,args=']);
    return out
      .split('\n')
      .filter((line) => line.trim().endsWith(` ${tag}`))
      .map((line) => {
        const [pid = '', parent = '', group = '', ...args] = line.trim().split(/\s+/);
        return { pid, parent, group, args: args.join(' ') };
      });
  };
  const count = async (tag: string) => (await running(tag)).length;

  async function asked(proc: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['piped']>>) {
    const output = proc.output[Symbol.asyncIterator]();
    let text = '';
    return async (message: { id: number; method: string }) => {
      proc.write(Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`));
      while (!text.includes('\n')) {
        const { value, done } = await output.next();
        if (done) throw new Error('the server ended');
        text += Buffer.from(value as Uint8Array).toString();
      }
      const [line = '', ...rest] = text.split('\n');
      text = rest.join('\n');
      return JSON.parse(line) as { id: number; result: Record<string, unknown> };
    };
  }

  const missing = tier === 'hook' && !built && !process.env['CI'];

  it.skipIf(missing)('L24b AC 79: is the one that this host can run', async () => {
    const { driver } = await open();
    expect(await driver.traits()).toEqual({ posix: { supervisor: tier } });
  });

  it.skipIf(missing)(
    'L24b AC 47: an MCP server answers over the pipes and ends with its link',
    async () => {
      const { piped, run } = await open();
      const tag = next();
      const proc = await piped(['/opt/server', tag]);
      proc.exited.catch(() => undefined);
      const ask = await asked(proc);
      expect(await ask({ id: 1, method: 'initialize' })).toMatchObject({
        id: 1,
        result: { serverInfo: { name: 'fixture' } },
      });
      expect(await ask({ id: 2, method: 'tools/call' })).toMatchObject({
        id: 2,
        result: { content: [{ text: 'from the host' }] },
      });
      const files = await container.run(['find', run, '-type', 'f']);
      expect(files).not.toMatch(/\.(in|out|err)$/m);
      expect(await count(tag)).toBeGreaterThanOrEqual(2);
      container.link.cut();
      await expect.poll(() => count(tag), GONE).toBe(0);
    },
    40_000,
  );

  it.skipIf(missing)(
    'L24b AC 79: a CLI and an MCP server end after a link that is lost in silence',
    async () => {
      const { piped } = await open();
      const [server, cli] = [next(), next()];
      for (const proc of [
        await piped(['/opt/server', server]),
        await piped(['/opt/cli', cli], 'runtime'),
      ])
        proc.exited.catch(() => undefined);
      await expect
        .poll(async () => Math.min(await count(server), await count(cli)))
        .toBeGreaterThanOrEqual(2);
      // The server of the host is not told either: it goes on with a connection that says nothing.
      container.link.freeze();
      await expect.poll(async () => (await count(server)) + (await count(cli)), GONE).toBe(0);
    },
    40_000,
  );

  it.skipIf(missing)(
    'L24b AC 47: what a killed supervisor leaves ends with the next connection',
    async () => {
      const { piped, rows } = await open();
      const tag = next();
      const proc = await piped(['/opt/cli', tag], 'runtime');
      proc.exited.catch(() => undefined);
      await expect.poll(() => count(tag)).toBeGreaterThanOrEqual(2);
      const [row] = [...rows.values()];
      if (!row) throw new Error('no row');
      if (tier === 'hook') {
        const hook = (await running(tag)).find(({ args }) => args.includes('koda-hook supervise'));
        container.link.cut();
        await container.run(['kill', '-KILL', hook?.pid ?? '']);
        await new Promise<void>((resolve) => realClock.setTimer(1_000, resolve));
        expect(await count(tag)).toBeGreaterThan(0);
      } else {
        // The shell and what looks after it are one group with the program: none outlives the other.
        container.link.cut();
        await container.run(['kill', '-KILL', String(row.identity.pgid)]);
        await expect.poll(() => count(tag), GONE).toBe(0);
      }
      container.link.restore();

      const t = migratedTestDb();
      onTestFinished(() => t.close());
      /** Only a new link is prepared here, so nobody asks for one. */
      const links: Parameters<typeof createHostDrivers>[0]['links'] = {
        current: () => undefined,
        need: () => Promise.reject(new Error('no link')),
        hold: () => ({ release: () => undefined }),
        status: () => ({ state: 'idle', error: null, via: null }),
        onStatus: () => () => undefined,
      };
      const ended: string[] = [];
      let { startTime } = row.identity;
      const drivers = createHostDrivers({
        links,
        open: (to, options) => openPosixDriver(to, deps, options),
        processes: {
          started: () => undefined,
          ended: (id) => void ended.push(id),
          open: () => [{ id: row.id, pgid: row.identity.pgid, startTime }],
        },
        serves: () => true,
        trashDays: () => 7,
        ids,
        logger: t.logger,
      });
      // The same number at another time is the process of somebody else.
      startTime += 1;
      const before = await count(tag);
      await drivers.prepare(await link('dev'), never);
      expect(await count(tag)).toBe(before);
      startTime -= 1;
      await drivers.prepare(await link('dev'), never);
      expect(await count(tag)).toBe(0);
      expect(ended).toEqual([row.id, row.id]);
    },
    60_000,
  );

  it.skipIf(missing).each(['dev', 'fish', 'csh'] as const)(
    'L24b AC 79: a terminal of %s shows its program alone, learns its size and ends in silence',
    async (user) => {
      const { screen } = await open(user);
      const tag = next();
      const word = `a'b "c" $HOME \`id\` !x \\`;
      // Bytes that a terminal takes for keys, or changes (R5315).
      const keys = 'a\r\x03\x1a\x04\x13\x11\x16\x0fb';
      const script =
        'trap "stty size" WINCH; printf "%s\\n" "$1"; printf %s "$2" | od -An -v -tx1 | tr -d " \\n"; echo; sleep "$3" & while :; do sleep 0.1; done';
      const { handle, seen } = await screen(['/bin/sh', '-c', script, 'sh', word, keys, tag]);
      const said = `${word}\r\n${Buffer.from(keys).toString('hex')}\r\n`;
      await expect.poll(seen).toBe(said);
      handle.pty?.resize({ cols: 101, rows: 33 });
      await expect.poll(seen).toBe(`${said}33 101\r\n`);
      expect(await count(tag)).toBeGreaterThanOrEqual(2);
      container.link.freeze();
      await expect.poll(() => count(tag), GONE).toBe(0);
    },
    40_000,
  );
});
