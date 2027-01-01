import { mkdirSync, promises as fsp, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError, realClock } from '../../kernel';
import { fakeDriver } from '../../hosts/posix/testing';
import { workspaceContract } from '../contract';
import { rootsGuard } from '../guard';
import { purgeTrash } from '../local/tree-ops';
import { POSIX_STREAM_SUPERVISOR } from '../streaming/posix';
import { hostWorkspace } from './testing';
import { gone } from '../../../../test/fixtures/processes';

const never = new AbortController().signal;

async function onFakeHost(options: Parameters<typeof hostWorkspace>[2] = {}) {
  const host = await fakeDriver({ streamSupervisor: POSIX_STREAM_SUPERVISOR });
  const home = realpathSync(host.host.home);
  const [root, outside, denied] = [join(home, 'root'), join(home, 'outside'), join(home, '.ssh')];
  for (const folder of [root, outside, denied]) mkdirSync(folder, { recursive: true });
  const guard = rootsGuard({ readRoots: [], writeRoots: [root], denylist: [denied] });
  return {
    ...hostWorkspace(host.driver, guard, options),
    host,
    root,
    outside,
    denied,
    files: fsp,
    trashDir: host.driver.trash,
    purge: (ms: number) => purgeTrash(host.driver.trash, realClock.now() + ms, 7),
    pass: () => undefined,
    cleanup: () => host.close(),
  };
}

describe.skipIf(process.platform === 'win32')('L24b AC 26: a host as the tools see it', () => {
  workspaceContract('SshWorkspace over a fake SSH server', onFakeHost);
});

describe.skipIf(process.platform === 'win32')('SshWorkspace: a search without `rg`', () => {
  it.each([
    [['rg'], ['grep', 'find']],
    [['rg', 'grep', 'find'], []],
  ])('L09 §5.2 step 18: a host without %j skips the same files', async (missing, used) => {
    const f = await onFakeHost();
    try {
      const run = f.host.driver.run.bind(f.host.driver);
      const ran: string[] = [];
      vi.spyOn(f.host.driver, 'run').mockImplementation((command, options) => {
        const program = command.argv[0] ?? '';
        if (missing.includes(program)) return Promise.reject(new KodaError('tool.unavailable'));
        ran.push(program);
        return run(command, options);
      });
      await fsp.mkdir(join(f.root, 'sub', 'out'), { recursive: true });
      await fsp.writeFile(join(f.root, 'sub', '.gitignore'), 'out/\n');
      await fsp.writeFile(join(f.root, '.gitignore'), '.*\n');
      for (const path of ['a.key', 'sub/B.KEY', 'sub/out/c.key', 'sub/d.md'])
        await fsp.writeFile(join(f.root, path), 'needle\n');
      const paths = async (pattern: string, mode: 'content' | 'names') => {
        const found: string[] = [];
        const base = { root: f.root, caseSensitive: false, contextLines: 0, maxResults: 50 };
        const skip = (path: string) => /\.key$/i.test(path);
        for await (const { path } of f.ws.search({ ...base, pattern, mode, skip }))
          found.push(path);
        return found.sort();
      };
      expect(await paths('needle', 'content')).toEqual(['sub/d.md']);
      expect(await paths('{*.key,id_*}', 'names')).toEqual(['a.key', 'sub/B.KEY']);
      expect(ran).toEqual(used);
    } finally {
      vi.restoreAllMocks();
      await f.cleanup();
    }
  });
});

describe.skipIf(process.platform === 'win32')('SshWorkspace: a link that goes in a write', () => {
  it('R5316: names the half-written file for the next connection, and no other one', async () => {
    const f = await onFakeHost();
    try {
      const gone = () => Promise.reject(new KodaError('host.offline'));
      const { files } = f.host.driver;
      const target = join(f.root, 'notes.md');
      await f.ws.writeFileAtomic(target, Buffer.from('old'), {});
      // One that the host refuses is removed at once.
      const refuse = () => Promise.reject(new KodaError('host.disk_full'));
      const full = vi.spyOn(files, 'replace').mockImplementation(refuse);
      await expect(f.ws.writeFileAtomic(target, Buffer.from('new'), {})).rejects.toThrow();
      expect([await fsp.readdir(f.root), f.remains]).toEqual([['notes.md'], []]);
      full.mockImplementation(gone);
      vi.spyOn(files, 'remove').mockImplementation(gone);
      await expect(f.ws.writeFileAtomic(target, Buffer.from('new'), {})).rejects.toMatchObject({
        code: 'host.offline',
      });
      const half = (await fsp.readdir(f.root)).filter((name) => name !== 'notes.md');
      expect(half).toHaveLength(1);
      expect(f.remains).toEqual(half.map((name) => join(f.root, name)));
    } finally {
      vi.restoreAllMocks();
      await f.cleanup();
    }
  });
});

describe.skipIf(process.platform === 'win32')('SshWorkspace: processes and ports', () => {
  let f: Awaited<ReturnType<typeof onFakeHost>>;
  beforeEach(async () => {
    f = await onFakeHost();
  });
  afterEach(() => f.cleanup());
  const opts = (more: object = {}) => ({
    cwd: f.root,
    env: {},
    timeoutMs: 0,
    signal: never,
    ...more,
  });
  async function textOf(output: AsyncIterable<Uint8Array>) {
    const parts = [];
    for await (const chunk of output) parts.push(chunk);
    return Buffer.concat(parts).toString();
  }

  it('L24b AC 26: lets Git and a shell of the host work on what the file tools wrote', async () => {
    const run = async (command: string, args: readonly string[]) =>
      (await textOf((await f.ws.exec(command, args, opts())).output)).trim();
    await f.ws.writeFileAtomic(join(f.root, 'one two.txt'), Buffer.from('first\n'), {});
    await run('git', ['init', '-q', '-b', 'main', '.']);
    expect(await run('git', ['status', '--porcelain'])).toBe('?? "one two.txt"');
    expect(await run('git', ['add', '--', 'one two.txt'])).toBe('');
    expect(await run('sh', ['-c', 'git ls-files && cat "one two.txt"'])).toBe('one two.txt\nfirst');
  });

  it('gives a command its input, and says how it ended', async () => {
    const stdin = Buffer.from('in\n');
    const handle = await f.ws.exec('sh', ['-c', 'cat; pwd; echo no >&2; exit 3'], opts({ stdin }));
    // The two outputs come over the link side by side.
    const lines = (await textOf(handle.output)).trimEnd().split('\n');
    expect(lines.filter((line) => line !== 'no')).toEqual(['in', f.root]);
    expect(lines).toContain('no');
    expect(await handle.exited).toEqual({ exitCode: 3, signal: null });
    expect([...f.rows.values()]).toMatchObject([{ owner: 'tool', state: 3 }]);
    expect(f.audited).toMatchObject([{ argv: ['sh', '-c', expect.anything()], exitCode: 3 }]);
  });

  it('ends a command with its family when the caller stops', async () => {
    const abort = new AbortController();
    const handle = await f.ws.exec(
      'sh',
      ['-c', 'sleep 300 & echo $!; wait'],
      opts({ signal: abort.signal }),
    );
    let child = '';
    for await (const chunk of handle.output) {
      child += Buffer.from(chunk).toString();
      if (child.includes('\n')) break;
    }
    abort.abort();
    expect(await handle.exited).toEqual({ exitCode: null, signal: 'SIGTERM' });
    expect(gone(Number(child))).toBe(true);
  });

  it('L24b AC 15: runs what Koda asks itself without a file or a row', async () => {
    const stderr: string[] = [];
    const handle = await f.ws.exec(
      'sh',
      ['-c', 'cat; echo no >&2'],
      opts({
        owner: 'git',
        stdin: Buffer.from('in'),
        stdoutOnly: true,
        onStderr: (chunk: Uint8Array) => stderr.push(Buffer.from(chunk).toString()),
      }),
    );
    expect(await textOf(handle.output)).toBe('in');
    expect(await handle.exited).toEqual({ exitCode: 0, signal: null });
    expect(stderr.join('')).toBe('no\n');
    expect(f.rows.size).toBe(0);
  });

  it('L08 AC 32: connects the pipes of a program end to end, with no file between them', async () => {
    const handle = await f.ws.spawn(
      ['sh', '-c', 'read a; echo "<$a>"; echo hint >&2; cat'],
      opts({ streaming: true, stdin: 'pipe', owner: 'mcp' }),
    );
    handle.write(Buffer.from('one\n'));
    const reader = handle.output[Symbol.asyncIterator]();
    let text = '';
    while (!text.includes('<one>')) text += Buffer.from((await reader.next()).value).toString();
    expect((await fsp.readdir(f.host.driver.scratch)).filter((n) => /\.(in|out)$/.test(n))).toEqual(
      [],
    );
    handle.write(Buffer.from('two'));
    handle.endInput();
    for (let next = await reader.next(); !next.done; next = await reader.next())
      text += Buffer.from(next.value).toString();
    expect(text.replace('hint\n', '')).toBe('<one>\ntwo');
    expect(await handle.exited).toEqual({ exitCode: 0, signal: null });
    expect([...f.rows.values()]).toMatchObject([{ owner: 'mcp', state: 0 }]);
  });

  it('keeps the screen of a terminal, takes its keys and follows its size', async () => {
    const { pty, ...handle } = await f.ws.spawn(
      ['sh', '-c', 'stty size; read a; stty size; echo "[$a]"; exit 5'],
      opts({ pty: { cols: 90, rows: 20, term: 'xterm-256color' }, owner: 'terminal' }),
    );
    let text = '';
    const read = (async () => {
      for await (const chunk of handle.output) text += Buffer.from(chunk).toString();
    })();
    await vi.waitFor(() => expect(text).toContain('20 90'), 5_000);
    if (!pty?.resize || !pty.snapshot) throw new Error('no terminal');
    pty.resize({ cols: 100, rows: 30 });
    handle.write(Buffer.from('né\r'));
    expect(await handle.exited).toEqual({ exitCode: 5, signal: null });
    await read;
    expect(text).toContain('30 100');
    expect(text).toContain('[né]');
    const screen = await pty.snapshot(100);
    expect(JSON.stringify(screen)).toContain('[né]');
    pty.dispose?.();
    await expect(pty.snapshot(1)).rejects.toMatchObject({
      code: 'terminal.exited',
    });
  });

  it('closes a terminal that ignores the hangup', async () => {
    const handle = await f.ws.spawn(
      ['sh', '-c', "trap '' HUP TERM; echo $$; while :; do sleep 1; done"],
      opts({ pty: { cols: 80, rows: 24, term: 'xterm' }, owner: 'terminal' }),
    );
    let text = '';
    void (async () => {
      for await (const chunk of handle.output) text += Buffer.from(chunk).toString();
    })();
    await vi.waitFor(() => expect(text).toMatch(/\d+\r\n/), 5_000);
    handle.kill('SIGTERM');
    expect(await handle.exited).toEqual({ exitCode: null, signal: 'SIGKILL' });
    await vi.waitFor(() => expect(gone(Number.parseInt(text))).toBe(true), 12_000);
  }, 60_000);

  it('finds who listens on a port, in the family of a program', async () => {
    const script =
      'require("net").createServer().listen(0,"127.0.0.1",function(){console.log(this.address().port)})';
    const handle = await f.ws.spawn(
      ['sh', '-c', `"$0" -e '${script}' & wait`, process.execPath],
      opts({ streaming: true }),
    );
    let text = '';
    for await (const chunk of handle.output) {
      text += Buffer.from(chunk).toString();
      if (/\d+\n/.test(text)) break;
    }
    const port = Number.parseInt(text);
    const seen: unknown[] = [];
    expect(await f.ws.listListeningPorts([handle.pid], (item) => seen.push(item))).toEqual([port]);
    expect(seen).toMatchObject([
      {
        port,
        label: expect.stringContaining('node'),
        binding: { hostId: 'hst_fake', rootPid: handle.pid, address: '127.0.0.1' },
      },
    ]);
    expect(await f.ws.listListeningPorts()).toContain(port);
    const other = await f.ws.spawn(['sleep', '30'], opts());
    expect(await f.ws.listListeningPorts([other.pid])).toEqual([]);
    other.kill('SIGKILL');
    handle.kill('SIGKILL');
    await handle.exited;
  });
});

describe.skipIf(process.platform === 'win32')('L08 AC 37: a watch on a host', () => {
  it('says that it polls, and how often', async () => {
    const f = await onFakeHost({ pollMs: 5_000 });
    const handle = f.ws.watch(f.root, { recursive: true, ignore: [] }, () => undefined);
    expect(handle.mode).toBe('polling');
    expect(handle.pollIntervalMs).toBe(5_000);
    handle[Symbol.dispose]();
    await f.cleanup();
  });

  it('names what changed below the folder, without the inside of `.git`', async () => {
    const f = await onFakeHost({ pollMs: 50 });
    await fsp.mkdir(join(f.root, '.git'));
    await fsp.mkdir(join(f.root, 'src'));
    const seen: (string | null)[] = [];
    const handle = f.ws.watch(f.root, { recursive: true, ignore: ['**/*.log'] }, (event) =>
      seen.push(event.path),
    );
    await vi.waitFor(() => expect(seen).toEqual([null]), 5_000);
    // A file system keeps its times in small steps.
    await vi.waitFor(async () => {
      await fsp.writeFile(join(f.root, 'src', 'a b.ts'), 'x');
      await fsp.writeFile(join(f.root, 'src', 'a.log'), 'x');
      await fsp.writeFile(join(f.root, '.git', 'index'), 'x');
      expect(seen).toContain('src/a b.ts');
    }, 5_000);
    expect(seen).toContain('.git');
    expect(seen).not.toContain('.git/index');
    expect(seen).not.toContain('src/a.log');
    handle[Symbol.dispose]();
    await vi.waitFor(async () => {
      expect((await fsp.readdir(f.host.driver.scratch)).filter((n) => n.includes('.seen'))).toEqual(
        [],
      );
    }, 5_000);
    await f.cleanup();
  });
});
