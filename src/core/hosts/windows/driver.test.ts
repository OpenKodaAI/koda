import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import { buffer, text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { realClock } from '../../kernel';
import { browseHost } from '../browse';
import type { HostCommand, HostIdentity } from '../ports';
import { WINDOWS_COMMAND } from '../script';
import { askOnce } from './ask';
import { helperTier, scriptTier } from './launch';
import { fakeWindows, hasPowerShell, hasWine, windowsName, type FakeWindows } from './testing';

const ID = 'prc_01J000000000000000000000';
const id = (n: number) => ID + String(n).padStart(2, '0');

/** Wine says that it made a link and makes none, so links are for tier 2 and for a real host. */
describe.each([
  { tier: 'powershell', there: hasPowerShell },
  { tier: 'winsup', there: hasWine },
] as const)('the driver of a Windows host with $tier', ({ tier, there }) => {
  let host: FakeWindows;
  let at: string;
  const name = (path: string) => windowsName(join(at, path));

  beforeAll(async () => {
    if (!there) return;
    host = await fakeWindows(tier);
    at = join(host.home, 'work');
    await mkdir(at);
  }, 120_000);
  afterAll(() => host?.close());

  /** A program of the system that is there: the shell of wine, or one of this computer. */
  const says = (...words: string[]): HostCommand => ({
    argv:
      tier === 'winsup'
        ? ['C:\\windows\\system32\\cmd.exe', '/d', '/c', 'echo', ...words]
        : [windowsName('/bin/echo'), ...words],
    cwd: windowsName(at),
    env: {},
  });
  const sleeps = (seconds: number): HostCommand => ({
    argv:
      tier === 'winsup'
        ? [
            'C:\\windows\\system32\\cmd.exe',
            '/d',
            '/v:on',
            '/c',
            `echo begun& ping -n ${seconds + 1} 127.0.0.1 >nul`,
          ]
        : [windowsName('/bin/sh'), '-c', `echo begun; sleep ${seconds}`],
    cwd: windowsName(at),
    env: {},
  });

  /** Whether a process still runs, without a word to the driver. */
  async function alive({ pgid, startTime }: HostIdentity): Promise<boolean> {
    const [sha = ''] = tier === 'winsup' ? readdirSync(join(host.home, '.koda', 'bin')) : [];
    const helper = windowsName(join(host.home, '.koda', 'bin', sha, 'koda-winsup.exe'));
    const by = tier === 'winsup' ? helperTier(helper) : scriptTier;
    const use = { class: 'control', timeoutMs: 20_000 } as const;
    const said = await askOnce(host.link, realClock, by, ['proc'], { pid: pgid }, use);
    return (said as { created: number | null }).created === startTime;
  }

  it.runIf(there)('finds its folders and the tier', { timeout: 120_000 }, async () => {
    expect(host.driver).toMatchObject({ os: 'windows', home: windowsName(host.home), found: [] });
    const traits = await host.driver.traits();
    expect(traits.windows).toMatchObject({
      driver: tier,
      detach: tier === 'winsup' ? expect.any(String) : 'scheduled-task',
    });
    expect(new Set(host.host.log.commands.map(({ command }) => command))).toEqual(
      new Set([WINDOWS_COMMAND]),
    );
  });

  it.runIf(there && tier === 'powershell')(
    'L24b AC 81: asks one time only whether a command can outlive its connection',
    { timeout: 120_000 },
    async () => {
      const bound = await fakeWindows(tier, { env: { KODA_TEST_STAYS: '1' } });
      try {
        const asked = () => bound.ran.filter((script) => script.includes('Open-Door')).length;
        const command = { ...sleeps(1), cwd: windowsName(bound.home) };
        for (const n of [1, 2]) {
          const { stdout, stderr, ended } = await bound.driver.start(id(n), command, {});
          stderr.resume();
          expect((await text(stdout)).trim()).toBe('begun');
          expect(await ended).toMatchObject({ code: 0 });
        }
        const failing = { ...ends(5), cwd: windowsName(bound.home) };
        const { stdout, stderr, ended } = await bound.driver.start(id(3), failing, {});
        stdout.resume();
        expect(await text(stderr)).toBe('why\n');
        expect((await ended).code).toBe(5);
        expect(asked()).toBe(1);
        expect((await bound.driver.traits()).windows?.detach).toBe('none');
      } finally {
        await bound.close();
      }
    },
  );

  it.runIf(there)('works with files, folders and links', { timeout: 120_000 }, async () => {
    const { files, native } = host.driver;
    await files.mkdir(name('a'), 0o700);
    await files.create(name('a\\one [1].txt'), Buffer.from('one'), 0o600);
    await expect(files.create(name('a\\one [1].txt'), Buffer.from('x'), 0o600)).rejects.toThrow();
    expect((await files.read(name('a\\one [1].txt'), { offset: 0, length: 100 })).toString()).toBe(
      'one',
    );
    expect(await files.lstat(name('a\\one [1].txt'))).toMatchObject({ kind: 'file', size: 3 });
    expect(await files.lstat(name('a\\none'))).toBeNull();
    if (tier === 'powershell') {
      await native?.link('one [1].txt', name('a\\link'));
      expect(await files.lstat(name('a\\link'))).toMatchObject({ kind: 'symlink' });
      expect(await files.stat(name('a\\link'))).toMatchObject({ kind: 'file' });
      expect(await files.readLink(name('a\\link'))).toBe('one [1].txt');
      expect(await files.realpath(name('a\\link'))).toBe(name('a\\one [1].txt'));
    } else await files.create(name('a\\link'), Buffer.from('two'), 0o600);
    expect(
      (await files.list(name('a'))).map(({ name: one, kind }) => `${one} ${kind}`).sort(),
    ).toEqual([tier === 'powershell' ? 'link symlink' : 'link file', 'one [1].txt file']);
    await native?.copy(name('a'), name('b'));
    expect(readdirSync(join(at, 'b')).sort()).toEqual(['link', 'one [1].txt']);
    await expect(native?.copy(name('a'), name('b'))).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(native?.copy(name('a'), name('a\\c'))).rejects.toThrow();
    await files.create(name('new'), Buffer.from('two'), 0o600);
    await expect(files.rename(name('new'), name('b\\one [1].txt'))).rejects.toMatchObject({
      code: 'EEXIST',
    });
    await files.replace(name('new'), name('b\\one [1].txt'));
    expect(await readFile(join(at, 'b', 'one [1].txt'), 'utf8')).toBe('two');
    await native?.move(name('b'), name('c'));
    expect(existsSync(join(at, 'b'))).toBe(false);
  });

  it.runIf(there && tier === 'powershell')(
    'says where a link leads, so that nobody follows it',
    { timeout: 60_000 },
    async () => {
      await mkdir(join(host.home, 'outside'), { recursive: true });
      await writeFile(join(host.home, 'outside', 'x'), 'x');
      const { files, native } = host.driver;
      await native?.link('..\\outside', name('door'));
      expect(await files.lstat(name('door'))).toMatchObject({ kind: 'symlink' });
      expect(await files.realpath(name('door\\x'))).toBe(
        windowsName(join(host.home, 'outside', 'x')),
      );
      for (const odd of ['a:s', 'nul', 'a.txt.', 'a ', 'con.txt'])
        await expect(files.lstat(name(odd))).rejects.toMatchObject({
          code: 'guardrail.invalid_path',
        });
    },
  );

  it.runIf(there)(
    'runs a command with its input and gives its code',
    { timeout: 60_000 },
    async () => {
      const { exited, stdout, stderr } = await host.driver.run(says('hello'), { class: 'short' });
      const [out, err, end] = await Promise.all([text(stdout), text(stderr), exited]);
      expect(out.trim()).toBe('hello');
      expect(err).toBe('');
      expect(end.code).toBe(0);
      await expect(
        host.driver.run({ ...says(), cwd: name('nowhere') }, { class: 'short' }),
      ).rejects.toMatchObject({ code: 'tool.unavailable' });
    },
  );

  const ends = (code: number): HostCommand => ({
    argv:
      tier === 'winsup'
        ? ['C:\\windows\\system32\\cmd.exe', '/d', '/c', 'exit', code.toString()]
        : // The host of this test looks in /proc for the start time, so the program lives a moment.
          [windowsName('/bin/sh'), '-c', `sleep 0.5; echo why >&2; exit ${code.toString()}`],
    cwd: windowsName(at),
    env: {},
  });

  it.runIf(there)(
    'says the code of a program, whatever the shell of the user makes of it',
    { timeout: 60_000 },
    async () => {
      const said = tier === 'winsup' ? '' : 'why\n';
      const { exited, stdout, stderr } = await host.driver.run(ends(2), { class: 'short' });
      stdout.resume();
      expect(await text(stderr)).toBe(said);
      expect(await exited).toEqual({ code: 2, signal: null });
      const pipes = await host.driver.pipes(id(7), ends(3));
      pipes.stdout.resume();
      expect(await text(pipes.stderr)).toMatch(new RegExp(`^\\d+ \\d+\n${said}$`));
      expect((await pipes.exited).code).toBe(3);
      if (tier === 'winsup') return;
      const pty = { cols: 80, rows: 24, term: 'xterm-256color' };
      const terminal = await host.driver.terminal(id(8), ends(4), pty);
      terminal.stdout.resume();
      expect((await terminal.exited).code).toBe(4);
      await host.driver.discard([id(8)]);
    },
  );

  it.runIf(there)(
    'keeps a command that outlives the link, and finds it',
    { timeout: 120_000 },
    async () => {
      const { driver } = host;
      const first = await driver.start(id(1), sleeps(4), {});
      first.leave();
      await first.ended.catch(() => undefined);
      const again = await host.open(host.link, { open: [id(1)] });
      expect(again.found).toEqual([{ id: id(1), state: 'alive', identity: first.identity }]);
      const follow = await again.follow(id(1), { out: 0, err: 0 });
      expect(follow?.identity).toEqual(first.identity);
      if (!follow) return;
      expect((await text(follow.stdout)).trim()).toBe('begun');
      expect(await follow.ended).toEqual({ code: 0, full: false });
      await again.discard([id(1)]);
      const left = await again.inspect([id(1)]);
      expect(left, host.troubles.join('\n')).toEqual([
        { id: id(1), state: 'lost', identity: null },
      ]);
      expect(await again.follow(id(1), { out: 0, err: 0 })).toBeUndefined();
    },
  );

  it.runIf(there)(
    'ends the tree of a command and nothing that is not it',
    { timeout: 120_000 },
    async () => {
      const { driver } = host;
      const going = await driver.start(id(2), sleeps(60), {});
      const other = { ...going.identity, startTime: going.identity.startTime + 1 };
      expect(await driver.stop(other, 0)).toBe(false);
      const ended = going.ended;
      expect(await driver.stop(going.identity, 0)).toBe(true);
      expect((await ended).code).toBe(137);
      expect(await driver.stop(going.identity, 0)).toBe(false);
    },
  );

  it.runIf(there)(
    'tells the changes of a folder until nobody asks',
    { timeout: 60_000 },
    async () => {
      const abort = new AbortController();
      const seen: string[] = [];
      await mkdir(join(at, 'w'));
      const over = host.driver.native?.watch(
        name('w'),
        { everyMs: 500, signal: abort.signal },
        (kind, one) => seen.push(`${kind} ${String(one)}`),
      );
      await expect.poll(() => seen, { timeout: 20_000 }).toContain('change null');
      await writeFile(join(at, 'w', 'new'), 'x');
      await expect.poll(() => seen, { timeout: 20_000 }).toContain('rename new');
      abort.abort();
      await over;
    },
  );

  const ODD = [
    '"; Remove-Item C:\\ -Recurse #',
    'a" & calc & "',
    '%PATH%',
    '!x!',
    'end\\',
    'a b\\',
    'a\\"b',
    '^',
    "it's ‘so’",
    '$(whoami)',
    '`n',
    '-',
    'ü€😀',
  ];

  it.runIf(there && tier === 'powershell')(
    'gives a program each argument and each variable as it is',
    { timeout: 60_000 },
    async () => {
      const command: HostCommand = {
        argv: [windowsName('/usr/bin/env'), 'printf', '%s\\n', ...ODD, ''],
        cwd: windowsName(at),
        env: { PATH: '/usr/bin:/bin' },
      };
      const { stdout, exited } = await host.driver.run(command, { class: 'short' });
      expect(await text(stdout)).toBe([...ODD, '', ''].join('\n'));
      expect((await exited).code).toBe(0);
      const spoken = await host.driver.run(
        {
          argv: [windowsName('/usr/bin/printenv'), 'KODA_ODD'],
          cwd: windowsName(at),
          env: { KODA_ODD: ODD.join('\n') },
        },
        { class: 'short' },
      );
      expect(await text(spoken.stdout)).toBe(ODD.join('\n') + '\n');
      // Our own choice of module folders is not one for the program.
      const all = await host.driver.run(
        { argv: [windowsName('/usr/bin/env')], cwd: windowsName(at), env: { SEEN: 'yes' } },
        { class: 'short' },
      );
      const seen = await text(all.stdout);
      expect(seen).toContain('SEEN=yes');
      expect(seen).not.toMatch(/PSModulePath/i);
    },
  );

  it.runIf(there)('gives a program its input, byte by byte', { timeout: 60_000 }, async () => {
    if (tier === 'winsup') return;
    const bytes = Buffer.from(Array.from({ length: 200_000 }, (_, n) => (n * 7) % 256));
    const channel = await host.driver.run(
      { argv: [windowsName('/bin/cat')], cwd: windowsName(at), env: {} },
      { class: 'short', input: bytes },
    );
    expect((await buffer(channel.stdout)).equals(bytes)).toBe(true);
  });

  it.runIf(there)(
    'writes no secret into a request, an argument or a file',
    { timeout: 120_000 },
    async () => {
      const secret = 'canary-5f1c9b';
      const command = { ...sleeps(3), env: { TOKEN: secret } };
      const follow = await host.driver.start(id(3), command, {});
      const found: string[] = [];
      for (const pid of readdirSync('/proc').filter((one) => /^\d+$/.test(one))) {
        const line = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
        if (line.includes(secret)) found.push(line);
      }
      const koda = join(host.home, '.koda');
      for (const one of readdirSync(koda, { recursive: true, encoding: 'utf8' })) {
        const bytes = await readFile(join(koda, one)).catch(() => Buffer.alloc(0));
        if (bytes.includes(secret) || bytes.includes(Buffer.from(secret, 'utf16le')))
          found.push(one);
      }
      for (const { command: request } of host.host.log.commands)
        if (request.includes(secret)) found.push(request);
      expect(found).toEqual([]);
      follow.leave();
      await follow.ended.catch(() => undefined);
      await host.driver.stop(follow.identity, 0);
    },
  );

  it.runIf(there)(
    'ends a program with its pipes when the link is lost',
    { timeout: 60_000 },
    async () => {
      const pipes = await host.driver.pipes(id(4), sleeps(60));
      expect(pipes.supervisor).toBe(tier);
      const [line] = (await once(pipes.stderr, 'data')) as [Buffer];
      const [pid = '0', startTime = '0'] = line.toString().trim().split(' ');
      const identity = { pgid: Number(pid), startTime: Number(startTime) };
      expect(await alive(identity)).toBe(true);
      pipes.close();
      await expect.poll(() => alive(identity), { timeout: 15_000, interval: 500 }).toBe(false);
    },
  );

  it.runIf(there && tier === 'powershell')(
    'opens a terminal that shows its program alone and ends without a sign of the desktop',
    { timeout: 60_000 },
    async () => {
      const command: HostCommand = {
        argv: [windowsName('/bin/sh'), '-c', 'read -r one; echo "got $one"; stty size; sleep 60'],
        cwd: windowsName(at),
        env: { PATH: '/usr/bin:/bin' },
      };
      const pty = { cols: 80, rows: 24, term: 'xterm-256color' };
      const terminal = await host.driver.terminal(id(5), command, pty);
      let seen = '';
      terminal.stdout.on('data', (chunk: Buffer) => (seen += chunk.toString()));
      terminal.stdin.write('word\r');
      await expect.poll(() => seen, { timeout: 5_000 }).toContain('24 80');
      expect(seen).toContain('got word');
      expect(seen).not.toContain('koda');
      expect(await alive(terminal.identity)).toBe(true);
      await terminal.touch();
      terminal.close();
      await expect
        .poll(() => alive(terminal.identity), { timeout: 15_000, interval: 500 })
        .toBe(false);
      await expect(
        host.driver.terminal(id(6), { ...command, argv: [name('none')] }, pty),
      ).rejects.toMatchObject({ code: 'tool.unavailable' });
    },
  );

  it.runIf(there)('tells who listens and whose child it is', { timeout: 60_000 }, async () => {
    const found = await host.driver.native?.listeners();
    if (tier === 'powershell')
      expect(found).toEqual({
        sockets: [
          { address: '127.0.0.1', port: 4321, pid: 77 },
          { address: '::1', port: 4322, pid: 77 },
        ],
        processes: [
          { pid: 77, parent: 70, name: 'node.exe' },
          { pid: 70, parent: 4, name: 'cmd.exe' },
        ],
      });
    else expect(found?.processes.length).toBeGreaterThan(0);
  });

  it.runIf(there)(
    'L09 §5.15: says which files a command changed, whatever time it gave them',
    { timeout: 120_000 },
    async () => {
      const { driver } = host;
      await mkdir(join(at, 'look', 'cache'), { recursive: true });
      await mkdir(join(at, 'look', 'moved'));
      for (const one of ['same', 'written', 'moved/inner', 'cache/x'])
        await writeFile(join(at, 'look', one), 'one');
      const look = { roots: [name('look')], quiet: [`${name('look')}/cache`] };
      const note = async (n: number, change: () => Promise<unknown>) => {
        await driver
          .start(id(n), driver.boxes.noted(id(n), sleeps(1), look), {})
          .then(({ ended }) => ended);
        await change();
        return driver.boxes.changed(id(n));
      };
      expect(await note(30, async () => undefined)).toEqual([]);
      const { atime, mtime } = await stat(join(at, 'look', 'written'));
      const found = await note(31, async () => {
        await writeFile(join(at, 'look', 'written'), 'two');
        await utimes(join(at, 'look', 'written'), atime, mtime);
        await rename(join(at, 'look', 'moved'), join(at, 'look', 'there [1]'));
        await writeFile(join(at, 'look', 'cache', 'x'), 'two');
        await rm(join(at, 'look', 'same'));
      });
      expect(found.map(({ path }) => path).sort()).toEqual([
        name('look\\there [1]\\inner'),
        name('look\\written'),
      ]);
      expect(found.find(({ path }) => path.endsWith('written'))?.sha256).toBe(
        createHash('sha256').update('two').digest('hex'),
      );
      // Nobody looked before this one, so nobody can say.
      await expect(driver.boxes.changed(id(32))).rejects.toMatchObject({
        code: 'guardrail.scope_race',
      });
      await driver.discard([id(31)]);
      await expect(driver.boxes.changed(id(31))).rejects.toThrow();
    },
  );

  it.runIf(there)('shows the folders for a choice', { timeout: 60_000 }, async () => {
    await mkdir(join(at, 'pick', 'inner'), { recursive: true });
    await writeFile(join(at, 'pick', 'file'), '');
    const expected = { entries: [{ name: 'inner', kind: 'dir' }], truncated: false };
    for (const path of ['~\\work\\pick', '~/work/pick', name('pick')])
      expect(await browseHost(host.driver, path)).toEqual(expected);
    await expect(browseHost(host.driver, name('none'))).rejects.toMatchObject({
      code: 'host.path_denied',
    });
  });
});
