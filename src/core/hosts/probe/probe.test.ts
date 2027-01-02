import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { realClock } from '../../kernel';
import type { ExecHandler } from '../../../../test/fake-ssh';
import { fakeLink } from '../ssh/testing';
import { WINDOWS_COMMAND } from '../script';
import { fakeWindows, hasPowerShell, windowsName } from '../windows/testing';
import { readFacts } from './facts';
import { detectPlatform, probeHost } from '.';

const mac = process.platform === 'darwin';
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
async function open(options: Parameters<typeof fakeLink>[0] = {}) {
  const fake = await fakeLink(options);
  closers.push(fake.close);
  return fake;
}

/** A host whose login programs are these scripts. */
async function programs(scripts: Readonly<Record<string, string>>) {
  const home = await mkdtemp(join(tmpdir(), 'koda-probe-home-'));
  const bin = join(home, 'bin');
  await mkdir(bin);
  await mkdir(join(home, 'tmp'));
  for (const [name, text] of Object.entries(scripts))
    await writeFile(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  // Only a login shell reads this file, as on a computer whose tools were set up in it.
  await writeFile(
    join(home, '.profile'),
    `PATH="${bin}:/usr/bin:/bin:/usr/sbin"\nexport XDG_CONFIG_HOME=/srv/config\n`,
  );
  return { home, bin, env: { SHELL: '/bin/sh', TMPDIR: join(home, 'tmp') } };
}

/** These programs of this computer, and no other ones. */
async function linkTools(bin: string, names: readonly string[]) {
  for (const name of names) {
    const found = ['/usr/bin', '/bin']
      .map((dir) => join(dir, name))
      .find((path) => existsSync(path));
    if (found && !existsSync(join(bin, name))) await symlink(found, join(bin, name));
  }
}

const says =
  (
    match: (command: string) => boolean,
    output: string,
    { stderr = '', code = 0 } = {},
  ): ExecHandler =>
  ({ command, stream, stderr: errors, exit }) => {
    if (!match(command)) return false;
    stream.resume();
    if (stderr) errors.write(stderr);
    stream.write(output);
    exit(code);
    return true;
  };
const posix = (command: string) => command === '/bin/sh -s';
const windows = (command: string) => command === WINDOWS_COMMAND;

describe('the platform of a host', () => {
  it('L24b AC 49: finds a POSIX host with one fixed command, past what a login file prints', async () => {
    const { link, host } = await open({ home: (await programs({})).home });
    // The host is this computer.
    const system = mac ? 'Darwin' : 'Linux';
    expect(await detectPlatform(link, realClock)).toEqual({ platform: 'posix', system });
    expect(host.log.commands.map(({ command }) => command)).toEqual(['/bin/sh -s']);
    const noisy = await open({
      handlers: [says(posix, 'Welcome!\nkoda-ok windows no\r\nkoda-ok posix Darwin\r\n')],
    });
    expect(await detectPlatform(noisy.link, realClock)).toEqual({
      platform: 'posix',
      system: 'Darwin',
    });
  });

  it('L24b AC 49: sends no POSIX command to a server that says it is Windows', async () => {
    const { link, host } = await open({
      ident: 'OpenSSH_for_Windows_9.5',
      handlers: [says(windows, 'koda-ok windows 10.0.20348.0\r\n')],
    });
    expect(await detectPlatform(link, realClock)).toEqual({
      platform: 'windows',
      system: '10.0.20348.0',
    });
    expect(host.log.commands.map(({ command }) => command)).toEqual([WINDOWS_COMMAND]);
  });

  it('L24b AC 49: tries Windows when the POSIX command does not answer, whatever the server is', async () => {
    const { link } = await open({
      handlers: [
        says(posix, '', { stderr: 'The system cannot find the path specified.', code: 1 }),
        says(windows, 'koda-ok windows 10.0.26100.0'),
      ],
    });
    expect((await detectPlatform(link, realClock)).platform).toBe('windows');
  });

  it('L24b AC 49: names what it found when it is neither, and leaves it alone', async () => {
    const { link, host } = await open({
      ident: 'Cisco-1.25',
      handlers: [says(() => true, '', { stderr: '\u001b[1m% Invalid input\u0007\n', code: 1 })],
    });
    await expect(detectPlatform(link, realClock)).rejects.toMatchObject({
      code: 'host.unsupported_platform',
      messageRef: { params: { banner: 'Cisco-1.25', line: '[1m% Invalid input' } },
    });
    expect(host.log.commands).toHaveLength(2);
  });

  it('L24b §5.30: names the policy that stops the bootstrap', async () => {
    const { link } = await open({
      ident: 'OpenSSH_for_Windows_9.5',
      handlers: [
        says(windows, '', {
          stderr: 'Cannot create type. Only core types are supported in this language mode.',
          code: 1,
        }),
      ],
    });
    await expect(detectPlatform(link, realClock)).rejects.toMatchObject({
      code: 'host.windows_policy',
      messageRef: { params: { policy: 'ConstrainedLanguage' } },
    });
  });
});

describe('the probe of a host', () => {
  it.skipIf(process.platform === 'win32')(
    'L24b AC 6: reports the programs of the login shell, their versions and the forwards',
    async () => {
      const at = await programs({
        git: 'echo "git version 2.47.1"',
        tmux: 'exit 0',
        claude: 'echo "2.1.0 (Claude Code)"',
        codex: 'exit 3',
        gh: 'echo "gh version 2.89.0 (2026-01-01)"; echo "https://example.invalid"',
        ...{ bwrap: 'exit 1', 'sandbox-exec': 'exit 1' },
        node: 'sleep 30',
      });
      const { link } = await open({ home: at.home, env: at.env });
      const facts = await probeHost(link, realClock);
      expect(facts).toMatchObject({
        platform: 'posix',
        os: mac ? 'Darwin' : 'Linux',
        arch: expect.stringMatching(/^(x86_64|aarch64|arm64)$/) as string,
        shell: '/bin/sh',
        git: '2.47.1',
        tmux: true,
        watch: 'polling',
        sandbox: {
          mechanism: null,
          relay: mac,
          reasonKey: `guardrails.sandbox.reason.${mac ? 'seatbelt_failed' : 'userns_restricted'}`,
        },
        forwards: { remoteTcp: true, streamLocal: true },
        agentClis: [
          { name: 'claude', version: '2.1.0', path: join(at.bin, 'claude') },
          { name: 'codex', version: null, path: join(at.bin, 'codex') },
        ],
        forgeClis: [{ name: 'gh', version: '2.89.0' }],
        // Somebody can be logged in at the Mac that runs the tests.
        display: {
          kind: mac ? (expect.toBeOneOf(['aqua', null]) as string) : null,
          permissions: null,
        },
        folders: { home: await realpath(at.home), config: '/srv/config' },
      });
      // It did not answer in five seconds, so its version stays unknown.
      expect(facts.node).toBeUndefined();
      expect(facts.cpus).toBeGreaterThan(0);
      expect(facts.memTotalBytes).toBeGreaterThan(1_000_000);
      // The folder of the socket test is gone again.
      expect(await readdir(join(at.home, 'tmp'))).toEqual([]);
    },
    60_000,
  );

  it.skipIf(process.platform === 'win32')(
    'L24b AC 6: a server without forwarding is a fact of the host, and no failure',
    async () => {
      const at = await programs({ bwrap: 'shift 9; exec "$@"' });
      const { link } = await open({ home: at.home, env: at.env, forwarding: false });
      expect(await probeHost(link, realClock)).toMatchObject({
        forwards: { remoteTcp: false, streamLocal: false },
        sandbox: { mechanism: mac ? 'seatbelt' : 'bwrap', relay: false },
      });
    },
  );
});

describe.skipIf(process.platform === 'win32')('the screen of a Mac', () => {
  it.each([
    ['is there while this user is logged in at it', process.getuid?.() ?? 0, 'aqua'],
    ['is not there for the user of somebody else', 0x7ffffff0, null],
    ['is not there when nobody can say whose it is', '', null],
  ])('L23 §5.11: %s', async (_, owner, kind) => {
    const at = await programs({
      uname: 'case $1 in -m) echo arm64 ;; *) echo Darwin ;; esac',
      // The one of a Mac. The `stat` of Linux knows these words in another sense.
      stat: `[ "$*" = "-f %u /dev/console" ] && echo ${owner}`,
      ...{ sysctl: 'echo 8', sw_vers: 'echo 15.1', 'sandbox-exec': 'exit 1' },
    });
    const env = { ...at.env, PATH: `${at.bin}:/usr/bin:/bin` };
    const { link } = await open({ home: at.home, env });
    expect(await probeHost(link, realClock)).toMatchObject({
      os: 'Darwin',
      arch: 'arm64',
      display: { kind, permissions: null },
    });
  });
});

describe.skipIf(process.platform === 'win32')('a system that no bundle is built for', () => {
  const FITS = 'case $* in *serialize*) exit 0 ;; *--version) echo v24.12.0 ;; esac';
  it.each([
    ['FreeBSD', 'amd64', { node: FITS, script: 'exit 0' }, { node: true, script: true }],
    ['Linux', 'armv7l', { node: 'echo v22.1.0; exit 1', script: 'exit 0' }, { script: true }],
    ['OpenBSD', 'riscv64', { node: 'exec sleep 300' }, {}],
  ])(
    'L24b §5.29: says what the bundle for %s on %s needs of it',
    async (os, arch, own, needs) => {
      const at = await programs({
        ...{ uname: `case $1 in -m) echo ${arch} ;; *) echo ${os} ;; esac` },
        ...own,
      });
      // Only the folder of the test and what the script itself needs, so `script` can be missing.
      const tools =
        'cat cut date df env getent grep head id kill mktemp pkill printenv rm sed sh sleep tail tr who';
      await linkTools(at.bin, tools.split(' '));
      await writeFile(join(at.home, '.profile'), `PATH="${at.bin}"\n`);
      const { link } = await open({ home: at.home, env: { ...at.env, PATH: at.bin } });
      expect(await probeHost(link, realClock)).toMatchObject({
        ...{ platform: 'posix', os, arch },
        portable: { node: false, script: false, ...needs },
        sandbox: { mechanism: null, relay: false },
      });
      // A `node` that never answers gets ten seconds.
    },
    60_000,
  );
});

it.runIf(hasPowerShell)(
  'L24b §5.30: a Windows host says its memory to a user who is no administrator',
  { timeout: 60_000 },
  async () => {
    const there = await fakeWindows('powershell');
    try {
      expect(await probeHost(there.link, realClock)).toMatchObject({
        platform: 'windows',
        folders: { home: windowsName(there.home) },
        memTotalBytes: 17_174_360_064,
      });
      expect(there.ran.at(-1)).not.toMatch(/Cim|Wmi/);
    } finally {
      await there.close();
    }
  },
);

const read = (platform: 'posix' | 'windows', lines: string[]) =>
  readFacts(platform, [...lines, 'done 1'].map((line) => `koda-probe ${line}`).join('\n'), {
    forwards: { remoteTcp: true, streamLocal: false },
    now: 0,
    bridged: () => true,
  });

describe('what a probe says', () => {
  it('L24b §5.8: takes nothing that the script did not write', () => {
    const facts = read('posix', [
      'os Darwin',
      'arch arm64',
      'home /Users/ada',
      'config relative/folder',
      'cpus many',
      'memBytes 1e9',
      'agent claude 2.1.0 not/a/path',
      'agent other 1 /usr/bin/other',
      'agent grok  /opt/my tools/grok',
      'git ; rm -rf /',
      'sandbox seatbelt',
    ]);
    expect(facts).toMatchObject({
      folders: { home: '/Users/ada' },
      cpus: null,
      memTotalBytes: null,
      agentClis: [{ name: 'grok', version: null, path: '/opt/my tools/grok' }],
      sandbox: { mechanism: 'seatbelt', relay: true },
    });
    expect(facts?.git).toBeUndefined();
    expect(facts?.osVersion).toBeUndefined();
    expect(
      read('posix', ['os Darwin', 'arch arm64', 'home /Users/ada', 'osver 15.1']),
    ).toMatchObject({
      osVersion: '15.1',
    });
    expect(
      readFacts('posix', 'koda-probe os Linux', {
        forwards: { remoteTcp: true, streamLocal: true },
        now: 0,
        bridged: () => true,
      }),
    ).toBeUndefined();
  });

  it('L24b AC 66: the way out of a sandbox takes a forward and a program for the host', () => {
    const of = (streamLocal: boolean, bridged: boolean, sandbox = 'bwrap') =>
      readFacts(
        'posix',
        ['os Linux', 'arch aarch64', 'glibc 2.31', `sandbox ${sandbox}`, 'done 1']
          .map((line) => `koda-probe ${line}`)
          .join('\n'),
        {
          forwards: { remoteTcp: true, streamLocal },
          now: 0,
          bridged: (target) => bridged && target === 'linux-arm64',
        },
      )?.sandbox;
    expect(of(true, true)).toEqual({ mechanism: 'bwrap', relay: true });
    expect(of(false, true)).toEqual({ mechanism: 'bwrap', relay: false });
    expect(of(true, false)).toEqual({ mechanism: 'bwrap', relay: false });
    expect(of(true, true, 'bwrap_missing')).toEqual({
      mechanism: null,
      relay: true,
      reasonKey: 'guardrails.sandbox.reason.bwrap_missing',
    });
  });

  it('L24b §5.29: speaks of the `portable` bundle only for a system that takes it', () => {
    const of = (platform: 'posix' | 'windows', os: string, arch: string, ...said: string[]) =>
      read(platform, [`os ${os}`, `arch ${arch}`, 'home /x', 'glibc 2.31', ...said])?.portable;
    expect(of('posix', 'FreeBSD', 'amd64')).toEqual({ node: false, script: false });
    expect(of('posix', 'FreeBSD', 'amd64', 'portable node', 'portable script')).toEqual({
      node: true,
      script: true,
    });
    expect(of('posix', 'Linux', 'x86_64', 'portable node')).toBeUndefined();
    expect(of('posix', 'Darwin', 'arm64', 'portable node')).toBeUndefined();
    expect(of('posix', 'CYGWIN_NT-10.0', 'x86_64', 'portable node')).toBeUndefined();
    expect(of('windows', 'Windows 10.0.26100.0', 'ARM64', 'portable node')).toBeUndefined();
  });

  it('L23 §5.11: believes a system only the kind of screen that it can have', () => {
    const kind = (platform: 'posix' | 'windows', os: string, said: string) =>
      read(platform, [`os ${os}`, 'arch x86_64', 'home /x', `display ${said}`])?.display.kind;
    expect(kind('posix', 'Darwin', 'aqua')).toBe('aqua');
    expect(kind('posix', 'Linux', 'x11')).toBe('x11');
    expect(kind('posix', 'FreeBSD', 'x11')).toBe('x11');
    expect(kind('windows', 'Windows 10.0.26100.0', 'win-interactive')).toBe('win-interactive');
    for (const [os, said] of [
      ...[['Darwin', 'x11'] as const, ['Linux', 'aqua'] as const, ['Linux', 'other'] as const],
      ['constructor', 'win-interactive'] as const,
    ])
      expect(kind('posix', os, said)).toBeNull();
    expect(kind('windows', 'Windows 10.0.26100.0', 'x11')).toBeNull();
  });

  it('L24b §5.30: a Windows host starts with the tier that uploads nothing', () => {
    expect(
      read('windows', [
        'mode FullLanguage',
        'os Windows 10.0.20348.0',
        'arch AMD64',
        'home C:\\Users\\ada',
        'config C:\\Users\\ada\\AppData\\Roaming',
        'data \\\\server\\ada',
        'shell powershell 5.1.20348.1',
        'agent claude 2.1.0 C:\\Users\\ada\\AppData\\Roaming\\npm\\claude.cmd',
        'memBytes 17179869184',
        'cpus 8',
        'detach scheduled-task',
      ]),
    ).toMatchObject({
      folders: { home: 'C:\\Users\\ada', config: 'C:\\Users\\ada\\AppData\\Roaming' },
      cpus: 8,
      memTotalBytes: 17_179_869_184,
      agentClis: [{ name: 'claude', path: 'C:\\Users\\ada\\AppData\\Roaming\\npm\\claude.cmd' }],
      sandbox: { reasonKey: 'guardrails.sandbox.reason.host_unsupported' },
      windows: { driver: 'powershell', detach: 'scheduled-task', durableTerminals: false },
    });
    expect(() => read('windows', ['mode ConstrainedLanguage'])).toThrow(
      expect.objectContaining({ code: 'host.windows_policy' }),
    );
  });
});
