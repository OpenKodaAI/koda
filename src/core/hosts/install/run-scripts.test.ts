import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIdGenerator, FakeClock } from '../../kernel';
import { createHostInstaller, createHostRemoval } from './installer';
import { createProcInfo } from '../../processes';
import { fakeBuilds, folderHost, smallBundle } from '../../../../test/fixtures/folder-host';

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const VERSION = '1.2.3';
/** More than a day before any run of these tests. */
const OLD = 1_700_000_000;
const signal = new AbortController().signal;
const HOOK = Buffer.from('#!/bin/sh\n[ "$1" = selftest ]\n');

/** The scripts of a POSIX host. Windows has no `/bin/sh` to run them with. */
const onPosix = describe.skipIf(process.platform === 'win32');

let home: string;
const started: ChildProcess[] = [];
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "koda host's ")));
});
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true });
});

const at = (...path: string[]) => join(home, '.koda', ...path);
const host = (namespace = NS) => folderHost({ home, namespace });
const installer = (builds = fakeBuilds(smallBundle())) =>
  createHostInstaller({ builds, ids: createIdGenerator(new FakeClock()) });

onPosix('a helper on a host (L24b §2.6)', () => {
  const builds = (hook = HOOK) => fakeBuilds(smallBundle(), { helpers: { kodaHook: hook } });
  const folder = (of = builds()) =>
    at('bin', of.manifest.hostHelpers['linux-x64']?.kodaHook.sha256 ?? '');

  it('lies in the folder of its hash, closed to everyone else, and is used again', async () => {
    const path = await installer(builds()).ensureHelper(host(), 'kodaHook', signal);
    expect(path).toBe(join(folder(), 'koda-hook'));
    expect(lstatSync(folder()).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(folder(), 'koda-hook')).mode & 0o777).toBe(0o700);
    const again = host(OTHER);
    await expect(installer(builds()).ensureHelper(again, 'kodaHook', signal)).resolves.toBe(path);
    expect(again.scripts).toHaveLength(1);
  });

  it('is replaced when its bytes are not the pinned ones', async () => {
    await installer(builds()).ensureHelper(host(), 'kodaHook', signal);
    const path = join(folder(), 'koda-hook');
    writeFileSync(path, '#!/bin/sh\nexit 0\n#################\n'.slice(0, HOOK.length));
    await installer(builds()).ensureHelper(host(), 'kodaHook', signal);
    expect(readFileSync(path)).toEqual(HOOK);
    expect(readdirSync(folder())).toEqual(['koda-hook']);
  });

  it('is not used when it does not run there or has no build', async () => {
    const broken = builds(Buffer.from('#!/bin/sh\nexit 3\n'));
    await expect(installer(broken).ensureHelper(host(), 'kodaHook', signal)).resolves.toBe(
      undefined,
    );
    await expect(installer(broken).ensureHelper(host(), 'kodaHook', signal)).resolves.toBe(
      undefined,
    );
    await expect(installer().ensureHelper(host(), 'kodaDesk', signal)).resolves.toBe(undefined);
  });

  it('is sent again after a cut, and the rest of the first try is gone', async () => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(join(folder(), `koda-hook.tmp-${NS}-1`), 'half');
    await installer(builds()).ensureHelper(host(), 'kodaHook', signal);
    expect(readdirSync(folder())).toEqual(['koda-hook']);
  });
});

onPosix('the Core of a namespace', () => {
  /** A process of its own group, noted as the Core of the host notes itself. */
  function running(command: string) {
    const child = spawn('/bin/sh', ['-c', command], { detached: true, stdio: 'ignore' });
    started.push(child);
    const pid = child.pid ?? 0;
    const start = createProcInfo().startTime(pid);
    mkdirSync(at('n', NS, 'run'), { recursive: true });
    writeFileSync(at('n', NS, 'run/core.pid'), `${pid} ${start}\n`);
    return { child, pid, start };
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('is stopped with its whole group', async () => {
    const { child } = running('sleep 60 & wait');
    const ended = new Promise((resolve) => child.once('exit', resolve));
    await expect(installer().stopCore(host(), signal)).resolves.toEqual({ running: true });
    await ended;
    await expect(installer().stopCore(host(), signal)).resolves.toEqual({ running: false });
  });

  it('has to be stopped before its folder goes', async () => {
    const { child } = running('sleep 60');
    await expect(installer().removeNamespace(host(), signal)).rejects.toMatchObject({
      messageRef: { params: { step: 'remove', reason: 'running' } },
    });
    expect(existsSync(at('n', NS))).toBe(true);
    const ended = new Promise((resolve) => child.once('exit', resolve));
    await installer().stopCore(host(), signal);
    await ended;
    await expect(installer().removeNamespace(host(), signal)).resolves.toEqual({ last: true });
  });

  it('is left alone when the number belongs to another process now', async () => {
    const { pid, start } = running('sleep 60');
    writeFileSync(at('n', NS, 'run/core.pid'), `${pid} ${Number(start) - 1}\n`);
    await expect(installer().stopCore(host(), signal)).resolves.toEqual({ running: false });
    expect(alive(pid)).toBe(true);
  });

  it.each(['', '1 5\n', '-1 5\n', '$(touch x) 5\n', '99999999999999999999 1\n', '12'])(
    'kills nothing for the note %j',
    async (text) => {
      mkdirSync(at('n', NS, 'run'), { recursive: true });
      writeFileSync(at('n', NS, 'run/core.pid'), text);
      await expect(installer().stopCore(host(), signal)).resolves.toEqual({ running: false });
    },
  );

  describe('and its port on the loopback', () => {
    const note = (text: string) => writeFileSync(at('n', NS, 'run/core.port'), text);

    it('is read while the Core lives', async () => {
      const { pid, start } = running('sleep 60');
      await expect(installer().corePort(host(), signal)).resolves.toBeUndefined();
      note(`47815 ${pid} ${start}\n`);
      await expect(installer().corePort(host(), signal)).resolves.toBe(47_815);
    });

    it('is nobody`s when the process is gone, for it may be anybody`s by now', async () => {
      const { pid, start } = running('sleep 60');
      note(`47815 ${pid} ${Number(start) - 1}\n`);
      await expect(installer().corePort(host(), signal)).resolves.toBeUndefined();
    });

    it.each(['', '47815\n', '70000 5 5\n', '$(touch x) 5 5\n', '47815 1 5\n'])(
      'is not read from the note %j',
      async (text) => {
        running('sleep 60');
        note(text);
        await expect(installer().corePort(host(), signal)).resolves.toBeUndefined();
      },
    );
  });

  it('makes no folder for a namespace that is only stopped', async () => {
    await installer().stopCore(host(), signal);
    expect(existsSync(at('n'))).toBe(false);
  });
});

onPosix('the versions of a host', () => {
  const version = (name: string, mark: 'old' | 'new' | 'none') => {
    mkdirSync(at('core', name), { recursive: true });
    if (mark === 'none') return;
    writeFileSync(at('core', name, '.complete'), 'a'.repeat(64) + '\n');
    if (mark === 'old') utimesSync(at('core', name, '.complete'), OLD, OLD);
  };

  it('remembers the version that runs and the one before it', async () => {
    const note = () => readFileSync(at('n', NS, 'core-version'), 'utf8');
    const { recordVersion } = installer();
    await recordVersion(host(), '1.0.0', signal);
    expect(note()).toBe('1.0.0\n');
    await recordVersion(host(), '1.1.0', signal);
    await recordVersion(host(), '1.1.0', signal);
    expect(note()).toBe('1.1.0 1.0.0\n');
    await recordVersion(host(), '1.2.0-beta.1', signal);
    expect(note()).toBe('1.2.0-beta.1 1.1.0\n');
    expect(readdirSync(at('n', NS)).sort()).toEqual(['core-version', 'data', 'run']);
  });

  it('deletes only the versions that no namespace names', async () => {
    const outside = join(home, 'work');
    mkdirSync(outside);
    for (const name of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) version(name, 'old');
    version('1.4.0', 'new');
    version('1.5.0', 'none');
    version('notes', 'old');
    symlinkSync(outside, at('core', '1.6.0'));
    await installer().recordVersion(host(), '1.0.0', signal);
    await installer().recordVersion(host(), '1.1.0', signal);
    await installer().recordVersion(host(OTHER), '1.2.0', signal);
    await expect(installer().pruneCores(host(), signal)).resolves.toEqual({
      removed: ['1.3.0', '1.5.0'],
    });
    expect(readdirSync(at('core')).sort()).toEqual([
      ...['1.0.0', '1.1.0', '1.2.0', '1.4.0', '1.6.0', 'notes'],
    ]);
    expect(existsSync(outside)).toBe(true);
  });
});

it.each(['../x', '1.2', '1.2.3/..', "1.2.3'; rm", '1.2.3-', ''])(
  'takes no version named %j',
  async (version) => {
    const on = host();
    await expect(installer().ensureCore(on, version, { signal })).rejects.toThrow();
    await expect(installer().recordVersion(on, version, signal)).rejects.toThrow();
    expect(on.scripts).toEqual([]);
  },
);

it('has no way yet for a Windows host or one without a build', async () => {
  for (const target of ['win32-x64', 'linux-arm64'] as const)
    await expect(
      installer().ensureCore({ ...host(), target }, '1.2.3', { signal }),
    ).rejects.toMatchObject({ code: 'host.unsupported_platform' });
});

onPosix('the removal of a namespace (L24b §5.23)', () => {
  it('leaves what desktops share until the last one goes', async () => {
    const builds = fakeBuilds(smallBundle());
    const [first, second] = [host(), host(OTHER)];
    await installer(builds).ensureCore(first, VERSION, { signal });
    await installer(builds).startCore(first, VERSION, { signal, loopback: false });
    await installer(builds).ensureHelper(second, 'kodaHook', signal);
    writeFileSync(at('n', NS, 'data', 'koda.db'), 'x');
    await expect(installer(builds).removeNamespace(first, signal)).resolves.toEqual({
      last: false,
    });
    expect(readdirSync(at('n'))).toEqual([OTHER]);
    expect(readdirSync(at()).sort()).toEqual(['bin', 'core', 'n']);
    await expect(installer(builds).removeNamespace(second, signal)).resolves.toEqual({
      last: true,
    });
    expect(existsSync(at())).toBe(false);
  });

  it('keeps a file that is not of Koda, and what a link leads to', async () => {
    const outside = join(home, 'work');
    mkdirSync(outside);
    writeFileSync(join(outside, 'notes.txt'), 'mine');
    await installer().ensureCore(host(), VERSION, { signal });
    symlinkSync(outside, at('runtime'));
    symlinkSync(outside, at('n', NS, 'trash'));
    writeFileSync(at('notes.txt'), 'mine');
    await installer().removeNamespace(host(), signal);
    expect(readdirSync(at())).toEqual(['notes.txt']);
    expect(readdirSync(outside)).toEqual(['notes.txt']);
  });

  it('L23 §5.11: takes the program at the screen of a Mac away, when this desktop started one', async () => {
    const bin = join(home, 'tools');
    const asked = join(home, 'asked');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'launchctl'),
      `#!/bin/sh\necho "$*" >> '${asked.replace("'", "'\\''")}'\n`,
      {
        mode: 0o755,
      },
    );
    const on = folderHost({ home, namespace: NS, path: `${bin}:/usr/bin:/bin` });
    mkdirSync(at('n', NS, 'run'), { recursive: true });
    await installer().removeNamespace(on, signal);
    expect(existsSync(asked)).toBe(false);

    mkdirSync(at('n', NS, 'run'), { recursive: true });
    writeFileSync(at('n', NS, 'run', 'desk.plist'), '');
    await installer().removeNamespace(on, signal);
    const uid = String(process.getuid?.());
    expect(readFileSync(asked, 'utf8')).toBe(`bootout gui/${uid}/dev.koda.desk.${NS}\n`);
    expect(existsSync(at())).toBe(false);
  });

  it('refuses a namespace that is a link', async () => {
    const outside = join(home, 'work');
    mkdirSync(outside);
    mkdirSync(at('n'), { recursive: true });
    symlinkSync(outside, at('n', NS));
    await expect(installer().removeNamespace(host(), signal)).rejects.toMatchObject({
      messageRef: { params: { step: 'remove', reason: 'link' } },
    });
    expect(existsSync(outside)).toBe(true);
  });
});

onPosix('R5432: the place of a host', () => {
  const isThere = () =>
    createHostRemoval({ ids: createIdGenerator(new FakeClock()) }).isThere(host(), signal);

  it('is told by the folder of the namespace, and looking makes no folder', async () => {
    expect(await isThere()).toBe(false);
    expect(existsSync(join(home, '.koda'))).toBe(false);
    // The folder alone proves nothing: a helper makes it on every host.
    mkdirSync(at('n', NS, 'run'), { recursive: true });
    expect(await isThere()).toBe(false);
    mkdirSync(at('n', NS, 'data'));
    writeFileSync(at('n', NS, 'data/link.key'), 'x');
    expect(await isThere()).toBe(true);
    rmSync(at('n', NS, 'data'), { recursive: true });
    writeFileSync(at('n', NS, 'core-version'), VERSION);
    expect(await isThere()).toBe(true);
  });

  // Root can search every folder.
  it.skipIf(process.getuid?.() === 0).each([[[]], [['n']], [['n', NS]]])(
    'has no answer when a folder on the way is closed (%j)',
    async (parts) => {
      mkdirSync(at('n', NS, 'data'), { recursive: true });
      writeFileSync(at('n', NS, 'data/link.key'), 'x');
      chmodSync(at(...parts), 0o600);
      const answer = await isThere().catch((error: unknown) => error);
      chmodSync(at(...parts), 0o700);
      expect(answer).toMatchObject({ code: expect.stringMatching(/^host\./) });
    },
  );

  it('has no answer when the home folder is not there', async () => {
    rmSync(home, { recursive: true });
    await expect(isThere()).rejects.toMatchObject({ code: expect.stringMatching(/^host\./) });
  });
});
