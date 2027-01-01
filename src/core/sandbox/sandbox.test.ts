import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir, testKernel } from '../kernel/testing';
import { createSandbox, commandLine, proxyExports } from './sandbox';
import { isRestrictingUbuntu, probeSandbox } from './status';
import { observeWrites } from './scan';
import { fakeBackend, fakeProbe } from './testing';

const UBUNTU_2404 = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
const OK = { exitCode: 0 };

function sandboxWith(
  platform: NodeJS.Platform,
  probe = fakeProbe({ bwrap: OK, socat: OK, rg: OK }),
) {
  const backend = fakeBackend();
  const sandbox = createSandbox({
    platform,
    probe,
    backend,
    logger: testKernel().logger,
    context: () => ({ home: '/home/u', dataDirs: ['/home/u/.koda'], denylist: [] }),
    listDir: () => [],
    osRelease: () => UBUNTU_2404,
  });
  return { sandbox, backend };
}

const request = {
  command: 'npm',
  args: ['install', "it's"],
  cwd: '/w',
  env: { PATH: '/usr/bin' },
  profile: {
    readRoots: [],
    writeRoots: ['/w'],
    proxyPort: 4100,
    proxyUrl: 'http://koda:TOKEN123@127.0.0.1:4100',
  },
};

describe('sandbox status probe (L09 §5.10)', () => {
  it('Linux with bwrap, user namespaces and socat is active', async () => {
    const outcome = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK, socat: OK, rg: OK }),
      osRelease: () => null,
    });
    expect(outcome).toEqual({ status: 'active', reason: null, reasonKey: null });
  });

  it('a missing ripgrep is unavailable with reason rg_missing (the library needs it on Linux)', async () => {
    const outcome = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK, socat: OK }),
      osRelease: () => null,
    });
    expect(outcome).toEqual({
      status: 'unavailable',
      reason: 'rg_missing',
      reasonKey: 'guardrails.sandbox.reason.rg_missing',
    });
  });

  it('the probe runs the very ripgrep the library will be given, and a broken one is rg_missing', async () => {
    const ok = fakeProbe({ bwrap: OK, socat: OK, '/opt/koda/rg': OK });
    const active = await probeSandbox({
      platform: 'linux',
      probe: ok,
      osRelease: () => null,
      ripgrep: '/opt/koda/rg',
    });
    expect(active.status).toBe('active');
    expect(ok.calls).toContain('/opt/koda/rg');
    expect(ok.calls).not.toContain('rg');
    const broken = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK, socat: OK, '/opt/koda/rg': { exitCode: 126 } }),
      osRelease: () => null,
      ripgrep: '/opt/koda/rg',
    });
    expect(broken.reason).toBe('rg_missing');
  });

  it('the resolved ripgrep reaches the backend at spawn, the one the probe checked', async () => {
    const backend = fakeBackend();
    const sandbox = createSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK, socat: OK, '/opt/koda/rg': OK }),
      backend,
      logger: testKernel().logger,
      context: () => ({ home: '/home/u', dataDirs: [], denylist: [] }),
      listDir: () => [],
      osRelease: () => null,
      ripgrep: () => Promise.resolve('/opt/koda/rg'),
    });
    expect(await sandbox.probe()).toBe('active');
    await sandbox.confine(request);
    expect(backend.ripgrep).toEqual(['/opt/koda/rg']);
  });

  it('L09 AC 28: missing bwrap is unavailable with reason bwrap_missing', async () => {
    const outcome = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({}),
      osRelease: () => null,
    });
    expect(outcome).toEqual({
      status: 'unavailable',
      reason: 'bwrap_missing',
      reasonKey: 'guardrails.sandbox.reason.bwrap_missing',
    });
  });

  it('L09 AC 40: refused user namespaces on Ubuntu 24.04 are userns_restricted with the AppArmor message', async () => {
    const probe = fakeProbe({
      bwrap: { exitCode: 1, stderr: 'bwrap: setting up uid map: Permission denied' },
    });
    const outcome = await probeSandbox({ platform: 'linux', probe, osRelease: () => UBUNTU_2404 });
    expect(outcome).toEqual({
      status: 'unavailable',
      reason: 'userns_restricted',
      reasonKey: 'guardrails.sandbox.ubuntu_userns',
      detail: 'bwrap: setting up uid map: Permission denied',
    });
    const other = await probeSandbox({ platform: 'linux', probe, osRelease: () => 'ID=fedora\n' });
    expect(other.reasonKey).toBe('guardrails.sandbox.reason.userns_restricted');
  });

  it('L09 AC 40: bubblewrap admitted but the seccomp helper`s nested namespace refused is userns_restricted, not active', async () => {
    // Ubuntu 26.04 (GitHub's runner, a desktop with the AppArmor bwrap profile): bubblewrap
    // starts, the helper it runs for every command cannot map its own user namespace.
    const helper = '/opt/srt/vendor/seccomp/x64/apply-seccomp';
    const stderr =
      'apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied';
    const probe = fakeProbe({
      bwrap: OK,
      [`bwrap -- ${helper} /bin/true`]: { exitCode: 1, stderr },
      socat: OK,
      rg: OK,
    });
    const outcome = await probeSandbox({
      platform: 'linux',
      probe,
      osRelease: () => UBUNTU_2404,
      seccompHelper: helper,
    });
    expect(outcome).toEqual({
      status: 'unavailable',
      reason: 'userns_restricted',
      reasonKey: 'guardrails.sandbox.ubuntu_userns',
      detail: stderr.slice(0, 300),
    });
    const fine = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK, socat: OK, rg: OK }),
      osRelease: () => UBUNTU_2404,
      seccompHelper: helper,
    });
    expect(fine.status).toBe('active');
  });

  it('L09 AC 40, R5671: a copy of bubblewrap takes over where the system holds its own one back', async () => {
    const helper = '/srt/apply-seccomp';
    const refused = { exitCode: 1, stderr: 'apply-seccomp: Permission denied' };
    const nested = (bwrap: string) => `${bwrap} -- ${helper} /bin/true`;
    const own = '/data/sandbox/bwrap';
    const composed = (answers: Parameters<typeof fakeProbe>[0]) => {
      const probe = fakeProbe({ socat: OK, rg: OK, ...answers });
      const backend = { ...fakeBackend(), seccompHelper: () => Promise.resolve(helper) };
      const sandbox = createSandbox({
        platform: 'linux',
        probe,
        backend,
        logger: testKernel().logger,
        context: () => ({ home: '/home/u', dataDirs: [], denylist: [] }),
        listDir: () => [],
        osRelease: () => UBUNTU_2404,
        ownBwrap: () => Promise.resolve(own),
      });
      return { probe, backend, sandbox };
    };
    const taken = composed({ bwrap: OK, [nested('bwrap')]: refused, [own]: OK });
    expect(await taken.sandbox.probe()).toBe('active');
    await taken.sandbox.confine(request);
    expect(taken.backend.bwrap).toEqual([own]);

    // Where it helps nothing, the reason is the one of the system.
    const held = {
      bwrap: OK,
      [nested('bwrap')]: refused,
      [own]: OK,
      [nested(own)]: { exitCode: 1 },
    };
    const both = composed(held);
    expect(await both.sandbox.probe()).toBe('unavailable');
    expect(both.sandbox.reasonKey()).toBe('guardrails.sandbox.ubuntu_userns');

    // Nobody asks for it where the one of the system works.
    const fine = composed({ bwrap: OK });
    expect(await fine.sandbox.probe()).toBe('active');
    expect(fine.probe.calls).not.toContain(own);
    await fine.sandbox.confine(request);
    expect(fine.backend.bwrap).toEqual([null]);
  });

  it('L09 AC 40: a seccomp helper that bubblewrap cannot start is helper_failed, not a limit of the system', async () => {
    const helper = '/opt/Koda/resources/app.asar/vendor/seccomp/x64/apply-seccomp';
    const stderr = `bwrap: execvp ${helper}: Not a directory\n`;
    const outcome = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({
        bwrap: OK,
        [`bwrap -- ${helper} /bin/true`]: { exitCode: 1, stderr },
        socat: OK,
        rg: OK,
      }),
      osRelease: () => UBUNTU_2404,
      seccompHelper: helper,
    });
    expect(outcome).toEqual({
      status: 'unavailable',
      reason: 'helper_failed',
      reasonKey: 'guardrails.sandbox.reason.helper_failed',
      detail: stderr.trim(),
    });
  });

  it('the composed sandbox probes the helper its backend names, on Linux only', async () => {
    const helper = '/srt/apply-seccomp';
    const probe = fakeProbe({
      bwrap: OK,
      [`bwrap -- ${helper} /bin/true`]: { exitCode: 1 },
      socat: OK,
      rg: OK,
    });
    const backend = { ...fakeBackend(), seccompHelper: () => Promise.resolve(helper) };
    const sandbox = createSandbox({
      platform: 'linux',
      probe,
      backend,
      logger: testKernel().logger,
      context: () => ({ home: '/home/u', dataDirs: [], denylist: [] }),
      listDir: () => [],
      osRelease: () => null,
    });
    expect(await sandbox.probe()).toBe('unavailable');
    expect(sandbox.reason()).toBe('userns_restricted');
    expect(probe.calls).toEqual(['bwrap', 'bwrap']);
  });

  it('missing socat is unavailable (the network bridge cannot start)', async () => {
    const outcome = await probeSandbox({
      platform: 'linux',
      probe: fakeProbe({ bwrap: OK }),
      osRelease: () => null,
    });
    expect(outcome.reason).toBe('socat_missing');
  });

  it('macOS: a failing sandbox-exec is seatbelt_failed; Windows is unsandboxed', async () => {
    const mac = await probeSandbox({
      platform: 'darwin',
      probe: fakeProbe({ '/usr/bin/sandbox-exec': { exitCode: 71 } }),
      osRelease: () => null,
    });
    expect(mac.reason).toBe('seatbelt_failed');
    const macOk = await probeSandbox({
      platform: 'darwin',
      probe: fakeProbe({ '/usr/bin/sandbox-exec': OK }),
      osRelease: () => null,
    });
    expect(macOk.status).toBe('active');
    const win = await probeSandbox({
      platform: 'win32',
      probe: fakeProbe({}),
      osRelease: () => null,
    });
    expect(win.status).toBe('unsandboxed');
  });

  it('recognises the Ubuntu releases that restrict user namespaces (23.10 and later)', () => {
    expect(isRestrictingUbuntu(UBUNTU_2404)).toBe(true);
    expect(isRestrictingUbuntu('ID=ubuntu\nVERSION_ID="23.10"\n')).toBe(true);
    expect(isRestrictingUbuntu('ID=ubuntu\nVERSION_ID="22.04"\n')).toBe(false);
    expect(isRestrictingUbuntu('ID=debian\nVERSION_ID="13"\n')).toBe(false);
    expect(isRestrictingUbuntu(null)).toBe(false);
  });
});

describe('confine (L09 §5.10, R109 fail closed)', () => {
  it('L09 AC 28: before a probe, and when the sandbox should work but fails, execute is refused', async () => {
    const { sandbox, backend } = sandboxWith('linux', fakeProbe({ bwrap: { exitCode: 1 } }));
    await expect(sandbox.confine(request)).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(await sandbox.probe()).toBe('unavailable');
    expect(sandbox.reason()).toBe('userns_restricted');
    const error = await sandbox.confine(request).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'guardrail.denied',
      messageRef: {
        params: { reason: 'sandbox_unavailable', reasonKey: 'guardrails.sandbox.ubuntu_userns' },
      },
    });
    expect(backend.wraps).toEqual([]);
  });

  it('a wrap the library cannot make is refused, never run unconfined', async () => {
    const { sandbox, backend } = sandboxWith('linux');
    await sandbox.probe();
    backend.fail = true;
    await expect(sandbox.confine(request)).rejects.toMatchObject({ code: 'guardrail.denied' });
  });

  it('the synchronous wrap always fails closed', async () => {
    const { sandbox } = sandboxWith('linux');
    await sandbox.probe();
    expect(sandbox.status()).toBe('active');
    expect(sandbox.wrap('ls', [], request.profile)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'L09 AC 32: Linux tracks the sandbox supervisor PID through the launcher',
    async () => {
      const { sandbox, backend } = sandboxWith('linux');
      await sandbox.probe();
      backend.wrap = () => Promise.resolve("/bin/sh -c 'echo $$'");
      const launch = await sandbox.confine(request);
      try {
        const child = spawnSync(launch.command, launch.args, { env: launch.env, encoding: 'utf8' });
        expect(child.status).toBe(0);
        expect(Number(child.stdout.trim())).toBe(child.pid);
      } finally {
        await launch.release();
      }
    },
  );

  it.skipIf(process.platform === 'win32').each([false, true])(
    'L03 AC 25: the inner shell sees only authorized SSH transport (SSH %s)',
    async (ssh) => {
      const { sandbox, backend } = sandboxWith('linux');
      await sandbox.probe();
      const env = ssh
        ? { ...request.env, GIT_ALLOW_PROTOCOL: 'ssh', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }
        : request.env;
      const check = ssh
        ? '[ "$GIT_SSH_COMMAND" = "ssh -o BatchMode=yes -o ProxyCommand=fixture" ] && [ "$SRT_SSH_PROXY_COMMAND" = fixture ]'
        : '[ -z "${GIT_SSH_COMMAND+x}${SRT_SSH_PROXY_COMMAND+x}" ]';
      const confined = await sandbox.confine({
        ...request,
        cwd: process.cwd(),
        command: '/bin/sh',
        args: ['-c', check + ' && [ -n "$HTTPS_PROXY" ] && [ -n "$ALL_PROXY" ]'],
        env,
      });
      try {
        const line = backend.wraps[0]?.commandLine ?? 'exit 2';
        const child = spawnSync('/bin/sh', ['-c', line], {
          env: {
            ...confined.env,
            GIT_SSH_COMMAND: 'ssh -o ProxyCommand=fixture',
            SRT_SSH_PROXY_COMMAND: 'fixture',
          },
        });
        expect(child.status).toBe(0);
      } finally {
        await confined.release();
      }
    },
  );

  it('wraps the quoted command with this group credentials and runs it with sh -c', async () => {
    const { sandbox, backend } = sandboxWith('linux');
    await sandbox.probe();
    const confined = await sandbox.confine(request);
    expect(backend.ports).toEqual([4100]);
    expect(confined.command).toBe('/bin/sh');
    expect(confined.args[0]).toBe('-c');
    expect(confined.env).toEqual({ PATH: '/usr/bin' });
    const line = backend.wraps[0]?.commandLine ?? '';
    expect(line).toContain("HTTPS_PROXY='http://koda:TOKEN123@localhost:3128'");
    expect(line).toContain("ALL_PROXY='socks5h://koda:TOKEN123@localhost:1080'");
    expect(line.endsWith(`cd '/w' && exec 'npm' 'install' 'it'\\''s'`)).toBe(true);
    await confined.release();
    await confined.release();
    expect(backend.released).toBe(1);
  });

  it('adv-m3 guardrails #25: a tampered overlay cache is rebuilt, never followed', async () => {
    const dir = tempDir('koda-cache-');
    try {
      const cache = join(dir.path, 'cache');
      const elsewhere = join(dir.path, 'elsewhere');
      mkdirSync(join(cache, 'cargo'), { recursive: true });
      mkdirSync(elsewhere);
      symlinkSync(join(dir.path, 'missing'), join(cache, 'npm'));
      symlinkSync(elsewhere, join(cache, 'cargo', 'bin'));
      const { sandbox } = sandboxWith('linux');
      await sandbox.probe();
      const confined = await sandbox.confine({
        ...request,
        profile: { ...request.profile, cacheDir: cache },
      });
      await confined.release();
      expect(lstatSync(join(cache, 'npm')).isDirectory()).toBe(true);
      expect(existsSync(join(cache, 'cargo', 'bin'))).toBe(false);
      expect(readdirSync(elsewhere)).toEqual([]);
    } finally {
      dir.cleanup();
    }
  });

  it('on macOS the proxy variables name the listener itself, at 127.0.0.1', () => {
    const exports = proxyExports(request.profile, 'darwin');
    expect(exports['http_proxy']).toBe('http://koda:TOKEN123@127.0.0.1:4100');
    expect(exports['all_proxy']).toBe('socks5h://koda:TOKEN123@127.0.0.1:4100');
    expect(proxyExports({ ...request.profile, proxyUrl: null }, 'darwin')).toEqual({});
  });

  it('quotes every argument so the line runs exactly one command', () => {
    expect(commandLine('a b', ['$(x)', '`y`', ';z'], '/d', {})).toBe(
      `cd '/d' && exec 'a b' '$(x)' '\`y\`' ';z'`,
    );
  });
});

describe('L08 AC 24: unconfined file provenance', () => {
  it.each([...new Set([process.platform, 'win32'] as const)])(
    'observes regular files only on %s',
    async (platform) => {
      const dir = tempDir();
      try {
        const root = join(realpathSync(dir.path), 'root');
        const nested = join(root, 'nested');
        const outside = join(realpathSync(dir.path), 'outside');
        mkdirSync(nested, { recursive: true });
        mkdirSync(outside);
        const retained = join(nested, 'unchanged');
        writeFileSync(retained, 'same');
        const changes = await observeWrites([root, nested], platform);
        const fresh = join(nested, 'fresh');
        writeFileSync(fresh, 'new');
        writeFileSync(join(outside, 'other'), 'untouched');
        if (process.platform !== 'win32') symlinkSync(outside, join(root, 'alias'));
        expect(await changes()).toEqual([fresh]);
      } finally {
        dir.cleanup();
      }
    },
  );
});
