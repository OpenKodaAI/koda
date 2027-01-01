import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { powershell } from '../../../../test/fake-windows/runner';
import { realClock } from '../../kernel';
import type { HostChannel, HostCommand } from '../ports';
import { WINDOWS_COMMAND } from '../script';
import { askOnce } from './ask';
import { framed, HEART } from './frames';
import { helperTier, scriptTier } from './launch';
import { psq } from './shell';
import { realWindows, type RealWindows } from './testing-real';
import { requestOf } from './work';

/**
 * Both tiers on a real Windows with its own OpenSSH Server (L24b §5.30, L08 §5.7). This runs in the
 * CI job `ssh-windows` alone, because what it looks at is nowhere else: job objects, scheduled
 * tasks, pipes with an owner, `cmd.exe` and the console.
 */

const LONG = 180_000;
const never = new AbortController().signal;
const CANARY = 'canary-7d1f04c2';
const PRINT = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

describe.each([
  { tier: 'winsup', blocked: false },
  { tier: 'powershell', blocked: true },
] as const)('a real Windows host with $tier', ({ tier, blocked }) => {
  let host: RealWindows;
  let cwd: string;
  /** Both tiers work in the folder of one person, and a name of a command is used once. */
  const id = (n: number) =>
    `prc_01J00000000000000000000${blocked ? '1' : '0'}${String(n).padStart(2, '0')}`;
  beforeAll(async () => {
    host = await realWindows(blocked);
    cwd = host.folder('driver');
  }, LONG);
  afterAll(() => host?.close());

  const node = (code: string, ...args: string[]): HostCommand => ({
    argv: [process.execPath, '-e', code, ...args],
    cwd,
    env: {},
  });
  async function says(command: HostCommand): Promise<string> {
    const { stdout, exited } = await host.driver.run(command, { class: 'short' });
    const said = await text(stdout);
    expect((await exited).code).toBe(0);
    return said;
  }
  const by = async () => {
    if (tier === 'powershell') return scriptTier;
    const found = await host.driver.script(
      `(Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.koda\\bin') -Recurse -Filter koda-winsup.exe | Select-Object -First 1).FullName`,
      { timeoutMs: 60_000, signal: never },
    );
    return helperTier(found.stdout.trim());
  };
  async function createdOf(pid: number): Promise<number | null> {
    const use = { class: 'control', timeoutMs: 30_000 } as const;
    const said = await askOnce(host.link, realClock, await by(), ['proc'], { pid }, use);
    return (said as { created: number | null }).created;
  }

  it(
    'L24b AC 81, L08 AC 33: says which tier it is and what that one cannot do',
    { timeout: LONG },
    async () => {
      const { watch, windows } = await host.driver.traits();
      expect({ watch, ...windows }).toMatchObject(
        tier === 'winsup'
          ? { driver: tier, watch: 'native', treeKill: 'job', atomicWrite: 'write-through' }
          : { driver: tier, watch: 'polling', treeKill: 'taskkill', atomicWrite: 'replace' },
      );
      expect(windows).toMatchObject({ durableTerminals: false, gitCredential: 'env' });
      const nothing = { argv: ['cmd.exe', '/d', '/c', 'exit', '0'], cwd, env: {} };
      const place = { dir: host.driver.scratch, id: `probe-${tier}`, job: `koda-tests-${tier}` };
      const use = { class: 'short', timeoutMs: 60_000 } as const;
      const asked = requestOf(nothing, place);
      const left = await askOnce(host.link, realClock, await by(), ['detach', 'run'], asked, use);
      // The server lets a process leave the job of the connection, whoever signs in.
      expect(left).toMatchObject({ via: expect.stringMatching(/^(?:wmi|breakaway)$/) as string });
      expect(windows?.detach).toBe((left as { via: string }).via);
    },
  );

  it(
    'L24b AC 50, L08 AC 33: gives a program and a batch file each argument as it is',
    { timeout: LONG },
    async () => {
      const args = [
        ...['a" & calc & "', '%PATH%', '"; Remove-Item C:\\ -Recurse #', 'a & b', '!x!', '^', 'x^'],
        ...['end\\', 'a b\\', 'a\\"b', '$(whoami)', '`n', '', 'ü€😀'],
      ];
      expect(JSON.parse(await says(node(PRINT, '--', ...args)))).toEqual(args);

      // The batch file hands on what it got.
      const batch = join(cwd, 'echo it.cmd');
      writeFileSync(batch, `@"${process.execPath}" "%~dp0print.js" %*\r\n`);
      writeFileSync(join(cwd, 'print.js'), PRINT.replace('slice(1)', 'slice(2)'));
      const plain = ['a & b', '!x!', '^', 'a|b', '<in', '>out', '(x)', '%PATH%', '100%'];
      expect(JSON.parse(await says({ argv: [batch, ...plain], cwd, env: {} }))).toEqual(plain);
      const quotes = ['a" & echo {} & "', 'a"b', 'end\\', 'a\\"b', '"', '', 'ü€😀', '!PATH!'];
      expect(JSON.parse(await says({ argv: [batch, ...quotes], cwd, env: {} }))).toEqual(quotes);
      // `%1` is one argument, also with a quote and a `!` in it.
      const first = join(cwd, 'first.cmd');
      writeFileSync(first, `@"${process.execPath}" "%~dp0print.js" %1\r\n`);
      const one = '!x! ^ %PATH% & "y"';
      expect(JSON.parse(await says({ argv: [first, one, 'two'], cwd, env: {} }))).toEqual([one]);
      // It would end the line, and what follows would be a command.
      await expect(says({ argv: [batch, 'a\r\necho b'], cwd, env: {} })).rejects.toThrow();
      expect(new Set(host.requests)).toEqual(new Set([WINDOWS_COMMAND]));
    },
  );

  it(
    'L24b AC 51: finds a command after a cut and ends it with its child',
    { timeout: LONG },
    async () => {
      const child = `const c=require('node:child_process').spawn('ping',['-n','60','127.0.0.1']);
      console.log(c.pid);setTimeout(()=>{},60000)`;
      const started = await host.driver.start(id(1), node(child), {});
      const [line] = (await once(started.stdout, 'data')) as [Buffer];
      const pid = Number(line.toString().trim());
      const born = await createdOf(pid);
      expect(born).toBeGreaterThan(0);
      started.ended.catch(() => undefined);
      host.cut();
      await new Promise<void>((done) => realClock.setTimer(5_000, done));
      const next = await host.again({ open: [id(1)] });
      Object.assign(host, next);
      // The other tier has worked in the same folder before.
      expect(next.driver.found.filter((job) => job.id === id(1))).toEqual([
        { id: id(1), state: 'alive', identity: started.identity },
      ]);
      const follow = await next.driver.follow(id(1), { out: 0, err: 0 });
      expect(await next.driver.stop(started.identity, 0)).toBe(true);
      expect((await follow?.ended)?.code).toBe(137);
      expect(await createdOf(started.identity.pgid)).not.toBe(started.identity.startTime);
      expect(await createdOf(pid)).not.toBe(born);
    },
  );

  it(
    'L24b AC 81, L08 AC 33: keeps a secret out of tasks, arguments, files and logs',
    { timeout: LONG },
    async () => {
      const since = powershell('[DateTime]::Now.AddSeconds(-2).ToString("o")').trim();
      const command = { ...node('setTimeout(()=>{},30000)'), env: { TOKEN: CANARY } };
      const starting = host.driver.start(id(2), command, {});
      // While it starts, the task and the pipe of tier 2 are there.
      const early = powershell(SEEN);
      const started = await starting;
      started.ended.catch(() => undefined);
      expect(early + powershell(SEEN)).not.toContain(CANARY);
      expect(
        powershell(`$since=[DateTime]::Parse('${since}')
        foreach($log in 'Microsoft-Windows-PowerShell/Operational','Windows PowerShell'){
          Get-WinEvent -FilterHashtable @{LogName=$log;StartTime=$since} -ErrorAction SilentlyContinue | ForEach-Object { $_.Message }
        }`),
      ).not.toContain(CANARY);
      // The folder is of that person alone, so that person looks.
      const files = await host.driver.script(
        `$n=0
foreach($file in Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.koda') -Recurse -File -Force){
  $n++
  $in=New-Object IO.FileStream $file.FullName,'Open','Read','ReadWrite,Delete'
  $words=(New-Object IO.StreamReader $in,([Text.Encoding]::GetEncoding(28591))).ReadToEnd(); $in.Dispose()
  if($words.Replace([string][char]0,'').Contains(${psq(CANARY)})){ 'found '+$file.FullName }
}
"files $n"`,
        { timeoutMs: 60_000, signal: never },
      );
      expect(files.stdout).toMatch(/^files [1-9]\d*\s*$/);

      // The pipe took its one connection, so nobody gets another.
      const pipe = connect(`\\\\.\\pipe\\koda-${host.driver.namespace}-${id(2)}`);
      const [error] = (await once(pipe, 'error')) as [NodeJS.ErrnoException];
      expect(['ENOENT', 'EBUSY', 'EACCES', 'EPERM']).toContain(error.code);
      expect(await host.driver.stop(started.identity, 0)).toBe(true);
      expect(host.requests.join()).not.toContain(CANARY);
    },
  );

  it('L09 §5.9: knows a folder by its long name when it is asked for the short one', async () => {
    const long = `${cwd}\\one long name with more than twelve characters`;
    await host.driver.files.mkdir(long, 0o700);
    const { stdout } = await host.driver.script(
      `(New-Object -ComObject Scripting.FileSystemObject).GetFolder(${psq(long)}).ShortPath`,
      { timeoutMs: 60_000, signal: never },
    );
    const short = stdout.trim();
    expect(short).toMatch(/~\d/);
    expect(await host.driver.files.realpath(short)).toBe(await host.driver.files.realpath(long));
  });

  it(
    'L08 AC 33: ends the whole tree of a program with pipes when the link is cut',
    { timeout: LONG },
    async () => {
      const pair = await host.again();
      const child = `const c=require('node:child_process').spawn('ping',['-n','60','127.0.0.1']);
      console.log(c.pid);setTimeout(()=>{},60000)`;
      const pipes = await pair.driver.pipes(id(3), node(child));
      pipes.stderr.resume();
      const [line] = (await once(pipes.stdout, 'data')) as [Buffer];
      const pid = Number(line.toString().trim());
      const born = await createdOf(pid);
      expect(born).toBeGreaterThan(0);
      pipes.close();
      await expect.poll(() => createdOf(pid), { timeout: 60_000, interval: 500 }).not.toBe(born);
    },
  );

  it.runIf(tier === 'winsup')(
    'L24b AC 51: a terminal of `koda-winsup pty` comes back with what it showed',
    { timeout: LONG },
    async () => {
      const helper = await by();
      const pipe = `koda-${host.driver.namespace}-terminal`;
      const dir = host.driver.scratch;
      const keep = ['SystemRoot', 'PATH', 'ComSpec'];
      const request = {
        ...{ dir, id: 'terminal', job: `${host.driver.namespace}-terminal`, pipe },
        ...{ argv: ['cmd.exe', '/d'], cwd, keep, env: ['WHO=me'], cols: 80, rows: 24 },
      };
      const use = { class: 'short', timeoutMs: 60_000 } as const;
      await askOnce(host.link, realClock, helper, ['detach', 'pty'], request, use);
      async function attach(link = host.link) {
        const channel: HostChannel = await link.exec(WINDOWS_COMMAND, { class: 'long' });
        channel.exited.catch(() => undefined);
        channel.stdin.on('error', () => undefined);
        channel.stderr.resume();
        let seen = '';
        channel.stdout.on('data', (part: Buffer) => (seen += part.toString()));
        channel.stdin.write(`${helper.start(['attach'])}${JSON.stringify({ pipe })}\n${HEART}`);
        const shows = (words: string) =>
          expect.poll(() => seen, { timeout: 30_000 }).toContain(words);
        return { shows, send: (keys: string) => channel.stdin.write(framed(Buffer.from(keys))) };
      }
      const first = await attach();
      await first.shows('>');
      first.send('echo it is %WHO%\r');
      await first.shows('it is me');
      host.cut();
      Object.assign(host, await host.again());
      const second = await attach();
      await second.shows('it is me');
      second.send('exit\r');
      await expect
        .poll(
          () => askOnce(host.link, realClock, helper, ['attach'], { pipe }, use).catch(String),
          { timeout: 30_000, interval: 1_000 },
        )
        .toMatchObject({ error: 'not_found' });
    },
  );

  it(
    'L24b §5.31: an agent CLI has files that nobody else may read, and a port that leads here',
    { timeout: LONG },
    async () => {
      const { driver } = host;
      const hook = await driver.hook();
      expect(hook === undefined).toBe(tier === 'powershell');
      if (hook) {
        // Without words it only says how it is used. What counts is that Windows starts it.
        const { exited, stdout, stderr } = await driver.run(
          { argv: [hook], cwd, env: {} },
          { class: 'short' },
        );
        stdout.resume();
        stderr.resume();
        expect((await exited).code).toEqual(expect.any(Number));
      }
      const { folder } = await driver.programs.open(id(8));
      const file = `${folder}\\token`;
      const door = await driver.programs.listen(id(8), 'port', (stream) => {
        stream.on('error', () => undefined);
        stream.once('data', (said: Buffer) => stream.end(`heard ${said.toString()}`));
      });
      const code = `const c=require('net').connect(${String(door.port)},'127.0.0.1',()=>c.write(require('fs').readFileSync(process.argv[1])));
        c.on('data',(d)=>process.stdout.write(d));setInterval(()=>{},1000)`;
      const files = [{ name: 'token', body: 'the file' }];
      const pipes = await driver.pipes(id(8), { ...node(code, file), files });
      pipes.stderr.resume();
      let seen = '';
      pipes.stdout.on('data', (part: Buffer) => (seen += part.toString()));
      let stop = () => {};
      const beat = () => {
        pipes.stdin.write(HEART);
        stop = realClock.setTimer(5_000, beat);
      };
      beat();
      try {
        await expect.poll(() => seen, { timeout: 60_000 }).toBe('heard the file');
        const ask = `foreach($one in ${psq(folder)},${psq(file)}){ (((Get-Acl -LiteralPath $one).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique) -join ' ') }
([Security.Principal.WindowsIdentity]::GetCurrent()).User.Value`;
        const { stdout } = await driver.script(ask, { timeoutMs: 60_000, signal: never });
        const [ofFolder, ofFile, me = ''] = stdout.trim().split(/\r?\n/);
        const both = ['S-1-5-18', me].sort();
        expect([ofFolder, ofFile].map((said) => said?.split(' ').sort())).toEqual([both, both]);
      } finally {
        stop();
        pipes.close();
        await door.close();
      }
      const closed = pipes.exited.then(JSON.stringify, String);
      try {
        await expect
          .poll(() => driver.files.stat(folder), { timeout: 60_000, interval: 500 })
          .toBeNull();
      } catch (error) {
        // The log of the job is all that a reader has.
        const later = new Promise((done) => realClock.setTimer(1_000, () => done('still open')));
        const facts = [
          `the channel: ${String(await Promise.race([closed, later]))}`,
          `the folder now: ${await driver.programs.close(id(8)).then(() => 'gone', String)}`,
          powershell(SEEN),
        ];
        console.error(facts.join('\n'));
        throw error;
      }
    },
  );
});

/** Every task and the arguments of every process, as an administrator sees them. */
const SEEN = `$ErrorActionPreference='SilentlyContinue'
Get-ScheduledTask | Where-Object { $_.TaskName -like 'koda*' } | ForEach-Object { Export-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath }
Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }`;
