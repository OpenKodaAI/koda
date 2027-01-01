import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIdGenerator, FakeClock, KodaError, realClock } from '../../../kernel';
import { fakeWindows, hasPowerShell, windowsName, type FakeWindows } from '../../windows/testing';
import { createHostInstaller, createHostRemoval } from '../installer';
import type { HostBuilds, InstallHost } from '../ports';
import { entry, pinOf, SERVES, smallWindowsBundle, startedWith, windowsBuilds } from './testing';

/** The scripts of a Windows host in PowerShell 7, with the file system of this computer. */

const VERSION = '1.2.3';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const signal = new AbortController().signal;
const ids = createIdGenerator(new FakeClock());
const installer = (builds: HostBuilds) => createHostInstaller({ builds, ids });

describe.runIf(hasPowerShell)('Koda on a Windows host', { timeout: 120_000 }, () => {
  let there: FakeWindows;
  let host: InstallHost;
  const at = (...path: string[]) => join(there.home, '.koda', ...path);
  const own = (...path: string[]) => at('n', host.namespace, ...path);
  const core = () => at('core', VERSION);
  const names = () => (existsSync(at('core')) ? readdirSync(at('core')) : []);
  const mark = () => readFileSync(join(core(), '.complete'), 'utf8').trim();
  const refused = (step: string, reason: string) => ({
    code: 'host.install_failed',
    messageRef: { params: { step, reason } },
  });
  const noAnswer = { code: expect.stringMatching(/^host\./) as string };
  /** A host whose connection ends before or after the first script with these words. */
  function cut(when: 'before' | 'after', words: string): InstallHost {
    let done = false;
    return {
      target: 'win32-x64',
      namespace: host.namespace,
      upload: host.upload,
      async script(text, options) {
        const now = !done && text.includes(words);
        if (now) done = true;
        if (now && when === 'before') throw new KodaError('host.offline');
        const answer = await host.script(text, options);
        if (now) throw new KodaError('host.offline');
        return answer;
      },
    };
  }

  beforeEach(async () => {
    there = await fakeWindows('powershell');
    host = { ...there.driver, target: 'win32-x64' };
  });
  afterEach(async () => {
    writeFileSync(own('run/core.stop'), '', { flag: 'a' });
    await there.close();
  });

  it('R5432: says whether it has the Koda of this desktop, and looking makes no folder', async () => {
    rmSync(at(), { recursive: true, force: true });
    const isThere = () => createHostRemoval({ ids }).isThere(host, signal);
    expect(await isThere()).toBe(false);
    expect(existsSync(at())).toBe(false);
    mkdirSync(own('run'), { recursive: true });
    writeFileSync(own('core-version'), VERSION);
    expect(await isThere()).toBe(true);
  });

  it('R5446: a profile that is not there is no answer about the place', async () => {
    const isThere = () => createHostRemoval({ ids }).isThere(host, signal);
    const away = `${there.home}-away`;
    renameSync(there.home, away);
    await expect(isThere()).rejects.toMatchObject(noAnswer);
    renameSync(away, there.home);
    expect(await isThere()).toBe(false);
  });

  // An administrator reads every folder.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'R5446: a folder of Koda that is closed to the account is no answer either',
    async () => {
      const isThere = () => createHostRemoval({ ids }).isThere(host, signal);
      writeFileSync(own('core-version'), VERSION);
      for (const folder of [own(), at(), there.home]) {
        chmodSync(folder, 0o000);
        await expect(isThere()).rejects.toMatchObject(noAnswer);
        chmodSync(folder, 0o700);
      }
      expect(await isThere()).toBe(true);
    },
  );

  it('is unpacked under its own name with its mark, and used again by the next one', async () => {
    const bundle = smallWindowsBundle();
    const builds = windowsBuilds(bundle);
    const steps: string[] = [];
    const onStep = (step: string, pct: number | null) =>
      void steps.push(pct === null ? step : `${step} ${pct}`);
    await expect(installer(builds).ensureCore(host, VERSION, { signal, onStep })).resolves.toEqual({
      reused: false,
    });
    expect(steps).toEqual([
      ...['inspect', 'download', 'upload 0', 'upload 100', 'verify', 'unpack', 'place'],
    ]);
    expect(names()).toEqual([VERSION]);
    expect(mark()).toBe(pinOf(bundle).sha256);
    expect(readFileSync(join(core(), 'app/node_modules/a b/ünï.js'), 'utf8')).toBe('export {};\n');
    await expect(installer(builds).ensureCore(host, VERSION, { signal })).resolves.toEqual({
      reused: true,
    });
    expect(builds.downloads).toHaveLength(1);
  });

  it('L24b AC 27: a file that changed on its way is refused, and nothing is unpacked', async () => {
    const bundle = smallWindowsBundle();
    const wrong = Buffer.from(bundle);
    wrong.writeUInt8(wrong.readUInt8(60) ^ 1, 60);
    await expect(
      installer(windowsBuilds(bundle, { served: wrong })).ensureCore(host, VERSION, { signal }),
    ).rejects.toMatchObject(refused('download', 'mismatch'));
    const damaged: InstallHost = {
      ...cut('before', 'no such words'),
      async upload(path, body, options) {
        await host.upload(path, body, options);
        writeFileSync(at('core', path.split('\\').at(-1) ?? ''), wrong);
      },
    };
    await expect(
      installer(windowsBuilds(bundle)).ensureCore(damaged, VERSION, { signal }),
    ).rejects.toMatchObject(refused('verify', 'mismatch'));
    expect(names().filter((name) => !name.endsWith('.part'))).toEqual([]);
  });

  it.each([
    ['a path that leaves the folder', '../../../outside.txt'],
    ['a path of the root', '/outside.txt'],
    ['a drive', 'C:/outside.txt'],
    ['a backslash', '..\\..\\outside.txt'],
    ['a stream of a file', 'app/core-cli.js:hidden'],
    ['a device', 'app/NUL.txt'],
    ['a name that Windows shortens', 'app/core-cli.js.'],
  ])('refuses a bundle with %s', async (_, path) => {
    const bundle = smallWindowsBundle(SERVES, [entry(path, 'x')]);
    await expect(
      installer(windowsBuilds(bundle)).ensureCore(host, VERSION, { signal }),
    ).rejects.toMatchObject(refused('unpack', 'link'));
    expect(names()).toEqual([]);
    expect(existsSync(at('outside.txt'))).toBe(false);
    expect(existsSync(join(there.home, 'outside.txt'))).toBe(false);
  });

  it('refuses a version without its parts and one that does not run', async () => {
    const without = smallWindowsBundle(SERVES, [
      entry('bin/node.exe', '#!/bin/sh\nexit 1\n', true),
    ]);
    await expect(
      installer(windowsBuilds(without)).ensureCore(host, VERSION, { signal }),
    ).rejects.toMatchObject(refused('unpack', 'not_runnable'));
    expect(names()).toEqual([]);
  });

  it.each(
    [
      'Complete $to',
      "'missing' }\nif((Get-Item",
      'ZipFile',
      'WriteAllText((Join-Path $dir',
    ].flatMap((words) => [['before', words] as const, ['after', words] as const]),
  )('is repaired by the next install when the link ends %s `%s`', async (when, words) => {
    const bundle = smallWindowsBundle();
    const builds = windowsBuilds(bundle);
    await expect(
      installer(builds).ensureCore(cut(when, words), VERSION, { signal }),
    ).rejects.toMatchObject({ code: 'host.offline' });
    if (existsSync(core())) expect(mark()).toBe(pinOf(bundle).sha256);
    await installer(builds).ensureCore(host, VERSION, { signal });
    expect(names()).toEqual([VERSION]);
    expect(mark()).toBe(pinOf(bundle).sha256);
  });

  it('never goes through a link, and leaves the rests of another desktop for a day', async () => {
    const outside = join(there.home, 'work');
    mkdirSync(outside);
    writeFileSync(join(outside, 'notes.txt'), 'mine');
    const rest = (name: string) => at('core', `tmp-${OTHER.slice(0, 10)}-${name}`);
    mkdirSync(rest('1111111111'), { recursive: true });
    mkdirSync(rest('2222222222'));
    utimesSync(rest('2222222222'), 1_700_000_000, 1_700_000_000);
    symlinkSync(outside, core());
    await installer(windowsBuilds(smallWindowsBundle())).ensureCore(host, VERSION, { signal });
    expect(readdirSync(outside)).toEqual(['notes.txt']);
    expect(names().sort()).toEqual([VERSION, `tmp-${OTHER.slice(0, 10)}-1111111111`]);
    rmSync(at('core'), { recursive: true });
    symlinkSync(outside, at('core'));
    await expect(
      installer(windowsBuilds(smallWindowsBundle())).ensureCore(host, VERSION, { signal }),
    ).rejects.toMatchObject(refused('inspect', 'link'));
    expect(readdirSync(outside)).toEqual(['notes.txt']);
  });

  it('starts outside the connection, says its port while it lives, and ends when it is asked', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    await on.ensureCore(host, VERSION, { signal });
    expect(await on.corePort(host, signal)).toBeUndefined();
    await on.startCore(host, VERSION, { signal, loopback: true });
    expect(await on.corePort(host, signal)).toBe(4567);
    expect(startedWith(there.home)).toEqual([
      ...[windowsName(join(core(), 'app/core-cli.js')), 'serve'],
      ...['--data-dir', windowsName(own('data'))],
      ...['--socket', windowsName(own('run/core.sock')), '--loopback'],
    ]);
    // A second one would work on the same data.
    await expect(on.startCore(host, VERSION, { signal, loopback: true })).rejects.toMatchObject(
      refused('start', 'running'),
    );
    await expect(on.removeNamespace(host, signal)).rejects.toMatchObject(
      refused('remove', 'running'),
    );
    expect(await on.stopCore(host, signal)).toEqual({ running: true });
    expect(await on.corePort(host, signal)).toBeUndefined();
    expect(await on.stopCore(host, signal)).toEqual({ running: false });
    await on.startCore(host, VERSION, { signal, loopback: true });
    expect(await on.corePort(host, signal)).toBe(4567);
  });

  it('L24b AC 52: a port of a Core that is gone is nobody’s, also when its number is taken', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    mkdirSync(own('run'), { recursive: true });
    writeFileSync(own('run/core.port'), `4567 ${process.pid} 0\n`);
    expect(await on.corePort(host, signal)).toBeUndefined();
    writeFileSync(own('run/serve.pid'), `${process.pid} 1\n`);
    expect(await on.corePort(host, signal)).toBeUndefined();
    const stat = readFileSync('/proc/self/stat', 'latin1');
    const began = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] + '0000';
    writeFileSync(own('run/serve.pid'), `${process.pid} ${began}\n`);
    expect(await on.corePort(host, signal)).toBe(4567);
    // The port that another process wrote there.
    writeFileSync(own('run/core.port'), `4567 1 0\n`);
    expect(await on.corePort(host, signal)).toBeUndefined();
    writeFileSync(own('run/core.port'), `4567; ${process.pid} 0\n`);
    expect(await on.corePort(host, signal)).toBeUndefined();
    rmSync(own('run/serve.pid'));
  });

  it.each([
    [4, { code: 'host.core_newer' }],
    [
      70,
      { code: 'host.install_failed', messageRef: { params: { step: 'start', reason: 'failed' } } },
    ],
  ])('says why it does not start: exit code %i', async (code, error) => {
    const on = installer(windowsBuilds(smallWindowsBundle(`exit ${code}`)));
    await on.ensureCore(host, VERSION, { signal });
    await expect(on.startCore(host, VERSION, { signal, loopback: true })).rejects.toMatchObject(
      error,
    );
  });

  it('stays where a desktop finds it when a later connection tidies up', async () => {
    mkdirSync(own('run'), { recursive: true });
    const files = ['core.port', 'core.pid', 'serve.pid', 'serve.out', 'prc_old.out'];
    for (const name of files) {
      writeFileSync(own('run', name), '1');
      utimesSync(own('run', name), 1_700_000_000, 1_700_000_000);
    }
    await there.open();
    expect(readdirSync(own('run')).sort()).toEqual(files.slice(0, -1).sort());
  });

  it('starts only what is whole', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    await on.ensureCore(host, VERSION, { signal });
    writeFileSync(join(core(), '.complete'), 'a'.repeat(64));
    const start = { signal, loopback: true };
    await expect(on.startCore(host, VERSION, start)).rejects.toMatchObject(
      refused('start', 'incomplete'),
    );
    writeFileSync(join(core(), '.complete'), 'half');
    await expect(on.startCore(host, VERSION, { ...start, other: true })).rejects.toMatchObject(
      refused('start', 'incomplete'),
    );
  });

  it('has the key of its link, and never writes it through a link', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    await on.placeKey(host, new Uint8Array(32).fill(7), signal);
    await on.placeKey(host, new Uint8Array(32).fill(9), signal);
    expect(readFileSync(own('data/link.key'))).toEqual(Buffer.alloc(32, 9));
    expect(readdirSync(own('data'))).toEqual(['link.key']);
    const outside = join(there.home, 'elsewhere');
    mkdirSync(outside);
    rmSync(own('data'), { recursive: true });
    symlinkSync(outside, own('data'));
    await expect(on.placeKey(host, new Uint8Array(32), signal)).rejects.toMatchObject(
      refused('place', 'link'),
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it('names the version that runs, and deletes what nobody names after a day', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    expect(await on.recorded(host, signal)).toEqual({});
    await on.recordVersion(host, '1.2.3', signal);
    await on.recordVersion(host, '1.2.3', signal);
    expect(await on.recorded(host, signal)).toEqual({ current: '1.2.3' });
    await on.recordVersion(host, '1.3.0', signal);
    expect(await on.recorded(host, signal)).toEqual({ current: '1.3.0', previous: '1.2.3' });
    const old = (version: string, days: number) => {
      mkdirSync(at('core', version), { recursive: true });
      const file = at('core', version, '.complete');
      writeFileSync(file, 'x');
      const when = realClock.now() / 1000 - days * 86_400;
      utimesSync(file, when, when);
    };
    for (const version of ['1.3.0', '1.2.3', '1.0.0', '1.1.0-beta.1']) old(version, 2);
    old('0.9.0', 0);
    mkdirSync(at('core', 'notes'));
    expect((await on.pruneCores(host, signal)).removed.sort()).toEqual(['1.0.0', '1.1.0-beta.1']);
    expect(names().sort()).toEqual(['0.9.0', '1.2.3', '1.3.0', 'notes']);
    writeFileSync(own('core-version'), '../../etc $(id)\n');
    expect(await on.recorded(host, signal)).toEqual({});
  });

  it('leaves the host with the last desktop, and what is shared until then', async () => {
    const on = installer(windowsBuilds(smallWindowsBundle()));
    await on.ensureCore(host, VERSION, { signal });
    mkdirSync(at('n', OTHER));
    expect(await on.removeNamespace(host, signal)).toEqual({ last: false });
    expect(existsSync(core())).toBe(true);
    rmSync(at('n', OTHER), { recursive: true });
    await on.recordVersion(host, '1.2.3', signal);
    const asked = join(there.home, 'asked');
    const tasks = `#!/bin/sh\necho "$*" > '${asked}'\necho 'no such task' >&2\nexit 1\n`;
    writeFileSync(join(there.home, '../bin/schtasks.exe'), tasks, { mode: 0o755 });
    expect(await on.removeNamespace(host, signal)).toEqual({ last: true });
    expect(existsSync(at())).toBe(false);
    // The start of the program at the screen, when it was cut (L23 §5.11).
    expect(readFileSync(asked, 'utf8')).toBe(`/Delete /TN koda-desk-${host.namespace} /F\n`);
    mkdirSync(own('run'), { recursive: true });
  });
});
