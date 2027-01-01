import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { packageManifest } from '../../../test/fixtures/updater/feeds';
import { ownAppImage } from '../app-image';
import { rolloutBucket } from './bucket';
import { updatable } from './build';
import { next, type Phase, type UpdateEvent } from './machine';
import { feedUrl, fileNames, repositoryPage } from './names';
import { KEY } from './updates.test-support';
import { compareVersions } from './version';

it('L29 §4.1: every cell of the table', () => {
  const file = { url: 'a', sha512: 'b', size: 1 };
  const [old, newer] = ['1.5.0', '1.6.0'].map((version) => ({ version, file }));
  if (!old || !newer) throw new Error('no offers');
  const ready: Phase = { at: 'ready', offer: old };
  const phases: Record<string, Phase> = {
    idle: { at: 'idle' },
    checking: { at: 'checking' },
    'checking with one ready': { at: 'checking', kept: ready },
    'up-to-date': { at: 'up-to-date', checkedAt: 1 },
    available: { at: 'available', offer: old },
    downloading: { at: 'downloading', offer: old, pct: 7 },
    ready,
    error: { at: 'error', code: 'update.network' },
    off: { at: 'off' },
  };
  const events: Record<string, UpdateEvent> = {
    check: { type: 'check' },
    none: { type: 'none', now: 2 },
    tells: { type: 'found', offer: newer, download: false },
    fetches: { type: 'found', offer: newer, download: true },
    download: { type: 'download' },
    progress: { type: 'progress', pct: 40.9 },
    downloaded: { type: 'downloaded' },
    failed: { type: 'failed', code: 'update.verify_failed' },
    reset: { type: 'reset' },
  };
  const table = Object.entries(phases).map(([name, phase]) => {
    const cells = Object.entries(events).flatMap(([event, value]) => {
      const after = next(phase, value);
      return after === phase ? [] : [`${event}: ${after.at}`];
    });
    return `${name} > ${cells.join(', ')}`;
  });
  expect(table).toEqual([
    'idle > check: checking, failed: error, reset: idle',
    'checking > none: up-to-date, tells: available, fetches: downloading, failed: error, reset: idle',
    'checking with one ready > none: ready, tells: available, fetches: downloading, failed: ready, reset: idle',
    'up-to-date > check: checking, failed: error, reset: idle',
    'available > check: checking, download: downloading, failed: error, reset: idle',
    'downloading > progress: downloading, downloaded: ready, failed: error, reset: idle',
    'ready > check: checking, failed: error, reset: idle',
    'error > check: checking, failed: error, reset: idle',
    'off > ',
  ]);
  // The part never goes back, and is never above a hundred.
  const at: Phase = { at: 'downloading', offer: old, pct: 7 };
  expect(next(at, { type: 'progress', pct: 3 })).toBe(at);
  expect(next(at, { type: 'progress', pct: 250 })).toMatchObject({ pct: 100 });
});

it('compares versions as SemVer does', () => {
  const inOrder = [
    ...['0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2'],
    ...['1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.2.0', '1.10.0', '2.0.0'],
  ];
  for (const [i, a] of inOrder.entries())
    for (const [j, b] of inOrder.entries())
      expect(Math.sign(compareVersions(a, b)), `${a} ${b}`).toBe(Math.sign(i - j));
  expect(compareVersions('latest', '0.0.1')).toBeLessThan(0);
});

it('L29 §5.5: the mode is the one of the manifest, and Linux installs only the AppImage that runs', () => {
  const linux = packageManifest(KEY);
  const env = { APPIMAGE: '/apps/Koda.AppImage', APPDIR: '/tmp/.mount_K' };
  const mode = (more: Partial<Parameters<typeof updatable>[0]>) =>
    updatable({ manifest: linux, env, execPath: '/tmp/.mount_K/koda', ...more })?.mode;
  expect(mode({})).toBe('install');
  expect(mode({ env: {} })).toBe('notify');
  // A `deb` that another AppImage started: that file is not Koda.
  expect(mode({ execPath: '/opt/Koda/koda' })).toBe('notify');
  expect(ownAppImage(env, '/opt/Koda/koda')).toBeUndefined();
  expect(ownAppImage(env, '/tmp/.mount_K/koda')).toBe(env.APPIMAGE);
  expect(mode({ execPath: '/tmp/.mount_K2/koda' })).toBe('notify');
  expect(mode({ env: { ...env, APPIMAGE: 'Koda.AppImage' } })).toBe('notify');
  const unsigned = { signingTrack: 'unsigned', updateMode: 'notify' } as const;
  expect(mode({ manifest: packageManifest(KEY, unsigned) })).toBe('notify');
  const mac = { platform: 'darwin', arch: 'arm64' } as const;
  expect(mode({ manifest: packageManifest(KEY, mac), env: {} })).toBe('install');
  expect(mode({ manifest: packageManifest(KEY, { ...mac, ...unsigned }) })).toBe('notify');
  expect(mode({ manifest: undefined })).toBeUndefined();
  expect(mode({ manifest: packageManifest(KEY, { updateMode: 'off' }) })).toBeUndefined();
  // Without a key no feed can be checked.
  expect(mode({ manifest: { ...linux, releasePublicKey: undefined } })).toBeUndefined();
});

it('L29 §5.5: every address is built from the repository, and only from one on GitHub', () => {
  const page = repositoryPage('git+https://github.com/owner/name.git');
  expect(page).toBe('https://github.com/owner/name');
  for (const wrong of ['https://github.com.evil.example/a/b', 'http://github.com/a/b', 'a/b', ''])
    expect(() => repositoryPage(wrong), wrong).toThrow();
  const feeds = (['stable', 'beta'] as const).flatMap((channel) =>
    (['darwin', 'win32', 'linux'] as const).map((platform) =>
      feedUrl(page, channel, { platform, arch: 'arm64' }).slice(page.length),
    ),
  );
  expect(feeds).toEqual([
    '/releases/latest/download/latest-mac.yml',
    '/releases/latest/download/latest.yml',
    '/releases/latest/download/latest-linux-arm64.yml',
    '/releases/download/beta-feed/latest-mac.yml',
    '/releases/download/beta-feed/latest.yml',
    '/releases/download/beta-feed/latest-linux-arm64.yml',
  ]);
  expect(fileNames({ platform: 'win32', arch: 'x64' }, '1.5.0', 'install')).toEqual([
    'Koda-Setup-1.5.0-x64.exe',
    'Koda-Setup-1.5.0-x64-preview.exe',
  ]);
});

it('L29 AC 7: the group of an installation is drawn once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-bucket-'));
  try {
    const draw = (value: number) =>
      rolloutBucket(
        dir,
        () => value,
        () => undefined,
      );
    expect(await draw(0.429)).toBe(42);
    expect(await draw(0.9)).toBe(42);
    if (process.platform !== 'win32')
      expect(statSync(join(dir, 'update-bucket')).mode & 0o777).toBe(0o600);
    writeFileSync(join(dir, 'update-bucket'), '400');
    expect(await draw(1)).toBe(99);
    expect(readFileSync(join(dir, 'update-bucket'), 'utf8')).toBe('99');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
