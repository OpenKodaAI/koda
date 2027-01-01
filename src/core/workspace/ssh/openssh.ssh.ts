import { buffer, text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type ContainerUser,
  type SshContainer,
} from '../../../../test/ssh-container';
import { makeSshKey, startFakeAgent } from '../../../../test/fake-ssh';
import { createProjectGit } from '../../code';
import { driverOn, linkTo } from '../../hosts/posix/testing';
import { createIdGenerator, FakeClock, realClock, type Clock } from '../../kernel';
import { workspaceContract, type FixtureFiles } from '../contract';
import { rootsGuard } from '../guard';
import { POSIX_STREAM_SUPERVISOR } from '../streaming/posix';
import { hostWorkspace } from './testing';

/** The workspace of a host against OpenSSH, with the oldest tools that Koda supports (Debian 11). */

const never = new AbortController().signal;
const ids = createIdGenerator(realClock);
const HERE = 'the environment of the desktop';

async function textOf(output: AsyncIterable<Uint8Array>) {
  const parts = [];
  for await (const chunk of output) parts.push(chunk);
  return Buffer.concat(parts).toString();
}

/** What a program says first. */
async function first(output: AsyncIterable<Uint8Array>) {
  const said = await output[Symbol.asyncIterator]().next();
  return Buffer.from(said.value as Uint8Array)
    .toString()
    .trim();
}
const streamSupervisor = POSIX_STREAM_SUPERVISOR;

describeSsh('A workspace over OpenSSH (L24b §5.5, §5.6)', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({
      image: await buildImage('host'),
      sshd: ['MaxSessions 2'],
    });
  }, 600_000);
  afterAll(() => container?.close());

  const as = (user: ContainerUser, script: string, ...args: string[]) =>
    container.run(['sh', '-c', script, 'sh', ...args], { user });

  async function open(
    user: ContainerUser = 'dev',
    options: Parameters<typeof hostWorkspace>[2] & { agent?: string } = {},
  ) {
    const { privateKey } = container.key;
    const { host, port } = container.link;
    const ends: (() => void)[] = [];
    async function connected(clock: Clock = realClock, jobs: string[] = []) {
      const { link, end } = await linkTo({ host, port, username: user, privateKey }, options);
      ends.push(end);
      return driverOn(link, { clock, streamSupervisor }, { open: jobs });
    }
    const driver = await connected();
    const base = `${driver.home}/${ids.ulid()}`;
    const [root, outside, denied] = [`${base}/root`, `${base}/outside`, `${base}/.ssh`];
    await as(user, 'mkdir -p "$@"', root, outside, denied);
    const guard = rootsGuard({ readRoots: [], writeRoots: [root], denylist: [denied] });
    const workspace = hostWorkspace(driver, guard, options);
    const end = () => {
      for (const one of ends.splice(0)) one();
    };
    return { ...workspace, driver, connected, root, outside, denied, end };
  }
  async function opened(...args: Parameters<typeof open>) {
    const f = await open(...args);
    onTestFinished(f.end);
    const opts = (more: object = {}) => ({
      cwd: f.root,
      env: {},
      timeoutMs: 0,
      signal: never,
      ...more,
    });
    return { ...f, opts };
  }

  const files: FixtureFiles = {
    mkdir: (path) => as('dev', 'mkdir -p "$1"', path),
    writeFile: (path, text) =>
      container.run(['sh', '-c', 'cat > "$1"', 'sh', path], { user: 'dev', input: text }),
    readFile: (path) => as('dev', 'cat "$1"', path),
    readdir: async (path) =>
      (await as('dev', 'ls -A -- "$1"', path)).split('\n').filter((name) => name !== ''),
    symlink: (target, path) => as('dev', 'ln -s -- "$1" "$2"', target, path),
    readlink: async (path) => (await as('dev', 'readlink -- "$1"', path)).trimEnd(),
    link: (from, path) => as('dev', 'ln -- "$1" "$2"', from, path),
    rm: (path) => as('dev', 'rm -r -- "$1"', path),
  };
  workspaceContract('L24b AC 26: SshWorkspace over OpenSSH', async () => {
    const f = await open();
    const { trash } = f.driver;
    const held = async () => Number(await as('dev', 'ls -d "$1"/*/* 2> /dev/null | wc -l', trash));
    return {
      ...f,
      files,
      trashDir: trash,
      // The next connection throws away what is too old.
      async purge(ms: number) {
        const before = await held();
        await f.connected({ ...realClock, now: () => realClock.now() + ms });
        return before - (await held());
      },
      pass: () => undefined,
      async cleanup() {
        await as('dev', 'rm -rf "$1"/*', trash);
        f.end();
      },
    };
  });

  it('R5439: sends the errors of a command too, behind more output than fits', async () => {
    const { driver, root } = await opened('dev');
    const script = 'head -c 9000000 /dev/zero; echo done >&2';
    const command = { argv: ['/bin/sh', '-c', script], cwd: root, env: {} };
    const job = await driver.start(ids.next('prc'), command, {});
    const [out, err, end] = await Promise.all([buffer(job.stdout), text(job.stderr), job.ended]);
    expect({ err, end }).toMatchObject({ err: 'done\n', end: { code: 0, full: false } });
    expect(out.length).toBeGreaterThanOrEqual(8 * 1024 * 1024);
  });

  it('L24b AC 26: lets Git and a shell of the host work on what the file tools wrote', async () => {
    const { ws, opts, root } = await opened('dev');
    const run = async (command: string, args: readonly string[]) =>
      (await textOf((await ws.exec(command, args, opts())).output)).trim();
    await ws.writeFileAtomic(`${root}/one two.txt`, Buffer.from('first\n'), {});
    await run('git', ['init', '-q', 'repo']);
    const status = [
      '-C',
      'repo',
      '--work-tree=..',
      'status',
      '--porcelain',
      '--',
      '../one two.txt',
    ];
    expect(await run('git', status)).toBe('?? "one two.txt"');
    expect(await run('sh', ['-c', 'cat "one two.txt" && rm -rf repo "one two.txt"'])).toBe('first');
  });

  it.each(['dev', 'bash', 'fish', 'csh'] as const)(
    'L24b AC 7: gives a command its words as they are, with the login shell of %s',
    async (user) => {
      const { ws, opts } = await opened(user);
      await as(user, 'touch /tmp/x');
      const word = "a'; rm -rf /tmp/x; '";
      const handle = await ws.exec('echo', [word, '$HOME `id` "\\', '*'], opts());
      expect(await textOf(handle.output)).toBe(`${word} $HOME \`id\` "\\ *\n`);
      expect(await handle.exited).toEqual({ exitCode: 0, signal: null });
      expect(await as(user, 'ls /tmp/x && rm -f /tmp/x')).toBe('/tmp/x\n');
    },
  );

  it('L24b AC 8: a command sees the variables of its host and nothing of this computer', async () => {
    process.env.KODA_TEST_HERE = HERE;
    onTestFinished(() => void delete process.env.KODA_TEST_HERE);
    const variables = { REGION: 'north', TOKEN: 'of the host' };
    const { ws, opts } = await opened('dev', { variables });
    const handle = await ws.exec('env', ['-0'], opts({ env: { FOR_THIS: 'one' } }));
    const seen = Object.fromEntries(
      (await textOf(handle.output))
        .split('\0')
        .filter((line) => line !== '')
        .map((line) => line.split(/=(.*)/s).slice(0, 2)),
    ) as Record<string, string>;
    expect(seen).toMatchObject({ ...variables, FOR_THIS: 'one', HOME: '/home/dev', USER: 'dev' });
    expect(Object.values(seen)).not.toContain(HERE);
    const allowed = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'TZ', 'TERM', 'PWD'];
    expect(
      Object.keys(seen).filter(
        (name) => !(name in variables) && !['FOR_THIS', ...allowed].includes(name),
      ),
    ).toEqual([]);
  });

  it('L24b AC 8, L20 AC 34: only a transfer of Git sees the forwarded agent', async () => {
    const project = makeSshKey();
    const agent = await startFakeAgent([project]);
    onTestFinished(() => agent.close());
    await container.run(['/usr/sbin/sshd', '-p', '2222']);
    const hostKey = await container.run(['cat', '/etc/ssh/ssh_host_ed25519_key.pub']);
    await container.put('dev', '/home/dev/.ssh/known_hosts', `[127.0.0.1]:2222 ${hostKey}`);
    await container.put('other', '/home/other/.ssh/authorized_keys', `${project.publicKey}\n`);
    await as(
      'other',
      `cd && rm -rf work repo.git && git init -q work && cd work &&
       git -c user.name=o -c user.email=o@example.test commit -q --allow-empty -m first &&
       git clone -q --bare . ../repo.git`,
    );
    const { ws, opts, root } = await opened('dev', { agent: agent.path });
    const url = 'ssh://other@127.0.0.1:2222/home/other/repo.git';
    await as('dev', 'cd "$1" && git init -q && git remote add origin "$2"', root, url);

    let forwarding = false;
    const git = createProjectGit({
      hostId: ws.target.kind === 'host' ? ws.target.hostId : '',
      workspace: ws,
      forwardAgent: () => forwarding,
      env: { SSH_AUTH_SOCK: agent.path },
      authorize: () => Promise.reject(new Error('no account')),
    });
    const fetch = () =>
      git.run({
        cwd: root,
        argv: ['fetch', '--no-recurse-submodules', '--end-of-options', 'origin'],
        transfer: { direction: 'fetch', remote: 'origin' },
        signal: AbortSignal.timeout(10_000),
      });
    await expect(fetch()).rejects.toMatchObject({
      code: 'git.ssh_auth_failed',
      messageRef: { params: { context: 'onHost' } },
    });
    expect(agent.requests).toEqual([]);

    forwarding = true;
    await fetch();
    expect(agent.requests.map(({ kind }) => kind)).toContain('sign');
    expect(await as('dev', 'cd "$1" && git log --format=%s --all', root)).toBe('first\n');
    for (const owner of ['tool', 'terminal', 'mcp'] as const) {
      const shell = await ws.exec('sh', ['-c', 'echo "<$SSH_AUTH_SOCK>"'], opts({ owner }));
      expect(await textOf(shell.output)).toBe('<>\n');
    }
  });

  it('L24b AC 9: a secret is in no argument and in no file of the host', async () => {
    const TOKEN = 'canary-7f3a';
    const { ws, opts, driver } = await opened('dev', { variables: { TOKEN } });
    const run = 'printf "%s" "$TOKEN" | wc -c; sleep 60';
    const job = await ws.exec('sh', ['-c', run], opts());
    const piped = await ws.spawn(
      ['sh', '-c', run],
      opts({ streaming: true, stdin: 'pipe', owner: 'mcp' }),
    );
    const screen = await ws.spawn(
      ['sh', '-c', run],
      opts({ pty: { cols: 80, rows: 24, term: 'xterm-256color' }, owner: 'terminal' }),
    );
    for (const one of [job, piped, screen]) {
      expect(await first(one.output)).toBe('11');
    }
    const all = await container.run(['ps', '-eo', 'args']);
    expect(all.split('\n').filter((line) => line.includes('sleep 60')).length).toBeGreaterThan(2);
    expect(all).not.toContain(TOKEN);
    const found = await container.exec(['grep', '-rlF', TOKEN, `${driver.home}/.koda`]);
    expect(found.out).toBe('');
    for (const one of [job, piped, screen]) one.kill('SIGKILL');
    await Promise.all([job.exited, piped.exited, screen.exited]);
  });

  it('L24b AC 11: collects a command that ended without the link, and ends one that still runs', async () => {
    const back = { wait: Promise.resolve() };
    const f = await opened('dev', {
      next: async (_lost, _signal) => {
        await back.wait;
        return f.connected(
          realClock,
          [...f.rows.values()].flatMap(({ id, state }) => (state === 'open' ? [id] : [])),
        );
      },
    });
    const cut = async (ms: number) => {
      container.link.cut({ refuse: true });
      back.wait = new Promise((resolve) => realClock.setTimer(ms, resolve));
      await back.wait;
      container.link.restore();
    };
    const short = await f.ws.exec('sh', ['-c', 'sleep 1; touch y; exit 3'], f.opts());
    await cut(2_500);
    expect(await short.exited).toEqual({ exitCode: 3, signal: null });
    expect(await files.readdir(f.root)).toEqual(['y']);

    const long = await f.ws.exec('sh', ['-c', 'echo $$; sleep 4; touch x'], f.opts());
    const pid = await first(long.output);
    await cut(500);
    await expect(long.exited).rejects.toMatchObject({ code: 'tool.terminated' });
    expect((await container.exec(['kill', '-0', pid])).code).not.toBe(0);
    await new Promise<void>((resolve) => realClock.setTimer(4_000, resolve));
    expect(await files.readdir(f.root)).toEqual(['y']);
  }, 30_000);

  describe('L24b AC 95: how many channels there are', () => {
    const started: SshContainer[] = [];
    afterAll(async () => {
      for (const one of started) await one.close();
    });
    async function link(sshd: string[], options: Parameters<typeof linkTo>[1] = {}) {
      const one = await startSshContainer({ image: await buildImage('host'), sshd });
      started.push(one);
      const { host, port } = one.link;
      const to = { host, port, username: 'dev', privateKey: one.key.privateKey };
      return { ...(await linkTo(to, options)), container: one };
    }

    it('twelve long programs leave room for a command and for a stop', async () => {
      const on = await link([]);
      onTestFinished(on.end);
      const driver = await driverOn(on.link, { streamSupervisor });
      const guard = rootsGuard({ readRoots: [], writeRoots: ['/home/dev'], denylist: [] });
      const { ws } = hostWorkspace(driver, guard);
      const opts = { cwd: '/home/dev', env: {}, timeoutMs: 0, signal: never };
      const long = await Promise.all(
        Array.from({ length: 12 }, () =>
          ws.spawn(['cat'], { ...opts, streaming: true, stdin: 'pipe', owner: 'mcp' }),
        ),
      );
      expect(on.container.link.open()).toBe(2);
      const command = await ws.exec('echo', ['done'], opts);
      expect(await textOf(command.output)).toBe('done\n');
      const stop = new AbortController();
      const slow = await ws.exec('sh', ['-c', 'echo $$; sleep 60'], {
        ...opts,
        signal: stop.signal,
      });
      const pid = await first(slow.output);
      const at = realClock.now();
      stop.abort();
      await slow.exited;
      expect((await on.container.exec(['kill', '-0', pid])).code).not.toBe(0);
      expect(realClock.now() - at).toBeLessThan(5_000);
      for (const one of long) one.kill('SIGKILL');
      await Promise.all(long.map((one) => one.exited));
    }, 60_000);

    it('a request without a channel for 30 s says that the host is busy', async () => {
      const clock = new FakeClock();
      const { link: narrow, end } = await link(['MaxSessions 2'], { clock, alone: true });
      onTestFinished(end);
      const began = clock.now();
      const held = ['long', 'short'] as const;
      for (const kind of held) await narrow.exec('cat', { class: kind });
      const refused = narrow.exec('true', { class: 'short' });
      let answer: unknown;
      refused.catch((error: unknown) => (answer = error));
      // The limit of the server is known after its refusal, and the wait begins there.
      await vi.waitFor(() => {
        clock.advance(10_000);
        expect(answer).toBeDefined();
      });
      expect(clock.now()).toBeGreaterThanOrEqual(began + 30_000);
      expect(answer).toMatchObject({ code: 'host.busy', retryable: true });
    }, 60_000);
  });
});
