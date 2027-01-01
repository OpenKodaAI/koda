import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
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
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { folderHost, type FolderHostOptions } from '../../../../test/fixtures/folder-host';
import { createIdGenerator, FakeClock } from '../../kernel';
import { hashApp, packApp } from './app-file';
import { createHostInstaller } from './installer';
import type { HostBuilds } from './ports';

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const PROGRAM = 'Contents/MacOS/koda-desk';
const signal = new AbortController().signal;
const ids = createIdGenerator(new FakeClock());

/** `Koda Desk.app` in small, whose program says that it works. */
const appOf = (program = 'exit 0') => {
  const packed = packApp([
    { path: PROGRAM, runs: true, body: Buffer.from(`#!/bin/sh\n${program}\n`) },
    { path: 'Contents/Info.plist', runs: false, body: Buffer.from('<plist/>\n') },
    { path: 'Contents/_CodeSignature/CodeResources', runs: false, body: Buffer.from('seal\0\n') },
  ]);
  if (!packed) throw new Error('it is an app');
  return packed;
};
function buildsOf(app: Buffer, served = app): HostBuilds {
  const sha256 = createHash('sha256').update(app).digest('hex');
  const pin = { size: app.length, sha256 };
  return {
    manifest: {
      coreBundles: {},
      hostHelpers: { 'darwin-arm64': { kodaHook: pin, kodaDesk: pin } },
    },
    download: () => Promise.reject(new Error('nothing is downloaded')),
    helper: () => Promise.resolve(Readable.from([served.subarray(0, 40), served.subarray(40)])),
  };
}

describe.skipIf(process.platform === 'win32').each([
  ['sh', ['/bin/sh', '-s']],
  // The `sh` of a Mac is a bash that keeps to POSIX.
  ['bash', ['/bin/bash', '--posix', '-s']],
])('Koda Desk.app on a Mac, by %s', (_, shell) => {
  let home: string;
  let uploads: string[];
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "koda mac's ")));
    uploads = [];
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const at = (...path: string[]) => join(home, '.koda', 'desk', ...path);
  const APP = 'Koda Desk.app';
  const host = (more: Partial<FolderHostOptions> = {}, target = 'darwin-arm64' as const) => {
    const made = folderHost({ home, namespace: NS, shell, ...more });
    return {
      ...made,
      target,
      upload(...[path, body, options]: Parameters<typeof made.upload>) {
        uploads.push(path);
        return made.upload(path, body, options);
      },
    };
  };
  const place = (builds: HostBuilds, on = host()) =>
    createHostInstaller({ builds, ids }).ensureHelper(on, 'kodaDesk', signal);
  const mark = () => readFileSync(at('app.sha256'), 'utf8').trim();

  it('L29 AC 25: arrives as a folder with the hash of the manifest, and stays while it is the same', async () => {
    const builds = buildsOf(appOf());
    const pin = builds.manifest.hostHelpers['darwin-arm64']?.kodaDesk?.sha256;
    await expect(place(builds)).resolves.toBe(at(APP, PROGRAM));
    expect(await hashApp(at(APP))).toBe(pin);
    expect(mark()).toBe(pin);
    expect(readdirSync(at()).sort()).toEqual([APP, 'app.sha256']);
    expect(lstatSync(at()).mode & 0o777).toBe(0o700);
    expect(lstatSync(at(APP, PROGRAM)).mode & 0o777).toBe(0o755);
    expect(lstatSync(at(APP, 'Contents/Info.plist')).mode & 0o777).toBe(0o644);

    // The permissions of the person hang on the app that is there.
    const { ino } = lstatSync(at(APP));
    uploads = [];
    await expect(place(builds)).resolves.toBe(at(APP, PROGRAM));
    expect(uploads).toEqual([]);
    expect(lstatSync(at(APP)).ino).toBe(ino);
  });

  it('L29 AC 25: gives way to another app, and to its own when somebody changed it', async () => {
    const first = buildsOf(appOf());
    const second = buildsOf(appOf('exit 0 # new'));
    await place(first);
    await place(second);
    expect(mark()).toBe(second.manifest.hostHelpers['darwin-arm64']?.kodaDesk?.sha256);
    const whole = await hashApp(at(APP));
    const spoil: (() => void)[] = [
      () => appendFileSync(at(APP, PROGRAM), '\n'),
      () => writeFileSync(at(APP, 'Contents/more'), ''),
      () => rmSync(at(APP, 'Contents/Info.plist')),
      () => chmodSync(at(APP, PROGRAM), 0o644),
      () => symlinkSync('MacOS', at(APP, 'Contents/more')),
      () => {
        rmSync(at(APP), { recursive: true });
        symlinkSync('/etc', at(APP));
      },
      () => {
        rmSync(at(APP), { recursive: true });
        writeFileSync(at(APP), 'a file');
      },
    ];
    for (const one of spoil) {
      one();
      uploads = [];
      await expect(place(second)).resolves.toBe(at(APP, PROGRAM));
      expect(uploads).toHaveLength(3);
      expect(await hashApp(at(APP))).toBe(whole);
      expect(readdirSync(at()).sort()).toEqual([APP, 'app.sha256']);
    }
    // The link went, and not what it led to.
    expect(existsSync('/etc/passwd')).toBe(true);
  });

  it('L29 AC 25: is not placed when a file changed on its way', async () => {
    await place(buildsOf(appOf()));
    const before = mark();
    const on = host();
    const { upload } = on;
    on.upload = (path, body, options) =>
      upload(path, path.endsWith('Info.plist') ? Readable.from(['<plost/>\n']) : body, options);
    await expect(place(buildsOf(appOf('exit 0 # new')), on)).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'place', reason: 'mismatch' } },
    });
    expect(mark()).toBe(before);
    expect(readdirSync(at()).sort()).toEqual([APP, 'app.sha256']);
  });

  it('L29 AC 25: leaves this computer only with the bytes of the manifest', async () => {
    const app = appOf();
    const evil = Buffer.from('755 9 ../../../x\n#!/bin/sh');
    for (const served of [app.subarray(1), Buffer.concat([app, Buffer.from('x')]), evil])
      await expect(place(buildsOf(app, served))).rejects.toMatchObject({
        code: 'host.install_failed',
      });
    // A build that packed such a name has the right hash, and still nothing goes there.
    await expect(place(buildsOf(evil))).rejects.toMatchObject({
      messageRef: { params: { step: 'upload', reason: 'incomplete' } },
    });
    expect(uploads).toEqual([]);
  });

  it('keeps the one before when the new one does not run there', async () => {
    await place(buildsOf(appOf()));
    const before = mark();
    await expect(place(buildsOf(appOf('exit 1')))).resolves.toBeUndefined();
    expect(mark()).toBe(before);
    expect(await hashApp(at(APP))).toBe(before);
  });

  it('starts again after a connection that was cut, and leaves nothing of it', async () => {
    const builds = buildsOf(appOf());
    let left = 2;
    const cut = host();
    const { upload } = cut;
    cut.upload = (...all) =>
      (left -= 1) === 0 ? Promise.reject(new Error('cut')) : upload(...all);
    await expect(place(builds, cut)).rejects.toThrow('cut');
    expect(existsSync(at(APP))).toBe(false);
    // The answer got lost and the app is in its place.
    const deaf = host({ after: (script) => (script.includes('old=desk/') ? 'lost' : undefined) });
    await expect(place(builds, deaf)).rejects.toMatchObject({ code: 'host.offline' });
    uploads = [];
    await expect(place(builds)).resolves.toBe(at(APP, PROGRAM));
    expect(uploads).toEqual([]);
    expect(readdirSync(at()).sort()).toEqual([APP, 'app.sha256']);
  });
});
