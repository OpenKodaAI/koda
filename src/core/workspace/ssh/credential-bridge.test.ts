import { execFile, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { fakeDriver } from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { hostCredentialBridge } from './credential-bridge';

const run = promisify(execFile);
const POLL = { timeout: 20_000, interval: 20 };

/** Git of this computer in the place of the one on the host. The bridge does not see a difference. */
function fill(helperPath: string, request: string, path = process.env['PATH']) {
  const child = run(
    'git',
    [
      ...['-c', 'credential.helper=', '-c', `credential.helper=${helperPath}`],
      ...['-c', 'credential.useHttpPath=true', 'credential', 'fill'],
    ],
    { env: { PATH: path, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
  );
  child.child.stdin?.end(request);
  return child;
}
const ask = (host: string) => `protocol=https\nhost=${host}\npath=acme/app\n\n`;

async function bridged(
  answer: (request: string) => Promise<string>,
  ssh?: Parameters<typeof fakeDriver>[0],
) {
  const host = await fakeDriver(ssh);
  const abort = new AbortController();
  const options = { id: 'crd_00000001', signal: abort.signal, answer };
  const bridge = await hostCredentialBridge(host.driver, realClock, options);
  onTestFinished(() => bridge.dispose());
  return { ...host, abort, bridge, folder: dirname(bridge.helperPath) };
}

it.skipIf(process.platform === 'win32')(
  'Git on a host asks through a private folder and may ask again',
  async () => {
    const requests: string[] = [];
    const t = await bridged(async (request) => {
      requests.push(request);
      return request.includes('host=forge.example')
        ? 'username=ada\npassword=p$a\\s"s`\'d\n\n'
        : '';
    });
    expect(t.folder).toBe(join(t.driver.scratch, 'crd_00000001.cred.d'));
    expect(statSync(t.folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(t.folder).sort()).toEqual(['answer', 'ask', 'credential']);

    const found = await Promise.all(
      [1, 2, 3].map(() => fill(t.bridge.helperPath, ask('forge.example'))),
    );
    for (const { stdout } of found)
      expect(stdout).toContain('username=ada\npassword=p$a\\s"s`\'d\n');
    await expect(fill(t.bridge.helperPath, ask('evil.example'))).rejects.toThrow();
    expect(requests).toHaveLength(4);
    expect(requests[0]).toMatch(
      /^(?:[\w[\]]+=.*\n)*protocol=https\nhost=forge\.example\npath=acme\/app\n/,
    );

    // What Git asks to keep or to forget is not even heard.
    await run(t.bridge.helperPath, ['store']);
    await run(t.bridge.helperPath, ['erase']);
    expect(requests).toHaveLength(4);

    await t.bridge.dispose();
    expect(existsSync(t.folder)).toBe(false);
  },
);

it.skipIf(process.platform === 'win32')(
  'R5629: three helpers take turns where two programs can make one folder',
  async () => {
    const t = await bridged(async (request) =>
      request.includes('path=acme/app') ? 'username=ada\npassword=one\n\n' : '',
    );
    // The `mkdir` of uutils 0.10 looks first and then takes a folder of somebody else for its own.
    const tools = join(t.driver.home, 'tools');
    mkdirSync(tools);
    writeFileSync(join(tools, 'mkdir'), '#!/bin/sh\nexec /bin/mkdir -p "$@"\n', { mode: 0o755 });
    const path = `${tools}:${process.env['PATH'] ?? ''}`;
    const found = await Promise.all(
      [1, 2, 3, 4].map(() => fill(t.bridge.helperPath, ask('forge.example'), path)),
    );
    for (const { stdout } of found) expect(stdout).toContain('username=ada\npassword=one\n');
  },
);

it.skipIf(process.platform === 'win32')(
  'the folder goes away with the link, and a helper that waits ends',
  async () => {
    const t = await bridged(() => new Promise(() => undefined));
    const waiting = fill(t.bridge.helperPath, ask('forge.example')).then(
      () => 'answered',
      () => 'none',
    );
    await expect.poll(() => existsSync(join(t.folder, 'turn')), POLL).toBe(true);
    t.host.link.cut();
    await expect.poll(() => existsSync(t.folder), POLL).toBe(false);
    expect(await waiting).toBe('none');
  },
);

it.skipIf(process.platform === 'win32')(
  'R5318: a shell whose printf is another program never gets the token',
  async () => {
    const t = await fakeDriver();
    // What a shell without its own says of the name.
    const elsewhere = 'command() { echo /usr/bin/printf; }\n';
    const written: string[] = [];
    const script: typeof t.driver.script = async (text, options) => {
      const said = await t.driver.script(elsewhere + text, options);
      if (text.includes('late-token')) written.push(said.code === 0 ? 'written' : 'refused');
      return said;
    };
    const abort = new AbortController();
    const bridge = await hostCredentialBridge({ ...t.driver, script }, realClock, {
      id: 'crd_00000002',
      signal: abort.signal,
      answer: () => Promise.resolve('username=ada\npassword=late-token\n\n'),
    });
    onTestFinished(() => bridge.dispose());
    const waiting = fill(bridge.helperPath, ask('forge.example')).catch(() => undefined);
    await expect.poll(() => written, POLL).toEqual(['refused']);
    abort.abort();
    await waiting;
  },
);

it.skipIf(process.platform === 'win32')('nothing of it stays when the host kills it', async () => {
  const t = await bridged(() => Promise.resolve(''));
  const running = async () =>
    (await run('pgrep', ['-f', t.folder]).catch(() => ({ stdout: '' }))).stdout.split('\n');
  const [first] = await running();
  process.kill(Number(first), 'SIGKILL');
  await expect.poll(async () => (await running()).filter(Boolean), POLL).toEqual([]);
});

it.skipIf(process.platform === 'win32')(
  'an answer that comes after the end of the call goes nowhere',
  async () => {
    let answer: (words: string) => void = () => undefined;
    const t = await bridged(() => new Promise((resolve) => (answer = resolve)));
    const waiting = fill(t.bridge.helperPath, ask('forge.example')).catch(() => undefined);
    await expect.poll(() => existsSync(join(t.folder, 'turn')), POLL).toBe(true);
    t.abort.abort();
    await expect.poll(() => existsSync(t.folder), POLL).toBe(false);
    await waiting;
    answer('username=ada\npassword=late\n\n');
    // The bridge has asked its answer by then, and starts nothing on the host with it.
    const started = t.host.log.commands.length;
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.host.log.commands).toHaveLength(started);
  },
);

it.skipIf(process.platform === 'win32')(
  'a helper that comes to the answer while the call ends does not wait for ever',
  async () => {
    // A slow `rm` on the host: the helper asks for its answer while the folder is taken away.
    const tools = tempDir('koda-slow-rm-');
    onTestFinished(tools.cleanup);
    const begun = join(tools.path, 'begun');
    writeFileSync(
      join(tools.path, 'rm'),
      `#!/bin/sh\ncase $* in *.cred.d) echo rm >> ${begun}; sleep 1 ;; esac\nexec /bin/rm "$@"\n`,
      { mode: 0o755 },
    );
    const env = { PATH: `${tools.path}:${process.env['PATH'] ?? ''}` };
    const t = await bridged(() => Promise.resolve(''), { env });
    const helper = spawn(t.bridge.helperPath, ['get'], { stdio: ['pipe', 'ignore', 'ignore'] });
    onTestFinished(() => void helper.kill('SIGKILL'));
    const ended = new Promise((resolve) => helper.once('exit', () => resolve('ended')));
    await expect.poll(() => existsSync(join(t.folder, 'turn')), POLL).toBe(true);
    t.abort.abort();
    // One is of the bridge itself, unless the host has killed it, the other one of the call.
    const removals = () => (existsSync(begun) ? readFileSync(begun, 'utf8').length / 3 : 0);
    await expect.poll(removals, POLL).toBeGreaterThan(0);
    for (let turn = 0; turn < 60 && removals() < 2; turn += 1) await delay(50);
    helper.stdin.end(ask('forge.example'));
    expect(await Promise.race([ended, delay(10_000, 'waits')])).toBe('ended');
  },
);

it.skipIf(process.platform === 'win32')(
  'what an old call left is swept, and the folder of another call stays',
  async () => {
    const { driver } = await fakeDriver();
    const [old, other] = ['old', 'other'].map((name) => join(driver.scratch, `${name}.cred.d`));
    mkdirSync(old ?? '');
    mkdirSync(other ?? '');
    const past = realClock.now() / 1_000 - 3_600;
    utimesSync(old ?? '', past, past);
    const { signal } = new AbortController();
    const answer = () => Promise.resolve('');
    const bridge = await hostCredentialBridge(driver, realClock, {
      id: 'crd_00000002',
      signal,
      answer,
    });
    await bridge.dispose();
    expect(readdirSync(driver.scratch).filter((name) => name.endsWith('.cred.d'))).toEqual([
      'other.cred.d',
    ]);
  },
);
