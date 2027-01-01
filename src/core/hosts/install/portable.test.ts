import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { fakeBuilds, file, folderHost, smallBundle } from '../../../../test/fixtures/folder-host';
import { tarGz } from '../../../../scripts/host-bundle/archive';
import { createIdGenerator, FakeClock } from '../../kernel';
import { createHostInstaller } from './installer';
import type { HostBuilds, InstallHost, InstallStep } from './ports';
import { compiledFor, hostTargetOf } from './target';

/** The Koda of a host that no bundle is built for: it runs on the Node there (L24b §5.29). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const VERSION = '1.2.3';
const signal = new AbortController().signal;

describe('the build for a host', () => {
  it('L24b §5.29: is `portable` for a POSIX system without one of its own', () => {
    expect(hostTargetOf('Linux', 'x86_64', true)).toBe('linux-x64');
    expect(hostTargetOf('Linux', 'aarch64', false)).toBe('linux-musl-arm64');
    expect(hostTargetOf('Darwin', 'arm64', false)).toBe('darwin-arm64');
    for (const [os, arch] of [
      ...[
        ['FreeBSD', 'amd64'] as const,
        ['OpenBSD', 'arm64'] as const,
        ['SunOS', 'i86pc'] as const,
      ],
      ...[
        ['Linux', 'armv7l'] as const,
        ['Linux', 'riscv64'] as const,
        ['Linux', '../x64'] as const,
      ],
    ])
      expect(hostTargetOf(os, arch, true)).toBe('portable');
    // A shell of its own on Windows has another driver, and a host that says nothing has none.
    for (const os of ['Windows 10.0.26100.0', 'CYGWIN_NT-10.0', 'MINGW64_NT-10.0', 'MSYS_NT-10.0'])
      expect(hostTargetOf(os, 'x86_64', false)).toBeNull();
    for (const os of ['', 'unknown']) expect(hostTargetOf(os, 'x86_64', false)).toBeNull();
    // No program that Koda compiles runs there.
    expect(compiledFor('portable')).toBeNull();
    expect(compiledFor('linux-x64')).toBe('linux-x64');
  });
});

describe.skipIf(process.platform === 'win32')('Koda on the Node of a host', () => {
  let home: string;
  let tools: string;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "koda own's ")));
    tools = realpathSync(mkdtempSync(join(tmpdir(), "koda tools' ")));
    onTestFinished(() => {
      for (const dir of [home, tools]) rmSync(dir, { recursive: true, force: true });
    });
    program('curl', 'exit 7');
    program('script', 'exit 0');
    program('node', `echo "$*" >> "$HOME/asked"`);
  });
  const program = (name: string, body: string) =>
    writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const at = (...path: string[]) => join(home, '.koda', ...path);
  const names = () => (existsSync(at('core')) ? readdirSync(at('core')) : []);

  /** A host whose login shell finds the tools. The script itself has only what the system has. */
  const host = (path: string | null = `${tools}:/usr/bin:/bin`): InstallHost =>
    Object.assign(folderHost({ home, namespace: NS, path: '/usr/bin:/bin' }), {
      target: 'portable' as const,
      path,
    });
  const own = (code = 0) =>
    tarGz(
      [
        file('bin/koda-core', `#!/bin/sh\necho "$PATH" > "$HOME/started"\nexit ${code}\n`, true),
        file('app/core-cli.js', 'export {};\n'),
      ],
      1_700_000_000,
    );
  function builds(bundle: Buffer): HostBuilds & { downloads: string[] } {
    const known = fakeBuilds(bundle);
    const { 'linux-x64': pin } = known.manifest.coreBundles;
    const coreBundles = pin ? { portable: pin } : {};
    return { ...known, manifest: { ...known.manifest, coreBundles } };
  }
  const installer = (from: HostBuilds) =>
    createHostInstaller({ builds: from, ids: createIdGenerator(new FakeClock()) });

  it('L24b §5.29: asks the Node first, and unpacks a bundle that has none', async () => {
    const from = builds(own());
    const steps: InstallStep[] = [];
    const install = installer(from);
    const onStep = (step: InstallStep) => void steps.push(step);
    await install.ensureCore(host(), VERSION, { signal, onStep });
    expect(steps[0]).toBe('inspect');
    expect(names()).toEqual([VERSION]);
    const asked = readFileSync(join(home, 'asked'), 'utf8');
    expect(asked).toMatch(/serialize/);
    expect(asked).toMatch(/better-sqlite3/);
    // The start looks for the Node where the login shell does.
    await install.startCore(host(), VERSION, {
      signal,
      loopback: false,
      path: host().path ?? null,
    });
    expect(readFileSync(join(home, 'started'), 'utf8')).toBe(`${tools}:/usr/bin:/bin\n`);
    await expect(install.ensureCore(host(), VERSION, { signal })).resolves.toEqual({
      reused: true,
    });
    expect(from.downloads).toHaveLength(1);
  });

  it.each([
    ['is not there', () => rmSync(join(tools, 'node'))],
    ['is another one', () => program('node', 'exit 1')],
    [
      'is only a name in the folder where the script runs',
      () => {
        rmSync(join(tools, 'node'));
        mkdirSync(at(), { recursive: true });
        writeFileSync(at('node'), '#!/bin/sh\ntouch "$HOME/taken"\n', { mode: 0o755 });
      },
    ],
  ])('L24b §5.29: a Node that %s stops it before anything is downloaded', async (_, change) => {
    change();
    const from = builds(own());
    const path = `:.:${tools}`;
    await expect(installer(from).ensureCore(host(path), VERSION, { signal })).rejects.toMatchObject(
      {
        code: 'host.unsupported_platform',
        messageRef: { params: { node: '24', reason: 'node' } },
      },
    );
    expect(from.downloads).toEqual([]);
    expect(names()).toEqual([]);
    expect(existsSync(join(home, 'taken'))).toBe(false);
  });

  it('L24b §5.29: a host without `script` hears it by name', async () => {
    rmSync(join(tools, 'script'));
    const from = builds(own());
    await expect(
      installer(from).ensureCore(host(tools), VERSION, { signal }),
    ).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'inspect', reason: 'no_script' } },
    });
    expect(from.downloads).toEqual([]);
  });

  it('L24b §5.29: a Node that does not load the bundle leaves nothing behind', async () => {
    program('node', 'case $* in *better-sqlite3*) echo "Cannot find module" >&2; exit 1 ;; esac');
    await expect(
      installer(builds(own())).ensureCore(host(), VERSION, { signal }),
    ).rejects.toMatchObject({ messageRef: { params: { step: 'unpack', reason: 'not_runnable' } } });
    expect(names()).toEqual([]);
  });

  it('L24b §5.29: a Node that changed after the install has its own words at the start', async () => {
    const install = installer(builds(own(69)));
    await install.ensureCore(host(), VERSION, { signal });
    await expect(
      install.startCore(host(), VERSION, { signal, loopback: false }),
    ).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'start', reason: 'node' } },
    });
  });

  it('L24b §5.29: has no program of Koda, no runtime, and no bundle without an entry', async () => {
    const install = installer(builds(own()));
    for (const name of ['kodaHook', 'kodaNetbridge', 'kodaDesk'] as const)
      expect(await install.ensureHelper(host(), name, signal)).toBeUndefined();
    await expect(
      installer(fakeBuilds(smallBundle())).ensureCore(host(), VERSION, { signal }),
    ).rejects.toMatchObject({
      code: 'host.unsupported_platform',
      messageRef: { params: { target: 'portable' } },
    });
  });

  it('L24b §5.29: knows whether the Koda there is one that runs on the Node of the host', async () => {
    const install = installer(builds(own()));
    const runs = () => install.runsOnOwnNode(host(), signal);
    expect(await runs()).toBe(false);
    await install.ensureCore(host(), VERSION, { signal });
    // The files alone say nothing: another desktop may have brought them.
    expect(await runs()).toBe(false);
    await install.recordVersion(host(), VERSION, signal);
    expect(await runs()).toBe(true);
    // The home folder came from a machine that had its own bundle.
    writeFileSync(at('core', VERSION, 'bin/node'), '');
    expect(await runs()).toBe(false);
    rmSync(at('core', VERSION, 'bin/node'));
    const version = at('n', NS, 'core-version');
    for (const text of ['../../elsewhere\n', '$(touch "$HOME/ran")\n', '\n']) {
      writeFileSync(version, text);
      expect(await runs()).toBe(false);
    }
    expect(existsSync(join(home, 'ran'))).toBe(false);
    rmSync(version);
    writeFileSync(join(home, 'version'), `${VERSION}\n`);
    symlinkSync(join(home, 'version'), version);
    expect(await runs()).toBe(false);
    expect(
      await install.runsOnOwnNode(
        folderHost({ home, namespace: NS, path: '/usr/bin:/bin' }),
        signal,
      ),
    ).toBe(false);
  });
});
